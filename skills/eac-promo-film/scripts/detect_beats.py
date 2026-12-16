#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""节拍检测与卡点对齐。

来源与授权
----------
算法思路参考 **kajisho5/ffmpeg-skill** 的 `beat_grid()`（`scripts/_common/decision.py`，
MIT License © 2026 kajisho5，https://github.com/kajisho5/ffmpeg-skill）。
原作者在 docstring 里记录的方法与本实现一致：

    1. onset 强度 = log 包络一阶差分后取半波整流
    2. onset = ±1s 窗口内超过 median + 1.5*MAD 的局部极大，60ms 不应期
    3. tempo = onset 信号自相关在 bpm 范围内的最佳 lag，
       同时检查其半/倍频并用对齐度择优选（60/120/240 BPM 会在 120 BPM 曲目上
       同时自相关，不做倍频消歧就会判错）
    4. phase = [0, interval) 内使网格捕获最多 onset 强度的偏移，
       再用 interval/8 内的 onset 做最小二乘精修
    5. beats = phase + n*interval 铺满全长
    6. confidence = 0.5*clip((z-2)/4,0,1) + 0.5*(贴近网格的 onset 占比)

本实现为独立编写，只保留「测节拍 + 吸附时间点」两件事，不做场景切分与高光提取。

实测教训（沿用原作者的）
------------------------
包络步长必须用**真实采样步长**，不能用标称值。22050Hz 下每块 220 采样
实际是 9.977ms 而非 10ms，按 10ms 计时会让 30 秒曲子累计偏移 68ms，
表现为「卡点差几十毫秒」。本实现用 block/rate 计算真实步长。

用法
----
    # 测节拍网格
    python scripts/detect_beats.py 配乐.wav

    # 导出节拍表，供剪辑吸附
    python scripts/detect_beats.py 配乐.wav --out beats.json

    # 把给定时间点吸附到最近节拍
    python scripts/detect_beats.py 配乐.wav --snap 3.2,7.85,12.1

    # 生成等间隔卡点序列（副歌每拍一切）
    python scripts/detect_beats.py 配乐.wav --grid 10-40 --every 1

注意
----
节拍是**测量结果**不是指令。confidence 低时仍会输出网格，但会明确标注，
不应用低置信度网格去驱动物理切点。
"""
import argparse
import json
import math
import os
import re
import subprocess
import sys

sys.stdout.reconfigure(encoding='utf-8')

BEAT_MIN_CONFIDENCE = 0.3
ONSET_WINDOW_S = 1.0          # onset 局部极大检测窗口
ONSET_K = 1.5                 # median + K*MAD 阈值
REFRACTORY_S = 0.06           # 不应期，防止同一击打重复计数
ZERO_TOL_S = 0.01


# ───────────────────────── 音频解码 ─────────────────────────

def decode_mono(path, rate=22050, block=220):
    """解码为单声道 float 采样，返回 (samples, block)。"""
    rc_probe, _ = _run(['ffprobe', '-v', 'error', '-select_streams', 'a:0',
                        '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', path])
    if 'audio' not in _run(['ffprobe', '-v', 'error', '-show_entries',
                            'stream=codec_type', '-of', 'csv=p=0', path])[1]:
        raise SystemExit(f'没有音频流：{path}')

    cmd = ['ffmpeg', '-hide_banner', '-v', 'error', '-i', path,
           '-ac', '1', '-ar', str(rate), '-f', 's16le', '-']
    p = subprocess.run(cmd, capture_output=True)
    if p.returncode != 0:
        raise SystemExit(f'解码失败：{p.stderr.decode("utf-8", "replace")[:300]}')
    raw = p.stdout
    try:
        import array
        a = array.array('h')
        a.frombytes(raw[:len(raw) // 2 * 2])
    except Exception:
        raise SystemExit('采样解析失败')
    samples = [v / 32768.0 for v in a]
    return samples, block, rate


def _run(args):
    p = subprocess.run(args, capture_output=True, text=True,
                       encoding='utf-8', errors='replace')
    return p.returncode, (p.stdout or '') + (p.stderr or '')


def rms_envelope(samples, block):
    """按块计算 RMS 包络。"""
    env = []
    n = len(samples)
    for i in range(0, n - block + 1, block):
        chunk = samples[i:i + block]
        s = 0.0
        for v in chunk:
            s += v * v
        env.append(math.sqrt(s / len(chunk)))
    return env


# ───────────────────────── 节拍算法 ─────────────────────────

def onset_strength(env):
    """log 包络一阶差分的半波整流。"""
    out = []
    prev = None
    for v in env:
        lv = math.log(v + 1e-9)
        if prev is None:
            out.append(0.0)
        else:
            d = lv - prev
            out.append(d if d > 0 else 0.0)
        prev = lv
    return out


def median(values):
    if not values:
        return 0.0
    s = sorted(values)
    n = len(s)
    return s[n // 2] if n % 2 else 0.5 * (s[n // 2 - 1] + s[n // 2])


def mad(values, med):
    if not values:
        return 0.0
    return median([abs(v - med) for v in values])


def find_onsets(strength, step_s, duration):
    """超阈局部极大 + 不应期过滤，返回时间列表。"""
    n = len(strength)
    win = max(1, int(ONSET_WINDOW_S / step_s))
    onsets = []
    last = -1e9
    for i in range(n):
        lo = max(0, i - win)
        hi = min(n, i + win + 1)
        local = strength[lo:hi]
        med = median(local)
        dev = mad(local, med)
        thr = med + ONSET_K * dev
        v = strength[i]
        if v <= thr or v <= 0:
            continue
        # 必须是局部极大
        if i > 0 and strength[i - 1] > v:
            continue
        if i + 1 < n and strength[i + 1] > v:
            continue
        t = i * step_s
        if t - last < REFRACTORY_S:
            continue
        onsets.append(t)
        last = t
    return onsets


def autocorr_lag(strength, lo_lag, hi_lag):
    """自相关找最佳 lag，返回 (lag, peak_value, all_values)。"""
    n = len(strength)
    mean = sum(strength) / n if n else 0.0
    c = [v - mean for v in strength]
    best_lag, best_val = lo_lag, -1e18
    vals = {}
    for lag in range(lo_lag, min(hi_lag, n - 1) + 1):
        s = 0.0
        for i in range(n - lag):
            s += c[i] * c[i + lag]
        s /= (n - lag)
        vals[lag] = s
        if s > best_val:
            best_val = s
            best_lag = lag
    return best_lag, best_val, vals


def align_score(onsets, interval, phase):
    """给定间隔与相位，返回贴近网格的 onset 占比。"""
    if not onsets or interval <= 0:
        return 0.0
    tol = interval / 8.0
    hit = 0
    for t in onsets:
        r = (t - phase) % interval
        d = min(r, interval - r)
        if d <= tol:
            hit += 1
    return hit / len(onsets)


def beat_grid(samples, block, rate, bpm_range=(60.0, 200.0),
              min_confidence=BEAT_MIN_CONFIDENCE):
    """从采样生成节拍网格。纯计算，无 I/O。"""
    step_s = block / float(rate)          # 真实步长，不是标称值
    env = rms_envelope(samples, block)
    duration = len(samples) / float(rate)
    strength = onset_strength(env)
    onsets = find_onsets(strength, step_s, duration)

    lo_bpm, hi_bpm = bpm_range
    lo_lag = max(1, int(60.0 / hi_bpm / step_s))
    hi_lag = max(lo_lag + 1, int(60.0 / lo_bpm / step_s))

    if not strength or hi_lag >= len(strength):
        return {'beats': [], 'tempo_bpm': None, 'interval': None,
                'confidence': 0.0, 'phase': 0.0, 'onsets': onsets,
                'method': 'rms-flux-autocorrelation', 'step_s': step_s,
                'range_bpm': [lo_bpm, hi_bpm], 'usable': False,
                'supported': 0, 'unsupported': 0}

    lag, peak, vals = autocorr_lag(strength, lo_lag, hi_lag)

    # 倍频消歧：检查 lag 的一半与两倍，取对齐度更高者
    candidates = [lag]
    if lag // 2 >= lo_lag:
        candidates.append(lag // 2)
    if lag * 2 <= hi_lag:
        candidates.append(lag * 2)

    best = None
    for cand in candidates:
        if cand <= 0:
            continue
        interval = cand * step_s

        # 相位扫描：候选相位要覆盖「网格点落在 onset 上」的所有可能
        # 注意不能只扫 [0, interval) 的相位值——网格是 phase + n*interval，
        # 真正的相位应是「某个 onset 减去整数倍 interval」，
        # 直接用 onset 时间对 interval 取模会引入半拍错位。
        phase_candidates = set()
        for o in onsets[:80]:
            ph = o % interval
            phase_candidates.add(ph)
            phase_candidates.add((ph + interval / 2.0) % interval)
        # 再补一轮均匀扫描，防止 onset 太少时漏掉
        for k in range(64):
            phase_candidates.add(interval * k / 64.0)

        best_phase, best_hit = 0.0, -1
        for ph in phase_candidates:
            sc = align_score(onsets, interval, ph)
            if sc > best_hit:
                best_hit, best_phase = sc, ph

        # 最小二乘精修：用 interval/8 内的 onset 重拟合
        tol = interval / 8.0
        pts = [t for t in onsets
               if min((t - best_phase) % interval,
                      interval - ((t - best_phase) % interval)) <= tol]
        if len(pts) >= 4:
            idx = [round((t - best_phase) / interval) for t in pts]
            mean_i = sum(idx) / len(idx)
            mean_t = sum(pts) / len(pts)
            num = sum((i - mean_i) * (t - mean_t) for i, t in zip(idx, pts))
            den = sum((i - mean_i) ** 2 for i in idx)
            if den > 1e-9:
                refined_interval = num / den
                refined_phase = mean_t - refined_interval * mean_i
                if refined_interval > 0:
                    interval = refined_interval
                    best_phase = refined_phase % interval
                    best_hit = align_score(onsets, interval, best_phase)

        if best is None or best_hit > best[2] + 1e-9:
            best = (interval, best_phase, best_hit)

    interval, phase, hit_ratio = best
    tempo_bpm = 60.0 / interval if interval > 0 else None

    # 置信度
    vals_list = list(vals.values())
    m = sum(vals_list) / len(vals_list) if vals_list else 0.0
    sd = math.sqrt(sum((v - m) ** 2 for v in vals_list) / len(vals_list)) if vals_list else 0.0
    z = (peak - m) / sd if sd > 1e-12 else 0.0
    conf = 0.5 * min(1.0, max(0.0, (z - 2) / 4.0)) + 0.5 * hit_ratio

    # 铺满全长
    beats = []
    n = 0
    while True:
        t = phase + n * interval
        if t > duration + 1e-9:
            break
        if t >= -ZERO_TOL_S:
            beats.append(0.0 if t < 0 else round(t, 6))
        n += 1

    tol = interval / 4.0
    supported = sum(1 for b in beats
                    if any(abs(o - b) <= tol for o in onsets))
    return {
        'beats': beats,
        'tempo_bpm': round(tempo_bpm, 2) if tempo_bpm else None,
        'interval': round(interval, 6) if interval else None,
        'confidence': round(conf, 4),
        'confidence_z': round(z, 3),
        'onset_align_ratio': round(hit_ratio, 4),
        'phase': round(phase, 6),
        'onsets': [round(o, 4) for o in onsets],
        'onset_count': len(onsets),
        'supported': supported,
        'unsupported': len(beats) - supported,
        'method': 'rms-flux-autocorrelation',
        'step_s': round(step_s, 6),
        'range_bpm': [lo_bpm, hi_bpm],
        'usable': conf >= min_confidence,
        'duration': round(duration, 3),
    }


# ───────────────────────── 吸附与网格 ─────────────────────────

def snap_times(times, beats, tolerance=None):
    """把时间点吸附到最近节拍，超出容差则保持原值。"""
    out = []
    for t in times:
        if not beats:
            out.append({'input': t, 'snapped': t, 'moved': 0.0, 'ok': False,
                        'reason': 'no beats'})
            continue
        nearest = min(beats, key=lambda b: abs(b - t))
        delta = nearest - t
        ok = True if tolerance is None else abs(delta) <= tolerance
        out.append({
            'input': round(t, 4),
            'snapped': round(nearest, 4) if ok else round(t, 4),
            'moved': round(delta, 4) if ok else 0.0,
            'ok': ok,
        })
    return out


def build_grid(beats, start, end, every=1):
    """从节拍表里取 [start, end] 区间，每 every 拍一个点。

    every 按**区间内相对序号**取模，不是全局索引——
    否则同一个 --every 2 会因为起点不同而取到不同相位，
    区间内第一个点应当总是保留。
    """
    if not beats:
        return []
    sel = []
    rel = 0
    for b in beats:
        if b < start - 1e-9:
            continue
        if b > end + 1e-9:
            break
        if rel % max(1, every) == 0:
            sel.append(round(b, 4))
        rel += 1
    return sel


def fmt_t(t):
    m, s = divmod(t, 60)
    return f'{int(m)}:{s:05.2f}'


def main():
    ap = argparse.ArgumentParser(description='节拍检测与卡点对齐')
    ap.add_argument('input', help='音频或视频文件')
    ap.add_argument('--bpm-range', default='60-200', help='BPM 搜索范围（默认 60-200）')
    ap.add_argument('--min-confidence', type=float, default=BEAT_MIN_CONFIDENCE,
                    help=f'低于此置信度标为不可用（默认 {BEAT_MIN_CONFIDENCE}）')
    ap.add_argument('--snap', help='逗号分隔的时间点，吸附到最近节拍')
    ap.add_argument('--tolerance', type=float, help='吸附容差秒，超出则不动')
    ap.add_argument('--grid', help='区间 START-END，输出该区间节拍')
    ap.add_argument('--every', type=int, default=1, help='每 N 拍取一点（默认 1）')
    ap.add_argument('--out', metavar='FILE', help='导出节拍表 JSON')
    ap.add_argument('--json', action='store_true', help='JSON 输出')
    a = ap.parse_args()

    if not os.path.isfile(a.input):
        raise SystemExit(f'文件不存在：{a.input}')

    try:
        lo, hi = [float(x) for x in a.bpm_range.split('-')]
    except Exception:
        raise SystemExit('--bpm-range 格式应为 60-200')

    samples, block, rate = decode_mono(a.input)
    grid = beat_grid(samples, block, rate, (lo, hi), a.min_confidence)

    result = dict(grid)

    if a.snap:
        try:
            times = [float(x) for x in a.snap.split(',')]
        except Exception:
            raise SystemExit('--snap 格式应为 3.2,7.8')
        result['snap'] = snap_times(times, grid['beats'], a.tolerance)

    if a.grid:
        try:
            s, e = [float(x) for x in a.grid.split('-')]
        except Exception:
            raise SystemExit('--grid 格式应为 10-40')
        result['grid_selection'] = build_grid(grid['beats'], s, e, a.every)

    if a.out:
        keep = {'beats': grid['beats'], 'tempo_bpm': grid['tempo_bpm'],
                'interval': grid['interval'], 'confidence': grid['confidence'],
                'method': grid['method'], 'step_s': grid['step_s'],
                'usable': grid['usable']}
        if 'grid_selection' in result:
            keep['grid_selection'] = result['grid_selection']
        with open(a.out, 'w', encoding='utf-8') as f:
            json.dump(keep, f, ensure_ascii=False, indent=2)
        result['written'] = a.out

    if a.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return

    print(f'输入：{os.path.basename(a.input)}  时长 {grid["duration"]}s')
    print(f'包络步长 {grid["step_s"]}s（真实值，非标称）')
    print(f'\n测得 BPM：{grid["tempo_bpm"]}   间隔 {grid["interval"]}s')
    print(f'置信度 {grid["confidence"]}'
          f'{"  ⚠ 低于阈值，网格仅供参考" if not grid["usable"] else ""}')
    print(f'  Z 分数 {grid["confidence_z"]}  对齐率 {grid["onset_align_ratio"]}')
    print(f'onset {grid["onset_count"]} 个，网格 {len(grid["beats"])} 点'
          f'（支持 {grid["supported"]} / 空 {grid["unsupported"]}）')
    if grid['beats']:
        print(f'\n前 12 拍：')
        for b in grid['beats'][:12]:
            print(f'  {fmt_t(b)}')
    if 'snap' in result:
        print('\n吸附结果：')
        for s in result['snap']:
            mark = '→' if s['ok'] else '×'
            print(f'  {mark} {s["input"]:.3f} → {s["snapped"]:.3f}  '
                  f'移动 {s["moved"]:+.3f}s')
    if 'grid_selection' in result:
        print(f'\n区间节拍 {len(result["grid_selection"])} 点：')
        for g in result['grid_selection'][:20]:
            print(f'  {fmt_t(g)}')
    if a.out:
        print(f'\n节拍表已写入：{a.out}')
    if not grid['usable']:
        print('\n⚠ 置信度不足：节拍网格可用于了解节奏，不建议直接作为切点依据。')


if __name__ == '__main__':
    main()

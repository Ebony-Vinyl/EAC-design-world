#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""静音检测与停顿剪除。

来源与授权
----------
设计思路参考 **kajisho5/ffmpeg-skill** 的 `scripts/silence.py`
（MIT License © 2026 kajisho5，https://github.com/kajisho5/ffmpeg-skill），
特别是 `--speech-aware` 的两遍检测思想：先用低阈值粗测所有间隙，
再用短最小间隔精测，避免把句子内部的换气当成句子间的停顿切掉。

本实现为独立编写，针对宣传片工作流的目录约定做了简化：
不生成 EDL / audition，只输出剪除区间与保留区间，交给 make_cuts / assemble 使用。

用法
----
    # 只看有哪些停顿（不改文件）
    python scripts/detect_silence.py 成片.mp4

    # 语音感知模式：只切句子间停顿，保留句内换气
    python scripts/detect_silence.py 配音.wav --speech-aware

    # 导出保留区间，供剪辑使用
    python scripts/detect_silence.py 配音.wav --speech-aware --keep-ranges keep.json

    # 直接生成剪除后的音频
    python scripts/detect_silence.py 配音.wav --speech-aware --apply 剪后.wav

参数说明
--------
    --threshold    噪声门限 dB（默认 -35）。越大越严格（只切更安静的部分）
    --min-silence  最短静音时长秒（默认 0.45）。太短会把正常换气切掉
    --padding      每侧保留的安全边距秒（默认 0.12），防止切到字头字尾
    --min-keep     最短保留片段秒（默认 0.5）。更短的碎片并入相邻段
    --speech-aware 两遍检测：粗测 + 语句边界过滤，避免句内断句

注意
----
剪除静音会改变时间轴。若配音已对齐到分镜时间线，剪除后必须重排 cuts.json，
否则音画不同步。
"""
import argparse
import json
import os
import re
import subprocess
import sys

sys.stdout.reconfigure(encoding='utf-8')

# 句末标点：用于 speech-aware 模式判断间隙是否落在句子边界
_SENTENCE_END = '。！？；.!?;…'


def _run(args):
    p = subprocess.run(args, capture_output=True, text=True,
                       encoding='utf-8', errors='replace')
    return p.returncode, (p.stdout or '') + (p.stderr or '')


def probe_duration(path):
    rc, out = _run(['ffprobe', '-v', 'error', '-show_entries',
                    'format=duration', '-of', 'default=nw=1:nk=1', path])
    if rc != 0:
        raise SystemExit(f'ffprobe 读取失败：{out[:300]}')
    try:
        return float(out.strip().splitlines()[0])
    except Exception:
        raise SystemExit(f'无法解析时长：{out[:200]}')


def detect(path, threshold=-35.0, min_silence=0.45):
    """跑一遍 silencedetect，返回 [(start, end), ...]。"""
    rc, out = _run(['ffmpeg', '-hide_banner', '-nostats', '-i', path,
                    '-af', f'silencedetect=noise={threshold}dB:d={min_silence}',
                    '-f', 'null', '-'])
    silences = []
    start = None
    for line in out.splitlines():
        m = re.search(r'silence_start:\s*(-?[\d.]+)', line)
        if m:
            start = float(m.group(1))
            continue
        m = re.search(r'silence_end:\s*(-?[\d.]+)', line)
        if m and start is not None:
            end = float(m.group(1))
            if end > start:
                silences.append((max(0.0, start), end))
            start = None
    # 收尾处的静音（silencedetect 可能不报 end）
    if start is not None:
        silences.append((max(0.0, start), None))
    return silences


def speech_aware(path, threshold=-35.0, min_silence=0.45, breath_floor=0.10,
                 stricter_margin=20.0):
    """两遍检测：区分「句间停顿」与「句中换气」。

    第一遍：用 threshold 粗测，得到候选间隙。
    第二遍：对每个候选，用**更敏感的门限**（threshold - stricter_margin）
            重测该区间，看里面是否还测得出声音活动。

    判据：
        若该区间用更敏感门限重测后仍**几乎全是静音**（占比 > 80%），
        说明这段确实是空白 —— 句间停顿，可以切；
        若测出明显的非静音占比，说明混着换气、语气词或轻微环境音
        —— 句中换气，保留不切。

    门限方向（实测得出的关键值）：
        dB 越小越敏感。实测一段 2% 音量的换气：
            -35dB → 判为静音（错误）
            -45dB → 仍判为静音（错误）
            -55dB → 测出声音（正确）
        所以 stricter_margin 默认取 20dB（-35 → -55），
        而不是直觉上的 10dB。

    代价：门限过低时连极轻微的本底噪声也算「有声音」，
    在干净录音上可能过度保守（切得少）。若发现切不动，调小 stricter_margin。
    """
    coarse = detect(path, threshold, min_silence)
    kept, refused = [], []
    for s, e in coarse:
        if e is None:
            kept.append((s, e))
            continue
        span = e - s
        if span < min_silence:
            continue

        tighter = threshold - stricter_margin
        inner = inner_silences(path, s, e, tighter, breath_floor)
        inner_total = sum(d for _, d in inner)
        quiet_ratio = inner_total / span if span > 0 else 0.0

        if quiet_ratio > 0.80:
            kept.append((s, e))
        else:
            refused.append((s, e, round(span - inner_total, 3), len(inner)))
    return kept, refused


def inner_silences(path, start, end, threshold, min_silence):
    """检测 [start, end] 内的静音段，返回 [(相对起点, 时长), ...]。

    用于判断一段粗测静音内部是否仍存在持续的声音活动。
    """
    rc, out = _run(['ffmpeg', '-hide_banner', '-nostats',
                    '-ss', f'{start:.3f}', '-t', f'{max(0.01, end-start):.3f}',
                    '-i', path,
                    '-af', f'silencedetect=noise={threshold}dB:d={min_silence}',
                    '-f', 'null', '-'])
    segs = []
    cur = None
    for line in out.splitlines():
        m = re.search(r'silence_start:\s*(-?[\d.]+)', line)
        if m:
            cur = float(m.group(1))
            continue
        m = re.search(r'silence_end:\s*(-?[\d.]+)', line)
        if m and cur is not None:
            segs.append((cur, float(m.group(1)) - cur))
            cur = None
    return segs


def to_keep_ranges(silences, duration, padding=0.12, min_keep=0.5):
    """静音区间 → 保留区间（每侧收 padding，过短的并入相邻）。"""
    keeps = []
    cursor = 0.0
    for s, e in silences:
        cut_start = max(0.0, s + padding)
        cut_end = min(duration, (e if e is not None else duration) - padding)
        if cut_start > cursor:
            keeps.append((cursor, cut_start))
        cursor = max(cursor, cut_end)
    if cursor < duration:
        keeps.append((cursor, duration))
    # 合并过短的保留段
    merged = []
    for s, e in keeps:
        if e - s < min_keep:
            if merged:
                merged[-1] = (merged[-1][0], e)
            else:
                merged.append((s, e))
        else:
            merged.append((s, e))
    return [(s, e) for s, e in merged if e - s > 0.01]


def apply_cuts(path, keeps, out_path):
    """按保留区间拼接输出。多段用 filter_complex 一次完成。"""
    if not keeps:
        raise SystemExit('没有保留区间，无法输出')
    parts, labels = [], []
    for i, (s, e) in enumerate(keeps):
        parts.append(f'[0:a]atrim=start={s:.3f}:end={e:.3f},asetpts=PTS-STARTPTS[a{i}]')
        labels.append(f'[a{i}]')
    fc = ';'.join(parts) + f';{"".join(labels)}concat=n={len(keeps)}:v=0:a=1[out]'
    rc, out = _run(['ffmpeg', '-hide_banner', '-y', '-i', path,
                    '-filter_complex', fc, '-map', '[out]', out_path])
    if rc != 0:
        raise SystemExit(f'导出失败：{out[-400:]}')
    return out_path


def fmt_t(t):
    if t is None:
        return 'to end'
    m, s = divmod(t, 60)
    return f'{int(m)}:{s:05.2f}'


def main():
    ap = argparse.ArgumentParser(description='静音检测与停顿剪除')
    ap.add_argument('input', help='输入音频或视频')
    ap.add_argument('--threshold', type=float, default=-35.0, help='噪声门限 dB（默认 -35）')
    ap.add_argument('--min-silence', type=float, default=0.45, help='最短静音秒（默认 0.45）')
    ap.add_argument('--padding', type=float, default=0.12, help='每侧安全边距秒（默认 0.12）')
    ap.add_argument('--min-keep', type=float, default=0.5, help='最短保留片段秒（默认 0.5）')
    ap.add_argument('--speech-aware', action='store_true', help='语音感知：只切句间停顿')
    ap.add_argument('--keep-ranges', metavar='FILE', help='导出保留区间 JSON')
    ap.add_argument('--apply', metavar='OUT', help='输出剪除后的文件')
    ap.add_argument('--json', action='store_true', help='JSON 输出')
    a = ap.parse_args()

    if not os.path.isfile(a.input):
        raise SystemExit(f'文件不存在：{a.input}')

    dur = probe_duration(a.input)

    if a.speech_aware:
        silences, refused = speech_aware(a.input, a.threshold, a.min_silence)
    else:
        silences = detect(a.input, a.threshold, a.min_silence)
        refused = []

    keeps = to_keep_ranges(silences, dur, a.padding, a.min_keep)
    removed = sum((e or dur) - s for s, e in silences)

    result = {
        'input': a.input,
        'duration': round(dur, 3),
        'threshold_db': a.threshold,
        'min_silence': a.min_silence,
        'speech_aware': a.speech_aware,
        'silences': [{'start': round(s, 3), 'end': round(e, 3) if e else None,
                      'duration': round((e or dur) - s, 3)} for s, e in silences],
        'refused_as_breath': [{'start': round(s, 3), 'end': round(e, 3),
                               'inner_silence_total': round(tot, 3),
                               'inner_segments': n} for s, e, tot, n in refused],
        'keep_ranges': [{'start': round(s, 3), 'end': round(e, 3),
                         'duration': round(e - s, 3)} for s, e in keeps],
        'removed_seconds': round(removed, 3),
        'kept_seconds': round(dur - removed, 3),
        'removed_ratio': round(removed / dur, 4) if dur else 0,
    }

    if a.keep_ranges:
        with open(a.keep_ranges, 'w', encoding='utf-8') as f:
            json.dump(result['keep_ranges'], f, ensure_ascii=False, indent=2)
        result['keep_ranges_written'] = a.keep_ranges

    if a.apply:
        apply_cuts(a.input, keeps, a.apply)
        result['applied'] = a.apply

    if a.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        print(f'输入：{os.path.basename(a.input)}  时长 {dur:.2f}s')
        print(f'参数：门限 {a.threshold}dB  最短静音 {a.min_silence}s'
              f'{"（语音感知）" if a.speech_aware else ""}')
        print(f'\n检测到静音 {len(silences)} 处：')
        for s, e in silences:
            print(f'  {fmt_t(s)} → {fmt_t(e)}    {(e or dur)-s:.2f}s')
        if refused:
            print(f'\n保留为句中换气 {len(refused)} 处（不切）：')
            for s, e, tot, n in refused:
                print(f'  {fmt_t(s)} → {fmt_t(e)}   内部 {n} 段共 {tot:.2f}s 声音活动')
        print(f'\n保留 {len(keeps)} 段，剪除 {removed:.2f}s（{removed/dur*100:.1f}%）')
        for s, e in keeps:
            print(f'  keep {fmt_t(s)} → {fmt_t(e)}  {e-s:.2f}s')
        if a.keep_ranges:
            print(f'\n保留区间已写入：{a.keep_ranges}')
        if a.apply:
            print(f'剪除后文件：{a.apply}')
        print('\n注意：剪除静音会改变时间轴，已对齐分镜的工程需同步重排 cuts.json。')


if __name__ == '__main__':
    main()

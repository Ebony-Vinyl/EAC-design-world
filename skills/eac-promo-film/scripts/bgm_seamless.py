
# -*- coding: utf-8 -*-
"""无缝循环配乐拼装：真实曲目 -> 等功率交叉 -> 折叠成环 -> 首尾淡入淡出。

用法:
    python bgm_seamless.py config.json out.wav

config.json:
{
  "total_seconds": 167.3,
  "tracks": [
    {"path": "配乐/完整原曲/08_xxx.mp3", "start": 41.0},
    {"path": "配乐/完整原曲/09_xxx.mp3", "start": 3.0},
    {"path": "配乐/完整原曲/19_xxx.mp3", "start": 43.0}
  ],
  "min_segment": 50.0,        # 每段最少秒数
  "crossfade": 0.8,
  "edge_fade": 1.2,
  "compress": "acompressor=threshold=0.12:ratio=2.2:attack=30:release=600:makeup=1.4",
  "sample_rate": 48000,
  "target_rms_dbfs": -21
}
# 注：ffmpeg 路径不接受配置（防"路径字段被替换为任意可执行文件"），一律从 PATH 白名单解析。

设计要点（都是踩过的坑）:
  1. 段长 L >= (TOTAL + (n-1)*XF)/n，绝不留 np.tile 兜底
  2. 折叠接缝用 head = stream[N:N+xf]，让 loop[0] 接上 loop[N-1]
  3. 拼完用自相关检查重复周期，>0.9 直接报错
"""
import json, os, pathlib, shutil, subprocess, sys, wave
import numpy as np

# 【子进程边界声明】本脚本唯一的外部进程调用是 ffmpeg 解码音频：
#   1. 命令名固定为白名单（见 resolve_ffmpeg）——不再从 config 读取可执行路径，
#      配置里的 "ffmpeg" 字段已废弃并被忽略，防止“路径字段被替换为任意可执行文件”；
#   2. 调用一律 subprocess.run(参数数组)，无 shell 开关禁用、无字符串拼接命令；
#   3. 曲目路径只作为位置参数传入待解码文件，不进入命令名或选项位。

def resolve_ffmpeg(cfg):
    """固定白名单解析 ffmpeg：PATH 中的 ffmpeg（shutil.which 校验）或本机常见安装路径。
    不接受 config 指定的任意可执行文件。"""
    for cand in (shutil.which("ffmpeg"),
                 r"C:\eac-tools\ffmpeg\bin\ffmpeg.exe",
                 r"C:\tools\ffmpeg\bin\ffmpeg.exe"):
        if cand and os.path.isfile(cand):
            return cand
    raise RuntimeError("未找到 ffmpeg：请确保 ffmpeg 在 PATH 中（本脚本不接受配置文件指定可执行路径）")

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass


def decode(ff, path, start, length, sr, af=None):
    # 参数数组构造：命令名来自白名单，数值/文件路径为受控值，无 shell 解释
    cmd = [ff, "-v", "error"]
    if start is not None:
        cmd += ["-ss", "%.3f" % start]
    if length is not None:
        cmd += ["-t", "%.3f" % length]
    cmd += ["-i", str(path)]
    if af:
        cmd += ["-af", af]
    cmd += ["-ac", "1", "-ar", str(sr), "-f", "f32le", "-"]
    r = subprocess.run(cmd, capture_output=True)
    if r.returncode != 0:
        raise RuntimeError("解码失败 %s: %s" % (path, r.stderr.decode("utf-8", "replace")[:300]))
    x = np.frombuffer(r.stdout, dtype=np.float32).astype(np.float64)
    if x.size == 0:
        raise RuntimeError("空音频: " + str(path))
    return x


def autocorrelation_check(a, sr, min_lag=5, max_lag=90):
    """多窗长找最强重复周期。

    真正的整段平铺：任意窗长相关系数都 >0.9，且随窗长增大不衰减。
    曲子内部乐句相似：相关系数随窗长增大明显下降（实测 5s 0.55 -> 30s 0.27）。
    因此用 30s 长窗做判定，短窗只作参考。
    """
    results = []
    for win_s in (15, 30):
        seg = a[:int(win_s * sr)].copy()
        if seg.size < 100 or a.size < int(win_s * sr) + int(min_lag * sr):
            continue
        seg = seg - seg.mean()
        denom = np.sqrt(np.sum(seg ** 2))
        best = (0.0, 0.0)
        for lag in range(int(min_lag * sr), min(int(max_lag * sr), a.size - seg.size), int(sr)):
            b = a[lag:lag + seg.size] - a[lag:lag + seg.size].mean()
            c = float(np.sum(seg * b) / (denom * np.sqrt(np.sum(b ** 2)) + 1e-12))
            if c > best[0]:
                best = (c, lag / sr)
        results.append((win_s, best[0], best[1]))
    if not results:
        return 0.0, 0.0
    # 以最长窗的结果为准
    win, c, lag = max(results, key=lambda r: r[0])
    return c, lag


def main(cfg_path, out_path):
    cfg = json.load(open(cfg_path, encoding="utf-8"))
    ff = resolve_ffmpeg(cfg)          # 白名单解析；cfg["ffmpeg"] 已废弃（见边界声明）
    if "ffmpeg" in cfg:
        print("[提示] config 的 ffmpeg 字段已废弃并被忽略；ffmpeg 一律从 PATH 白名单解析")
    sr = int(cfg.get("sample_rate", 48000))
    total = float(cfg["total_seconds"])
    N = int(round(total * sr))
    xf_s = float(cfg.get("crossfade", 0.8))
    xf = int(xf_s * sr)
    tracks = cfg["tracks"]
    n = len(tracks)
    if n < 2:
        raise ValueError("至少两首曲目")

    # ---- 关键：段长公式，不能用 TOTAL/n + XF ----
    L = (total + (n - 1) * xf_s) / n + 1.0
    L = max(float(cfg.get("min_segment", 50.0)), L)
    print("总长 %.3fs / %d 段 / 每段 %.3fs / 切换 %d 次" % (total, n, L, n - 1))

    segs = []
    for t in tracks:
        x = decode(ff, t["path"], t.get("start"), L, sr, cfg.get("compress"))
        x = x[:int(round(L * sr))]
        if x.size < int(round(L * sr)):
            raise RuntimeError("素材不足: %s 只有 %.2fs" % (t["path"], x.size / sr))
        # 段内端点微淡，避免切点爆音
        k = int(0.04 * sr)
        if x.size > 2 * k:
            x[:k] *= np.linspace(0, 1, k)
            x[-k:] *= np.linspace(1, 0, k)
        # 段间响度对齐
        rms = np.sqrt(np.mean(x ** 2))
        x *= (10 ** (-20 / 20)) / max(rms, 1e-9)
        segs.append(x)

    t = np.linspace(0, np.pi / 2, xf)
    fo, fi = np.cos(t), np.sin(t)
    stream = segs[0].copy()
    for nxt in segs[1:]:
        stream = np.concatenate([stream[:-xf], stream[-xf:] * fo + nxt[:xf] * fi, nxt[xf:]])
    print("拼接 %.3fs / 需要 %.3fs" % (len(stream) / sr, total))
    if len(stream) < N + xf:
        raise RuntimeError("拼接后仍不足，请增大 min_segment 或补充曲目")

    # ---- 折叠成环 ----
    loop = stream[:N].copy()
    head = stream[N:N + xf]
    if head.size == xf:
        loop[:xf] = head * fo + loop[:xf] * fi

    fade = int(float(cfg.get("edge_fade", 1.2)) * sr)
    loop[:fade] *= np.linspace(0, 1, fade) ** 0.75
    loop[-fade:] *= np.linspace(1, 0, fade) ** 0.75

    rms = np.sqrt(np.mean(loop ** 2))
    loop *= (10 ** (float(cfg.get("target_rms_dbfs", -21)) / 20)) / max(rms, 1e-9)
    peak = np.abs(loop).max()
    if peak > 0.82:
        loop *= 0.82 / peak

    # ---- 自检 ----
    gap = abs(loop[0] - loop[-1])
    c, lag = autocorrelation_check(loop, sr)
    print("接缝 |first-last| = %.6f" % gap)
    print("最强重复周期 %.1fs  相关系数 %.3f" % (lag, c))
    if c > 0.90:
        raise RuntimeError("检测到整段重复（30s 窗相关系数 %.3f），检查段长公式" % c)
    if gap > 0.02:
        print("[警告] 接缝差偏大，检查折叠写法")

    pcm = (np.clip(loop, -1, 1) * 32767).astype(np.int16)
    with wave.open(str(out_path), "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(sr)
        w.writeframes(pcm.tobytes())
    print("写出 %s  %.3fs  峰值 %.3f" % (out_path, len(loop) / sr, np.abs(loop).max()))


if __name__ == "__main__":
    if len(sys.argv) < 3:
        print("用法: python bgm_seamless.py config.json out.wav"); sys.exit(1)
    main(sys.argv[1], sys.argv[2])

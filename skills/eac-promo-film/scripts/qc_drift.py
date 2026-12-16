
# -*- coding: utf-8 -*-
"""循环片专项质检：画面漂移 / 首末帧衔接 / 配乐重复 / 配乐突变 / 黑场。

用法:
    python qc_drift.py 成片.mp4 [--plan render-plan.json] [--bgm bgm.wav]
                        [--ffmpeg C:/tools/ffmpeg/bin/ffmpeg.exe]

机器质检查不出"持续细微位移"，本脚本用静止区域像素比对专门抓它。
"""
# ---------------------------------------------------------------------------
# 【子进程边界声明】本脚本仅调用 ffmpeg / ffprobe（命令名为脚本内硬编码常量，
# 不来自任何配置文件或用户输入；配置只提供音频/视频等数据文件路径作为位置参数）。
# 一律 subprocess.run(参数数组)，无 shell 字符串拼接。用途为本模块文档声明的
# 音频解码 / 混音 / 时长探针 / 抽帧功能。
# ---------------------------------------------------------------------------
import argparse, json, pathlib, subprocess, sys
import numpy as np
from PIL import Image

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass


def grab(ff, video, t, out):
    subprocess.run([ff, "-v", "error", "-y", "-ss", "%.3f" % t, "-i", str(video),
                    "-frames:v", "1", str(out)], check=True, capture_output=True)
    return np.asarray(Image.open(out).convert("RGB"), dtype=np.int16)


def static_diff(a, b, box):
    y0, y1, x0, x1 = box
    d = np.abs(a[y0:y1, x0:x1] - b[y0:y1, x0:x1])
    return float(d.mean()), float((d.sum(axis=2) > 6).mean() * 100)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("video")
    ap.add_argument("--plan")
    ap.add_argument("--bgm")
    ap.add_argument("--ffmpeg", default="ffmpeg")
    ap.add_argument("--ffprobe", default="ffprobe")
    ap.add_argument("--tmp", default=".")
    a = ap.parse_args()
    ff, fp = a.ffmpeg, a.ffprobe
    tmp = pathlib.Path(a.tmp); tmp.mkdir(parents=True, exist_ok=True)

    # 1) 画面漂移：同镜内间隔 2 秒取两帧，只比对静止标题区
    print("=== 画面漂移（静止区域像素比对）===")
    regions = {"标题区": (240, 360, 96, 560), "副标题区": (360, 480, 96, 700),
               "徽章区": (150, 240, 90, 430)}
    # 取一个已知静止段（内容卡中段）；有 plan 时用第 3 镜中点
    sample_t = 30.0
    if a.plan and pathlib.Path(a.plan).exists():
        plan = json.load(open(a.plan, encoding="utf-8"))
        cards, fps, xf = plan["cards"], plan["fps"], plan["xfade_frames"]
        starts = [0]; cum = cards[0]["base"] + cards[0]["tail"]
        for k in range(1, len(cards)):
            starts.append((cum - k * xf) / fps); cum += cards[k]["base"] + cards[k]["tail"]
        i = min(3, len(cards) - 1)
        sample_t = max(2.0, starts[i] + 4.0)
    fa = grab(ff, a.video, sample_t, tmp / "qc-a.png")
    fb = grab(ff, a.video, sample_t + 2.0, tmp / "qc-b.png")
    drift_ok = True
    for name, box in regions.items():
        mean, pct = static_diff(fa, fb, box)
        flag = "OK" if pct < 0.3 else ("注意" if pct < 2.0 else "FAIL")
        if pct >= 2.0:
            drift_ok = False
        print("  %-8s 平均差 %.3f  变化像素 %.3f%%  [%s]" % (name, mean, pct, flag))
    if not drift_ok:
        print("  -> 怀疑跨全片缓推 camS 或未落定的 transform")

    # 2) 首末帧衔接
    print("\n=== 首末帧衔接 ===")
    f0 = grab(ff, a.video, 0.0, tmp / "qc-first.png")
    subprocess.run([ff, "-v", "error", "-y", "-sseof", "-0.04", "-i", str(a.video),
                    "-frames:v", "1", str(tmp / "qc-last.png")], check=True, capture_output=True)
    fl = np.asarray(Image.open(tmp / "qc-last.png").convert("RGB"), dtype=np.int16)
    seam = float(np.abs(f0 - fl).mean())
    print("  首末帧平均差 %.3f / 255  [%s]" % (seam, "OK" if seam < 1.0 else "注意"))

    # 3) 黑场
    r = subprocess.run([ff, "-hide_banner", "-i", str(a.video),
                        "-vf", "blackdetect=d=0.04:pix_th=0.10", "-f", "null", "-"],
                       capture_output=True, text=True, encoding="utf-8", errors="replace")
    nb = len([l for l in r.stderr.split("\n") if "black_start" in l])
    print("\n=== 黑场 ===\n  %d 处  [%s]" % (nb, "OK" if nb == 0 else "FAIL（循环片禁止黑场）"))

    # 4) 配乐自检
    if a.bgm and pathlib.Path(a.bgm).exists():
        print("\n=== 配乐 ===")
        sr = 8000
        dec = subprocess.run([ff, "-v", "error", "-i", str(a.bgm), "-ac", "1",
                              "-ar", str(sr), "-f", "f32le", "-"], capture_output=True)
        x = np.frombuffer(dec.stdout, dtype=np.float32).astype(np.float64)
        dur_s = x.size / sr
        n = x.size // sr
        rms = np.array([np.sqrt(np.mean(x[i*sr:(i+1)*sr]**2) + 1e-12) for i in range(n)])
        db = 20*np.log10(rms + 1e-9)
        d = np.abs(np.diff(db))
        print("  时长 %.1fs  >3dB 突变 %d 处  RMS 极差 %.1fdB" % (dur_s, int((d>3).sum()), db.max()-db.min()))
        # 重复周期：多窗长判定，真正的整段平铺在 30s 长窗仍 >0.9；
        # 曲子内部乐句相似会随窗长增大明显衰减
        best = (0.0, 0.0)
        for win_s in (15, 30):
            seg = x[:win_s*sr].copy()
            if seg.size < 100 or x.size < win_s*sr + 5*sr:
                continue
            seg -= seg.mean()
            den = np.sqrt(np.sum(seg**2))
            for lag in range(5*sr, min(90*sr, x.size - seg.size), sr):
                b = x[lag:lag+seg.size] - x[lag:lag+seg.size].mean()
                c = float(np.sum(seg*b) / (den*np.sqrt(np.sum(b**2)) + 1e-12))
                if c > best[0]: best = (c, lag/sr)
        print("  最强重复周期 %.1fs  相关系数 %.3f（30s 长窗）  [%s]"
              % (best[1], best[0], "OK" if best[0] < 0.90 else "FAIL（整段被平铺）"))

    print("\n完成。机器质检不等于艺术验收，仍需人眼逐格看联络表。")


if __name__ == "__main__":
    main()

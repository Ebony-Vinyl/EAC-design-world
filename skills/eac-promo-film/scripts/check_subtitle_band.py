# -*- coding: utf-8 -*-
"""check_subtitle_band.py —— 字幕带像素核验

在成片（或卡片母版）指定时刻抽帧，检测底部亮像素（白色字幕字）的实际行范围，
换算成"距底距离"，并与页脚 / 进度条位置对照，判断字幕是否越界或压字。

用法:
    python check_subtitle_band.py 成片.mp4 34
    python check_subtitle_band.py 成片.mp4 34 --footer 96 --bar 78
    python check_subtitle_band.py 成片.mp4 34 --x 500 1400 --expect-bottom 30

参数:
    video           视频文件
    time            抽帧时刻（秒）
    --footer        页脚文字底边距（px，默认 96）
    --bar           进度条底边距（px，默认 78）
    --x             横向检测范围（默认 480 1440，避开左右页脚文字）
    --expect-bottom 字幕底边期望距底（px，默认 0=不检查）

判定:
    字形行范围应落在 0 ~ (bar - 2) px 区间；与进度条间隙 >= 4px 为 PASS。
    若给出 --expect-bottom，还要求底边距与期望值相差 <= 6px。

退出码: 0 PASS / 1 FAIL / 2 运行错误 / 3 该时刻无字幕
"""
import argparse
import subprocess
import sys

# 【子进程边界声明】本脚本仅调用 ffmpeg（命令名字面硬编码）抽取灰度帧：
# 一律 subprocess.run(参数数组)，时间/路径仅为受控位置参数，无 shell 开关禁用。

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

import numpy as np

W, H = 1920, 1080
BRIGHT = 170          # 灰度阈值，白字内芯
MIN_PIXELS = 8        # 单行至少亮像素数，滤掉噪点与渐变条
MIN_GLYPH_ROWS = 8    # 字幕一行至少连续行数（46px 字号实测 40+ 行）


def grab_gray(video, t):
    cmd = ["ffmpeg", "-v", "error", "-ss", "%.3f" % t, "-i", video,
           "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "gray", "-"]
    r = subprocess.run(cmd, capture_output=True)
    if r.returncode != 0 or len(r.stdout) < W * H:
        raise RuntimeError("抽帧失败: " + r.stderr.decode("utf-8", "replace")[-300:])
    return np.frombuffer(r.stdout, dtype=np.uint8).reshape(H, W).astype(np.int16)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("video")
    ap.add_argument("time", type=float)
    ap.add_argument("--footer", type=int, default=96)
    ap.add_argument("--bar", type=int, default=78)
    ap.add_argument("--x", nargs=2, type=int, default=[480, 1440])
    ap.add_argument("--expect-bottom", type=int, default=0)
    a = ap.parse_args()

    img = grab_gray(a.video, a.time)
    band = img[:, a.x[0]:a.x[1]]
    bright = (band > BRIGHT).sum(axis=1)

    # 只在底部字幕窗口内找（避开卡片正文；页脚文字在 x 范围之外）
    scan_top = H - 150
    cand = [y for y in range(scan_top, H) if bright[y] >= MIN_PIXELS]

    # 连续行分组：字幕一行高约 40+ 行；进度条/分隔线只有 2–3 行
    groups = []
    for y in cand:
        if groups and y == groups[-1][-1] + 1:
            groups[-1].append(y)
        else:
            groups.append([y])
    groups = [g for g in groups if len(g) >= MIN_GLYPH_ROWS]

    if not groups:
        print("[INFO] 该时刻未检测到字幕（底部只有细亮线或空白）")
        return 3

    main = max(groups, key=len)
    top, bottom = main[0], main[-1]
    top_d = H - top          # 字形最上行距底
    bot_d = H - bottom - 1   # 字形最下行距底

    print("字形行范围 y=%d..%d   距底 %.0f..%.0f px" % (top, bottom, bot_d, top_d))
    print("页脚 %.0fpx / 进度条 %.0fpx（条体 %.0f..%.0fpx）" % (a.footer, a.bar, a.bar, a.bar + 3))

    ok = True

    # 1) 不进入进度条区域：字形顶边（距底 top_d）应在进度条底边（bar）之下
    gap = a.bar - top_d
    if gap < 0:
        print("[FAIL] 字幕顶边距底 %.0fpx，已越过进度条底边 %.0fpx（重叠 %.0fpx）" % (top_d, float(a.bar), -gap))
        ok = False
    elif gap < 4:
        print("[WARN] 与进度条间隙仅 %.0f px（建议 >=4，未重叠）" % gap)
    else:
        print("[OK]   与进度条间隙 %.0f px" % gap)

    # 2) 不压页脚（页脚底边在 footer，高约 24px）
    footer_top = a.footer + 24
    if bot_d < footer_top and top_d > a.footer:
        print("[WARN] 字幕与页脚纵向区间有交叠（页脚 %.0f–%.0fpx）" % (a.footer, footer_top))
    else:
        print("[OK]   未进入页脚区间（%.0f–%.0fpx）" % (a.footer, footer_top))

    # 3) 期望底边
    if a.expect_bottom > 0:
        diff = abs(bot_d - a.expect_bottom)
        if diff > 6:
            print("[FAIL] 底边距 %.0fpx，期望 %dpx（差 %.0f）" % (bot_d, a.expect_bottom, diff))
            ok = False
        else:
            print("[OK]   底边距 %.0fpx ≈ 期望 %dpx" % (bot_d, a.expect_bottom))

    print("\n%s" % ("PASS" if ok else "FAIL"))
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
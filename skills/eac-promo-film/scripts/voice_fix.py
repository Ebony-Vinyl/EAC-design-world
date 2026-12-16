# -*- coding: utf-8 -*-
"""
# ---------------------------------------------------------------------------
# 【子进程边界声明】本脚本仅调用 ffmpeg / ffprobe（命令名为脚本内硬编码常量，
# 不来自任何配置文件或用户输入；配置只提供音频/视频等数据文件路径作为位置参数）。
# 一律 subprocess.run(参数数组)，无 shell 字符串拼接。用途为本模块文档声明的
# 音频解码 / 混音 / 时长探针 / 抽帧功能。
# ---------------------------------------------------------------------------
voice_fix.py — 单条配音重录（v2）

【为什么需要】
改台词后如果只改字幕不重录配音，会出现「字幕说 A、声音说 B」。
必须重录对应镜头，且保持音色/语速与原片完全一致。

【用法】
    python voice_fix.py                     # 重录 TEXT 里所有镜头
    python voice_fix.py 8 9 22              # 只重录指定镜头

【配置】改下面的 VOICE / RATE / OUT_DIR / TEXT
"""
import asyncio, sys, os, subprocess
import edge_tts

# ============ CONFIG ============
VOICE = "zh-CN-YunjianNeural"   # 激昂招商片；稳重汇报片用 YunyangNeural
RATE = "-20%"
OUT_DIR = os.path.join("工程", "音频", "v3")

FF = "ffmpeg"
FFPROBE = "ffprobe"

# 镜头号 -> 台词
TEXT = {
    # 8:  "一期，为八处重点区域设置无人机场。每座覆盖十公里，全天候值守。",
    # 9:  "环保、应急、国土、城管——四个部门，共用同一张网。",
}
# ================================


def dur(p):
    r = subprocess.run([FFPROBE, "-v", "error", "-show_entries", "format=duration",
                        "-of", "default=nw=1:nk=1", p], capture_output=True)
    try:
        return float(r.stdout.decode().strip())
    except Exception:
        return 0.0


async def main():
    if not TEXT:
        print("请先在脚本里填 TEXT（镜头号 -> 台词）")
        sys.exit(1)
    shots = [int(x) for x in sys.argv[1:]] or sorted(TEXT)
    os.makedirs(OUT_DIR, exist_ok=True)
    for shot in shots:
        if shot not in TEXT:
            print("跳过 s%02d（TEXT 里没有）" % shot)
            continue
        text = TEXT[shot]
        mp3 = os.path.join(OUT_DIR, "s%02d.mp3" % shot)
        wav = os.path.join(OUT_DIR, "s%02d.wav" % shot)
        for attempt in range(4):
            try:
                await edge_tts.Communicate(text, VOICE, rate=RATE).save(mp3)
                break
            except Exception:
                if attempt == 3:
                    raise
                await asyncio.sleep(2.0)
        subprocess.run([FF, "-y", "-v", "error", "-i", mp3, "-ar", "48000", "-ac", "2",
                        "-c:a", "pcm_s16le", wav], check=True)
        print("s%02d  %.3fs  %s" % (shot, dur(wav), text[:40]), flush=True)


if __name__ == "__main__":
    asyncio.run(main())

# -*- coding: utf-8 -*-
"""
# ---------------------------------------------------------------------------
# 【子进程边界声明】本脚本仅调用 ffmpeg / ffprobe（命令名为脚本内硬编码常量，
# 不来自任何配置文件或用户输入；配置只提供音频/视频等数据文件路径作为位置参数）。
# 一律 subprocess.run(参数数组)，无 shell 字符串拼接。用途为本模块文档声明的
# 音频解码 / 混音 / 时长探针 / 抽帧功能。
# ---------------------------------------------------------------------------
rebuild.py — 无字幕母版构建 + 合音轨 + 烧字幕（v2 核心脚本）

【最重要的铁律】
任何画面重拼后，字幕必须重新烧一遍，且只能从「无字幕母版」烧。

    干净源 → 拼装 → 无字幕母版(_silent.mp4) → 合音轨 → 只烧一次 ASS → 成片

绝对不要在已烧字幕的成片上做画面替换：
  - 替换某段 → 那段字幕丢失
  - 再烧一次 → 双重字幕

用法：
    python rebuild.py silent   # 只拼无字幕母版
    python rebuild.py mux      # 合音轨 + 烧字幕 -> 成片
    python rebuild.py all      # 全流程

配置：改下方 CONFIG 区，或用同名 config.json 覆盖。
"""
import subprocess, os, sys, json

# ============ CONFIG ============
FF = "ffmpeg"
FFPROBE = "ffprobe"
FPS = 30
TOTAL = 7109                  # 总帧数（必须精确等于目标时长 × FPS）

OUT_DIR = r"交付"
SILENT = os.path.join(OUT_DIR, "_silent.mp4")
FINAL = os.path.join(OUT_DIR, "成片.mp4")
AUDIO_SRC = os.path.join("工程", "音频", "音轨母版.wav")
ASS_FILE = os.path.join(OUT_DIR, "字幕.ass")

# 段表：(镜头号, 帧数, 源)
#   源为字符串 -> 单个视频文件
#   源为列表   -> 多个文件按顺序拼（帧数相加必须等于该段帧数）
#   源为 dict  -> {"dir": 帧序列目录, "start": 起始编号}
SEGMENTS = [
    # (1, 172, {"dir": "工程/frames/s01", "start": 0}),
    # (2, 309, ["工程/镜头/s02a.mp4", "工程/镜头/s02b.mp4"]),
    # (3, 243, "工程/卡片/c3.mp4"),
]
# ================================


def probe_frames(p):
    r = subprocess.run([FFPROBE, "-v", "error", "-select_streams", "v:0",
                        "-count_packets", "-show_entries", "stream=nb_read_packets",
                        "-of", "default=nw=1:nk=1", p], capture_output=True)
    try:
        return int(r.stdout.decode().strip())
    except Exception:
        return -1


def probe_dur(p):
    r = subprocess.run([FFPROBE, "-v", "error", "-show_entries", "format=duration",
                        "-of", "default=nw=1:nk=1", p], capture_output=True)
    try:
        return float(r.stdout.decode().strip())
    except Exception:
        return 0.0


def build_silent():
    """逐段编码统一规格，拼接成无字幕母版。"""
    tmpdir = os.path.join(OUT_DIR, "_seg")
    os.makedirs(tmpdir, exist_ok=True)
    segs = []
    need_total = sum(s[1] for s in SEGMENTS)
    if need_total != TOTAL:
        raise SystemExit("段表帧数合计 %d != TOTAL %d" % (need_total, TOTAL))

    for i, (shot, need, src) in enumerate(SEGMENTS):
        dst = os.path.join(tmpdir, "p%02d.mp4" % i)

        if isinstance(src, dict):
            d = src["dir"]
            n_files = len([f for f in os.listdir(d) if f.endswith(".png")])
            if n_files < need:
                raise SystemExit("s%02d 帧不足: %d/%d" % (shot, n_files, need))
            args = [FF, "-hide_banner", "-y", "-loglevel", "error",
                    "-framerate", str(FPS), "-start_number", str(src.get("start", 0)),
                    "-i", os.path.join(d, "f_%04d.png"),
                    "-frames:v", str(need),
                    "-an", "-c:v", "libx264", "-crf", "15", "-preset", "fast",
                    "-pix_fmt", "yuv420p", "-r", str(FPS),
                    "-vf", "scale=1920:1080", dst]

        elif isinstance(src, list):
            args = [FF, "-hide_banner", "-y", "-loglevel", "error"]
            for q in src:
                args += ["-i", q]
            chain = "".join(
                "[%d:v]scale=1920:1080:force_original_aspect_ratio=decrease,"
                "pad=1920:1080:(ow-iw)/2:(oh-ih)/2:black,setsar=1,setpts=N/FRAME_RATE/TB[v%d];"
                % (k, k) for k in range(len(src)))
            chain += "".join("[v%d]" % k for k in range(len(src)))
            chain += "concat=n=%d:v=1:a=0,scale=1920:1080[c]" % len(src)
            args += ["-filter_complex", chain, "-map", "[c]", "-frames:v", str(need),
                     "-an", "-c:v", "libx264", "-crf", "15", "-preset", "fast",
                     "-pix_fmt", "yuv420p", "-r", str(FPS), dst]

        else:
            args = [FF, "-hide_banner", "-y", "-loglevel", "error", "-i", src,
                    "-frames:v", str(need),
                    "-an", "-c:v", "libx264", "-crf", "15", "-preset", "fast",
                    "-pix_fmt", "yuv420p", "-r", str(FPS),
                    "-vf", "scale=1920:1080:force_original_aspect_ratio=decrease,"
                           "pad=1920:1080:(ow-iw)/2:(oh-ih)/2:black", dst]

        r = subprocess.run(args, capture_output=True)
        if r.returncode != 0:
            print("  编码失败 s%02d: %s" % (shot, r.stderr.decode("utf-8", "replace")[-300:]))
            raise SystemExit(1)
        n = probe_frames(dst)
        print("  s%02d  %4d/%4d 帧" % (shot, n, need))
        if n < need:
            raise SystemExit("s%02d 编码后帧数不足 %d/%d" % (shot, n, need))
        segs.append(dst)

    lst = os.path.join(tmpdir, "list.txt")
    with open(lst, "w", encoding="utf-8") as f:
        for p in segs:
            f.write("file '%s'\n" % os.path.abspath(p).replace("\\", "/"))
    r = subprocess.run([FF, "-hide_banner", "-y", "-loglevel", "error",
                        "-f", "concat", "-safe", "0", "-i", lst,
                        "-c", "copy", SILENT], capture_output=True)
    if r.returncode != 0:
        print(r.stderr.decode("utf-8", "replace")[-500:])
        raise SystemExit(1)
    n = probe_frames(SILENT)
    print("无字幕母版: %s  %d 帧" % (SILENT, n))
    if n != TOTAL:
        raise SystemExit("母版帧数不符: %d != %d" % (n, TOTAL))


def mux_and_burn():
    """合音轨 + 只烧一次字幕。"""
    if not os.path.exists(SILENT):
        raise SystemExit("缺无字幕母版，先跑 python rebuild.py silent")
    if not os.path.exists(ASS_FILE):
        raise SystemExit("缺字幕文件: " + ASS_FILE)

    # 1) 合音轨（不用 -shortest！音源可能比画面短，会截掉末帧）
    mid = os.path.join(OUT_DIR, "_audio.mp4")
    dur = TOTAL / FPS
    r = subprocess.run([FF, "-hide_banner", "-y", "-loglevel", "error",
                        "-i", SILENT, "-i", AUDIO_SRC,
                        "-filter_complex",
                        "[1:a]aformat=sample_fmts=fltp:channel_layouts=stereo,"
                        "apad,atrim=0:%.6f,asetpts=PTS-STARTPTS[aout]" % dur,
                        "-map", "0:v:0", "-map", "[aout]",
                        "-c:v", "libx264", "-crf", "15", "-preset", "medium",
                        "-pix_fmt", "yuv420p", "-r", str(FPS),
                        "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
                        "-frames:v", str(TOTAL), "-movflags", "+faststart", mid],
                       capture_output=True)
    if r.returncode != 0:
        print(r.stderr.decode("utf-8", "replace")[-600:])
        raise SystemExit(1)
    print("带声母版: %s  %d 帧" % (mid, probe_frames(mid)))

    # 2) 烧字幕（ASS 在自身目录内用相对名调用，避开 Windows 盘符冒号转义）
    workdir = os.path.dirname(os.path.abspath(ASS_FILE))
    name = os.path.basename(ASS_FILE)
    r = subprocess.run([FF, "-hide_banner", "-y", "-loglevel", "error",
                        "-i", os.path.abspath(mid), "-vf", "ass=" + name,
                        "-c:v", "libx264", "-crf", "15", "-preset", "medium",
                        "-pix_fmt", "yuv420p", "-r", str(FPS),
                        "-c:a", "copy", "-movflags", "+faststart",
                        os.path.abspath(FINAL)],
                       capture_output=True, cwd=workdir)
    if r.returncode != 0:
        print(r.stderr.decode("utf-8", "replace")[-600:])
        raise SystemExit(1)
    n = probe_frames(FINAL)
    print("成片: %s  %d 帧" % (FINAL, n))
    if n != TOTAL:
        raise SystemExit("成片帧数不符: %d != %d" % (n, TOTAL))

    if os.path.exists(mid):
        os.remove(mid)


def main():
    step = sys.argv[1] if len(sys.argv) > 1 else "all"
    if step in ("silent", "all"):
        build_silent()
    if step in ("mux", "all"):
        mux_and_burn()


if __name__ == "__main__":
    main()

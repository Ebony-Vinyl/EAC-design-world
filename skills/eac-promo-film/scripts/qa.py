# -*- coding: utf-8 -*-
"""成片机器质检：时长、响度、峰值、黑场、冻结、帧数。

用法:
    python qa.py 成片.mp4 [--expect 240.0] [--fps 30]

输出: 终端报告 + qa-report.json
退出码: 0 = 全部通过, 1 = 有问题
"""
import json
import re
import subprocess
import sys

# Windows 控制台默认 GBK，强制 UTF-8 避免符号打印崩溃
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

# 【子进程边界声明】本脚本仅调用 ffmpeg / ffprobe（命令名硬编码于各调用点），
# 一律 subprocess.run(参数数组)，无 shell 开关禁用；视频路径仅作为位置参数传入待检测文件。

# 允许的命令名白名单（防未来改动引入任意命令）
_ALLOWED_CMDS = {"ffmpeg", "ffprobe", "C:/tools/ffmpeg/bin/ffmpeg.exe", "C:/tools/ffmpeg/bin/ffprobe.exe"}


def run(cmd):
    if cmd and cmd[0] not in _ALLOWED_CMDS:
        raise ValueError("不允许的命令: %r" % cmd[0])
    r = subprocess.run(cmd, capture_output=True)
    return r.stdout.decode("utf-8", "replace"), r.stderr.decode("utf-8", "replace")


def probe_duration(path):
    out, _ = run(["ffprobe", "-v", "error", "-show_entries", "format=duration",
                  "-of", "default=nw=1:nk=1", path])
    try:
        return float(out.strip())
    except ValueError:
        return 0.0


def probe_frames(path):
    out, _ = run(["ffprobe", "-v", "error", "-count_frames", "-select_streams", "v",
                  "-show_entries", "stream=nb_read_frames", "-of", "default=nw=1:nk=1", path])
    try:
        return int(out.strip())
    except ValueError:
        return 0


def probe_size(path):
    out, _ = run(["ffprobe", "-v", "error", "-show_entries", "format=size,bit_rate",
                  "-of", "default=nw=1", path])
    info = {}
    for line in out.splitlines():
        if "=" in line:
            k, v = line.split("=", 1)
            info[k] = v
    return info


def measure_loudness(path):
    """EBU R128 集成响度。"""
    _, err = run(["ffmpeg", "-hide_banner", "-i", path,
                  "-af", "ebur128=framelog=quiet", "-f", "null", "-"])
    out = {"I": None, "LRA": None, "TP": None}
    for line in err.splitlines():
        s = line.strip()
        m = re.match(r"^I:\s+(-?[\d.]+)\s+LUFS", s)
        if m:
            out["I"] = float(m.group(1))
        m = re.match(r"^LRA:\s+(-?[\d.]+)\s+LU", s)
        if m:
            out["LRA"] = float(m.group(1))
        m = re.match(r"^Peak:\s+(-?[\d.]+)\s+dBFS", s)
        if m:
            out["TP"] = float(m.group(1))
    return out


def measure_peak(path):
    """采样峰值。"""
    _, err = run(["ffmpeg", "-hide_banner", "-i", path,
                  "-af", "volumedetect", "-f", "null", "-"])
    out = {"max": None, "mean": None}
    for line in err.splitlines():
        if "max_volume:" in line:
            out["max"] = float(line.split("max_volume:")[1].split()[0])
        if "mean_volume:" in line:
            out["mean"] = float(line.split("mean_volume:")[1].split()[0])
    return out


def detect_black(path, dur=0.6, th=0.08):
    _, err = run(["ffmpeg", "-hide_banner", "-i", path,
                  "-vf", "blackdetect=d=%.2f:pix_th=%.2f" % (dur, th),
                  "-an", "-f", "null", "-"])
    hits = []
    for line in err.splitlines():
        m = re.search(r"black_start:([\d.]+)\s+black_end:([\d.]+)", line)
        if m:
            hits.append((float(m.group(1)), float(m.group(2))))
    return hits


def detect_freeze(path, dur=0.5, noise=0.003):
    """检测冻结帧。

    注意：宣传片里的静态图形卡（文字卡、地图卡）本来就有大段静止画面，
    这不算故障。只有"实拍素材被冻结"才是问题。
    因此这里返回所有冻结区间及时长，由调用方按阈值判断。
    """
    _, err = run(["ffmpeg", "-hide_banner", "-i", path,
                  "-vf", "freezedetect=n=%.4f:d=%.2f" % (noise, dur),
                  "-an", "-f", "null", "-"])
    hits = []
    cur_start = None
    for line in err.splitlines():
        m = re.search(r"freeze_start:\s*([\d.]+)", line)
        if m:
            cur_start = float(m.group(1))
        m2 = re.search(r"freeze_end:\s*([\d.]+)", line)
        if m2 and cur_start is not None:
            hits.append((cur_start, float(m2.group(1))))
            cur_start = None
        m3 = re.search(r"freeze_duration:\s*([\d.]+)", line)
        if m3 and cur_start is not None:
            hits.append((cur_start, cur_start + float(m3.group(1))))
            cur_start = None
    return hits


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)

    path = sys.argv[1]
    expect = None
    fps = 30
    strict_freeze = "--strict-freeze" in sys.argv
    for i, a in enumerate(sys.argv):
        if a == "--expect" and i + 1 < len(sys.argv):
            expect = float(sys.argv[i + 1])
        if a == "--fps" and i + 1 < len(sys.argv):
            fps = int(sys.argv[i + 1])

    print("=" * 56)
    print("质检:", path)
    print("=" * 56)

    problems = []
    report = {"file": path}

    # ---- 时长 ----
    dur = probe_duration(path)
    frames = probe_frames(path)
    report["duration"] = dur
    report["frames"] = frames
    report["fps"] = fps

    print("\n[时长]")
    print("  %.3f 秒   %d 帧" % (dur, frames))
    if expect:
        diff = dur - expect
        if abs(diff) > 0.002:
            print("  [X] 与目标 %.3f 秒相差 %+.3f 秒" % (expect, diff))
            problems.append("时长偏差 %.3f 秒" % diff)
        else:
            print("  [OK] 精确匹配目标 %.3f 秒" % expect)

        want_frames = int(round(expect * fps))
        if frames != want_frames:
            print("  [X] 帧数 %d 应为 %d" % (frames, want_frames))
            problems.append("帧数 %d ≠ %d" % (frames, want_frames))
        else:
            print("  [OK] 帧数精确 %d" % frames)

    # ---- 文件信息 ----
    info = probe_size(path)
    if info.get("size"):
        report["size_bytes"] = int(info["size"])
        print("\n[文件]")
        print("  %.1f MB" % (int(info["size"]) / 1024 / 1024))
        if info.get("bit_rate"):
            print("  码率 %.0f kbps" % (int(info["bit_rate"]) / 1000))

    # ---- 响度 ----
    loud = measure_loudness(path)
    report["loudness"] = loud
    print("\n[响度 R128]")
    if loud["I"] is not None:
        print("  集成响度 %.1f LUFS" % loud["I"])
        if not (-17.0 <= loud["I"] <= -15.0):
            print("  [!] 偏离 -16 LUFS 目标")
        else:
            print("  [OK] 符合 -16 LUFS 标准")
    if loud["LRA"] is not None:
        print("  响度范围 %.1f LU" % loud["LRA"])

    # ---- 峰值 ----
    peak = measure_peak(path)
    report["peak"] = peak
    print("\n[峰值]")
    if peak["max"] is not None:
        print("  最大 %.1f dB" % peak["max"])
        if peak["max"] > -0.5:
            print("  [X] 有削波风险（应 ≤ -1.0 dB）")
            problems.append("峰值 %.1f dB 过高" % peak["max"])
        else:
            print("  [OK] 无削波")

    # ---- 黑场 ----
    blacks = detect_black(path)
    report["black_segments"] = blacks
    print("\n[黑场]")
    if not blacks:
        print("  [OK] 无异常黑场")
    else:
        print("  检出 %d 处黑场：" % len(blacks))
        for s, e in blacks:
            print("    %.2f - %.2f 秒 (%.2f 秒)" % (s, e, e - s))
            if e - s > 1.5:
                problems.append("黑场过长 %.2f-%.2f" % (s, e))

    # ---- 冻结 ----
    # 宣传片里的静态图形卡（文字卡、地图卡、示意图）动画结束后本就是静止的，
    # 这不算缺陷。真正要防的是"实拍素材卡帧"。
    # 因此这里只做信息提示，不自动判失败；用 --strict-freeze 可升级为失败。
    frees = detect_freeze(path)
    report["freeze_segments"] = [[round(a, 2), round(b, 2)] for a, b in frees]

    LONG_FREEZE = 3.0
    long_freezes = [(a, b) for a, b in frees if (b - a) >= LONG_FREEZE]

    print()
    print("[静止画面]")
    if not frees:
        print("  [OK] 无静止段")
    else:
        total_static = sum(b - a for a, b in frees)
        print("  共 %d 段静止，累计 %.1f 秒" % (len(frees), total_static))
        if long_freezes:
            print("  其中 %d 段连续静止 >= %.0f 秒：" % (len(long_freezes), LONG_FREEZE))
            for a, b in long_freezes[:10]:
                print("    %.2f - %.2f 秒 (%.2f 秒)" % (a, b, b - a))
            print("  提示：静态图形卡动画结束后保持静止属正常；")
            print("        但若这些段落是实拍素材，则需检查源文件是否卡帧。")
            if strict_freeze:
                problems.append("%d 段超长静止（--strict-freeze 模式下判为失败）"
                                % len(long_freezes))
        else:
            print("  [OK] 无连续静止 >= %.0f 秒的段落" % LONG_FREEZE)

    # ---- 总结 ----
    print("\n" + "=" * 56)
    if problems:
        print("发现 %d 个问题：" % len(problems))
        for p in problems:
            print("  [X] " + p)
        report["problems"] = problems
        rc = 1
    else:
        print("[OK] 全部通过")
        report["problems"] = []
        rc = 0
    print("=" * 56)

    with open("qa-report.json", "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=1)
    print("\n报告已写入 qa-report.json")

    sys.exit(rc)


if __name__ == "__main__":
    main()

# -*- coding: utf-8 -*-
"""分镜表帧量化：把"每镜多少秒"变成"每镜多少帧"，保证总帧数精确。

用法:
    python make_cuts.py specs.json cuts.json

specs.json 格式:
{
  "fps": 30,
  "acts": {"1": 30, "2": 26, "3": 40},          # 每个幕的秒数（可选）
  "shots": [
    {"shot": 1, "act": 1, "seconds": 6.2},
    {"shot": 2, "act": 1, "seconds": 10.07},
    ...
  ],
  "total_seconds": 240.0                         # 可选，用于校验
}

输出 cuts.json:
{"fps": 30, "total_frames": 7200, "shots": [
  {"shot": 1, "act": 1, "start": 0.0, "end": 6.2, "frames": 186},
  ...
]}

关键点:
  - 每镜 frames 是整数，累加后总帧数必然精确
  - 若给了 total_seconds，会自动校验并报告差额
"""
import json
import sys

# Windows 控制台默认 GBK，强制 UTF-8 避免中文打印崩溃
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass



def quantize(specs):
    fps = specs.get("fps", 30)
    shots_in = specs["shots"]

    # 逐镜把秒数换成帧数（四舍五入到最近整数帧）
    rows = []
    for s in shots_in:
        frames = int(round(s["seconds"] * fps))
        rows.append({
            "shot": s["shot"],
            "act": s.get("act", 0),
            "frames": frames,
        })

    # 按顺序累加 start/end
    cur = 0
    for r in rows:
        r["start"] = round(cur / fps, 4)
        cur += r["frames"]
        r["end"] = round(cur / fps, 4)

    total_frames = cur
    total_seconds = total_frames / fps

    # 校验
    warnings = []
    target = specs.get("total_seconds")
    if target:
        want = int(round(target * fps))
        if total_frames != want:
            diff = total_frames - want
            warnings.append(
                "总帧数 %d 与目标 %d 相差 %+d 帧（%.3f 秒）"
                % (total_frames, want, diff, diff / fps)
            )

    # 按幕汇总
    acts = {}
    for r in rows:
        acts.setdefault(r["act"], {"frames": 0, "shots": 0})
        acts[r["act"]]["frames"] += r["frames"]
        acts[r["act"]]["shots"] += 1

    out = {
        "fps": fps,
        "total_frames": total_frames,
        "total_seconds": round(total_seconds, 4),
        "acts": {str(k): {"frames": v["frames"],
                          "seconds": round(v["frames"] / fps, 2),
                          "shots": v["shots"]}
                 for k, v in sorted(acts.items())},
        "shots": [{"shot": r["shot"], "act": r["act"],
                   "start": r["start"], "end": r["end"],
                   "frames": r["frames"],
                   "seconds": round(r["frames"] / fps, 3)} for r in rows],
    }

    return out, warnings


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        sys.exit(1)

    with open(sys.argv[1], encoding="utf-8") as f:
        specs = json.load(f)

    out, warnings = quantize(specs)

    with open(sys.argv[2], "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)

    # 报告
    print("帧率 %d fps" % out["fps"])
    print("总帧数 %d  =  %.3f 秒" % (out["total_frames"], out["total_seconds"]))
    print()
    print("按幕:")
    for k, v in out["acts"].items():
        print("  第 %s 幕: %5.2f 秒  %4d 帧  %2d 镜"
              % (k, v["seconds"], v["frames"], v["shots"]))
    print()
    print("按镜:")
    for r in out["shots"]:
        print("  s%02d  幕%d  %7.3f - %7.3f  %4d 帧"
              % (r["shot"], r["act"], r["start"], r["end"], r["frames"]))

    if warnings:
        print()
        for w in warnings:
            print("[!] " + w)
        sys.exit(2)


if __name__ == "__main__":
    main()

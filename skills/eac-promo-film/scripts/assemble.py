# -*- coding: utf-8 -*-
"""帧级拼装：把各镜素材按 cuts.json 精确切割后拼接。

用法:
    python assemble.py wiring.json

wiring.json 格式:
{
  "fps": 30,
  "cuts": "cuts.json",
  "segments": [
    {"shot": 1,  "src": "卡片/c1-title.mp4",        "graded": false},
    {"shot": 2,  "src": "镜头/s02a.mp4",            "graded": true},
    {"shot": 2,  "src": "镜头/s02b.mp4",            "graded": true},
    ...
  ],
  "split_frames": {"2": [150, 152]},        # 需要拆分的镜头：各段帧数
  "out": "时间线/master-silent.mp4",
  "grade": {                                 # 可选：按幕调色
    "1": "eq=contrast=1.06:saturation=0.94",
    "2": "eq=contrast=1.04:saturation=0.98"
  }
}

核心逻辑:
   1. 每段用 trim=start_frame:N:end_frame:M 精确切帧
   2. 校验实际帧数 >= 需求帧数（不足直接报错，不静默截断）
   3. concat demuxer 拼接
   4. 校验总帧数 == cuts.total_frames

【子进程边界声明】本脚本仅调用 ffmpeg / ffprobe（命令名字面硬编码），一律
subprocess.run(参数数组)：滤镜串由脚本内固定模板拼接帧数/调色参数，
input/output 路径仅作为位置参数传入本地文件。不启用 shell 解释器、无外部输入进入命令名位。
"""
import json
import os
import subprocess
import sys

# Windows 控制台默认 GBK，强制 UTF-8 避免中文打印崩溃
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass



def probe_frames(path):
    """读取视频真实帧数。"""
    r = subprocess.run(
        ["ffprobe", "-v", "error", "-count_frames", "-select_streams", "v",
         "-show_entries", "stream=nb_read_frames", "-of", "default=nw=1:nk=1", path],
        capture_output=True,
    )
    try:
        return int(r.stdout.decode().strip())
    except ValueError:
        return 0


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)

    with open(sys.argv[1], encoding="utf-8") as f:
        cfg = json.load(f)

    fps = cfg.get("fps", 30)
    with open(cfg["cuts"], encoding="utf-8") as f:
        cuts = json.load(f)

    need = {r["shot"]: r["frames"] for r in cuts["shots"]}
    act_of = {r["shot"]: r["act"] for r in cuts["shots"]}
    split = cfg.get("split_frames", {})
    grade = cfg.get("grade", {})

    out_path = cfg["out"]
    os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)
    seg_dir = os.path.join(os.path.dirname(out_path) or ".", "_seg")
    os.makedirs(seg_dir, exist_ok=True)

    # ---- 展开 segment 列表，计算每段要多少帧 ----
    expanded = []
    split_used = {k: 0 for k in split}

    for seg in cfg["segments"]:
        shot = seg["shot"]
        if shot in split:
            idx = split_used[shot]
            want = split[shot][idx]
            split_used[shot] += 1
        else:
            want = need[shot]
        expanded.append({"shot": shot, "src": seg["src"], "want": want,
                         "graded": seg.get("graded", False)})

    # ---- 校验所有源都存在且帧数足够 ----
    problems = []
    for i, e in enumerate(expanded):
        if not os.path.exists(e["src"]):
            problems.append("段 %02d (s%02d) 源不存在: %s" % (i, e["shot"], e["src"]))
            continue
        avail = probe_frames(e["src"])
        e["avail"] = avail
        if avail < e["want"]:
            problems.append(
                "段 %02d (s%02d) 帧数不足: 有 %d 需 %d 差 %d  [%s]"
                % (i, e["shot"], avail, e["want"], e["want"] - avail,
                   os.path.basename(e["src"]))
            )

    if problems:
        print("拼装前校验失败：")
        for p in problems:
            print("  [X] " + p)
        sys.exit(1)

    print("校验通过：%d 段，共需 %d 帧" % (len(expanded), sum(e["want"] for e in expanded)))

    # ---- 逐段切割 ----
    produced = []
    for i, e in enumerate(expanded):
        dst = os.path.join(seg_dir, "seg%03d.mp4" % i)
        vf_parts = ["trim=start_frame=0:end_frame=%d" % e["want"],
                    "setpts=PTS-STARTPTS", "fps=%d" % fps]

        # 调色（按幕）
        act = act_of.get(e["shot"])
        if e["graded"] and act is not None:
            g = grade.get(str(act))
            if g:
                vf_parts.append(g)

        vf = ",".join(vf_parts)

        cmd = ["ffmpeg", "-y", "-v", "error", "-i", e["src"],
               "-vf", vf, "-frames:v", str(e["want"]),
               "-an", "-c:v", "libx264", "-crf", "16",
               "-pix_fmt", "yuv420p", "-r", str(fps), dst]
        r = subprocess.run(cmd, capture_output=True)
        if r.returncode != 0:
            print("段 %02d 切割失败:" % i, r.stderr.decode("utf-8", "replace")[:300])
            sys.exit(1)

        got = probe_frames(dst)
        if got < e["want"]:
            print("段 %02d 输出帧数不足: %d < %d" % (i, got, e["want"]))
            sys.exit(1)

        produced.append(dst)
        if i % 5 == 0:
            print("  段 %02d/%d  s%02d  %d 帧  OK" % (i, len(expanded), e["shot"], got))

    # ---- concat 拼接 ----
    lst = os.path.join(seg_dir, "list.txt")
    with open(lst, "w", encoding="utf-8") as f:
        for p in produced:
            f.write("file '%s'\n" % p.replace("\\", "/").replace("'", "'\\''"))

    r = subprocess.run(
        ["ffmpeg", "-y", "-v", "error", "-f", "concat", "-safe", "0",
         "-i", lst, "-c", "copy", out_path],
        capture_output=True,
    )
    if r.returncode != 0:
        print("拼接失败:", r.stderr.decode("utf-8", "replace")[:400])
        sys.exit(1)

    # ---- 最终校验 ----
    final_frames = probe_frames(out_path)
    target = cuts["total_frames"]
    print()
    print("输出: %s" % out_path)
    print("总帧数: %d  (目标 %d)" % (final_frames, target))

    if final_frames != target:
        diff = final_frames - target
        print("[X] 帧数不符，相差 %+d 帧 (%.3f 秒)" % (diff, diff / fps))
        print("  检查：拆分帧数配置、各段源的实际帧数")
        sys.exit(1)

    print("[OK] 帧数精确匹配 %.3f 秒" % (final_frames / fps))


if __name__ == "__main__":
    main()

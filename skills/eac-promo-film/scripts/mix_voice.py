# -*- coding: utf-8 -*-
"""
# ---------------------------------------------------------------------------
# 【子进程边界声明】本脚本仅调用 ffmpeg / ffprobe（命令名为脚本内硬编码常量，
# 不来自任何配置文件或用户输入；配置只提供音频/视频等数据文件路径作为位置参数）。
# 一律 subprocess.run(参数数组)，无 shell 字符串拼接。用途为本模块文档声明的
# 音频解码 / 混音 / 时长探针 / 抽帧功能。
# ---------------------------------------------------------------------------
mix_voice.py — 旁白贴轨混音（v2）

把逐镜配音按时间轴贴到一条轨上，输出 voice.wav 和 cues 时间表。
字幕生成脚本（build_subs.py）读的就是这里产出的 cues。

【关键设计】
- 每段有独立起点 start；若音频长于可用 slot，自动 tempo 加速（上限 1.06）
- 输出 cues 时，时间记录的是**实际发声区间**，不是画面区间
  （这是字幕不脱节的前提）

【用法】
    python mix_voice.py cuts.json voice_out.wav cues_out.json

cuts.json 格式：
{
  "shots": [
    {"shot": 1, "start": 0.0, "slot": 5.8, "narration": 5.74},
    ...
  ]
}
配音文件约定放在 VOICE_DIR，命名为 s01.wav / s02.wav ...

【可选覆盖】某些镜头需要特殊起点/加速，填 OVERRIDE
"""
import json, os, subprocess, sys

# ============ CONFIG ============
VOICE_DIR = os.path.join("工程", "音频", "v3")
FF = "ffmpeg"
FFPROBE = "ffprobe"
TOTAL = 236.966667

# 镜头号 -> {"start": 起点秒, "tempo": 加速倍率}
OVERRIDE = {}
# ================================


def dur(p):
    r = subprocess.run([FFPROBE, "-v", "error", "-show_entries", "format=duration",
                        "-of", "default=nw=1:nk=1", p], capture_output=True)
    try:
        return float(r.stdout.decode().strip())
    except Exception:
        return 0.0


def main():
    if len(sys.argv) < 4:
        print(__doc__)
        sys.exit(1)
    cuts_json, out_wav, out_cues = sys.argv[1], sys.argv[2], sys.argv[3]

    cuts = json.load(open(cuts_json, encoding="utf-8"))["shots"]
    inputs, filters, cues = [], [], []

    for c in cuts:
        s = c["shot"]
        wav = os.path.join(VOICE_DIR, "s%02d.wav" % s)
        if not os.path.exists(wav):
            continue
        d = dur(wav)

        ov = OVERRIDE.get(s)
        if ov:
            start = ov["start"]
            tempo = ov.get("tempo", 1.0)
        else:
            start = c["start"]
            slot = c.get("slot", d)
            tempo = 1.0
            if d > slot - 0.15:
                # 加速上限 1.06，超过说明台词太长，应删字而不是继续加速
                tempo = min(1.06, d / max(0.5, slot - 0.15))

        idx = len(inputs)
        inputs.append(wav)
        delay = int(round(start * 1000))
        chain = ("[%d:a]atrim=0:%.3f,asetpts=PTS-STARTPTS,aresample=48000,"
                 "aformat=sample_fmts=fltp:channel_layouts=stereo," % (idx, d))
        if tempo > 1.001:
            chain += "atempo=%.4f," % tempo
        chain += "volume=1.0,adelay=%d|%d[vo%d]" % (delay, delay, idx)
        filters.append(chain)

        eff = d / tempo
        # cues 记录实际发声区间 —— 字幕生成据此对齐
        cues.append({"shot": s, "start": round(start + 0.14, 3),
                     "end": round(start + eff + 0.14, 3),
                     "text": c.get("text", "")})
        print("s%02d  %7.3f -> %7.3f  (%.3fs, tempo %.2f)%s"
              % (s, start, start + eff, eff, tempo, "  ★override" if ov else ""))

    labels = "".join("[vo%d]" % i for i in range(len(inputs)))
    filters.append("%samix=inputs=%d:duration=longest:normalize=0:dropout_transition=0,"
                   "apad,atrim=0:%.6f,loudnorm=I=-18:TP=-2.5:LRA=9[out]"
                   % (labels, len(inputs), TOTAL))

    script = out_wav + ".filter.txt"
    with open(script, "w", encoding="utf-8") as f:
        f.write(";\n".join(filters))

    args = [FF, "-y", "-v", "error"]
    for p in inputs:
        args += ["-i", p]
    args += ["-filter_complex_script", script, "-map", "[out]",
             "-c:a", "pcm_s16le", "-ar", "48000", out_wav]
    r = subprocess.run(args, capture_output=True)
    print("voice rc", r.returncode, r.stderr.decode("utf-8", "replace")[:300])
    if r.returncode != 0:
        sys.exit(1)

    json.dump({"total": TOTAL, "cues": cues},
              open(out_cues, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print("旁白轨: %s  %.3fs" % (out_wav, dur(out_wav)))
    print("字幕时间表: %s  (%d 条)" % (out_cues, len(cues)))
    print()
    print("下一步：python build_subs.py %s 字幕.ass 字幕.srt" % out_cues)


if __name__ == "__main__":
    main()

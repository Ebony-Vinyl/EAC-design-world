#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""tts.py —— 旁白文案批量转语音（edge-tts）并实测每条时长

【子进程边界声明】仅调用本机 ffprobe（白名单硬编码命令名，参数全自构造，
无 shell 字符串拼接、无外部输入进入命令行）；用于实测配音时长。

输入 voiceover.json（工程根目录，UTF-8）：
{
  "voice": "zh-CN-YunjianNeural",          # 音色（男激昂/稳重/女声见 SKILL 阶段八）
  "rate": "-5%",                           # 语速（"降 0.9 倍"= -10%）
  "shots": [ {"shot": 1, "text": ""}, {"shot": 2, "text": "十四座乡镇..."} ]
}

输出：
  工程/audio/voNN.mp3              每镜一条，便于单条重录
  工程/voiceover_measured.json     [{shot, dur, file, text}]（时间线的实测依据）

用法（工程根目录下）：
  python scripts/tts.py                    # 默认读 ./voiceover.json
  python scripts/tts.py 工程目录           # 指定工程目录

铁律（阶段一）：旁白总长必须 < 成片时长；顺序固定
  文案 → TTS 合成 → ffprobe 实测 → 排时间线（坑 15：不要先排线再合成）。
"""
import sys, os, json, asyncio, subprocess

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

import edge_tts

FFPROBE = "ffprobe"   # 白名单命令；找不到时给出提示（不搜索配置路径）


def measure(path):
    """ffprobe 实测音频时长（秒）。"""
    r = subprocess.run(
        [FFPROBE, "-v", "error", "-show_entries", "format=duration",
         "-of", "csv=p=0", path],
        capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError("ffprobe 失败: " + r.stderr[-200:])
    return round(float(r.stdout.strip()), 3)


async def synth(text, voice, rate, out):
    c = edge_tts.Communicate(text, voice, rate=rate)
    await c.save(out)


def main():
    root = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else os.getcwd())
    vo_path = os.path.join(root, "voiceover.json")
    if not os.path.exists(vo_path):
        print("找不到", vo_path, "——先按 shots[].text 写旁白文案")
        return 2

    vo = json.load(open(vo_path, encoding="utf-8"))
    voice = vo.get("voice", "zh-CN-YunjianNeural")
    rate = vo.get("rate", "-10%")

    audio_dir = os.path.join(root, "audio")
    os.makedirs(audio_dir, exist_ok=True)

    results = []
    for s in vo.get("shots", []):
        shot = int(s["shot"])
        text = (s.get("text") or "").strip()
        if not text:
            results.append({"shot": shot, "dur": 0.0, "file": None, "text": ""})
            continue
        out = os.path.join(audio_dir, "vo%02d.mp3" % shot)
        asyncio.run(synth(text, voice, rate, out))
        dur = measure(out)
        results.append({"shot": shot, "dur": dur, "file": out, "text": text})
        print("vo%02d  %6.2fs  %3d字  %s" % (shot, dur, len(text), text[:18]))

    total = sum(r["dur"] for r in results)
    out_json = os.path.join(root, "voiceover_measured.json")
    json.dump(results, open(out_json, "w", encoding="utf-8"),
              ensure_ascii=False, indent=1)
    print("旁白合计 %.2fs → %s" % (total, out_json))
    print("（校验：合计时长必须小于成片时长，否则先删字不要加速）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
# -*- coding: utf-8 -*-
"""生成 ASS + SRT 字幕文件，支持单行、自适应字号、无底框。

用法:
    python build_subs.py subs.json [out.ass] [out.srt]

subs.json 格式:
{
  "style": {
    "font": "KaiTi",
    "size": 48,
    "outline": 3.4,
    "shadow": 2.4,
    "margin_v": 64,
    "margin_lr": 120,
    "spacing": 2.2
  },
  "cues": [
    {"start": 0.14, "end": 4.676, "text": "九洲江畔，十四个乡镇，山水分明。"},
    {"start": 6.34, "end": 15.244, "text": "有人巡河，有人守山。..."}
  ],
  "credits": {
    "start": 233.5,
    "end": 240.0,
    "lines": ["音乐：Kevin MacLeod (incompetech.com)，CC BY 4.0"]
  }
}

关键实现:
  - BorderStyle=1（仅描边，无底框）
  - 不主动折行，超长句用 {\\fsN} 缩字号
  - 转义反斜杠必须用 chr(92)，否则 "\\f" 会被当成换页符
"""
import json
import sys

# Windows 控制台默认 GBK，强制 UTF-8 避免中文打印崩溃
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass


# 单行可容纳的最大字数（44px / 1920宽 / 左右各120边距）
MAX_CHARS = 38
MIN_SIZE = 30


def ass_time(sec):
    """秒 → ASS 时间码 H:MM:SS.cc"""
    h = int(sec // 3600)
    m = int((sec % 3600) // 60)
    s = sec % 60
    return "%d:%02d:%05.2f" % (h, m, s)


def srt_time(sec):
    """秒 → SRT 时间码 HH:MM:SS,mmm"""
    h = int(sec // 3600)
    m = int((sec % 3600) // 60)
    s = int(sec % 60)
    ms = int(round((sec % 1) * 1000))
    if ms >= 1000:
        ms = 999
    return "%02d:%02d:%02d,%03d" % (h, m, s, ms)


def build_style(st):
    """构造 ASS 样式行。"""
    font = st.get("font", "KaiTi")
    size = st.get("size", 48)
    outline = st.get("outline", 3.4)
    shadow = st.get("shadow", 2.4)
    mv = st.get("margin_v", 64)
    lr = st.get("margin_lr", 120)
    sp = st.get("spacing", 2.2)

    # BorderStyle=1 → 仅描边，无底框（客户要"不要底色"时必须是这个）
    return (
        "Style: Nar,%s,%d,&H00FFFFFF,&H00FFFFFF,&H00000000,&H5A000000,"
        "0,0,0,0,100,100,%.1f,0,1,%.1f,%.1f,2,%d,%d,%d,1"
        % (font, size, sp, outline, shadow, lr, lr, mv)
    )


def fit_single_line(text, base_size):
    """把文本压成单行；超长时返回带 \\fsN 覆盖的文本。"""
    text = text.replace("\r", " ").replace("\n", " ").strip()
    # 连续空格合并
    while "  " in text:
        text = text.replace("  ", " ")

    n = len(text)
    if n <= MAX_CHARS:
        return text, base_size

    fs = max(MIN_SIZE, int(base_size * MAX_CHARS / n))
    # 关键：反斜杠用 chr(92)，避免 "\f" 被解释成换页符
    return "{" + chr(92) + "fs%d}%s" % (fs, text), fs


def build(subs):
    st = subs.get("style", {})
    base_size = st.get("size", 48)
    cues = subs.get("cues", [])
    credits = subs.get("credits")

    header = (
        "[Script Info]\n"
        "ScriptType: v4.00+\n"
        "PlayResX: 1920\n"
        "PlayResY: 1080\n"
        "WrapStyle: 2\n"
        "ScaledBorderAndShadow: yes\n"
        "\n"
        "[V4+ Styles]\n"
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, "
        "OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, "
        "ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, "
        "Alignment, MarginL, MarginR, MarginV, Encoding\n"
        + build_style(st) + "\n"
        "Style: Credit,Microsoft YaHei,16,&H00A8B6C8,&H00A8B6C8,"
        "&H00000000,&H00000000,0,0,0,0,100,100,0.6,0,1,1.4,0.5,1,64,64,26,1\n"
        "\n"
        "[Events]\n"
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, "
        "MarginV, Effect, Text\n"
    )

    events = []
    scaled = []

    for c in cues:
        text, used = fit_single_line(c["text"], base_size)
        if used < base_size:
            scaled.append((c["text"][:24], used))
        events.append(
            "Dialogue: 0,%s,%s,Nar,,0,0,0,,%s"
            % (ass_time(c["start"]), ass_time(c["end"]), text)
        )

    if credits:
        body = ("\\N").join(credits.get("lines", []))
        events.append(
            "Dialogue: 1,%s,%s,Credit,,0,0,0,,%s"
            % (ass_time(credits["start"]), ass_time(credits["end"]), body)
        )

    ass = header + "\n".join(events) + "\n"

    # ---- SRT（给客户改文字用）----
    srt_parts = []
    for i, c in enumerate(cues, 1):
        srt_parts.append(
            "%d\n%s --> %s\n%s\n"
            % (i, srt_time(c["start"]), srt_time(c["end"]), c["text"].strip())
        )
    srt = "\n".join(srt_parts)

    return ass, srt, scaled


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)

    with open(sys.argv[1], encoding="utf-8") as f:
        subs = json.load(f)

    out_ass = sys.argv[2] if len(sys.argv) > 2 else "字幕.ass"
    out_srt = sys.argv[3] if len(sys.argv) > 3 else "字幕.srt"

    ass, srt, scaled = build(subs)

    with open(out_ass, "w", encoding="utf-8") as f:
        f.write(ass)
    with open(out_srt, "w", encoding="utf-8") as f:
        f.write(srt)

    print("ASS: %s  (%d 条)" % (out_ass, len(subs.get("cues", []))))
    print("SRT: %s" % out_srt)
    if scaled:
        print()
        print("以下条目超出单行宽度，已自适应缩小字号：")
        for txt, fs in scaled:
            print("  %dpx  %s..." % (fs, txt))
        print()
        print("提示：如需保持统一字号，考虑精简这些句子的字数。")


if __name__ == "__main__":
    main()

# -*- coding: utf-8 -*-
"""
build_subs.py — 从旁白时间表自动生成 ASS/SRT 字幕（v2）

核心原则：**字幕时间必须从配音时间推导，绝不手工维护。**
手工维护会在旁白改动后产生累积漂移（实测漂移达 3 秒）。

用法：
    python build_subs.py voice.json 字幕.ass 字幕.srt [--fs 48] [--maxw 1660]

voice.json 格式：
{
  "cues": [
    {"shot": 1, "start": 0.14, "end": 5.88, "text": "九洲江畔，十四个乡镇，山水分明。"},
    ...
  ]
}

规则：
- 一条旁白若能单行放下（宽度 <= maxw @fs），就一条字幕，时间 = 旁白时间
- 放不下则按标点拆成多条，时间按字数比例分配（每条都落在旁白区间内）
- 固定字号，不按字数缩放（否则全片字号不统一，客户一眼看出）
"""
import json, io, sys, os

# 中文全角按 1 个字宽，ASCII 按 0.55
FS = 48
MAXW = 1660
MARKS = "，。；：—、）"


def text_width(t, fs=FS):
    return sum(fs * (0.55 if ord(c) < 128 else 1.0) for c in t)


def split_text(t, fs=FS, maxw=MAXW):
    """把超宽文本按标点拆成尽可能均衡的若干段，每段都 <= maxw。"""
    if text_width(t, fs) <= maxw:
        return [t]
    for _ in range(3):
        if text_width(t, fs) <= maxw:
            return [t]
        half = len(t) / 2
        best = None
        for i, ch in enumerate(t):
            if ch in MARKS and 0 < i < len(t) - 1:
                d = abs(i + 1 - half)
                if best is None or d < best[0]:
                    best = (d, i + 1)
        if not best:
            break
        cut = best[1]
        return split_text(t[:cut], fs, maxw) + split_text(t[cut:], fs, maxw)
    # 兜底：等分
    n = max(2, int(len(t) / 30) + 1)
    step = max(1, len(t) // n)
    return [t[i:i + step] for i in range(0, len(t), step)]


def ass_t(x):
    h = int(x // 3600)
    m = int(x % 3600 // 60)
    s = x % 60
    return "%d:%02d:%05.2f" % (h, m, s)


def srt_t(x):
    h = int(x // 3600)
    m = int(x % 3600 // 60)
    s = int(x % 60)
    ms = int(round((x - int(x)) * 1000))
    if ms == 1000:
        ms = 0
        s += 1
    return "%02d:%02d:%02d,%03d" % (h, m, s, ms)


def build(cues, fs=FS, maxw=MAXW):
    """把旁白 cues 展开成字幕 events（含拆条）。"""
    events = []
    for c in cues:
        t0, t1 = c["start"], c["end"]
        text = c["text"].replace("\n", "").strip()
        parts = split_text(text, fs, maxw)
        if len(parts) == 1:
            events.append((t0, t1, text))
        else:
            total = sum(len(p) for p in parts)
            cur = t0
            for k, p in enumerate(parts):
                seg = (t1 - t0) * len(p) / total
                end = t1 if k == len(parts) - 1 else round(cur + seg, 3)
                events.append((round(cur, 3), end, p))
                cur = end
    return events


def write_ass(events, path, fs=FS):
    header = """[Script Info]
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Nar,KaiTi,%d,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,2.2,0,1,3.4,2.4,2,120,120,64,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
""" % fs
    lines = [header.rstrip()]
    for a, b, t in events:
        lines.append("Dialogue: 0,%s,%s,Nar,,0,0,0,,%s" % (ass_t(a), ass_t(b), t))
    io.open(path, "w", encoding="utf-8-sig").write("\n".join(lines) + "\n")


def write_srt(events, path):
    out = ["%d\n%s --> %s\n%s" % (i, srt_t(a), srt_t(b), t)
           for i, (a, b, t) in enumerate(events, 1)]
    io.open(path, "w", encoding="utf-8", newline="\r\n").write("\n\n".join(out) + "\n")


def verify(events, cues, tol=0.03):
    """校验：每条字幕必须落在某条旁白区间内。"""
    bad = 0
    for a, b, t in events:
        if not any(a >= c["start"] - tol and b <= c["end"] + tol for c in cues):
            bad += 1
            print("  越界: %.2f-%.2f  %s" % (a, b, t[:24]))
    print("字幕 %d 条 / 旁白 %d 条 / 越界 %d 条" % (len(events), len(cues), bad))
    return bad


def main():
    if len(sys.argv) < 4:
        print(__doc__)
        sys.exit(1)
    voice_json, ass_path, srt_path = sys.argv[1], sys.argv[2], sys.argv[3]
    fs = MAXW = None
    for i, a in enumerate(sys.argv):
        if a == "--fs":
            fs = int(sys.argv[i + 1])
        if a == "--maxw":
            MAXW = int(sys.argv[i + 1])
    fs = fs or FS
    maxw = MAXW or 1660

    data = json.load(open(voice_json, encoding="utf-8"))
    cues = data["cues"]
    events = build(cues, fs, maxw)
    write_ass(events, ass_path, fs)
    write_srt(events, srt_path)
    print("已生成 ASS: %s" % ass_path)
    print("已生成 SRT: %s" % srt_path)
    bad = verify(events, cues)
    over = [t for a, b, t in events if text_width(t, fs) > maxw]
    print("超宽条数: %d" % len(over))
    if bad:
        sys.exit(2)


if __name__ == "__main__":
    main()

#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""make_docs.py —— 自动生成分镜脚本 / 对话表 / 交付说明骨架

读取工程内三份既有事实源（只读，不猜）：
  voiceover_measured.json   每镜旁白与实测时长（scripts/tts.py 产出）
  audio/subs.json           字幕条目 [{start,end,text}]
  plan.json 或 wiring.json  分镜时间线 [{shot,start,dur,...}]（make_cuts.py / assemble.py 产出）

输出（写入 <工程>/交付/，目录自建）：
  分镜脚本.md   逐镜时码/帧数/段落/画面序列
  对话表.md     旁白台词 + 逐条字幕时码（客户核对"这句读得对不对"的唯一依据）
  交付说明.md   骨架：清单/质检表/遗留限制（实测数据留空由当轮填写）

用法：
  python scripts/make_docs.py                # 默认 ./工程
  python scripts/make_docs.py 工程目录        # 指定工程目录

口径：对话表是"有台词片子"的核心产物（阶段十）；无旁白片子也出，
     改为"逐镜屏上文字稿"口径。本脚本只汇总事实，不虚构画面描述。
"""
import sys, os, json

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass


def load(path, default):
    try:
        return json.load(open(path, encoding="utf-8"))
    except Exception:
        return default


def fmt(x):
    return "%6.2f" % float(x) if x is not None else "  —  "


def main():
    root = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else os.getcwd())
    vo = load(os.path.join(root, "voiceover_measured.json"), [])
    vo_by = {int(r["shot"]): r for r in vo} if vo else {}
    subs = load(os.path.join(root, "audio", "subs.json"), [])
    plan = load(os.path.join(root, "plan.json"),
                load(os.path.join(root, "wiring.json"), []))
    if not plan and vo:
        # 没有时间线时退化为按镜头号列表
        plan = [{"shot": k, "start": None, "dur": r.get("dur", 0)}
                for k, r in sorted(vo_by.items())]
    if not plan:
        print("既无 plan.json/wiring.json 也无 voiceover_measured.json，无可生成")
        return 2

    out_dir = os.path.join(root, "交付")
    os.makedirs(out_dir, exist_ok=True)

    # ---------- 分镜脚本 ----------
    rows = ["# 分镜脚本", "",
            "| 镜 | 起 | 止 | 帧数 | 旁白时长 |", "|---|---|---|---|---|"]
    for i, p in enumerate(plan, 1):
        shot = int(p.get("shot", i))
        st, dur = p.get("start"), p.get("dur")
        end = (st + dur) if (st is not None and dur is not None) else None
        frames = int(round((dur or 0) * 30))
        r = vo_by.get(shot, {})
        rows.append("| %02d | %s | %s | %d | %.2fs |" % (
            i, fmt(st), fmt(end), frames, r.get("dur", 0) or 0))
    open(os.path.join(out_dir, "分镜脚本.md"), "w", encoding="utf-8").write("\n".join(rows))

    # ---------- 对话表 ----------
    out = ["# 对话表", "",
           "| 镜 | 时段 | 旁白 | 字幕（分行） |", "|---|---|---|---|"]
    for i, p in enumerate(plan, 1):
        shot = int(p.get("shot", i))
        st, dur = p.get("start"), p.get("dur", 0)
        end = (st + dur) if st is not None else None
        r = vo_by.get(shot, {})
        text = r.get("text") or "（无旁白）"
        cab = [s["text"] for s in subs
               if st is not None and st - 0.01 <= s["start"] < (end or st + dur)]
        out.append("| %02d | %s–%s | %s | %s |" % (
            i, fmt(st), fmt(end), text,
            "<br>".join(cab) if cab else "—"))
    out += ["", "## 字幕时码", "", "| # | 起 | 止 | 文本 |", "|---|---|---|---|"]
    for i, s in enumerate(subs, 1):
        out.append("| %02d | %.2f | %.2f | %s |" % (i, s["start"], s["end"], s["text"]))
    open(os.path.join(out_dir, "对话表.md"), "w", encoding="utf-8").write("\n".join(out))

    # ---------- 交付说明骨架 ----------
    doc = ["# 交付说明", "",
           "## 一、交付清单", "",
           "- 成片 mp4（____ s / ____ 帧 / 分辨率 / 帧率）",
           "- 字幕 srt", "- 分镜脚本 / 对话表", "",
           "## 二、质检实测（当轮填写）", "",
           "| 项 | 实测 | 判定 |", "|---|---|---|",
           "| 总帧数 |  |  |", "| 时长 |  |  |",
           "| 黑场/冻结 |  |  |", "| 响度/真峰值 |  |  |",
           "| 字幕带 |  |  |", "| 文字重叠(geom_audit 四时刻) |  |  |", "",
           "## 三、遗留与限制（不掩盖）", "",
           "- （如实列出：示意素材、授权缺口、分辨率限制等）", "",
           "## 四、素材与授权登记", "",
           "- （每条素材来源与 license，manifest 佐证）"]
    open(os.path.join(out_dir, "交付说明.md"), "w", encoding="utf-8").write("\n".join(doc))

    print("已生成：分镜脚本.md / 对话表.md / 交付说明.md →", out_dir)
    return 0


if __name__ == "__main__":
    sys.exit(main())
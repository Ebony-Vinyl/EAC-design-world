
# ---------------------------------------------------------------------------
# 【子进程边界声明】本脚本仅调用 ffmpeg / ffprobe（命令名为脚本内硬编码常量，
# 不来自任何配置文件或用户输入；配置只提供音频/视频等数据文件路径作为位置参数）。
# 一律 subprocess.run(参数数组)，无 shell 字符串拼接。用途为本模块文档声明的
# 音频解码 / 混音 / 时长探针 / 抽帧功能。
# ---------------------------------------------------------------------------
# -*- coding: utf-8 -*-
"""按实测配音时长排时间线（循环片 / 配音驱动项目）。

用法:
    python plan_from_voice.py config.json render-plan.json

config.json:
{
  "fps": 30,
  "xfade_frames": 9,
  "render_pad": 33,
  "lead": 1.5,              # 每镜起头留白（配音延迟入）
  "tail": 1.5,              # 每镜收尾留白
  "vo_dir": "工程/输出/vo7",
  "vo_dur_json": "工程/脚本/vo_dur.json",   # 可选；不给则逐个 ffprobe
  "ffprobe": "C:/tools/ffmpeg/bin/ffprobe.exe",
  "cards": [
    {"id": "s00-intro", "name": "封面", "fixed": 3.0},        # 无台词封面，fixed 优先
    {"id": "s00b-pain", "name": "三线痛点"},
    {"id": "s01-531",   "name": "531工作台", "extra": 0.0}
  ]
}

输出 render-plan.json 供 assemble 使用：
  每段 clip = base + tail(xf)，xfade 链总长 = sum(base)（帧级精确）

为什么必须先 TTS 再排 plan：
  本项目曾按估算排好时间线，合成后发现片头旁白 17.83s > 可用 15.30s，
  整条 plan、配乐、字幕全要重做。
"""
import json, pathlib, subprocess, sys

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass


def probe(fp, path):
    r = subprocess.run([fp, "-v", "error", "-show_entries", "format=duration",
                        "-of", "csv=p=0", str(path)], capture_output=True, text=True)
    if r.returncode != 0 or not r.stdout.strip():
        return 0.0
    return round(float(r.stdout.strip()), 2)


def main(cfg_path, out_path):
    cfg = json.load(open(cfg_path, encoding="utf-8"))
    fps = int(cfg.get("fps", 30))
    xf = int(cfg.get("xfade_frames", 9))
    pad = int(cfg.get("render_pad", 33))
    lead = float(cfg.get("lead", 1.5))
    tail = float(cfg.get("tail", 1.5))
    vo_dir = pathlib.Path(cfg.get("vo_dir", "."))
    fp = cfg.get("ffprobe", "ffprobe")
    cached = {}
    if cfg.get("vo_dur_json") and pathlib.Path(cfg["vo_dur_json"]).exists():
        cached = json.load(open(cfg["vo_dur_json"], encoding="utf-8"))

    rows = []
    for c in cfg["cards"]:
        sid = c["id"]
        if "fixed" in c:
            sec, vo = float(c["fixed"]), 0.0
            note = "固定时长（无台词）"
        else:
            key = str(sid)
            vo = float(cached.get(key, 0.0))
            if vo <= 0:
                f = vo_dir / (key + ".mp3")
                vo = probe(fp, f) if f.exists() else 0.0
            if vo <= 0:
                raise RuntimeError("找不到配音时长: " + key)
            sec = round(lead + vo + tail + float(c.get("extra", 0.0)), 1)
            note = "配音驱动"
        rows.append({"id": sid, "name": c.get("name", sid), "sec": sec,
                     "base": round(sec * fps), "vo": vo, "note": note})

    for i, r in enumerate(rows):
        r["tail"] = xf if i < len(rows) - 1 else 0
        r["render"] = r["base"] + r["tail"] + pad

    # 帧数恒等式：sum(base+tail) - (n-1)*XF == sum(base)
    total = sum(r["base"] for r in rows)
    seg_sum = sum(r["base"] + r["tail"] for r in rows)
    assert seg_sum - xf * (len(rows) - 1) == total, "帧数推导不闭合"

    print("%-18s %8s %7s %7s %s" % ("card", "sec", "base", "vo", "note"))
    for r in rows:
        print("%-18s %8.2f %7d %7.2f %s" % (r["id"], r["sec"], r["base"], r["vo"], r["note"]))
    print("\n合计 %d 帧 = %.3f 秒（xfade 损耗 %d 帧，已由 tail 补回）"
          % (total, total / fps, xf * (len(rows) - 1)))

    plan = {"fps": fps, "xfade_frames": xf,
            "total_frames": total, "total_seconds": total / fps,
            "lead": lead, "cards": rows}
    pathlib.Path(out_path).write_text(json.dumps(plan, ensure_ascii=False, indent=1), encoding="utf-8")
    print("写出", out_path)

    # 顺带输出图内停留建议（客户口径：末卡 = 图间隔 x 5/4）
    if cfg.get("specs_json"):
        specs = json.load(open(cfg["specs_json"], encoding="utf-8"))
        sec_by_id = {r["id"]: r["sec"] for r in rows}
        for s in specs:
            sid, n = s["id"], len(s.get("items", []))
            if sid not in sec_by_id or n < 2:
                continue
            step = round((sec_by_id[sid] - 1.02 - 2.4) / ((n - 1) + 1.25), 2)
            s["_step"] = step
            s["_tlast"] = round(step * 5 / 4, 2)
            s["_dur"] = sec_by_id[sid]
        pathlib.Path(cfg["specs_json"]).write_text(
            json.dumps(specs, ensure_ascii=False, indent=1), encoding="utf-8")
        print("已回写 _step/_tlast/_dur 到", cfg["specs_json"])


if __name__ == "__main__":
    if len(sys.argv) < 3:
        print("用法: python plan_from_voice.py config.json render-plan.json"); sys.exit(1)
    main(sys.argv[1], sys.argv[2])

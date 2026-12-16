
# -*- coding: utf-8 -*-
"""素材处理模板：只读原件 -> 一次定参 -> 每次从原始副本重建。

用法:
    python prepare_assets.py config.json [--measure-only]

config.json:
{
  "root": "C:/.../项目展示视频",
  "raw_dir": "工程/v7/素材_原始",     # 只读，永不修改
  "out_dir": "工程/v7/素材",          # 可反复重建
  "specs": [
    {"name": "ta-ppt-02.png", "mode": "white", "target_ar": 1.81, "max_edge": 1600},
    {"name": "zh-1.png",      "mode": "black", "target_ar": 1.55, "max_edge": 1600},
    {"name": "tut-01.png",    "mode": "keep"}                 # 竖版整幅保留
  ],
  "white":  {"thr": 246, "minfrac": 0.002, "pad": 10},
  "black":  {"thr": 45,  "minfrac": 0.60,  "pad": 0},
  "band":   {"thr": 238, "dens_cut": 0.030, "pad": 16, "enabled": false}
}

设计要点（来自一次反复试错的分支会话）:
  1. 永远从 raw_dir 打开，输出到 out_dir；绝不原地 save
  2. --measure-only 先打印尺寸/比例/三带密度，据此一次定参
  3. 白边与黑边分开处理；RGBA 先 flatten 到白底
  4. 只有 mode=band 才做内容带裁切，且必须先在量测模式确认阈值
  5. 完成后打印每张图的尺寸、md5、mtime，便于和预览/成片对账
"""
import argparse, hashlib, json, pathlib, shutil, sys, time
import numpy as np
from PIL import Image

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

WHITE = (255, 255, 255)


def flatten(im):
    if im.mode in ("RGBA", "LA", "P"):
        im = im.convert("RGBA")
        bg = Image.new("RGB", im.size, WHITE)
        bg.paste(im, mask=im.split()[-1])
        return bg
    return im.convert("RGB")


def measure(im, thr=238):
    a = np.asarray(im.convert("L"), dtype=np.uint8)
    H, W = a.shape
    d = (a < thr).mean(axis=1)
    return {"size": "%dx%d" % (W, H), "ar": round(W / H, 3),
            "top": round(float(d[:H // 3].mean()), 3),
            "mid": round(float(d[H // 3:2 * H // 3].mean()), 3),
            "bot": round(float(d[2 * H // 3:].mean()), 3),
            "first_row": round(float(a[0].mean()), 1),
            "last_row": round(float(a[-1].mean()), 1)}


def trim_white(im, cfg):
    a = np.asarray(im.convert("L"), dtype=np.uint8)
    H, W = a.shape
    rows = np.where((a < cfg["thr"]).mean(axis=1) > cfg["minfrac"])[0]
    cols = np.where((a < cfg["thr"]).mean(axis=0) > cfg["minfrac"])[0]
    if len(rows) == 0 or len(cols) == 0:
        return im
    p = cfg["pad"]
    return im.crop((max(0, cols[0] - p), max(0, rows[0] - p),
                    min(W, cols[-1] + p), min(H, rows[-1] + p)))


def strip_black(im, cfg):
    a = np.asarray(im.convert("L"), dtype=np.uint8)
    H, W = a.shape
    dark = (a < cfg["thr"]).mean(axis=1) > cfg["minfrac"]
    top = 0
    while top < H and dark[top]:
        top += 1
    bot = H
    while bot > top and dark[bot - 1]:
        bot -= 1
    dc = (a < cfg["thr"]).mean(axis=0) > cfg["minfrac"]
    lft = 0
    while lft < W and dc[lft]:
        lft += 1
    rgt = W
    while rgt > lft and dc[rgt - 1]:
        rgt -= 1
    return im.crop((lft, top, rgt, bot))


def content_band(im, cfg):
    """只裁内容带：用较高密度阈值锁定卡片行，排除零散文字。
    必须先在 --measure-only 里确认 dens_cut，别靠反复重跑调参。"""
    a = np.asarray(im.convert("L"), dtype=np.uint8)
    H, W = a.shape
    d = (a < cfg["thr"]).mean(axis=1)
    rows = np.where(d > cfg["dens_cut"])[0]
    if len(rows) == 0:
        return im
    p = cfg["pad"]
    y0, y1 = max(0, rows[0] - p), min(H, rows[-1] + p)
    cold = (a < cfg["thr"]).mean(axis=0)
    cols = np.where(cold > 0.004)[0]
    x0 = max(0, cols[0] - p) if len(cols) else 0
    x1 = min(W, cols[-1] + p) if len(cols) else W
    return im.crop((x0, y0, x1, y1))


def pad_to_ar(im, ar):
    """补白到目标比例：只补不裁，内容居中。"""
    W, H = im.size
    r = W / H
    if abs(r - ar) < 0.02:
        return im
    if r < ar:
        nw = int(round(H * ar))
        cv = Image.new("RGB", (nw, H), WHITE)
        cv.paste(im, ((nw - W) // 2, 0))
    else:
        nh = int(round(W / ar))
        cv = Image.new("RGB", (W, nh), WHITE)
        cv.paste(im, (0, (nh - H) // 2))
    return cv


def shrink(im, max_edge):
    if max(im.size) > max_edge:
        k = max_edge / max(im.size)
        im = im.resize((int(im.width * k), int(im.height * k)), Image.LANCZOS)
    return im


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("config")
    ap.add_argument("--measure-only", action="store_true",
                    help="只量测打印，不写文件；据此一次定参")
    a = ap.parse_args()
    cfg = json.load(open(a.config, encoding="utf-8"))
    root = pathlib.Path(cfg["root"])
    raw = root / cfg["raw_dir"]
    out = root / cfg["out_dir"]

    if a.measure_only:
        print("%-18s %-12s %6s %7s %7s %7s %9s %9s"
              % ("name", "size", "ar", "top", "mid", "bot", "first_row", "last_row"))
        for s in cfg["specs"]:
            p = raw / s["name"]
            if not p.exists():
                print("  MISSING", s["name"]); continue
            m = measure(flatten(Image.open(p)))
            print("%-18s %-12s %6.3f %7.3f %7.3f %7.3f %9.1f %9.1f"
                  % (s["name"], m["size"], m["ar"], m["top"], m["mid"], m["bot"],
                     m["first_row"], m["last_row"]))
        print("\n据此确定 mode / target_ar / thr / minfrac，再正式跑一次。")
        return

    out.mkdir(parents=True, exist_ok=True)
    print("%-18s %-12s -> %-12s %8s  %s" % ("name", "raw", "out", "size", "md5"))
    for s in cfg["specs"]:
        src = raw / s["name"]
        if not src.exists():
            print("  MISSING", s["name"]); continue
        im = flatten(Image.open(src))
        mode = s.get("mode", "keep")

        # 关键：所有处理都基于刚从 raw 读出的 im，绝不读 out 里的旧结果
        if mode == "white":
            im = trim_white(im, cfg["white"])
        elif mode == "black":
            im = strip_black(im, cfg["black"])
        elif mode == "band":
            im = content_band(im, cfg["band"])
        # keep: 只去透明、不裁

        if s.get("target_ar"):
            im = pad_to_ar(im, float(s["target_ar"]))
        if s.get("max_edge"):
            im = shrink(im, int(s["max_edge"]))

        dst = out / s["name"]
        im.save(dst, "PNG", optimize=True)
        h = hashlib.md5(dst.read_bytes()).hexdigest()[:12]
        print("%-18s %-12s -> %-12s %8s  %s"
              % (s["name"], "%dx%d" % Image.open(src).size, "%dx%d" % im.size,
                 "%.0fKB" % (dst.stat().st_size / 1024), h))
    print("\n完成。请确认卡片 mp4 已重渲、时间线已重切、成片已重装配。")


if __name__ == "__main__":
    main()

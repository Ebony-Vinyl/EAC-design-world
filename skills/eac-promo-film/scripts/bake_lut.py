
# -*- coding: utf-8 -*-
"""把参数化调色烘成 .cube LUT（恒等图法）。

用法:
    python bake_lut.py config.json out.cube

config.json:
{
  "size": 33,
  "title": "Warm Office",
  "eq": {"contrast": 1.06, "saturation": 0.94, "brightness": -0.02},
  "colorbalance": {"rs": -0.02, "gs": 0.0, "bs": 0.05},
  "gamma": 1.0
}

原理：生成 size^3 的恒等 3D LUT，对每个格点施加与 ffmpeg 滤镜链等价的
逐像素运算，写出 .cube。注意：vignette / 蒙版 / 局部窗口等空间类效果
无法烘进单张全局 LUT，必须在交付说明里单独列出，让 NLE 按清单重建。

对齐关系：ffmpeg 侧用同一套参数
  eq=contrast=X:saturation=Y:brightness=Z,colorbalance=rs=..:bs=..
"""
import json, pathlib, sys

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass


def clamp(v):
    return max(0.0, min(1.0, v))


def apply_pixel(r, g, b, eq, cb, gamma):
    # brightness
    r, g, b = r + eq.get("brightness", 0), g + eq.get("brightness", 0), b + eq.get("brightness", 0)
    # contrast（绕 0.5 中灰）
    c = eq.get("contrast", 1.0)
    r = (r - 0.5) * c + 0.5
    g = (g - 0.5) * c + 0.5
    b = (b - 0.5) * c + 0.5
    # saturation（用 Rec.709 亮度）
    s = eq.get("saturation", 1.0)
    l = 0.2126 * r + 0.7152 * g + 0.0722 * b
    r, g, b = l + (r - l) * s, l + (g - l) * s, l + (b - l) * s
    # colorbalance（简化：按通道偏移）
    r += cb.get("rs", 0); g += cb.get("gs", 0); b += cb.get("bs", 0)
    # gamma
    if gamma != 1.0:
        r, g, b = r ** (1 / gamma), g ** (1 / gamma), b ** (1 / gamma)
    return clamp(r), clamp(g), clamp(b)


def main(cfg_path, out_path):
    cfg = json.load(open(cfg_path, encoding="utf-8"))
    n = int(cfg.get("size", 33))
    eq = cfg.get("eq", {}); cb = cfg.get("colorbalance", {})
    gamma = float(cfg.get("gamma", 1.0))
    title = cfg.get("title", "baked")
    lines = ["TITLE \"%s\"" % title, "LUT_3D_SIZE %d" % n,
             "DOMAIN_MIN 0.0 0.0 0.0", "DOMAIN_MAX 1.0 1.0 1.0", ""]
    # .cube 要求 r 变化最快、b 最慢
    for k in range(n):
        b = k / (n - 1)
        for j in range(n):
            g = j / (n - 1)
            for i in range(n):
                r = i / (n - 1)
                R, G, B = apply_pixel(r, g, b, eq, cb, gamma)
                lines.append("%.6f %.6f %.6f" % (R, G, B))
    pathlib.Path(out_path).write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("写出 %s  LUT_3D_SIZE=%d  %d 行" % (out_path, n, len(lines)))
    print("注意：vignette / 蒙版 / 局部窗口不能烘进全局 LUT，需在 NLE 中重建。")


if __name__ == "__main__":
    if len(sys.argv) < 3:
        print("用法: python bake_lut.py config.json out.cube"); sys.exit(1)
    main(sys.argv[1], sys.argv[2])

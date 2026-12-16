#!/usr/bin/env python3
"""Sample the closing fill colour from each scene image.

`timeline.json` specifies the closing fill as "mean RGB of source image top 24 rows".
The renderer cannot read pixels from an <img> synchronously, so the build step
computes the colour once per scene and inlines it. This keeps the value derived
from the real image instead of hand-picked.

Usage (from the template directory):

    python scripts/sample_fill.py            # demo frames -> assets/demo/fill.json
    python scripts/sample_fill.py --mode project
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
TOP_ROWS = 24


def main() -> int:
    mode = "demo"
    if "--mode" in sys.argv:
        mode = sys.argv[sys.argv.index("--mode") + 1]
    if mode not in ("demo", "project"):
        print(f"unknown mode: {mode}", file=sys.stderr)
        return 1

    timeline = json.loads((ROOT / "assets" / "timeline.json").read_text(encoding="utf-8"))
    scene_ids = []
    for shot in timeline["shots"]:
        if shot["scene_id"] not in scene_ids:
            scene_ids.append(shot["scene_id"])

    if mode == "demo":
        image_dir = ROOT / "assets" / "demo"
        suffix = ".jpg"
        out = ROOT / "assets" / "demo" / "fill.json"
    else:
        image_dir = ROOT / "images"
        suffix = ".png"
        out = ROOT / "assets" / "fill.json"

    fills: dict[str, list[int]] = {}
    missing = []
    for scene_id in scene_ids:
        candidate = image_dir / f"{scene_id}{suffix}"
        if not candidate.is_file():
            alt = next((p for p in (image_dir / f"{scene_id}.png", image_dir / f"{scene_id}.jpg", image_dir / f"{scene_id}.jpeg") if p.is_file()), None)
            if alt is None:
                missing.append(scene_id)
                continue
            candidate = alt
        with Image.open(candidate) as image:
            rgb = image.convert("RGB")
            width, height = rgb.size
            rows = min(TOP_ROWS, height)
            crop = rgb.crop((0, 0, width, rows))
            pixels = list(crop.getdata())
            count = len(pixels)
            mean = [round(sum(channel) / count) for channel in zip(*pixels)]
        fills[scene_id] = mean

    if missing:
        print(f"missing images for {len(missing)} scene(s): {missing}", file=sys.stderr)
        return 1

    out.write_text(json.dumps(fills, ensure_ascii=False, indent=2), encoding="utf-8")
    sample = next(iter(fills.items()))
    print(f"wrote {out} ({len(fills)} scenes, top {TOP_ROWS} rows)")
    print(f"  e.g. {sample[0]} -> rgb{tuple(sample[1])}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""Extract one representative frame per scene from the bundled reference preview.

The bundled `approved-film-preview.mp4` is the approved 20.08s film. Each of the
37 unique scenes is represented by the middle frame of its shot. Shots 1-14 carry
no typography in the approved edit; shots 15-37 have the title burned into the
picture. The template records which demo frames already contain baked-in type so
it can skip the transparent title overlay for those and avoid double lettering.

Run from the template directory:

    python scripts/extract_demo_frames.py

Output: assets/demo/sceneNN.jpg (37 files) + assets/demo/manifest.json
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TIMELINE = ROOT / "assets" / "timeline.json"
PREVIEW = ROOT / "assets" / "reference" / "approved-film-preview.mp4"
OUT = ROOT / "assets" / "demo"


def main() -> int:
    if not TIMELINE.is_file():
        print(f"missing timeline: {TIMELINE}", file=sys.stderr)
        return 1
    if not PREVIEW.is_file():
        print(f"missing reference preview: {PREVIEW}", file=sys.stderr)
        return 1

    timeline = json.loads(TIMELINE.read_text(encoding="utf-8"))
    fps = timeline["fps"]
    shots = timeline["shots"]

    # One representative frame per unique scene: the middle frame of its first
    # appearance. Shot 38 reuses scene01 and is therefore skipped here.
    picks: dict[str, dict] = {}
    for shot in shots:
        if shot.get("closing"):
            continue
        scene_id = shot["scene_id"]
        if scene_id in picks:
            continue
        picks[scene_id] = {
            "scene_id": scene_id,
            "shot": shot["shot"],
            "frame": (shot["start_frame"] + shot["end_frame"]) // 2,
            "has_baked_typography": shot.get("title_index") is not None,
        }

    ordered = sorted(picks.values(), key=lambda row: row["shot"])
    select = "+".join(f"eq(n\\,{row['frame']})" for row in ordered)

    OUT.mkdir(parents=True, exist_ok=True)
    for stale in OUT.glob("scene*.jpg"):
        stale.unlink()

    command = [
        "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
        "-i", str(PREVIEW),
        "-vf", f"select='{select}'",
        "-vsync", "0", "-q:v", "3",
        str(OUT / "raw-%03d.jpg"),
    ]
    print("extracting 37 frames ...")
    result = subprocess.run(command, capture_output=True, text=True)
    if result.returncode != 0:
        print(result.stderr.strip() or "ffmpeg failed", file=sys.stderr)
        return result.returncode

    produced = sorted(OUT.glob("raw-*.jpg"))
    if len(produced) != len(ordered):
        print(f"expected {len(ordered)} frames, got {len(produced)}", file=sys.stderr)
        return 1

    for raw, row in zip(produced, ordered):
        target = OUT / f"{row['scene_id']}.jpg"
        raw.rename(target)

    manifest = {
        "source": "assets/reference/approved-film-preview.mp4",
        "note": (
            "Demo frames taken from the approved reference film. Frames for shots 15-37 "
            "already contain the approved typography, so the renderer skips the transparent "
            "title overlay for these to avoid double lettering. Replace images/sceneNN.png "
            "with clean generated stills to use the real title overlays."
        ),
        "fps": fps,
        "scenes": ordered,
    }
    (OUT / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(f"wrote {len(ordered)} demo frames to {OUT}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

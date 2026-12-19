#!/usr/bin/env python3
"""Generate Android launcher density assets from the canonical Private Chat SVG icon."""
from pathlib import Path
import cairosvg

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "assets" / "private-chat-icon.svg"
ANDROID_RES = ROOT / "android" / "app" / "src" / "main" / "res"
if not SOURCE.is_file():
    raise SystemExit(f"Launcher icon source not found: {SOURCE}")
if not ANDROID_RES.is_dir():
    raise SystemExit(f"Android resources not found: {ANDROID_RES}")

# Standard Android launcher bitmap dimensions for legacy and modern launchers.
DENSITIES = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}
for density, size in DENSITIES.items():
    folder = ANDROID_RES / f"mipmap-{density}"
    folder.mkdir(parents=True, exist_ok=True)
    png = cairosvg.svg2png(url=str(SOURCE), output_width=size, output_height=size)
    for filename in ("ic_launcher.png", "ic_launcher_round.png"):
        (folder / filename).write_bytes(png)

print("Generated Private Chat launcher icons for all Android densities.")

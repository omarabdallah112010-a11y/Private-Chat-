#!/usr/bin/env python3
"""Generate legacy and adaptive Android launcher assets from the canonical Private Chat SVG icon."""
from pathlib import Path
import cairosvg

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "assets" / "private-chat-icon.svg"
ANDROID_RES = ROOT / "android" / "app" / "src" / "main" / "res"
if not SOURCE.is_file():
    raise SystemExit(f"Launcher icon source not found: {SOURCE}")
if not ANDROID_RES.is_dir():
    raise SystemExit(f"Android resources not found: {ANDROID_RES}")

# Legacy bitmap launcher assets for all Android density buckets.
DENSITIES = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}
for density, size in DENSITIES.items():
    folder = ANDROID_RES / f"mipmap-{density}"
    folder.mkdir(parents=True, exist_ok=True)
    png = cairosvg.svg2png(url=str(SOURCE), output_width=size, output_height=size)
    for filename in ("ic_launcher.png", "ic_launcher_round.png"):
        (folder / filename).write_bytes(png)

# Android 8+ prefers adaptive icons in mipmap-anydpi-v26 over the density PNGs.
# Generate a fresh foreground image and point BOTH launcher variants at it.
foreground_dir = ANDROID_RES / "drawable-nodpi"
foreground_dir.mkdir(parents=True, exist_ok=True)
foreground = cairosvg.svg2png(url=str(SOURCE), output_width=432, output_height=432)
(foreground_dir / "private_chat_launcher_foreground.png").write_bytes(foreground)

adaptive_dir = ANDROID_RES / "mipmap-anydpi-v26"
adaptive_dir.mkdir(parents=True, exist_ok=True)
adaptive_xml = '''<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@android:color/black" />
    <foreground android:drawable="@drawable/private_chat_launcher_foreground" />
</adaptive-icon>
'''
for filename in ("ic_launcher.xml", "ic_launcher_round.xml"):
    (adaptive_dir / filename).write_text(adaptive_xml, encoding="utf-8")

print("Generated legacy and Android adaptive Private Chat launcher icons.")

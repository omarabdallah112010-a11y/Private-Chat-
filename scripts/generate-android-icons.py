#!/usr/bin/env python3
"""Generate legacy and safe-zone-aware adaptive Android launcher assets."""
from pathlib import Path
import cairosvg
import io
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "assets" / "private-chat-icon.svg"
ANDROID_RES = ROOT / "android" / "app" / "src" / "main" / "res"
if not SOURCE.is_file():
    raise SystemExit(f"Launcher icon source not found: {SOURCE}")
if not ANDROID_RES.is_dir():
    raise SystemExit(f"Android resources not found: {ANDROID_RES}")

# Legacy launchers use the complete artwork at each density.
DENSITIES = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}
for density, size in DENSITIES.items():
    folder = ANDROID_RES / f"mipmap-{density}"
    folder.mkdir(parents=True, exist_ok=True)
    png = cairosvg.svg2png(url=str(SOURCE), output_width=size, output_height=size)
    for filename in ("ic_launcher.png", "ic_launcher_round.png"):
        (folder / filename).write_bytes(png)

# Adaptive icons are masked by Android launchers. Keep the complete rounded
# square artwork inside the central safe area so the P, chat bubble and lock
# are not clipped by circular/squircle masks on device launchers.
canvas_size = 432
art_size = 260  # ~60% of canvas, inside Android's 66% adaptive safe zone.
art = Image.open(io.BytesIO(cairosvg.svg2png(
    url=str(SOURCE), output_width=art_size, output_height=art_size
))).convert("RGBA")
canvas = Image.new("RGBA", (canvas_size, canvas_size), (8, 120, 238, 255))
canvas.alpha_composite(art, ((canvas_size-art_size)//2, (canvas_size-art_size)//2))
foreground_dir = ANDROID_RES / "drawable-nodpi"
foreground_dir.mkdir(parents=True, exist_ok=True)
canvas.save(foreground_dir / "private_chat_launcher_foreground.png")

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

print("Generated full legacy icons and safe-zone-aware adaptive Private Chat icons.")

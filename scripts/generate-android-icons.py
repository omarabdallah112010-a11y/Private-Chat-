#!/usr/bin/env python3
"""Generate every Android launcher asset from the approved source artwork.

Source of truth: design/icon-original.png (the artwork the user chose).
Everything the launcher shows is produced here, so no icon file is ever edited
by hand:

  * legacy square icons, one per density (mdpi .. xxxhdpi)
  * legacy round icons, the same artwork masked to a circle
  * adaptive foregrounds, the artwork at 85% of the 108dp canvas so nothing is
    clipped by a circular or squircle mask, on the #06202A background
  * the adaptive XML that ties them together

Run it after `npx cap add android`; PC_ANDROID_RES can point at another
resource directory for a dry run.
"""
import os
import re
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "design" / "icon-original.png"
ANDROID_RES = Path(os.environ.get("PC_ANDROID_RES") or (ROOT / "android" / "app" / "src" / "main" / "res"))

BACKGROUND = (6, 32, 42, 255)  # #06202A
FOREGROUND_RATIO = 0.66        # artwork as a share of the 108dp adaptive canvas (Android safe zone)
ADAPTIVE_DP = 108              # Android's adaptive icon canvas
DENSITIES = {"mdpi": 1.0, "hdpi": 1.5, "xhdpi": 2.0, "xxhdpi": 3.0, "xxxhdpi": 4.0}
LEGACY_DP = 48
SUPERSAMPLE = 4                # mask edges are drawn big and scaled down

if not SOURCE.is_file():
    raise SystemExit(f"Launcher icon source not found: {SOURCE}")
if not os.environ.get("PC_ANDROID_RES") and not (ROOT / "android").is_dir():
    raise SystemExit(
        "Android project not found. Run `npx cap add android` first, "
        "or set PC_ANDROID_RES to a folder for a dry run."
    )
ANDROID_RES.mkdir(parents=True, exist_ok=True)

art = Image.open(SOURCE).convert("RGBA")
if art.width != art.height:
    raise SystemExit("Launcher icon source must be square")


def scaled(size: int) -> Image.Image:
    return art.resize((size, size), Image.LANCZOS)


def rounded_mask(size: int, radius_ratio: float = 0.5) -> Image.Image:
    """A mask at `size`, drawn at SUPERSAMPLE then shrunk for a clean edge."""
    big = size * SUPERSAMPLE
    mask = Image.new("L", (big, big), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        [0, 0, big - 1, big - 1], radius=int(big * radius_ratio), fill=255
    )
    return mask.resize((size, size), Image.LANCZOS)


def squircle_mask(size: int) -> Image.Image:
    """Android-style squircle: a rounded square at 28% corner radius."""
    return rounded_mask(size, 0.28)


def masked(image: Image.Image, mask: Image.Image) -> Image.Image:
    out = image.copy()
    out.putalpha(mask)
    return out


for density, factor in DENSITIES.items():
    folder = ANDROID_RES / f"mipmap-{density}"
    folder.mkdir(parents=True, exist_ok=True)

    legacy_size = round(LEGACY_DP * factor)
    square = scaled(legacy_size)
    square.save(folder / "ic_launcher.png")

    # Legacy round launchers (pre-Android 8) get the same framing as the
    # adaptive icon: the artwork at the foreground ratio on the brand background,
    # so a phone without adaptive icons does not crop the wordmark away.
    round_art_size = round(legacy_size * FOREGROUND_RATIO)
    round_canvas = Image.new("RGBA", (legacy_size, legacy_size), BACKGROUND)
    round_canvas.alpha_composite(scaled(round_art_size), ((legacy_size - round_art_size) // 2,) * 2)
    round_icon = masked(round_canvas, rounded_mask(legacy_size, 0.5))
    round_icon.save(folder / "ic_launcher_round.png")

    canvas_size = round(ADAPTIVE_DP * factor)
    art_size = round(canvas_size * FOREGROUND_RATIO)
    canvas = Image.new("RGBA", (canvas_size, canvas_size), (0, 0, 0, 0))
    canvas.alpha_composite(scaled(art_size), ((canvas_size - art_size) // 2,) * 2)
    canvas.save(folder / "ic_launcher_foreground.png")

adaptive_dir = ANDROID_RES / "mipmap-anydpi-v26"
adaptive_dir.mkdir(parents=True, exist_ok=True)
adaptive_xml = """<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background" />
    <foreground android:drawable="@mipmap/ic_launcher_foreground" />
    <monochrome android:drawable="@mipmap/ic_launcher_foreground" />
</adaptive-icon>
"""
for filename in ("ic_launcher.xml", "ic_launcher_round.xml"):
    (adaptive_dir / filename).write_text(adaptive_xml, encoding="utf-8")

values_dir = ANDROID_RES / "values"
values_dir.mkdir(parents=True, exist_ok=True)
COLOR_NAME = "ic_launcher_background"
COLOR_VALUE = "#06202A"

# The Capacitor template already declares this colour, in
# values/ic_launcher_background.xml. Declaring it a second time in colors.xml
# makes the Android resource merger fail with "Duplicate resources", so update
# whichever values file already declares it and only create the colour when no
# file does.
declaration = re.compile(
    r'(<color\s+name="' + COLOR_NAME + r'"\s*>\s*)(#[0-9A-Fa-f]{6,8})(\s*</color>)'
)

declared_in = []
for candidate in sorted(values_dir.glob("*.xml")):
    text = candidate.read_text(encoding="utf-8")
    if declaration.search(text):
        declared_in.append((candidate, text))

if declared_in:
    primary_path, primary_text = declared_in[0]
    updated = declaration.sub(
        lambda match: match.group(1) + COLOR_VALUE + match.group(3), primary_text, count=1
    )
    if updated != primary_text:
        primary_path.write_text(updated, encoding="utf-8")
    for duplicate_path, duplicate_text in declared_in[1:]:
        duplicate_path.write_text(declaration.sub("", duplicate_text), encoding="utf-8")
else:
    colors_file = values_dir / "colors.xml"
    color_entry = f'    <color name="{COLOR_NAME}">{COLOR_VALUE}</color>\n'
    if colors_file.is_file():
        text = colors_file.read_text(encoding="utf-8")
        text = text.replace("</resources>", color_entry + "</resources>", 1)
    else:
        text = '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n' + color_entry + "</resources>\n"
    colors_file.write_text(text, encoding="utf-8")

print(f"Generated launcher icons from {SOURCE.relative_to(ROOT)} into {ANDROID_RES}")
print("  legacy square + round: " + ", ".join(f"{d} {round(LEGACY_DP * f)}px" for d, f in DENSITIES.items()))
print("  adaptive foreground: " + ", ".join(f"{d} {round(ADAPTIVE_DP * f)}px" for d, f in DENSITIES.items()))
print(f"  adaptive background: #06202A, foreground at {int(FOREGROUND_RATIO * 100)}% of the canvas")

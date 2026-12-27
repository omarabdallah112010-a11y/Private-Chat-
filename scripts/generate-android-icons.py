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

# --- Push notification setup for the generated project -----------------------
# `android/` is not in the repo: the CI workflow creates it with `npx cap add
# android` and then runs this script. Two things push needs live only inside
# that generated project, so they are applied here rather than in the workflow:
#
#   1. POST_NOTIFICATIONS. The Capacitor template manifest does not declare it,
#      and Android 13+ refuses to grant the permission unless it is declared.
#   2. google-services.json. The template's app/build.gradle applies the
#      google-services Gradle plugin only when that file exists; the classpath
#      is already in the template, so no Gradle edit is needed.
MAIN_DIR = ANDROID_RES.parent
APP_DIR = ANDROID_RES.parents[2]
MANIFEST = MAIN_DIR / "AndroidManifest.xml"
SERVICES_SOURCE = ROOT / "android-config" / "google-services.json"
SERVICES_TARGET = APP_DIR / "google-services.json"
NOTIFICATIONS_PERMISSION = '<uses-permission android:name="android.permission.POST_NOTIFICATIONS" />'

if MANIFEST.is_file():
    manifest_text = MANIFEST.read_text(encoding="utf-8")
    if "android.permission.POST_NOTIFICATIONS" not in manifest_text:
        if "</manifest>" in manifest_text:
            manifest_text = manifest_text.replace(
                "</manifest>", "    " + NOTIFICATIONS_PERMISSION + "\n</manifest>", 1
            )
        else:
            manifest_text = manifest_text.rstrip() + "\n    " + NOTIFICATIONS_PERMISSION + "\n"
        MANIFEST.write_text(manifest_text, encoding="utf-8")
        print(f"  POST_NOTIFICATIONS permission: added to {MANIFEST.name}")
    else:
        print(f"  POST_NOTIFICATIONS permission: already declared in {MANIFEST.name}")
else:
    print(f"  POST_NOTIFICATIONS permission: skipped, no manifest at {MANIFEST}")

# Stamp the build number onto the APK. The Capacitor template hard-codes
# versionCode 1 and versionName "1.0", so every APK ever built looked identical
# to Android, and a second upload to Play with versionCode 1 is rejected.
# versionName is the release version the web bundle reports; versionCode is that
# same version packed into one growing integer. A shallow CI checkout has no
# commit history to count, so the version string is the only safe source.
BUILD_GRADLE = APP_DIR / "build.gradle"
BUILD_INFO = ROOT / "www" / "js" / "app-build-info.js"
if BUILD_GRADLE.is_file():
    version_name = None
    if BUILD_INFO.is_file():
        match = re.search(r'PRIVATE_CHAT_BUILD_VERSION\s*=\s*"([^"]+)"', BUILD_INFO.read_text(encoding="utf-8"))
        if match:
            version_name = match.group(1)
    version_code = None
    numbers = re.match(r"(\d+)\.(\d+)\.(\d+)", version_name or "")
    if numbers:
        major, minor, patch = (int(part) for part in numbers.groups())
        if minor < 100 and patch < 10000:
            version_code = major * 1000000 + minor * 10000 + patch

    gradle_text = BUILD_GRADLE.read_text(encoding="utf-8")
    original_gradle = gradle_text
    if version_code:
        gradle_text = re.sub(r"versionCode\s+\d+", f"versionCode {version_code}", gradle_text, count=1)
    if version_name:
        gradle_text = re.sub(r'versionName\s+"[^"]*"', f'versionName "{version_name}"', gradle_text, count=1)
    found_stamp = re.search(r"versionCode\s+\d+", original_gradle) or re.search(r'versionName\s+"[^"]*"', original_gradle)
    if not found_stamp:
        print("  version stamp: skipped, no versionCode/versionName line in build.gradle")
    else:
        if gradle_text != original_gradle:
            BUILD_GRADLE.write_text(gradle_text, encoding="utf-8")
        print(f"  version stamp: versionCode {version_code or '(unchanged)'}, versionName {version_name or '(unchanged)'}")

if SERVICES_SOURCE.is_file():
    SERVICES_TARGET.write_bytes(SERVICES_SOURCE.read_bytes())
    print(f"  google-services.json: copied to {SERVICES_TARGET}")
else:
    print("  google-services.json: not in the repo yet, push will not get a token")

print(f"Generated launcher icons from {SOURCE.relative_to(ROOT)} into {ANDROID_RES}")
print("  legacy square + round: " + ", ".join(f"{d} {round(LEGACY_DP * f)}px" for d, f in DENSITIES.items()))
print("  adaptive foreground: " + ", ".join(f"{d} {round(ADAPTIVE_DP * f)}px" for d, f in DENSITIES.items()))
print(f"  adaptive background: #06202A, foreground at {int(FOREGROUND_RATIO * 100)}% of the canvas")

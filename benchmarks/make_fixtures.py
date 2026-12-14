#!/usr/bin/env python3
"""Generate the fixed benchmark fixtures for suites B, C and D.

The fixtures are the stable half of a benchmark case: same bytes, same hash, every run. This
script rebuilds them deterministically and writes the Worker-side module that embeds them, so a
deployment carries exactly the bytes the case rows name.

    python3 benchmarks/make_fixtures.py

Requires Pillow (with raqm for Arabic shaping) and ffmpeg. Outputs:
  benchmarks/fixtures/*.png|*.mp4|*.wav
  src/worker/benchmark/fixtures.generated.ts
"""

import base64
import hashlib
import json
import pathlib
import subprocess
import tempfile

from PIL import Image, ImageDraw, ImageFont

ROOT = pathlib.Path(__file__).resolve().parent.parent
FIXTURES = ROOT / "benchmarks" / "fixtures"
GENERATED = ROOT / "src" / "worker" / "benchmark" / "fixtures.generated.ts"

LATIN = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
LATIN_BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
ARABIC = "/usr/share/fonts/truetype/noto/NotoNaskhArabic-Regular.ttf"
ARABIC_BOLD = "/usr/share/fonts/truetype/noto/NotoNaskhArabic-Bold.ttf"


def font(path: str, size: int) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(path, size)


def poster() -> Image.Image:
    """Marketing poster: one loud headline, a discount, small body copy, one call to action."""
    img = Image.new("RGB", (640, 400), "#ffffff")
    d = ImageDraw.Draw(img)
    d.rectangle([0, 0, 640, 96], fill="#10233f")
    d.text((32, 26), "SPRING SALE", font=font(LATIN_BOLD, 56), fill="#ffffff")
    d.text((32, 120), "30% off everything", font=font(LATIN, 30), fill="#c2410c")
    body = font(LATIN, 15)
    lines = [
        "Valid until the end of the month on selected items.",
        "Free returns within fourteen days of purchase.",
        "Offer cannot be combined with other discounts.",
    ]
    for i, line in enumerate(lines):
        d.text((32, 176 + i * 26), line, font=body, fill="#5b6472")
    d.rounded_rectangle([32, 322, 220, 374], radius=8, fill="#c2410c")
    d.text((74, 336), "Shop now", font=font(LATIN_BOLD, 22), fill="#ffffff")
    return img


def ui_card() -> Image.Image:
    """Settings card whose field label is deliberately low contrast against the panel."""
    img = Image.new("RGB", (520, 300), "#f4f5f7")
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([24, 24, 496, 276], radius=12, fill="#ffffff", outline="#e2e4e9")
    d.text((48, 48), "Profile settings", font=font(LATIN_BOLD, 24), fill="#111827")
    d.text((48, 104), "Display name", font=font(LATIN, 18), fill="#ededed")
    d.rectangle([48, 132, 472, 168], fill="#fafafa", outline="#e5e7eb")
    d.text((58, 140), "Abdulrhman", font=font(LATIN, 16), fill="#111827")
    d.text((48, 190), "Notifications are sent to the address on file.", font=font(LATIN, 15), fill="#4b5563")
    d.rounded_rectangle([48, 222, 250, 266], radius=8, fill="#2563eb")
    d.text((68, 232), "Save changes", font=font(LATIN_BOLD, 18), fill="#ffffff")
    return img


def hierarchy() -> Image.Image:
    """Three text blocks in an unambiguous visual order: title, subtitle, footnote."""
    img = Image.new("RGB", (600, 360), "#ffffff")
    d = ImageDraw.Draw(img)
    d.text((32, 36), "Quarterly report", font=font(LATIN_BOLD, 44), fill="#0f172a")
    d.text((32, 130), "Revenue grew 12% this quarter", font=font(LATIN, 24), fill="#334155")
    d.text((32, 190), "Prepared by the finance team", font=font(LATIN, 14), fill="#94a3b8")
    d.line([32, 240, 568, 240], fill="#e2e8f0", width=2)
    for i in range(3):
        d.text((32, 262 + i * 22), "Charts and notes follow on the next pages.", font=font(LATIN, 14), fill="#64748b")
    return img


def table() -> Image.Image:
    """Small table: three regions, two quarters, values drawn with the default font."""
    img = Image.new("RGB", (640, 360), "#ffffff")
    d = ImageDraw.Draw(img)
    rows = [("Region", "Q1", "Q2"), ("Cairo", "120", "150"), ("Giza", "90", "110"), ("Alex", "60", "95")]
    d.text((32, 24), "Quarterly units sold", font=font(LATIN_BOLD, 26), fill="#111827")
    top = 80
    for r, row in enumerate(rows):
        y = top + r * 56
        if r == 0:
            d.rectangle([28, y - 8, 612, y + 44], fill="#eef2ff")
        for c, value in enumerate(row):
            d.text((40 + c * 190, y), value, font=font(LATIN_BOLD if r == 0 else LATIN, 22), fill="#111827")
        d.line([28, y + 44, 612, y + 44], fill="#d1d5db", width=1)
    return img


def arabic_invoice() -> Image.Image:
    """Arabic invoice header with a number and a total, shaped right to left by raqm."""
    img = Image.new("RGB", (640, 360), "#ffffff")
    d = ImageDraw.Draw(img)
    d.rectangle([0, 0, 640, 80], fill="#0f766e")
    d.text((600, 18), "فاتورة رقم 4417", font=font(ARABIC_BOLD, 40), fill="#ffffff", direction="rtl", language="ar", anchor="ra")
    d.text((600, 116), "التاريخ: 14 مارس 2026", font=font(ARABIC, 28), fill="#111827", direction="rtl", language="ar", anchor="ra")
    d.text((600, 172), "العميل: شركة النيل للتوريدات", font=font(ARABIC, 28), fill="#111827", direction="rtl", language="ar", anchor="ra")
    d.line([40, 232, 600, 232], fill="#d1d5db", width=2)
    d.text((600, 256), "الإجمالي: 250 جنيه", font=font(ARABIC_BOLD, 34), fill="#0f766e", direction="rtl", language="ar", anchor="ra")
    return img


def chart() -> Image.Image:
    """Bar chart with printed value labels: January 12, February 30, March 18."""
    img = Image.new("RGB", (560, 360), "#ffffff")
    d = ImageDraw.Draw(img)
    d.text((32, 20), "Monthly signups", font=font(LATIN_BOLD, 24), fill="#111827")
    base = 300
    bars = [("Jan", 12, "#93c5fd"), ("Feb", 30, "#1d4ed8"), ("Mar", 18, "#60a5fa")]
    for i, (label, value, colour) in enumerate(bars):
        x = 80 + i * 150
        height = value * 7
        d.rectangle([x, base - height, x + 90, base], fill=colour)
        d.text((x + 18, base - height - 34), str(value), font=font(LATIN_BOLD, 22), fill="#111827")
        d.text((x + 20, base + 10), label, font=font(LATIN, 20), fill="#374151")
    d.line([40, base, 520, base], fill="#111827", width=2)
    return img


def video(path: pathlib.Path) -> None:
    """Three one-second scenes, each a solid colour with a large letter, no audio track."""
    with tempfile.TemporaryDirectory() as tmp:
        tmpdir = pathlib.Path(tmp)
        scenes = [("A", "#c81e1e"), ("B", "#15803d"), ("C", "#1d4ed8")]
        for index, (letter, colour) in enumerate(scenes):
            frame = Image.new("RGB", (320, 180), colour)
            d = ImageDraw.Draw(frame)
            d.text((130, 50), letter, font=font(LATIN_BOLD, 80), fill="#ffffff")
            frame.save(tmpdir / f"scene-{index}.png")
        subprocess.run(
            [
                "ffmpeg", "-y", "-loglevel", "error",
                "-framerate", "1", "-i", str(tmpdir / "scene-%d.png"),
                "-c:v", "libx264", "-pix_fmt", "yuv420p", "-r", "10", "-t", "3", str(path),
            ],
            check=True,
        )


def audio(path: pathlib.Path) -> None:
    """Two seconds of a 440 Hz tone. No speech, on purpose: the case asks the model to say so."""
    subprocess.run(
        ["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
         "-ar", "16000", "-ac", "1", str(path)],
        check=True,
    )


def main() -> None:
    FIXTURES.mkdir(parents=True, exist_ok=True)
    images = {
        "b_poster": ("image/png", poster()),
        "b_ui_card": ("image/png", ui_card()),
        "b_hierarchy": ("image/png", hierarchy()),
        "c_table": ("image/png", table()),
        "c_arabic_invoice": ("image/png", arabic_invoice()),
        "c_chart": ("image/png", chart()),
    }
    for key, (_, img) in images.items():
        img.save(FIXTURES / (key + ".png"), optimize=False)

    video(FIXTURES / "d_scenes.mp4")
    audio(FIXTURES / "d_audio.wav")

    entries = {}
    for path in sorted(FIXTURES.iterdir()):
        raw = path.read_bytes()
        mime = {"png": "image/png", "mp4": "video/mp4", "wav": "audio/wav"}[path.suffix.lstrip(".")]
        entries[path.stem] = {
            "mime": mime,
            "bytes": len(raw),
            "sha256": hashlib.sha256(raw).hexdigest(),
            "path": "benchmarks/fixtures/" + path.name,
            "base64": base64.b64encode(raw).decode("ascii"),
        }

    lines = [
        "/**",
        " * Generated by benchmarks/make_fixtures.py. Do not edit by hand.",
        " *",
        " * Each benchmark case names one of these fixtures by key and sha256, so a case can only score",
        " * against the exact bytes it was authored for.",
        " */",
        "export interface BenchmarkFixture {",
        "  mime: string;",
        "  bytes: number;",
        "  sha256: string;",
        "  path: string;",
        "  base64: string;",
        "}",
        "",
        "export const FIXTURES: Record<string, BenchmarkFixture> = {",
    ]
    for key, entry in entries.items():
        lines.append("  " + json.dumps(key) + ": {")
        lines.append("    mime: " + json.dumps(entry["mime"]) + ",")
        lines.append("    bytes: " + str(entry["bytes"]) + ",")
        lines.append("    sha256: " + json.dumps(entry["sha256"]) + ",")
        lines.append("    path: " + json.dumps(entry["path"]) + ",")
        lines.append("    base64: " + json.dumps(entry["base64"]) + ",")
        lines.append("  },")
    lines.append("};")
    lines.append("")
    GENERATED.write_text("\n".join(lines))

    for key, entry in entries.items():
        print(f"{key:20s} {entry['mime']:10s} {entry['bytes']:7d} bytes  sha256:{entry['sha256']}")


if __name__ == "__main__":
    main()

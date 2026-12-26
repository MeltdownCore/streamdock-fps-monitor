#!/usr/bin/env python3
"""Draw the FPS Monitor icons, default key face and README previews with Pillow."""

from __future__ import annotations

import math
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "assets"
PREVIEW = ROOT / "preview"

BG = "#0b1220"
BORDER = "#1e293b"
MINT = "#3ddc97"
RED = "#ff5a5a"
CYAN = "#38bdf8"
LABEL = "#94a3b8"
MUTED = "#64748b"


def load_font(size: int, bold: bool = False) -> ImageFont.FreeTypeFont:
    names = ["segoeuib.ttf", "arialbd.ttf"] if bold else ["segoeui.ttf", "arial.ttf"]
    for name in names:
        p = Path("C:/Windows/Fonts") / name
        if p.exists():
            return ImageFont.truetype(str(p), size)
    for name in (["DejaVuSans-Bold.ttf"] if bold else ["DejaVuSans.ttf"]):
        try:
            return ImageFont.truetype(name, size)
        except Exception:
            pass
    return ImageFont.load_default()


def rgba(hex_color: str, alpha: int = 255):
    hex_color = hex_color.lstrip("#")
    return tuple(int(hex_color[i:i + 2], 16) for i in (0, 2, 4)) + (alpha,)


def hex_rgb(hex_color: str):
    hex_color = hex_color.lstrip("#")
    return tuple(int(hex_color[i:i + 2], 16) for i in (0, 2, 4))


def draw_graph(img: Image.Image, box, samples, scale: float, accent: str, style: str, s: float):
    draw = ImageDraw.Draw(img)
    x0, y0, x1, y1 = [v * s for v in box]
    w, h = x1 - x0, y1 - y0
    n = len(samples)
    pts = []
    for i, v in enumerate(samples):
        if v is None:
            continue
        x = x0 + (i / max(1, n - 1)) * w
        y = y1 - max(0.0, min(1.0, v / scale)) * h
        pts.append((i, x, y))
    draw.line([(x0, y1), (x1, y1)], fill=hex_rgb("#1e293b"), width=max(1, round(s)))
    draw.line([(x0, y0), (x1, y0)], fill=hex_rgb("#162033"), width=max(1, round(s)))
    if style == "bars":
        bar_w = max(2, (w / max(1, n)) - 1.5 * s)
        for _, x, y in pts:
            hh = max(1.0, y1 - y)
            draw.rectangle([x - bar_w / 2, y1 - hh, x + bar_w / 2, y1], fill=rgba(accent, 205))
    elif len(pts) >= 2:
        if style == "area":
            poly = [(pts[0][1], y1)] + [(x, y) for _, x, y in pts] + [(pts[-1][1], y1)]
            overlay = Image.new("RGBA", img.size, (0, 0, 0, 0))
            ImageDraw.Draw(overlay).polygon(poly, fill=rgba(accent, 60))
            img.alpha_composite(overlay)
            draw = ImageDraw.Draw(img)
        draw.line([(x, y) for _, x, y in pts], fill=hex_rgb(accent), width=max(2, round(2 * s)), joint="curve")
    elif len(pts) == 1:
        _, x, y = pts[0]
        r = 2 * s
        draw.ellipse([x - r, y - r, x + r, y + r], fill=hex_rgb(accent))


def make_face(size: int, *, fps_text: str, samples, scale: float, accent: str, style: str,
              process: str = "", top_right: str = "30S", main_color: str | None = None,
              subtext: str = "") -> Image.Image:
    """Draw one key face at the given pixel size, using the plugin's 144-space layout."""
    S = 4
    big = size * S
    s = big / 144.0
    img = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    draw.rounded_rectangle([0, 0, big - 1, big - 1], radius=16 * s, fill=hex_rgb(BG))
    draw.rounded_rectangle([1 * s, 1 * s, big - 1 * s, big - 1 * s], radius=15 * s, outline=hex_rgb(BORDER), width=max(1, round(2 * s)))
    draw.rounded_rectangle([10 * s, 6 * s, 34 * s, 9 * s], radius=1.5 * s, fill=hex_rgb(accent))
    draw.text((10 * s, 20 * s), "FPS", font=load_font(round(9 * s), True), fill=hex_rgb(LABEL), anchor="ls")
    draw.text((135 * s, 20 * s), top_right, font=load_font(round(8 * s)), fill=hex_rgb(MUTED), anchor="rs")
    header = process
    if header and len(header) > 13:
        header = header[:12] + "…"
    if header:
        draw.text((34 * s, 20 * s), header, font=load_font(round(9 * s)), fill=hex_rgb(LABEL), anchor="ls")
    elif subtext:
        draw.text((34 * s, 20 * s), subtext, font=load_font(round(9 * s)), fill=hex_rgb("#7c8aa0"), anchor="ls")
    length = len(fps_text)
    main_size = 36 if length >= 5 else (46 if length == 4 else (58 if length == 3 else 68))
    mf = load_font(round(main_size * s), True)
    draw.text((9 * s, 72 * s), fps_text, font=mf, fill=hex_rgb(main_color or accent), anchor="ls")
    draw_graph(img, (8, 83, 136, 135), samples, scale, accent, style, s)
    label = "1k" if scale >= 1000 else str(int(scale))
    draw.text((136 * s, 80 * s), label, font=load_font(round(8 * s)), fill=hex_rgb("#475569"), anchor="rs")
    return img.resize((size, size), Image.LANCZOS)


def make_icon(size: int, with_text: bool = True) -> Image.Image:
    S = 4
    big = size * S
    s = big / 144.0
    img = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    draw.rounded_rectangle([0, 0, big - 1, big - 1], radius=30 * s, fill=hex_rgb(BG))
    draw.rounded_rectangle([2 * s, 2 * s, big - 2 * s, big - 2 * s], radius=28 * s, outline=hex_rgb("#24344c"), width=max(2, round(4 * s)))
    # graph
    pts_src = [(20, 124), (44, 98), (62, 108), (84, 72), (104, 84), (124, 52)]
    pts = [(x * s, y * s) for x, y in pts_src]
    overlay = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    ImageDraw.Draw(overlay).polygon([(20 * s, 124 * s)] + pts + [(124 * s, 124 * s)], fill=rgba(MINT, 55))
    img.alpha_composite(overlay)
    draw = ImageDraw.Draw(img)
    draw.line([(20 * s, 124 * s), (124 * s, 124 * s)], fill=hex_rgb("#1e293b"), width=max(2, round(3 * s)))
    draw.line(pts, fill=hex_rgb(MINT), width=max(3, round(7 * s)), joint="curve")
    for x, y in (pts[-1],):
        r = 7 * s
        draw.ellipse([x - r, y - r, x + r, y + r], fill=hex_rgb("#eafff6"), outline=hex_rgb(MINT), width=max(2, round(3 * s)))
    if with_text:
        draw.text((20 * s, 72 * s), "FPS", font=load_font(round(54 * s), True), fill=hex_rgb("#f8fafc"), anchor="ls")
    return img.resize((size, size), Image.LANCZOS)


def downsample(img: Image.Image, size: int) -> Image.Image:
    return img.resize((size, size), Image.LANCZOS)


def make_assets():
    ASSETS.mkdir(exist_ok=True)
    PREVIEW.mkdir(exist_ok=True)

    icon_master = make_icon(512, True)
    downsample(icon_master, 256).save(ASSETS / "plugin-icon.png")
    downsample(icon_master, 128).save(ASSETS / "category-icon.png")
    downsample(make_icon(512, True), 128).save(ASSETS / "action-icon.png")

    # Default key face: waiting for a game.
    tile = make_face(288, fps_text="—", samples=[None] * 30, scale=60, accent="#475569", style="area",
                     process="", top_right="30S", main_color="#cbd5e1")
    tile.save(ASSETS / "tile.png")

    # Preview key faces.
    wave = [72, 75, 80, 77, 85, 90, 88, 96, 101, 98, 106, 112, 108, 118, 122, 119, 126, 131, 128, 135, 138, 134, 141, 144, 142, 146, 143, 140, 144, 142]
    ramps = [None, None, None, 48, 52, 55, 58, 61, 60, 64, 67, 65, 69, 71, 70, 73, 76, 74, 78, 80, 79, 82, 84, 83, 86, 88, 87, 90, 92, 91]
    fps60 = [59, 60, 60, 58, 60, 61, 60, 59, 60, 60, 57, 59, 60, 60, 61, 60, 60, 59, 60, 60, 60, 58, 60, 60, 61, 60, 60, 59, 60, 60]
    face_a = make_face(144, fps_text="144", samples=wave, scale=180, accent=MINT, style="area", process="cs2.exe", top_right="PM")
    face_b = make_face(144, fps_text="57", samples=fps60, scale=60, accent=RED, style="area", process="eldenring.exe", top_right="RTSS", main_color=RED)
    face_c = make_face(144, fps_text="86", samples=ramps, scale=120, accent=CYAN, style="bars", process="ForzaHorizon5.exe", top_right="RTSS")
    face_d = make_face(144, fps_text="—", samples=[None] * 30, scale=60, accent="#475569", style="line", process="", top_right="30S", main_color="#cbd5e1", subtext="Waiting for game")

    # Key samples sheet.
    pad = 22
    label_h = 34
    sheet = Image.new("RGBA", (pad * 2 + 144 * 4 + 18 * 3, pad * 2 + 144 + label_h), hex_rgb("#080e18"))
    d = ImageDraw.Draw(sheet)
    captions = ["144 FPS · PresentMon · area", "57 FPS · below 60 warning", "86 FPS · RTSS · bars", "Waiting for a game"]
    for i, (face, cap) in enumerate(zip([face_a, face_b, face_c, face_d], captions)):
        x = pad + i * (144 + 18)
        sheet.alpha_composite(face, (x, pad))
        d.text((x + 72, pad + 144 + 18), cap, font=load_font(12), fill=hex_rgb("#94a3b8"), anchor="ms")
    sheet.convert("RGB").save(PREVIEW / "key-samples.png")

    # Device mock-up: 5 x 3 keys + side info slots; one key runs FPS Monitor.
    key = 144
    gap = 16
    bpad = 30
    strip_w = 58
    cols, rows = 5, 3
    dev_w = bpad * 2 + cols * key + (cols - 1) * gap + 24 + strip_w
    dev_h = bpad * 2 + rows * key + (rows - 1) * gap
    top = 46
    caption_h = 42
    device = Image.new("RGBA", (dev_w + 44, dev_h + top + caption_h), hex_rgb("#050911"))
    dd = ImageDraw.Draw(device)
    dd.text((device.width // 2, 24), "FPS MONITOR  ·  ONE KEY ON THE 15-KEY DECK", font=load_font(13, True), fill=hex_rgb("#9fb2cc"), anchor="mm")
    bx0, by0 = 22, top
    dd.rounded_rectangle([bx0, by0, bx0 + dev_w, by0 + dev_h], radius=26, fill=hex_rgb("#0d1524"), outline=hex_rgb("#26364f"), width=2)
    for r in range(rows):
        for c in range(cols):
            x = bx0 + bpad + c * (key + gap)
            y = by0 + bpad + r * (key + gap)
            dd.rounded_rectangle([x, y, x + key, y + key], radius=16, fill=hex_rgb("#0a1120"), outline=hex_rgb("#1c2a40"), width=2)
            dd.rounded_rectangle([x + 44, y + 58, x + 100, y + 86], radius=6, fill=hex_rgb("#111c2e"))
    # Center key shows the live FPS face.
    cx = bx0 + bpad + 2 * (key + gap)
    cy = by0 + bpad + 1 * (key + gap)
    device.alpha_composite(face_a, (cx, cy))
    dd.rounded_rectangle([cx - 4, cy - 4, cx + key + 4, cy + key + 4], radius=20, outline=rgba(MINT, 150), width=2)
    # Side info slots.
    sx = bx0 + bpad + cols * key + (cols - 1) * gap + 24
    for i in range(rows):
        sy = by0 + bpad + i * (key + gap) + 22
        dd.rounded_rectangle([sx, sy, sx + strip_w - 12, sy + key - 44], radius=10, fill=hex_rgb("#0a1120"), outline=hex_rgb("#1c2a40"), width=2)
    dd.text((device.width // 2, by0 + dev_h + 22), "Soomfon Stream Controller · 15 keys (5 × 3) · the other keys keep your own actions", font=load_font(12), fill=hex_rgb("#6e809b"), anchor="mm")
    device.convert("RGB").save(PREVIEW / "device-preview.png")


if __name__ == "__main__":
    make_assets()
    print("Assets written to assets/ and preview/")

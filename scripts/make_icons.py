"""Generate the favicon and app icons (dark square with a big bold あ).

Usage:
    python3 scripts/make_icons.py path/to/NotoSansJP-Bold.ttf

The font is not checked in. Noto Sans JP Bold (OFL) works well, e.g. from
https://fonts.google.com/noto/specimen/Noto+Sans+JP
"""
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

BG = (28, 33, 57)        # #1C2139
FG = (233, 234, 229)     # #E9EAE5
GUIDE = (62, 73, 109)    # dashed guide lines on the app icons
CHAR = "あ"
SS = 4                   # supersampling factor
PUBLIC = Path(__file__).resolve().parent.parent / "public"


def glyph_layer(font_path, size, fill_ratio):
    """Return an RGBA image of `size` with CHAR scaled so its ink box
    takes `fill_ratio` of the side, centered on its ink (not its em box)."""
    probe = ImageFont.truetype(font_path, 1000)
    l, t, r, b = probe.getbbox(CHAR)
    scale = fill_ratio * size / max(r - l, b - t)
    font = ImageFont.truetype(font_path, round(1000 * scale))
    l, t, r, b = font.getbbox(CHAR)
    layer = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    d.text(((size - (r - l)) / 2 - l, (size - (b - t)) / 2 - t), CHAR, font=font, fill=FG)
    return layer


def render(font_path, px, fill_ratio, guides, radius=0.0):
    size = px * SS
    im = Image.new("RGBA", (size, size), BG + (255,))
    if guides:
        d = ImageDraw.Draw(im)
        dash, gap, w = size // 40, size // 50, max(1, size // 256)
        lo, hi, mid = int(size * 0.06), int(size * 0.94), size // 2
        pos = lo
        while pos < hi:
            end = min(pos + dash, hi)
            d.line([(pos, mid), (end, mid)], fill=GUIDE, width=w)
            d.line([(mid, pos), (mid, end)], fill=GUIDE, width=w)
            pos += dash + gap
    im.alpha_composite(glyph_layer(font_path, size, fill_ratio))
    if radius:
        # Rounded square with transparent corners, like the TOEIC app's favicon.
        mask = Image.new("L", (size, size), 0)
        ImageDraw.Draw(mask).rounded_rectangle([0, 0, size - 1, size - 1], radius=int(size * radius), fill=255)
        im.putalpha(mask)
        return im.resize((px, px), Image.LANCZOS)
    return im.convert("RGB").resize((px, px), Image.LANCZOS)


def main():
    font_path = sys.argv[1]
    # Browser tab: rounded square, glyph about 66% of the box to sit next to the
    # TOEIC app's "Aa" favicon; no guide lines (they turn to mush at 16px).
    fav = {s: render(font_path, s, 0.66, guides=False, radius=0.18) for s in (16, 32, 48, 64)}
    fav[64].save(PUBLIC / "favicon.ico", sizes=[(s, s) for s in (16, 32, 48, 64)],
                 append_images=[fav[s] for s in (16, 32, 48)])
    fav[32].save(PUBLIC / "favicon-32.png")
    render(font_path, 96, 0.66, guides=False, radius=0.18).save(PUBLIC / "favicon-96.png")
    # Home-screen icons: bigger than before but inside the maskable safe zone.
    render(font_path, 192, 0.72, guides=True).save(PUBLIC / "icon-192.png")
    render(font_path, 512, 0.72, guides=True).save(PUBLIC / "icon-512.png")
    render(font_path, 180, 0.72, guides=True).save(PUBLIC / "apple-touch-icon.png")


if __name__ == "__main__":
    main()

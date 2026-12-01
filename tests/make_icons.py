"""Generate the PWA icons in icons/ (run: python3 tests/make_icons.py)."""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

OUT = Path(__file__).resolve().parent.parent / "icons"
BG, PAPER, ACCENT, INK = (20, 22, 26), (236, 238, 242), (37, 99, 235), (91, 97, 110)


def font(size):
    for name in ("DejaVuSans-Bold.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"):
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            pass
    return ImageFont.load_default()


def draw_icon(size, safe=1.0, rounded=True):
    s = 4 * size  # supersample, then downscale for smooth edges
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if rounded:
        d.rounded_rectangle([0, 0, s - 1, s - 1], radius=int(s * 0.22), fill=BG)
    else:
        d.rectangle([0, 0, s, s], fill=BG)
    u = s * safe / 64.0
    o = (s - 64 * u) / 2
    P = lambda x, y: (o + x * u, o + y * u)
    d.rounded_rectangle([*P(14, 9), *P(44, 55)], radius=int(4 * u), fill=PAPER)
    d.line([P(16, 44), P(24, 35), P(31, 42), P(35, 38), P(42, 45)], fill=INK, width=int(3 * u), joint="curve")
    d.ellipse([*P(31, 17), *P(37, 23)], fill=INK)
    d.rounded_rectangle([*P(26, 33), *P(56, 49)], radius=int(4 * u), fill=ACCENT)
    f = font(int(10 * u))
    d.text(P(41, 41), "TIFF", font=f, fill="white", anchor="mm")
    return img.resize((size, size), Image.LANCZOS)


OUT.mkdir(exist_ok=True)
draw_icon(192).save(OUT / "icon-192.png")
draw_icon(512).save(OUT / "icon-512.png")
draw_icon(512, safe=0.78, rounded=False).save(OUT / "icon-maskable-512.png")
draw_icon(180, rounded=False).convert("RGB").save(OUT / "apple-touch-icon.png")
print("icons written to", OUT)

"""Generate sample TIFF files covering common cases (run: python3 tests/make_samples.py [outdir])."""
import sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

out = Path(sys.argv[1] if len(sys.argv) > 1 else Path(__file__).resolve().parent / "fixtures")
out.mkdir(parents=True, exist_ok=True)


def font(size):
    try:
        return ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", size)
    except OSError:
        return ImageFont.load_default()


def photo(w=900, h=600):
    """RGB test pattern: left half red, right half blue, green bar at bottom."""
    im = Image.new("RGB", (w, h), (220, 30, 30))
    d = ImageDraw.Draw(im)
    d.rectangle([w // 2, 0, w, h], fill=(30, 60, 220))
    d.rectangle([0, h - 80, w, h], fill=(20, 170, 60))
    d.text((30, 30), "RGB TIFF", font=font(60), fill="white")
    return im


def scan_page(n, w=1240, h=1754):
    """1-bit A4 page at 150 dpi with text."""
    im = Image.new("L", (w, h), 255)
    d = ImageDraw.Draw(im)
    d.text((100, 100), f"Halaman {n}", font=font(90), fill=0)
    for i in range(30):
        d.text((100, 300 + i * 45), "Lorem ipsum dolor sit amet, contoh dokumen hasil scan.", font=font(30), fill=0)
    d.rectangle([60, 60, w - 60, h - 60], outline=0, width=4)
    return im.convert("1")


photo().save(out / "rgb_lzw.tif", compression="tiff_lzw", dpi=(300, 300))
photo().save(out / "rgb_jpeg.tif", compression="jpeg", quality=90)
photo().convert("YCbCr").save(out / "ycbcr_jpeg.tif", compression="jpeg", quality=90)  # typical scanner output
photo().save(out / "rgb_none.tif", compression=None)
photo().convert("L").save(out / "gray_deflate.tif", compression="tiff_adobe_deflate")
photo().convert("P", palette=Image.ADAPTIVE, colors=16).save(out / "palette_packbits.tif", compression="packbits")
photo().convert("CMYK").save(out / "cmyk.tif", compression="tiff_lzw")

pages = [scan_page(i) for i in range(1, 4)]
pages[0].save(out / "scan_g4_3pages.tif", compression="group4", save_all=True, append_images=pages[1:], dpi=(150, 150))

# 16-bit grayscale holding 12-bit data (0..4095): should still look bright, not black.
g = Image.linear_gradient("L").resize((600, 400))
g16 = Image.eval(g, lambda v: v).point(lambda v: v * 16, mode="I").convert("I;16")
g16.save(out / "gray16.tif")

# Very large 1-bit page (8000 x 8000 = 64 MP) -> must be downscaled for phones.
big = Image.new("1", (8000, 8000), 1)
ImageDraw.Draw(big).rectangle([0, 0, 3999, 7999], fill=0)
big.save(out / "big_g4.tif", compression="group4")

# Plain images for the "images -> TIFF" converter.
photo(640, 480).save(out / "photo.jpg", quality=92)
logo = Image.new("RGBA", (300, 200), (0, 0, 0, 0))
ImageDraw.Draw(logo).ellipse([20, 20, 280, 180], fill=(79, 70, 229, 255))
logo.save(out / "logo_alpha.png")

(out / "not_a_tiff.tif").write_bytes(b"\x89PNG\r\n\x1a\n" + b"\0" * 100)
for p in sorted(out.iterdir()):
    print(f"{p.name:28s} {p.stat().st_size:>10,d} bytes")

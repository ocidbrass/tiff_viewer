"""Check files produced by the converter (called by tests/e2e.cjs)."""
import io
import json
import sys
import zipfile

from PIL import Image
import pypdf


def check(ok, msg):
    print(("  ok   " if ok else "  FAIL ") + msg)


def near(a, b, tol=40):
    return all(abs(x - y) <= tol for x, y in zip(a, b))


for kind, path in json.load(open(sys.argv[1])):
    tag = path.rsplit("/", 1)[-1]
    if kind == "pdf3":
        r = pypdf.PdfReader(path)
        sizes = [(round(float(p.mediabox.width), 1), round(float(p.mediabox.height), 1)) for p in r.pages]
        check(len(r.pages) == 3, f"{tag}: 3 pages")
        check(all(abs(w - 595.2) < 1 and abs(h - 841.9) < 1 for w, h in sizes), f"{tag}: A4 page size from 150 DPI {sizes[0]}")
        xo = r.pages[0]["/Resources"]["/XObject"]["/Im0"].get_object()
        check(xo["/BitsPerComponent"] == 1 and xo["/Filter"] == "/FlateDecode", f"{tag}: scan stored as sharp 1-bit Flate")
        im = r.pages[0].images[0].image.convert("L")
        check(im.size == (1240, 1754) and im.getpixel((61, 900)) == 0 and im.getpixel((600, 1700)) == 255, f"{tag}: page pixels correct")
    elif kind == "jpg1":
        im = Image.open(path)
        check(im.format == "JPEG" and im.size == (1240, 1754), f"{tag}: JPEG 1240x1754")
    elif kind == "jpgrot":
        im = Image.open(path)
        check(im.size == (1754, 1240), f"{tag}: rotation applied to export {im.size}")
    elif kind == "pngzip":
        z = zipfile.ZipFile(path)
        names = z.namelist()
        check(z.testzip() is None and names == [f"scan_g4_3pages-hal{i}.png" for i in (1, 2, 3)], f"{tag}: zip has 3 PNGs {names}")
        ims = [Image.open(io.BytesIO(z.read(n))) for n in names]
        check(all(i.format == "PNG" and i.size == (1240, 1754) for i in ims), f"{tag}: PNGs are 1240x1754")
    elif kind == "tiff2":
        im = Image.open(path)
        check(im.n_frames == 2, f"{tag}: 2 pages (read by libtiff)")
        im.seek(0)
        p0 = im.convert("RGB")
        check(im.info.get("compression") == "tiff_lzw" and im.size == (640, 480), f"{tag}: page 1 LZW 640x480")
        check(near(p0.getpixel((160, 240)), (220, 30, 30)) and near(p0.getpixel((480, 240)), (30, 60, 220)), f"{tag}: page 1 colours")
        im.seek(1)
        check(im.mode == "RGBA" and im.size == (300, 200) and im.getpixel((0, 0))[3] == 0 and im.getpixel((150, 100))[3] == 255,
              f"{tag}: page 2 keeps transparency")

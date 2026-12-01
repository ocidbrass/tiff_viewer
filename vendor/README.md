# Vendored libraries

Kept in the repo (not loaded from a CDN) so the app works offline.

| File | Source | License |
|---|---|---|
| `UTIF.js` | [utif 3.1.0](https://www.npmjs.com/package/utif) (Photopea) | MIT, see `UTIF.LICENSE` |
| `pako_inflate.min.js` | [pako 1.0.11](https://www.npmjs.com/package/pako) `dist/pako_inflate.min.js` | MIT + Zlib, see `pako.LICENSE` |

## Local patch to UTIF.js

In `UTIF.decode._decodeNewJPEG` (search for `[tiff_viewer patch]`), the JPEG
decoder's YCbCr→RGB colour transform is turned off when the TIFF's original
PhotometricInterpretation is RGB (2). Upstream always converts, which gives
wrong colours for JPEG-compressed TIFFs that store RGB directly (written by
e.g. Pillow/libtiff). The original value is remembered in `img._tvPho` because
upstream rewrites the tag from 6 to 2 after decoding the first strip, which
would otherwise make later strips (and re-decoding the same page) go wrong.

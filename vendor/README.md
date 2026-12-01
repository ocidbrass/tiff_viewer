# Vendored libraries

Kept in the repo (not loaded from a CDN) so the app works offline.

| File | Source | License |
|---|---|---|
| `UTIF.js` | [utif 3.1.0](https://www.npmjs.com/package/utif) (Photopea) | MIT, see `UTIF.LICENSE` |
| `pako_inflate.min.js` | [pako 1.0.11](https://www.npmjs.com/package/pako) `dist/pako_inflate.min.js` | MIT + Zlib, see `pako.LICENSE` |
| JPEG decoder inside `UTIF.js` | derived from [PDF.js](https://github.com/mozilla/pdf.js) `jpg.js` (Mozilla) | Apache 2.0, see `pdfjs-jpg.LICENSE` |

All notices are collected in `/THIRD_PARTY_NOTICES.txt`, which the app links to
("Lisensi & komponen open source") so users receive them too. If you update a
library, update that file as well.

## Local patches to UTIF.js

In `UTIF.decode._decodeNewJPEG` (search for `[tiff_viewer patch]`), the JPEG
decoder's YCbCr→RGB colour transform is turned off when the TIFF's original
PhotometricInterpretation is RGB (2). Upstream always converts, which gives
wrong colours for JPEG-compressed TIFFs that store RGB directly (written by
e.g. Pillow/libtiff). The original value is remembered in `img._tvPho` because
upstream rewrites the tag from 6 to 2 after decoding the first strip, which
would otherwise make later strips (and re-decoding the same page) go wrong.

In `UTIF.decode._decodeLZW` (also marked `[tiff_viewer patch]`), the loop stops
when the input data ends or the output buffer is full. Upstream stops only at an
EOI code, so a corrupt LZW strip without one made the decoder loop forever
(found by fuzzing; covered by `tests/security.cjs`).

# TIFF Viewer

Aplikasi untuk membuka file **TIFF** di HP (Android & iPhone). Bentuknya
Progressive Web App (PWA): dibuka lewat browser, lalu bisa dipasang di layar
utama seperti aplikasi biasa dan tetap jalan **offline**. File hanya dibuka di
HP Anda dan tidak diunggah ke server mana pun.

## Fitur

- Buka TIFF dari penyimpanan HP (tombol **Buka file TIFF**)
- TIFF **multi-halaman**: tombol ‹ ›, swipe kiri/kanan, dan strip thumbnail
- **Pinch-to-zoom**, geser dengan jari, double-tap untuk zoom / kembali pas layar
- Putar 90° kiri/kanan
- Info file: dimensi, warna, bit depth, kompresi, DPI, software, tanggal
- Simpan / bagikan halaman sebagai **PNG**
- **Android**: terima file TIFF dari menu *Bagikan* aplikasi lain (setelah dipasang)
- Mode gelap otomatis; di komputer bisa drag & drop, scroll-zoom, dan pintasan keyboard

### Format yang didukung

| Jenis | Status |
|---|---|
| RGB / grayscale 8-bit, palet warna, CMYK | ✅ |
| Hitam-putih 1-bit (scan dokumen, fax CCITT G3/G4) | ✅ |
| Kompresi: tanpa kompresi, LZW, Deflate/ZIP, PackBits, JPEG | ✅ |
| Grayscale 16-bit (kontras disesuaikan otomatis) | ✅ |
| Halaman sangat besar (> 16 megapiksel) | ✅ ditampilkan diperkecil agar muat di memori HP |
| BigTIFF (> 4 GB), JPEG 2000, float 32-bit | ❌ |

## Cara memasang di HP

Aplikasi harus dibuka dari alamat **HTTPS** (lihat *Hosting* di bawah).

**Android (Chrome):** buka alamat aplikasi → menu ⋮ → **Instal aplikasi** /
**Tambahkan ke layar utama**. Setelah dipasang, *TIFF Viewer* juga muncul di menu
**Bagikan** saat Anda membagikan file TIFF dari aplikasi lain.

**iPhone (Safari):** buka alamat aplikasi → tombol **Bagikan** → **Tambahkan ke
Layar Utama**. Di iPhone, file dibuka dari dalam aplikasi lewat tombol
*Buka file TIFF* (iOS tidak mengizinkan PWA menerima file dari menu Bagikan).

## Hosting dengan GitHub Pages

1. Buka **Settings → Pages** di repo ini.
2. *Source*: **Deploy from a branch**, pilih branch `main` dan folder `/ (root)`.
3. Alamatnya menjadi `https://<username>.github.io/tiff_viewer/`.

> GitHub Pages untuk **repo privat** hanya tersedia di paket GitHub berbayar
> (Pro/Team/Enterprise). Dengan akun gratis, repo harus dijadikan publik, atau
> gunakan Netlify / Cloudflare Pages yang gratis untuk repo privat. Semua file
> di sini statis, jadi tidak perlu proses build.

## Mencoba di komputer

```bash
python3 -m http.server 8000
# buka http://localhost:8000
```

(Membuka `index.html` langsung dengan `file://` tidak bisa karena browser
memblokir Web Worker dari file lokal.)

## Pengujian

Butuh Python + Pillow dan Node.js + Playwright (Chromium).

```bash
python3 tests/make_samples.py   # buat TIFF uji di tests/fixtures/
node tests/e2e.cjs              # tes otomatis dengan emulasi Pixel 7 & iPhone 14
```

Tes memeriksa warna piksel untuk tiap format, navigasi halaman, swipe, pinch,
double-tap, rotasi, info file, ekspor PNG, file raksasa, dan file non-TIFF.
Screenshot tersimpan di `tests/out/`.

## Struktur

```
index.html              halaman aplikasi
css/style.css           tampilan (mobile-first, mode gelap)
js/app.js               UI, gestur sentuh, halaman, rotasi, ekspor, PWA
js/decoder-worker.js    decode TIFF di background (Web Worker)
sw.js                   service worker: offline + penerima menu Bagikan
manifest.webmanifest    nama, ikon, share target
vendor/                 UTIF.js + pako + lisensinya, lihat vendor/README.md
LICENSE                 lisensi MIT aplikasi ini
THIRD_PARTY_NOTICES.txt lisensi semua komponen pihak ketiga
icons/                  ikon aplikasi (dibuat oleh tests/make_icons.py)
tests/                  pembuat file uji, ikon, dan tes end-to-end
```

## Lisensi

Kode aplikasi ini berlisensi [MIT](LICENSE) © 2026 ocidbrass. Komponen pihak
ketiga di `vendor/` memakai lisensinya sendiri (MIT, Zlib, Apache 2.0); semuanya
tercantum di [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt), yang juga
ditautkan dari dalam aplikasi. Jika menyalin atau mengubah aplikasi ini, file
`LICENSE` dan `THIRD_PARTY_NOTICES.txt` harus tetap disertakan.

Jika mengubah file aplikasi, naikkan `VERSION` di `sw.js` agar HP yang sudah
memasang aplikasi mengambil versi baru.

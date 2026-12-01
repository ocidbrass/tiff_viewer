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
- **Konversi** (tombol biru di kanan bawah → *Simpan / Konversi*), untuk halaman ini atau semua halaman:
  - **TIFF → PDF**: semua halaman jadi satu PDF. Ukuran halaman mengikuti DPI asli (scan 150 DPI jadi A4), dan scan hitam-putih tetap tajam dengan ukuran file kecil.
  - **TIFF → JPG**: ukuran kecil, cocok untuk foto
  - **TIFF → PNG**: kualitas penuh
  - Banyak halaman JPG/PNG bisa dibagikan sekaligus (mis. disimpan ke Galeri) atau disimpan sebagai satu file ZIP. Rotasi yang sedang dipakai ikut diterapkan.
- **Gambar → TIFF**: ubah JPG/PNG/foto HP menjadi TIFF (kompresi LZW, format TIFF yang paling luas didukung). Pilih beberapa gambar untuk membuat TIFF multi-halaman; transparansi tetap dipertahankan.
- **Android**: terima file TIFF dari menu *Bagikan* aplikasi lain (setelah dipasang)
- Tombol **Bagikan aplikasi** di bar atas: kirim link aplikasi lewat WA/Telegram/email (atau salin link)
- Mode gelap otomatis; di komputer bisa drag & drop, scroll-zoom, dan pintasan keyboard

### Format yang didukung

| Jenis | Status |
|---|---|
| RGB / grayscale 8-bit, palet warna, CMYK | ✅ |
| Hitam-putih 1-bit (scan dokumen, fax CCITT G3/G4) | ✅ |
| Kompresi: tanpa kompresi, LZW, Deflate/ZIP, PackBits, JPEG | ✅ |
| Grayscale 16-bit (kontras disesuaikan otomatis) | ✅ |
| Halaman sangat besar (> 16 megapiksel) | ✅ ditampilkan dan dikonversi dalam ukuran diperkecil agar muat di memori HP |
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
double-tap, rotasi, info file, file raksasa, dan file non-TIFF. Semua hasil
konversi (PDF, JPG, ZIP berisi PNG, TIFF buatan) dibaca ulang dengan pembaca
independen (pypdf, Pillow/libtiff, zipfile) lewat `tests/verify_outputs.py`;
untuk ini perlu `pip install pypdf`.
Screenshot tersimpan di `tests/out/`.

`tests/security.cjs` menguji **file berbahaya**: file buatan yang dulu membuat
decoder berputar selamanya atau kehabisan memori, ditambah 1200 file rusak hasil
fuzzing. Setiap file harus ditolak dengan pesan atau dibuka dengan aman, tanpa
hang atau crash (`python3 tests/make_samples.py && node tests/security.cjs`).

`tests/upgrade.cjs` menguji **pembaruan** aplikasi yang sudah terpasang: versi
lama dipasang dulu, lalu diganti versi baru (dengan aturan cache 10 menit seperti
GitHub Pages), dan diperiksa bahwa HP benar-benar mendapat file versi baru,
cache lama terhapus, serta semuanya tetap jalan offline. Cara pakai ada di
bagian atas file tersebut.

## Struktur

```
index.html              halaman aplikasi
css/style.css           tampilan (mobile-first, mode gelap)
js/app.js               UI, gestur sentuh, halaman, rotasi, ekspor, PWA
js/decoder-worker.js    decode TIFF & membuat TIFF baru di background (Web Worker)
js/convert.js           penulis file PDF, TIFF (LZW) dan ZIP, tanpa library luar
sw.js                   service worker: offline + penerima menu Bagikan
manifest.webmanifest    nama, ikon, share target
vendor/                 UTIF.js + pako + lisensinya, lihat vendor/README.md
LICENSE                 lisensi MIT aplikasi ini
THIRD_PARTY_NOTICES.txt lisensi semua komponen pihak ketiga
icons/                  ikon aplikasi; sumbernya icons/icon.svg, PNG dibuat oleh
                        `node tests/make_icons.cjs`
tests/                  pembuat file uji, ikon, dan tes end-to-end
```

## Versi

Nomor versi ada di satu tempat: `js/version.js`. Versi itu tampil di layar awal,
lembar Info, dan lembar Lisensi, dan dipakai service worker sebagai nama cache.
Jadi **setiap rilis cukup menaikkan versi di file itu**, dan HP yang sudah
memasang aplikasi otomatis mengambil file baru.

| Versi | Isi |
|---|---|
| 1.3.2 | Keamanan: file TIFF rusak/berbahaya ditolak dengan pesan jelas (tidak lagi bisa membuat aplikasi macet atau kehabisan memori); pengaman waktu 60 detik; Content Security Policy; nama file dibersihkan |
| 1.3.1 | Lebih hemat: memori untuk halaman besar turun ±70% dan lebih cepat dibuka; halaman tidak di-decode dua kali untuk thumbnail; unduhan pertama lebih kecil (ikon dioptimalkan dan tidak ikut di-cache offline) |
| 1.3.0 | Ikon baru dengan tulisan TIFF besar; nomor versi tampil di aplikasi |
| 1.2.2 | Pembaruan aplikasi dijamin sampai ke HP (tidak memakai file lama) |
| 1.2.1 | Link lisensi diperbaiki, lisensi tampil di dalam aplikasi (juga offline) |
| 1.2.0 | Tombol bagikan aplikasi |
| 1.1.0 | Konversi PDF/JPG/PNG dan gambar → TIFF; tampilan dan ikon baru |
| 1.0.0 | Penampil TIFF untuk HP (multi-halaman, zoom, rotasi, offline) |

## Lisensi

Kode aplikasi ini berlisensi [MIT](LICENSE) © 2026 ocidbrass. Komponen pihak
ketiga di `vendor/` memakai lisensinya sendiri (MIT, Zlib, Apache 2.0); semuanya
tercantum di [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt), yang juga
ditautkan dari dalam aplikasi. Jika menyalin atau mengubah aplikasi ini, file
`LICENSE` dan `THIRD_PARTY_NOTICES.txt` harus tetap disertakan.

Jika mengubah file aplikasi, naikkan versi di `js/version.js` (lihat *Versi*).

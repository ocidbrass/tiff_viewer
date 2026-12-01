/* TIFF decoder worker.
 * Runs UTIF.js off the main thread so the UI stays responsive on phones.
 *
 * Messages in:
 *   {id, type:'open',  buffer}                  -> {id, pages:[meta...]}
 *   {id, type:'page',  index, maxPixels, thumbSize?} -> {id, width, height, origWidth, origHeight, rgba, thumb?}
 *   {id, type:'thumb', index, size}             -> {id, width, height, rgba}
 *   {id, type:'tiffBegin'} / {id, type:'tiffAdd', rgba, width, height, dpi}
 *   {id, type:'tiffEnd'}                        -> {id, blob}   (build a new TIFF)
 * Errors reply {id, error:'message'}.
 */
'use strict';

self.importScripts('../vendor/pako_inflate.min.js', '../vendor/UTIF.js', 'convert.js');

let buffer = null;
let allIfds = null;   // every IFD UTIF found (needed by decodeImage for JPEG tables)
let pages = null;     // IFDs that are real, full-resolution pages
let writer = null;    // TiffWriter while building a new TIFF

const COMPRESSION = {
  1: 'Tanpa kompresi', 2: 'CCITT RLE', 3: 'CCITT Group 3 (fax)', 4: 'CCITT Group 4 (fax)',
  5: 'LZW', 6: 'JPEG (lama)', 7: 'JPEG', 8: 'Deflate (ZIP)', 32773: 'PackBits',
  32946: 'Deflate (ZIP)', 34712: 'JPEG 2000', 50000: 'Zstandard', 50001: 'WebP',
};
const PHOTOMETRIC = {
  0: 'Hitam-putih (WhiteIsZero)', 1: 'Grayscale', 2: 'RGB', 3: 'Palet warna',
  4: 'Mask', 5: 'CMYK', 6: 'YCbCr', 8: 'CIE L*a*b*',
};

function first(ifd, tag) {
  const v = ifd['t' + tag];
  return v == null ? undefined : v[0];
}

function text(ifd, tag) {
  const v = ifd['t' + tag];
  if (v == null) return undefined;
  const s = Array.isArray(v) ? v.join(' ') : String(v);
  return s.replace(/\0/g, '').trim() || undefined;
}

function describe(ifd) {
  const bpsArr = ifd.t258 || [1];
  const cmp = first(ifd, 259) || 1;
  const pho = first(ifd, 262);
  const xres = first(ifd, 282);
  const yres = first(ifd, 283);
  const unit = first(ifd, 296) || 2; // 2 = inch, 3 = cm
  let dpi, xdpi, ydpi;
  if (xres && isFinite(xres) && xres > 0 && unit !== 1) {
    xdpi = unit === 3 ? xres * 2.54 : xres;
    ydpi = yres && isFinite(yres) && yres > 0 ? (unit === 3 ? yres * 2.54 : yres) : xdpi;
  }
  if (xres && isFinite(xres) && xres > 0) {
    const toDpi = (r) => Math.round(unit === 3 ? r * 2.54 : r);
    dpi = unit === 1 ? undefined : (yres && Math.round(yres) !== Math.round(xres)
      ? toDpi(xres) + ' × ' + toDpi(yres) : String(toDpi(xres)));
  }
  return {
    width: first(ifd, 256),
    height: first(ifd, 257),
    bitsPerSample: bpsArr[0],
    samples: bpsArr.length,
    compression: COMPRESSION[cmp] || ('Kode ' + cmp),
    photometric: pho == null ? '-' : (PHOTOMETRIC[pho] || ('Kode ' + pho)),
    dpi,
    xdpi,
    ydpi,
    software: text(ifd, 305),
    dateTime: text(ifd, 306),
    make: text(ifd, 271),
    model: text(ifd, 272),
    description: text(ifd, 270),
    pageName: text(ifd, 285),
  };
}

/* Safety check before UTIF parses the file. UTIF trusts the file's own
 * numbers, so a tiny malicious file could make it loop forever or allocate
 * gigabytes (found with crafted files and fuzzing). Rejects:
 *  - chains of IFDs (pages) that loop back or are absurdly long,
 *  - tags claiming more data than the whole file holds,
 *  - images larger than MAX_IMAGE_PIXELS. */
const MAX_IMAGE_PIXELS = 150e6; // A3 at 600 DPI is ~70 MP
const MAX_IFDS = 10000;
const TYPE_SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 13: 4, 16: 8, 17: 8, 18: 8 };
const SUB_IFD_TAGS = [330, 34665, 34853, 50740];

function unsafe(why) {
  const e = new Error('File rusak atau tidak aman untuk dibuka (' + why + ').');
  e.unsafe = true;
  return e;
}

function validateTiff(buf, le) {
  const v = new DataView(buf), len = buf.byteLength;
  const u16 = (o) => v.getUint16(o, le), u32 = (o) => v.getUint32(o, le);
  const seen = new Set();
  let count = 0;
  const walk = (start, depth) => {
    let off = start;
    while (off !== 0) {
      if (off + 2 > len) return; // pointer past the end: UTIF stops there too
      if (seen.has(off)) throw unsafe('daftar halaman berputar');
      seen.add(off);
      if (++count > MAX_IFDS) throw unsafe('terlalu banyak halaman');
      const n = u16(off);
      if (off + 2 + n * 12 + 4 > len) throw unsafe('tabel tag terpotong');
      let w = 0, h = 0;
      for (let i = 0; i < n; i++) {
        const e = off + 2 + i * 12, tag = u16(e), type = u16(e + 2), cnt = u32(e + 4);
        const size = (TYPE_SIZE[type] || 1) * cnt;
        if (size > len) throw unsafe('tag ' + tag + ' mengaku lebih besar dari file');
        const one = () => (type === 3 ? u16(e + 8) : u32(e + 8));
        if (tag === 256) w = one();
        if (tag === 257) h = one();
        if (SUB_IFD_TAGS.includes(tag) && depth < 4 && (type === 4 || type === 13) && cnt >= 1) {
          if (cnt === 1) walk(u32(e + 8), depth + 1);
          else { const at = u32(e + 8); for (let j = 0; j < cnt && at + 4 * j + 4 <= len; j++) walk(u32(at + 4 * j), depth + 1); }
        }
      }
      if (w * h > MAX_IMAGE_PIXELS) {
        const e = new Error('Gambar terlalu besar untuk dibuka di HP (' + w + ' × ' + h + ' piksel, batas ' + (MAX_IMAGE_PIXELS / 1e6) + ' megapiksel).');
        e.unsafe = true;
        throw e;
      }
      if (depth > 0) return; // sub-IFDs: only the first one in the chain is read by UTIF
      off = u32(off + 2 + n * 12);
    }
  };
  walk(u32(4), 0);
}

function open(buf) {
  const head = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
  const isLE = head[0] === 0x49 && head[1] === 0x49 && head[2] === 42 && head[3] === 0;
  const isBE = head[0] === 0x4d && head[1] === 0x4d && head[2] === 0 && head[3] === 42;
  if (!isLE && !isBE) {
    const isBig = (head[0] === 0x49 || head[0] === 0x4d) && (head[2] === 43 || head[3] === 43);
    throw new Error(isBig
      ? 'Format BigTIFF (file > 4 GB) belum didukung.'
      : 'Ini bukan file TIFF (tanda tangan file tidak cocok).');
  }
  validateTiff(buf, isLE);
  const ifds = UTIF.decode(buf);
  // Real pages: have a width, and are not marked as reduced-resolution previews.
  const real = ifds.filter((ifd) => ifd.t256 && !((first(ifd, 254) || 0) & 1));
  if (!real.length) throw new Error('File TIFF tidak berisi gambar.');
  buffer = buf;
  allIfds = ifds;
  pages = real;
  decodeCount = 0;
  return real.map(describe);
}

/* Convert a decoded IFD to RGBA8. Handles a few cases UTIF.toRGBA8 renders
 * poorly (16-bit grayscale with a narrow range, gray + alpha). */
function toRGBA(ifd) {
  const w = ifd.width, h = ifd.height, area = w * h;
  const pho = first(ifd, 262);
  const bpsArr = ifd.t258 || [1];
  const bps = bpsArr[0], spp = bpsArr.length;
  const data = ifd.data;

  // 16-bit grayscale (scanners, cameras): stretch actual min..max to 0..255,
  // otherwise 12-bit data stored in 16 bits shows almost black.
  if ((pho === 0 || pho === 1) && bps === 16 && spp === 1) {
    const v = new Uint16Array(data.buffer, data.byteOffset, area); // UTIF leaves samples little-endian
    let lo = 65535, hi = 0;
    for (let i = 0; i < area; i++) { const p = v[i]; if (p < lo) lo = p; if (p > hi) hi = p; }
    const range = Math.max(1, hi - lo), out = new Uint8ClampedArray(area * 4);
    for (let i = 0; i < area; i++) {
      let g = ((v[i] - lo) * 255 / range) | 0;
      if (pho === 0) g = 255 - g;
      const q = i << 2; out[q] = out[q + 1] = out[q + 2] = g; out[q + 3] = 255;
    }
    return out;
  }

  // 8-bit gray + alpha.
  if ((pho === 0 || pho === 1) && bps === 8 && spp === 2) {
    const out = new Uint8ClampedArray(area * 4);
    for (let i = 0; i < area; i++) {
      let g = data[i * 2];
      if (pho === 0) g = 255 - g;
      const q = i << 2; out[q] = out[q + 1] = out[q + 2] = g; out[q + 3] = data[i * 2 + 1];
    }
    return out;
  }

  const rgba = UTIF.toRGBA8(ifd);
  return new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength);
}

/* Box-filter downscale (averages every source pixel; keeps thin text in
 * 1-bit scans readable instead of dropping it like nearest-neighbour).
 * Works one output row at a time: source rows map to output rows in order,
 * so only one row of running sums is needed (a few KB instead of a sum
 * buffer the size of the whole output image). */
function downscale(src, sw, sh, tw, th) {
  if (tw === sw && th === sh) return src;
  const out = new Uint8ClampedArray(tw * th * 4);
  const sum = new Uint32Array(tw * 4); // max per cell: (sw/tw+1)*(sh/th+1)*255, far below 2^32
  const cnt = new Uint32Array(tw);
  const xmap = new Uint32Array(sw);
  for (let x = 0; x < sw; x++) xmap[x] = Math.min(tw - 1, (x * tw / sw) | 0);
  const flush = (ty) => {
    const o = ty * tw * 4;
    for (let t = 0; t < tw; t++) {
      const c = cnt[t] || 1, t4 = t << 2;
      out[o + t4] = sum[t4] / c; out[o + t4 + 1] = sum[t4 + 1] / c;
      out[o + t4 + 2] = sum[t4 + 2] / c; out[o + t4 + 3] = sum[t4 + 3] / c;
    }
    sum.fill(0); cnt.fill(0);
  };
  let cur = 0;
  for (let y = 0; y < sh; y++) {
    const ty = Math.min(th - 1, (y * th / sh) | 0);
    if (ty !== cur) { flush(cur); cur = ty; }
    const rowS = y * sw;
    for (let x = 0; x < sw; x++) {
      const t = xmap[x], s = (rowS + x) << 2, t4 = t << 2;
      sum[t4] += src[s]; sum[t4 + 1] += src[s + 1]; sum[t4 + 2] += src[s + 2]; sum[t4 + 3] += src[s + 3];
      cnt[t]++;
    }
  }
  flush(cur);
  return out;
}

/* Thumbnail-sized copy of an RGBA image. */
function thumbOf(rgba, w, h, size) {
  const k = Math.min(1, size / Math.max(w, h));
  const tw = Math.max(1, Math.round(w * k)), th = Math.max(1, Math.round(h * k));
  return { width: tw, height: th, rgba: downscale(rgba, w, h, tw, th) };
}

let decodeCount = 0; // reported back so tests can check no page is decoded twice

function decodePage(index) {
  if (!pages || !pages[index]) throw new Error('Halaman tidak ditemukan.');
  decodeCount++;
  const ifd = pages[index];
  try {
    UTIF.decodeImage(buffer, ifd, allIfds);
    if (!ifd.data || !ifd.width) throw new Error('decode');
    return { rgba: toRGBA(ifd), width: ifd.width, height: ifd.height };
  } catch (e) {
    const cmp = COMPRESSION[first(ifd, 259)] || ('kode ' + first(ifd, 259));
    throw new Error('Halaman ' + (index + 1) + ' tidak bisa dibuka (kompresi: ' + cmp + ').');
  } finally {
    delete ifd.data; // free the raw pixels; we keep only the RGBA copy we return
  }
}

function fit(w, h, maxPixels) {
  if (w * h <= maxPixels) return [w, h];
  const k = Math.sqrt(maxPixels / (w * h));
  return [Math.max(1, Math.floor(w * k)), Math.max(1, Math.floor(h * k))];
}

self.onmessage = (e) => {
  const msg = e.data;
  try {
    if (msg.type === 'open') {
      self.postMessage({ id: msg.id, pages: open(msg.buffer) });
    } else if (msg.type === 'page') {
      const p = decodePage(msg.index);
      // Optional thumbnail from the same decode, so the page is not decoded twice.
      const thumb = msg.thumbSize ? thumbOf(p.rgba, p.width, p.height, msg.thumbSize) : null;
      const [tw, th] = fit(p.width, p.height, msg.maxPixels);
      const rgba = downscale(p.rgba, p.width, p.height, tw, th);
      const transfer = [rgba.buffer];
      if (thumb) transfer.push(thumb.rgba.buffer);
      self.postMessage({ id: msg.id, width: tw, height: th, origWidth: p.width, origHeight: p.height, rgba, thumb, decodes: decodeCount }, transfer);
    } else if (msg.type === 'thumb') {
      const p = decodePage(msg.index);
      const t = thumbOf(p.rgba, p.width, p.height, msg.size);
      self.postMessage({ id: msg.id, width: t.width, height: t.height, rgba: t.rgba, decodes: decodeCount }, [t.rgba.buffer]);
    } else if (msg.type === 'tiffBegin') {
      writer = new TiffConvert.TiffWriter();
      self.postMessage({ id: msg.id });
    } else if (msg.type === 'tiffAdd') {
      writer.addPage(msg.rgba, msg.width, msg.height, msg.dpi);
      self.postMessage({ id: msg.id });
    } else if (msg.type === 'tiffEnd') {
      const blob = writer.toBlob();
      writer = null;
      self.postMessage({ id: msg.id, blob });
    }
  } catch (err) {
    self.postMessage({ id: msg.id, error: (err && err.message) || String(err) });
  }
};

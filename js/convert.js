/* File writers used by the converter: PDF, TIFF (LZW) and ZIP.
 * Plain script so it can be loaded both in the page and in the worker
 * (importScripts). No dependencies; Flate data is passed in already
 * compressed by the caller. */
'use strict';

(function (root) {
  const enc = new TextEncoder();

  /* ------------------------------------------------------------------ */
  /* PDF                                                                 */
  /* ------------------------------------------------------------------ */

  /* pages: [{ image: Uint8Array, filter: 'DCTDecode'|'FlateDecode',
   *           colorSpace: 'DeviceRGB'|'DeviceGray', bpc: 8|1,
   *           width, height (pixels), widthPt, heightPt }]
   * Returns a Blob. Image data stays as separate parts (no big copy). */
  function buildPdf(pages, title) {
    const parts = [];
    const offsets = [];
    let pos = 0;
    const push = (x) => {
      const b = typeof x === 'string' ? enc.encode(x) : x;
      parts.push(b);
      pos += b.length;
    };
    const obj = (n, body) => { offsets[n] = pos; push(n + ' 0 obj\n'); body(); push('\nendobj\n'); };
    const num = (v) => (Math.round(v * 100) / 100).toString();
    const pdfString = (s) => '(' + String(s).replace(/[^\x20-\x7e]/g, '_').replace(/([\\()])/g, '\\$1') + ')';

    // Header; the 4 high bytes mark the file as binary for transfer tools.
    push(new Uint8Array([...enc.encode('%PDF-1.4\n%'), 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

    const n = pages.length;
    // 1 catalog, 2 pages, 3 info, then 3 objects per page: page, content, image.
    const pageObj = (i) => 4 + i * 3;
    obj(1, () => push('<< /Type /Catalog /Pages 2 0 R >>'));
    obj(2, () => push('<< /Type /Pages /Count ' + n + ' /Kids [' +
      pages.map((_, i) => pageObj(i) + ' 0 R').join(' ') + '] >>'));
    obj(3, () => push('<< /Producer (TIFF Viewer) /Title ' + pdfString(title || 'TIFF') + ' >>'));

    pages.forEach((p, i) => {
      const po = pageObj(i), co = po + 1, io = po + 2;
      const w = num(p.widthPt), h = num(p.heightPt);
      obj(po, () => push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + w + ' ' + h + '] ' +
        '/Resources << /XObject << /Im0 ' + io + ' 0 R >> >> /Contents ' + co + ' 0 R >>'));
      const content = 'q ' + w + ' 0 0 ' + h + ' 0 0 cm /Im0 Do Q';
      obj(co, () => { push('<< /Length ' + content.length + ' >>\nstream\n'); push(content); push('\nendstream'); });
      obj(io, () => {
        push('<< /Type /XObject /Subtype /Image /Width ' + p.width + ' /Height ' + p.height +
          ' /ColorSpace /' + p.colorSpace + ' /BitsPerComponent ' + p.bpc +
          ' /Filter /' + p.filter + ' /Length ' + p.image.length + ' >>\nstream\n');
        push(p.image);
        push('\nendstream');
      });
    });

    const count = 4 + n * 3;
    const xref = pos;
    let table = 'xref\n0 ' + count + '\n0000000000 65535 f \n';
    for (let i = 1; i < count; i++) table += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
    push(table);
    push('trailer\n<< /Size ' + count + ' /Root 1 0 R /Info 3 0 R >>\nstartxref\n' + xref + '\n%%EOF\n');
    return new Blob(parts, { type: 'application/pdf' });
  }

  /* Pack RGBA into 1-bit rows (PDF DeviceGray: 1 = white, 0 = black). */
  function packBilevel(rgba, w, h) {
    const bpl = (w + 7) >> 3, out = new Uint8Array(bpl * h);
    for (let y = 0; y < h; y++) {
      let row = y * w * 4, o = y * bpl;
      for (let x = 0; x < w; x += 8) {
        let byte = 0;
        for (let b = 0; b < 8; b++) {
          const xx = x + b;
          if (xx < w) {
            const i = row + xx * 4;
            if (rgba[i] + rgba[i + 1] + rgba[i + 2] >= 384) byte |= 0x80 >> b;
          } else {
            byte |= 0x80 >> b; // pad with white
          }
        }
        out[o + (x >> 3)] = byte;
      }
    }
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* TIFF writer: 8-bit gray/RGB(+alpha), LZW + horizontal predictor     */
  /* (the most widely supported compressed TIFF flavour).                */
  /* ------------------------------------------------------------------ */

  function lzwEncode(src) {
    let out = new Uint8Array(Math.max(1024, src.length >> 1));
    let bitBuf = 0, bitCnt = 0, op = 0;
    const write = (code, bits) => {
      bitBuf = (bitBuf << bits) | code;
      bitCnt += bits;
      while (bitCnt >= 8) {
        if (op >= out.length) { const n = new Uint8Array(out.length * 2); n.set(out); out = n; }
        bitCnt -= 8;
        out[op++] = (bitBuf >>> bitCnt) & 0xff;
      }
      bitBuf &= (1 << bitCnt) - 1;
    };
    // Code width the decoder will expect for the next code (TIFF "early change").
    const width = (next) => (next >= 2048 ? 12 : next >= 1024 ? 11 : next >= 512 ? 10 : 9);
    const CLEAR = 256, EOI = 257;
    let dict = new Map(), next = 258;
    write(CLEAR, 9);
    if (!src.length) { write(EOI, 9); }
    else {
      let w = src[0];
      for (let i = 1; i < src.length; i++) {
        const k = src[i], key = (w << 8) | k, hit = dict.get(key);
        if (hit !== undefined) { w = hit; continue; }
        write(w, width(next));
        dict.set(key, next++);
        w = k;
        if (next >= 4094) { write(CLEAR, width(next)); dict = new Map(); next = 258; }
      }
      write(w, width(next));
      write(EOI, width(next + 1));
    }
    if (bitCnt > 0) {
      if (op >= out.length) { const n = new Uint8Array(out.length + 1); n.set(out); out = n; }
      out[op++] = (bitBuf << (8 - bitCnt)) & 0xff;
    }
    return out.subarray(0, op);
  }

  class TiffWriter {
    constructor() { this.pages = []; }

    /* rgba: Uint8ClampedArray|Uint8Array, w*h*4. Compresses immediately so
     * only the compressed data is kept in memory. */
    addPage(rgba, w, h, dpi) {
      const area = w * h;
      let gray = true, alpha = false;
      for (let i = 0; i < area * 4; i += 4) {
        if (gray && (rgba[i] !== rgba[i + 1] || rgba[i] !== rgba[i + 2])) gray = false;
        if (!alpha && rgba[i + 3] !== 255) alpha = true;
        if (!gray && alpha) break;
      }
      const spp = (gray ? 1 : 3) + (alpha ? 1 : 0);
      const rowBytes = w * spp;
      const rps = Math.max(1, Math.min(h, Math.floor(65536 / rowBytes)));
      const strips = [];
      for (let y0 = 0; y0 < h; y0 += rps) {
        const rows = Math.min(rps, h - y0), buf = new Uint8Array(rows * rowBytes);
        for (let r = 0; r < rows; r++) {
          let s = (y0 + r) * w * 4, o = r * rowBytes;
          for (let x = 0; x < w; x++, s += 4) {
            if (gray) buf[o++] = rgba[s]; else { buf[o++] = rgba[s]; buf[o++] = rgba[s + 1]; buf[o++] = rgba[s + 2]; }
            if (alpha) buf[o++] = rgba[s + 3];
          }
          // Horizontal differencing (Predictor = 2), right to left.
          const base = r * rowBytes;
          for (let i = rowBytes - 1; i >= spp; i--) buf[base + i] = (buf[base + i] - buf[base + i - spp]) & 0xff;
        }
        strips.push(lzwEncode(buf));
      }
      this.pages.push({ w, h, spp, gray, alpha, rps, strips, dpi: dpi || 72 });
    }

    toBlob() {
      const pages = this.pages, total = pages.length;
      const parts = [];
      let pos = 8;
      const header = new Uint8Array(8);
      const hv = new DataView(header.buffer);
      header[0] = 0x49; header[1] = 0x49; hv.setUint16(2, 42, true); // little-endian
      parts.push(header);
      let prevNextPtr = { view: hv, at: 4 };

      pages.forEach((p, pi) => {
        // Strip data.
        const stripOffsets = [], stripCounts = [];
        for (const s of p.strips) {
          stripOffsets.push(pos); stripCounts.push(s.length);
          parts.push(s); pos += s.length;
          if (pos & 1) { parts.push(new Uint8Array(1)); pos++; }
        }
        // IFD entries (must be sorted by tag).
        const bps = new Array(p.spp).fill(8);
        const entries = [
          [254, 4, [0]],
          [256, 4, [p.w]],
          [257, 4, [p.h]],
          [258, 3, bps],
          [259, 3, [5]],                    // LZW
          [262, 3, [p.gray ? 1 : 2]],       // BlackIsZero / RGB
          [273, 4, stripOffsets],
          [277, 3, [p.spp]],
          [278, 4, [p.rps]],
          [279, 4, stripCounts],
          [282, 5, [p.dpi, 1]],
          [283, 5, [p.dpi, 1]],
          [284, 3, [1]],
          [296, 3, [2]],                    // inch
          [297, 3, [pi, total]],
          [305, 2, 'TIFF Viewer'],
          [317, 3, [2]],                    // horizontal predictor
        ];
        if (p.alpha) entries.push([338, 3, [2]]); // unassociated alpha

        const size = { 2: 1, 3: 2, 4: 4, 5: 8 };
        const count = (e) => (e[1] === 2 ? e[2].length + 1 : e[1] === 5 ? e[2].length / 2 : e[2].length);
        const ifdLen = 2 + entries.length * 12 + 4;
        let extra = 0;
        for (const e of entries) { const b = count(e) * size[e[1]]; if (b > 4) extra += b + (b & 1); }
        const ifd = new Uint8Array(ifdLen + extra), v = new DataView(ifd.buffer);
        const ifdPos = pos;
        prevNextPtr.view.setUint32(prevNextPtr.at, ifdPos, true);
        v.setUint16(0, entries.length, true);
        let ext = ifdLen;
        entries.forEach((e, k) => {
          const [tag, type, val] = e, cnt = count(e), bytes = cnt * size[type], at = 2 + k * 12;
          v.setUint16(at, tag, true); v.setUint16(at + 2, type, true); v.setUint32(at + 4, cnt, true);
          let dst = at + 8;
          if (bytes > 4) { v.setUint32(at + 8, ifdPos + ext, true); dst = ext; ext += bytes + (bytes & 1); }
          if (type === 2) { for (let i = 0; i < val.length; i++) ifd[dst + i] = val.charCodeAt(i); ifd[dst + val.length] = 0; }
          else if (type === 3) val.forEach((x, i) => v.setUint16(dst + i * 2, x, true));
          else if (type === 4) val.forEach((x, i) => v.setUint32(dst + i * 4, x, true));
          else if (type === 5) val.forEach((x, i) => v.setUint32(dst + i * 4, x, true));
        });
        parts.push(ifd);
        pos += ifd.length;
        prevNextPtr = { view: v, at: 2 + entries.length * 12 };
      });
      return new Blob(parts, { type: 'image/tiff' });
    }
  }

  /* ------------------------------------------------------------------ */
  /* ZIP (stored, no compression: JPG/PNG are already compressed)        */
  /* ------------------------------------------------------------------ */

  let crcTable = null;
  function crc32(data) {
    if (!crcTable) {
      crcTable = new Uint32Array(256);
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        crcTable[n] = c >>> 0;
      }
    }
    let c = 0xffffffff;
    for (let i = 0; i < data.length; i++) c = crcTable[(c ^ data[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  /* files: [{ name, data: Uint8Array }] -> Blob */
  function buildZip(files) {
    const parts = [], central = [];
    let pos = 0;
    const d = new Date();
    const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const dosDate = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    for (const f of files) {
      const name = enc.encode(f.name), crc = crc32(f.data), len = f.data.length;
      const lh = new Uint8Array(30 + name.length), lv = new DataView(lh.buffer);
      lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(6, 0x0800, true);
      lv.setUint16(8, 0, true); lv.setUint16(10, dosTime, true); lv.setUint16(12, dosDate, true);
      lv.setUint32(14, crc, true); lv.setUint32(18, len, true); lv.setUint32(22, len, true);
      lv.setUint16(26, name.length, true); lh.set(name, 30);
      const ch = new Uint8Array(46 + name.length), cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true); cv.setUint16(12, dosTime, true); cv.setUint16(14, dosDate, true);
      cv.setUint32(16, crc, true); cv.setUint32(20, len, true); cv.setUint32(24, len, true);
      cv.setUint16(28, name.length, true); cv.setUint32(42, pos, true); ch.set(name, 46);
      parts.push(lh, f.data);
      central.push(ch);
      pos += lh.length + len;
    }
    const cdStart = pos;
    let cdLen = 0;
    for (const c of central) { parts.push(c); cdLen += c.length; }
    const end = new Uint8Array(22), ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, files.length, true); ev.setUint16(10, files.length, true);
    ev.setUint32(12, cdLen, true); ev.setUint32(16, cdStart, true);
    parts.push(end);
    return new Blob(parts, { type: 'application/zip' });
  }

  root.TiffConvert = { buildPdf, packBilevel, TiffWriter, lzwEncode, buildZip, crc32 };
})(typeof self !== 'undefined' ? self : this);

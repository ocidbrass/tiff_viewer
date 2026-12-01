/* TIFF Viewer — main UI.
 * Decoding happens in js/decoder-worker.js; this file handles files, gestures,
 * pages, rotation, export and the PWA bits (share target, file handler). */
'use strict';

(() => {
  // iOS Safari refuses canvases above ~16.7 MP; stay under it everywhere.
  const MAX_PIXELS = 16000000;
  const THUMB_PX = Math.round(76 * Math.min(3, window.devicePixelRatio || 1));

  const $ = (id) => document.getElementById(id);
  const APP_VERSION = self.APP_VERSION || '?';
  document.querySelectorAll('[data-app-version]').forEach((n) => { n.textContent = APP_VERSION; });
  const el = {
    viewport: $('viewport'), empty: $('empty'), loading: $('loading'), loadingText: $('loading-text'),
    zoomBadge: $('zoom-badge'), toolbar: $('toolbar'), thumbs: $('thumbs'), fileName: $('file-name'),
    fileSub: $('file-sub'), pageInd: $('page-ind'), input: $('file-input'), toast: $('toast'),
    info: $('info-dialog'), infoList: $('info-list'),
    btnInfo: $('btn-info'), btnPrev: $('btn-prev'), btnNext: $('btn-next'),
    progress: $('progress'), progressBar: $('progress-bar'), btnCancel: $('btn-cancel'),
    convert: $('convert-dialog'), scope: $('scope'), convertNote: $('convert-note'),
    imageInput: $('image-input'), done: $('done-dialog'), doneTile: $('done-tile'),
    doneName: $('done-name'), doneSize: $('done-size'), btnDoneShare: $('btn-done-share'),
    btnDoneSave: $('btn-done-save'), btnDoneOpen: $('btn-done-open'),
  };
  let canvas = $('canvas');

  /* ---------------- worker RPC ---------------- */
  let worker = null, nextId = 1;
  const pending = new Map();

  function startWorker() {
    worker = new Worker('js/decoder-worker.js');
    worker.onmessage = (e) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if (e.data.error) p.reject(new Error(e.data.error)); else p.resolve(e.data);
    };
    // Usually out of memory on a huge file.
    worker.onerror = (e) => { e.preventDefault(); workerLost('Memori HP tidak cukup untuk membuka file ini.'); };
  }

  // Watchdog: a decode that never finishes (corrupt or hostile file, or a bug
  // nobody has found yet) is stopped instead of leaving the app stuck.
  let callTimeoutMs = 60000;

  /* The worker had to be replaced: fail every request, start a fresh worker
   * and return to the start screen, since the new worker no longer holds the file. */
  function workerLost(message) {
    const err = new Error(message);
    pending.forEach((p) => p.reject(err));
    pending.clear();
    worker.terminate();
    startWorker();
    if (doc) resetToStart();
    loads++; // the attempt in progress has ended (tests wait on this)
    toast(message, true);
  }

  function call(msg, transfer) {
    return new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => workerLost('File ini terlalu berat atau rusak: proses dihentikan setelah ' +
        Math.round(callTimeoutMs / 1000) + ' detik.'), callTimeoutMs);
      pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      worker.postMessage(Object.assign({ id }, msg), transfer || []);
    });
  }
  startWorker();

  /* ---------------- state ---------------- */
  let doc = null;       // { name, size, pages:[meta], index }
  let image = null;     // { w, h, origW, origH } of what is on the canvas (after rotation)
  let rotation = 0;     // 0, 90, 180, 270
  const view = { s: 1, tx: 0, ty: 0, fit: 1, atFit: true };
  let pageToken = 0;
  let loads = 0;        // finished open/page attempts (used by tests)

  function resetToStart() {
    doc = null; image = null; pageToken++;
    document.querySelectorAll('dialog[open]').forEach((d) => d.close());
    canvas.hidden = true;
    el.empty.hidden = false;
    el.toolbar.hidden = true;
    el.thumbs.hidden = true;
    el.thumbs.textContent = '';
    el.btnInfo.disabled = true;
    el.viewport.classList.remove('has-image');
    el.fileName.textContent = 'TIFF Viewer';
    el.fileSub.textContent = '';
    document.title = 'TIFF Viewer';
  }

  /* ---------------- helpers ---------------- */
  let toastTimer = 0;
  function toast(msg, isError) {
    el.toast.textContent = msg;
    el.toast.classList.toggle('error', !!isError);
    el.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.toast.hidden = true; }, isError ? 5000 : 2500);
  }

  let loadingTimer = 0;
  function setLoading(on, text) {
    clearTimeout(loadingTimer);
    if (on) {
      el.loadingText.textContent = text || 'Membuka…';
      // Avoid a flash for fast operations.
      loadingTimer = setTimeout(() => { el.loading.hidden = false; }, 120);
    } else {
      el.loading.hidden = true;
      el.progress.hidden = true;
      el.btnCancel.hidden = true;
    }
  }

  function formatBytes(n) {
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(0) + ' KB';
    return (n / 1048576).toFixed(n < 10485760 ? 1 : 0).replace('.', ',') + ' MB';
  }

  function releaseCanvas(c) { c.width = 0; c.height = 0; } // frees memory promptly on iOS

  /* ---------------- open file ---------------- */
  async function openFile(file) {
    if (!file || busy) return;
    pageToken++;
    setLoading(true, 'Membuka ' + file.name + '…');
    try {
      const buf = await file.arrayBuffer();
      const res = await call({ type: 'open', buffer: buf }, [buf]);
      doc = { name: file.name || 'gambar.tif', size: file.size, pages: res.pages, index: 0 };
      rotation = 0;
      el.fileName.textContent = doc.name;
      const n = doc.pages.length;
      el.fileSub.textContent = (n > 1 ? n + ' halaman · ' : '') + formatBytes(doc.size);
      document.title = doc.name + ' — TIFF Viewer';
      el.empty.hidden = true;
      el.toolbar.hidden = false;
      el.toolbar.classList.toggle('single-page', n === 1);
      el.btnInfo.disabled = false;
      el.viewport.classList.add('has-image');
      buildThumbs();
      await showPage(0);
    } catch (err) {
      setLoading(false);
      loads++;
      toast(err.message || 'Gagal membuka file.', true);
    }
  }

  async function showPage(index) {
    if (!doc || index < 0 || index >= doc.pages.length) return;
    const token = ++pageToken;
    doc.index = index;
    updatePageUi();
    setLoading(true, doc.pages.length > 1 ? 'Memuat halaman ' + (index + 1) + '…' : 'Membuka…');
    try {
      // Ask for this page's thumbnail too if it is still missing: one decode serves both.
      const tb = el.thumbs.children[index];
      const wantThumb = tb && tb.dataset.state !== 'done';
      const r = await call({ type: 'page', index, maxPixels: MAX_PIXELS, thumbSize: wantThumb ? THUMB_PX : 0 });
      if (r.thumb) setThumb(index, r.thumb, doc);
      decodes = r.decodes;
      if (token !== pageToken) return; // user already moved on
      const c = document.createElement('canvas');
      c.width = r.width; c.height = r.height;
      c.getContext('2d').putImageData(new ImageData(r.rgba, r.width, r.height), 0, 0);
      image = { w: r.width, h: r.height, origW: r.origWidth, origH: r.origHeight };
      swapCanvas(rotation ? rotated(c, rotation) : c);
      if (rotation % 180) { image = { w: image.h, h: image.w, origW: image.origH, origH: image.origW }; }
      fitView();
      setLoading(false);
      loads++;
      if (r.width !== r.origWidth) toast('Gambar sangat besar, ditampilkan diperkecil agar muat di memori HP.');
    } catch (err) {
      if (token !== pageToken) return;
      setLoading(false);
      loads++;
      toast(err.message, true);
    }
  }

  function swapCanvas(next) {
    next.id = 'canvas';
    canvas.replaceWith(next);
    if (canvas !== next) releaseCanvas(canvas);
    canvas = next;
    canvas.hidden = false;
  }

  function rotated(src, deg) {
    const c = document.createElement('canvas');
    const swap = deg % 180 !== 0;
    c.width = swap ? src.height : src.width;
    c.height = swap ? src.width : src.height;
    const ctx = c.getContext('2d');
    ctx.translate(c.width / 2, c.height / 2);
    ctx.rotate(deg * Math.PI / 180);
    ctx.drawImage(src, -src.width / 2, -src.height / 2);
    if (src !== canvas) releaseCanvas(src);
    return c;
  }

  function rotate(delta) {
    if (!image) return;
    rotation = (rotation + delta + 360) % 360;
    swapCanvas(rotated(canvas, (delta + 360) % 360));
    image = { w: image.h, h: image.w, origW: image.origH, origH: image.origW };
    fitView();
  }

  function updatePageUi() {
    const n = doc.pages.length;
    el.pageInd.textContent = (doc.index + 1) + ' / ' + n;
    el.btnPrev.disabled = doc.index === 0;
    el.btnNext.disabled = doc.index === n - 1;
    el.thumbs.querySelectorAll('.thumb').forEach((t, i) => {
      const on = i === doc.index;
      t.classList.toggle('active', on);
      if (on) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current');
    });
    const active = el.thumbs.children[doc.index];
    if (active && !el.thumbs.hidden) active.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
  }

  /* ---------------- thumbnails (lazy, background) ---------------- */
  let thumbQueue = [], thumbBusy = false, thumbDoc = null, thumbsMade = 0, decodes = 0;

  function buildThumbs() {
    el.thumbs.textContent = '';
    thumbQueue = [];
    thumbDoc = doc;
    const n = doc.pages.length;
    if (n < 2) { el.thumbs.hidden = true; return; }
    for (let i = 0; i < n; i++) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'thumb';
      b.setAttribute('aria-label', 'Halaman ' + (i + 1));
      b.innerHTML = '<span>' + (i + 1) + '</span>';
      b.addEventListener('click', () => showPage(i));
      el.thumbs.appendChild(b);
    }
    el.thumbs.hidden = false;
    queueVisibleThumbs();
  }

  function queueVisibleThumbs() {
    if (!doc || el.thumbs.hidden) return;
    const box = el.thumbs.getBoundingClientRect();
    [...el.thumbs.children].forEach((b, i) => {
      if (b.dataset.state) return;
      const r = b.getBoundingClientRect();
      if (r.right >= box.left - 200 && r.left <= box.right + 200) {
        b.dataset.state = 'queued';
        thumbQueue.push(i);
      }
    });
    setTimeout(pumpThumbs, 0); // let a page request issued in the same tick go first
  }

  function setThumb(i, r, forDoc) {
    const b = el.thumbs.children[i];
    if (forDoc !== doc || !b || b.dataset.state === 'done') return;
    const c = document.createElement('canvas');
    c.width = r.width; c.height = r.height;
    c.getContext('2d').putImageData(new ImageData(r.rgba, r.width, r.height), 0, 0);
    b.prepend(c);
    b.dataset.state = 'done';
    thumbsMade++;
  }

  async function pumpThumbs() {
    if (thumbBusy || !thumbQueue.length) return;
    // Let the page the user is waiting for go first.
    if (pending.size) { setTimeout(pumpThumbs, 150); return; }
    thumbBusy = true;
    const i = thumbQueue.shift(), forDoc = thumbDoc;
    const b0 = el.thumbs.children[i];
    if (b0 && b0.dataset.state === 'done') { thumbBusy = false; pumpThumbs(); return; } // made with its page
    try {
      const r = await call({ type: 'thumb', index: i, size: THUMB_PX });
      decodes = r.decodes;
      setThumb(i, r, forDoc);
    } catch (_) { /* leave the numbered placeholder */ }
    thumbBusy = false;
    pumpThumbs();
  }

  el.thumbs.addEventListener('scroll', () => queueVisibleThumbs(), { passive: true });

  /* ---------------- view transform ---------------- */
  function vpSize() { return { w: el.viewport.clientWidth, h: el.viewport.clientHeight }; }

  function fitScale() {
    const v = vpSize();
    return Math.min(v.w / image.w, v.h / image.h);
  }
  function limits() {
    const f = view.fit;
    return { min: Math.min(f, 1) * 0.5, max: Math.max(f * 4, 12) };
  }

  function clamp() {
    const v = vpSize(), w = image.w * view.s, h = image.h * view.s;
    view.tx = w <= v.w ? (v.w - w) / 2 : Math.min(0, Math.max(v.w - w, view.tx));
    view.ty = h <= v.h ? (v.h - h) / 2 : Math.min(0, Math.max(v.h - h, view.ty));
  }

  function apply() {
    canvas.style.transform = 'translate(' + view.tx + 'px,' + view.ty + 'px) scale(' + view.s + ')';
    canvas.classList.toggle('pixelated', view.s >= 2.5);
  }

  let badgeTimer = 0;
  function showZoom() {
    const pct = Math.round(view.s * (image.w / image.origW) * 100);
    el.zoomBadge.textContent = pct + '%';
    el.zoomBadge.hidden = false;
    clearTimeout(badgeTimer);
    badgeTimer = setTimeout(() => { el.zoomBadge.hidden = true; }, 900);
  }

  function fitView() {
    if (!image) return;
    view.fit = fitScale();
    view.s = view.fit;
    view.atFit = true;
    clamp();
    apply();
  }

  function zoomAt(s, px, py, animate) {
    const l = limits();
    s = Math.min(l.max, Math.max(l.min, s));
    const tx = px - (px - view.tx) * s / view.s;
    const ty = py - (py - view.ty) * s / view.s;
    if (animate) return animateTo(s, tx, ty);
    view.s = s; view.tx = tx; view.ty = ty;
    view.atFit = Math.abs(s - view.fit) < 1e-3;
    clamp(); apply(); showZoom();
  }

  let anim = 0;
  function animateTo(s, tx, ty) {
    cancelAnimationFrame(anim);
    const from = { s: view.s, tx: view.tx, ty: view.ty };
    // Work out the clamped target first so the animation ends where it rests.
    view.s = s; view.tx = tx; view.ty = ty; clamp();
    const to = { s: view.s, tx: view.tx, ty: view.ty };
    view.atFit = Math.abs(s - view.fit) < 1e-3;
    Object.assign(view, from);
    const t0 = performance.now(), dur = 220;
    const step = (now) => {
      const k = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - k, 3);
      view.s = from.s + (to.s - from.s) * e;
      view.tx = from.tx + (to.tx - from.tx) * e;
      view.ty = from.ty + (to.ty - from.ty) * e;
      apply();
      if (k < 1) anim = requestAnimationFrame(step); else showZoom();
    };
    anim = requestAnimationFrame(step);
  }

  new ResizeObserver(() => {
    if (!image) return;
    const wasFit = view.atFit;
    view.fit = fitScale();
    if (wasFit) fitView(); else { clamp(); apply(); }
  }).observe(el.viewport);

  /* ---------------- gestures ---------------- */
  const pointers = new Map();
  let gesture = null;     // { type:'pan'|'pinch', ... }
  let lastTap = null;

  function local(e) {
    const r = el.viewport.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  function beginGesture() {
    const pts = [...pointers.values()];
    if (pts.length >= 2) {
      const [a, b] = pts;
      gesture = {
        type: 'pinch', moved: true,
        dist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
        mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        s: view.s, tx: view.tx, ty: view.ty,
      };
    } else if (pts.length === 1) {
      const p = pts[0];
      gesture = {
        type: 'pan', start: { x: p.x, y: p.y }, tx: view.tx, ty: view.ty,
        t: performance.now(), moved: gesture ? gesture.moved : false,
        multi: gesture ? gesture.multi || gesture.type === 'pinch' : false,
      };
    } else {
      gesture = null;
    }
  }

  el.viewport.addEventListener('pointerdown', (e) => {
    if (!image || e.target.closest('.empty')) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    cancelAnimationFrame(anim);
    try { el.viewport.setPointerCapture(e.pointerId); } catch (_) { /* synthetic or stale pointer */ }
    pointers.set(e.pointerId, local(e));
    if (pointers.size === 1) gesture = null;
    beginGesture();
    el.viewport.classList.add('dragging');
  });

  el.viewport.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId) || !gesture) return;
    pointers.set(e.pointerId, local(e));
    const pts = [...pointers.values()];
    if (gesture.type === 'pinch' && pts.length >= 2) {
      const [a, b] = pts;
      const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const l = limits();
      const s = Math.min(l.max, Math.max(l.min, gesture.s * dist / gesture.dist));
      const ix = (gesture.mid.x - gesture.tx) / gesture.s, iy = (gesture.mid.y - gesture.ty) / gesture.s;
      view.s = s; view.tx = mid.x - ix * s; view.ty = mid.y - iy * s;
      view.atFit = false;
      clamp(); apply(); showZoom();
    } else if (gesture.type === 'pan') {
      const p = pts[0], dx = p.x - gesture.start.x, dy = p.y - gesture.start.y;
      if (Math.abs(dx) + Math.abs(dy) > 6) gesture.moved = true;
      view.tx = gesture.tx + dx; view.ty = gesture.ty + dy;
      clamp(); apply();
    }
  });

  function endPointer(e) {
    if (!pointers.has(e.pointerId)) return;
    const p = local(e);
    pointers.delete(e.pointerId);
    const g = gesture;
    if (pointers.size === 0) {
      el.viewport.classList.remove('dragging');
      gesture = null;
      if (!g) return;
      if (g.type === 'pinch' || g.multi) {
        if (view.s < view.fit) animateTo(view.fit, view.tx, view.ty);
        view.atFit = Math.abs(view.s - view.fit) < 0.02 * view.fit;
        return;
      }
      const dx = p.x - g.start.x, dy = p.y - g.start.y, dt = performance.now() - g.t;
      // Swipe left/right to change page while the whole page is in view.
      if (doc && doc.pages.length > 1 && view.s <= view.fit * 1.02 &&
          Math.abs(dx) > 60 && Math.abs(dx) > 1.5 * Math.abs(dy) && dt < 700) {
        showPage(doc.index + (dx < 0 ? 1 : -1));
        return;
      }
      if (!g.moved && dt < 300) handleTap(p, e.pointerType);
    } else {
      beginGesture(); // pinch -> pan with remaining finger
    }
  }
  el.viewport.addEventListener('pointerup', endPointer);
  el.viewport.addEventListener('pointercancel', endPointer);

  function handleTap(p, type) {
    const now = performance.now();
    if (lastTap && now - lastTap.t < 320 && Math.hypot(p.x - lastTap.x, p.y - lastTap.y) < 40) {
      lastTap = null;
      if (view.s > view.fit * 1.05) animateTo(view.fit, 0, 0); // clamp recentres
      else zoomAt(Math.max(view.fit * 2.5, Math.min(1, view.fit * 6)), p.x, p.y, true);
    } else {
      lastTap = { t: now, x: p.x, y: p.y, type };
    }
  }

  el.viewport.addEventListener('wheel', (e) => {
    if (!image) return;
    e.preventDefault();
    const p = local(e);
    const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    zoomAt(view.s * Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0015)), p.x, p.y);
  }, { passive: false });

  // Stop iOS Safari's own page pinch-zoom from fighting ours.
  document.addEventListener('gesturestart', (e) => e.preventDefault());

  /* ---------------- convert / save ---------------- */
  const coarse = matchMedia('(pointer: coarse)').matches;
  let busy = false, cancelled = false, scope = 'page';

  // File names come from outside (picker, share sheet): keep them to a safe
  // plain name before using them for downloads and ZIP entries.
  const baseOf = (name) => String(name || '').replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, '_')
    .replace(/^[.\s_]+|[.\s]+$/g, '').slice(0, 100) || 'gambar';
  const pad = (i, n) => String(i).padStart(String(n).length, '0');

  function toBlob(c, type, quality) {
    return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('Gagal membuat file ' + type.split('/')[1].toUpperCase() + '.'))), type, quality));
  }

  // JPEG has no transparency: put the page on white instead of black.
  function onWhite(c) {
    const o = document.createElement('canvas');
    o.width = c.width; o.height = c.height;
    const x = o.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(0, 0, o.width, o.height); x.drawImage(c, 0, 0);
    return o;
  }

  async function deflate(bytes) {
    if (typeof CompressionStream === 'undefined') return null; // older iOS: caller falls back to JPEG
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  /* Decoded page as a canvas with the view rotation applied. */
  async function renderPage(i) {
    if (i === doc.index && image) return { canvas, origW: image.origW, origH: image.origH, owned: false };
    const r = await call({ type: 'page', index: i, maxPixels: MAX_PIXELS });
    let c = document.createElement('canvas');
    c.width = r.width; c.height = r.height;
    c.getContext('2d').putImageData(new ImageData(r.rgba, r.width, r.height), 0, 0);
    let ow = r.origWidth, oh = r.origHeight;
    if (rotation) { c = rotated(c, rotation); if (rotation % 180) { const t = ow; ow = oh; oh = t; } }
    return { canvas: c, origW: ow, origH: oh, owned: true };
  }

  function startBusy(text) {
    busy = true; cancelled = false;
    setLoading(true, text);
    el.btnCancel.hidden = false;
  }
  function stopBusy() { busy = false; setLoading(false); }
  function step(text, done, total) {
    el.loadingText.textContent = text;
    el.progress.hidden = false;
    el.progressBar.style.width = (100 * done / total).toFixed(1) + '%';
    if (cancelled) throw new Error('cancelled');
  }

  async function convert(fmt) {
    if (!doc || !image || busy) return;
    el.convert.close();
    const indexes = scope === 'all' ? doc.pages.map((_, i) => i) : [doc.index];
    const total = indexes.length, base = baseOf(doc.name), multi = doc.pages.length > 1;
    startBusy('Menyiapkan…');
    try {
      const pdfPages = [], files = [];
      for (let k = 0; k < total; k++) {
        const i = indexes[k];
        step(total > 1 ? 'Mengonversi halaman ' + (k + 1) + ' dari ' + total + '…' : 'Mengonversi…', k, total);
        const r = await renderPage(i);
        const c = r.canvas;
        try {
          if (fmt === 'pdf') pdfPages.push(await pdfPage(i, r));
          else {
            const type = fmt === 'png' ? 'image/png' : 'image/jpeg';
            const src = fmt === 'png' ? c : onWhite(c);
            const blob = await toBlob(src, type, 0.9);
            if (src !== c) releaseCanvas(src);
            const name = base + (multi ? '-hal' + pad(i + 1, doc.pages.length) : '') + '.' + fmt;
            files.push(new File([blob], name, { type }));
          }
        } finally {
          if (r.owned) releaseCanvas(c);
        }
      }
      step('Menyelesaikan…', total, total);
      if (fmt === 'pdf') {
        const suffix = multi && total === 1 ? '-hal' + (doc.index + 1) : '';
        const blob = TiffConvert.buildPdf(pdfPages, doc.name);
        files.push(new File([blob], base + suffix + '.pdf', { type: 'application/pdf' }));
      }
      stopBusy();
      showDone(files, { fmt, zipName: base + '-' + fmt + '.zip' });
    } catch (err) {
      stopBusy();
      if (err.message !== 'cancelled') toast(err.message || 'Konversi gagal.', true);
      else toast('Konversi dibatalkan.');
    }
  }

  async function pdfPage(i, r) {
    const m = doc.pages[i], c = r.canvas;
    let dx = m.xdpi, dy = m.ydpi;
    if (rotation % 180) { const t = dx; dx = dy; dy = t; }
    let wPt, hPt;
    if (dx >= 30 && dy >= 30) { wPt = r.origW / dx * 72; hPt = r.origH / dy * 72; }
    else { const k = 842 / Math.max(r.origW, r.origH); wPt = r.origW * k; hPt = r.origH * k; } // unknown DPI: A4-sized
    const cap = 14400 / Math.max(wPt, hPt); // PDF page size limit (200 inch)
    if (cap < 1) { wPt *= cap; hPt *= cap; }
    const page = { width: c.width, height: c.height, widthPt: wPt, heightPt: hPt };
    // Black-and-white scans: keep them sharp and small as 1-bit Flate.
    if (m.bitsPerSample === 1 && m.samples === 1 && c.width * c.height === r.origW * r.origH) {
      const rgba = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      const packed = await deflate(TiffConvert.packBilevel(rgba, c.width, c.height));
      if (packed) return Object.assign(page, { image: packed, filter: 'FlateDecode', colorSpace: 'DeviceGray', bpc: 1 });
    }
    const w = onWhite(c);
    const jpg = new Uint8Array(await (await toBlob(w, 'image/jpeg', 0.9)).arrayBuffer());
    releaseCanvas(w);
    return Object.assign(page, { image: jpg, filter: 'DCTDecode', colorSpace: 'DeviceRGB', bpc: 8 });
  }

  /* ---------------- images -> TIFF ---------------- */
  const isTiffFile = (f) => /\.tiff?$/i.test(f.name) || f.type === 'image/tiff';
  const isImageFile = (f) => (f.type && f.type.startsWith('image/')) || /\.(jpe?g|png|webp|gif|bmp|heic|heif|avif)$/i.test(f.name);

  async function imagePixels(file) {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode(); // <img> applies EXIF orientation, like the phone's gallery
      let w = img.naturalWidth, h = img.naturalHeight;
      if (w * h > MAX_PIXELS) { const k = Math.sqrt(MAX_PIXELS / (w * h)); w = Math.floor(w * k); h = Math.floor(h * k); }
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      const x = c.getContext('2d');
      x.drawImage(img, 0, 0, w, h);
      const rgba = x.getImageData(0, 0, w, h).data;
      releaseCanvas(c);
      return { rgba, w, h };
    } catch (_) {
      const heic = /\.(heic|heif)$/i.test(file.name) || /hei[cf]/.test(file.type);
      throw new Error('"' + file.name + '" tidak bisa dibaca sebagai gambar' +
        (heic ? ' (foto HEIC hanya bisa dibuka di iPhone/Safari; ubah ke JPG dulu).' : '.'));
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function makeTiff(list) {
    const files = [...list].filter(isImageFile);
    if (!files.length || busy) return;
    if (el.convert.open) el.convert.close();
    const total = files.length;
    startBusy('Menyiapkan…');
    try {
      await call({ type: 'tiffBegin' });
      for (let k = 0; k < total; k++) {
        step(total > 1 ? 'Membuat TIFF: gambar ' + (k + 1) + ' dari ' + total + '…' : 'Membuat TIFF…', k, total);
        const p = await imagePixels(files[k]);
        await call({ type: 'tiffAdd', rgba: p.rgba, width: p.w, height: p.h, dpi: 72 }, [p.rgba.buffer]);
      }
      step('Menyelesaikan…', total, total);
      const { blob } = await call({ type: 'tiffEnd' });
      const name = total === 1 ? baseOf(files[0].name) + '.tif' : 'gabungan-' + total + '-halaman.tif';
      stopBusy();
      showDone([new File([blob], name, { type: 'image/tiff' })], { fmt: 'tif', openable: true });
    } catch (err) {
      stopBusy();
      if (err.message !== 'cancelled') toast(err.message || 'Gagal membuat TIFF.', true);
      else toast('Dibatalkan.');
    }
  }

  /* ---------------- result sheet ---------------- */
  let result = null; // { files, zipName, openable }

  function showDone(files, opt) {
    result = { files, zipName: opt.zipName, openable: !!opt.openable };
    const size = files.reduce((a, f) => a + f.size, 0);
    const label = { pdf: 'PDF', jpg: 'JPG', png: 'PNG', tif: 'TIFF' }[opt.fmt];
    el.doneTile.className = 'fmt-tile ' + opt.fmt;
    el.doneTile.textContent = label;
    el.doneName.textContent = files.length === 1 ? files[0].name : files.length + ' file ' + label;
    el.doneSize.textContent = formatBytes(size) + (files.length > 1 ? ' · disimpan sebagai 1 file ZIP' : '');
    const canShare = coarse && navigator.canShare && navigator.canShare({ files });
    el.btnDoneShare.hidden = !canShare;
    el.btnDoneSave.className = canShare ? 'secondary' : 'primary';
    el.btnDoneOpen.hidden = !result.openable;
    el.done.showModal();
  }

  async function shareResult() {
    if (!result) return;
    try {
      await navigator.share({ files: result.files });
      el.done.close();
    } catch (err) {
      if (err.name !== 'AbortError') toast('Tidak bisa membagikan. Coba "Simpan ke perangkat".', true);
    }
  }

  async function saveResult() {
    if (!result) return;
    const fs = result.files;
    if (fs.length === 1) download(fs[0]);
    else {
      const parts = [];
      for (const f of fs) parts.push({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) });
      download(new File([TiffConvert.buildZip(parts)], result.zipName, { type: 'application/zip' }));
    }
    el.done.close();
  }

  function download(file) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(file);
    a.download = file.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    toast('Disimpan sebagai ' + file.name);
  }

  function openConvert() {
    if (!doc || !image || busy) return;
    const n = doc.pages.length;
    el.scope.hidden = n < 2;
    if (n < 2) scope = 'page';
    $('scope-all').textContent = 'Semua halaman (' + n + ')';
    el.scope.querySelectorAll('[data-scope]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.scope === scope)));
    $('pdf-desc').textContent = scope === 'all' && n > 1
      ? 'Semua ' + n + ' halaman jadi satu dokumen PDF'
      : 'Dokumen, mudah dikirim lewat WA/email';
    const notes = [];
    if (rotation) notes.push('Rotasi ' + rotation + '° ikut diterapkan.');
    const idx = scope === 'all' ? doc.pages.map((_, i) => i) : [doc.index];
    if (idx.some((i) => doc.pages[i].width * doc.pages[i].height > MAX_PIXELS)) notes.push('Halaman yang sangat besar diperkecil agar muat di memori HP.');
    el.convertNote.textContent = notes.join(' ');
    el.convertNote.hidden = !notes.length;
    if (!el.convert.open) el.convert.showModal();
  }

  /* ---------------- share this app ---------------- */
  async function shareApp() {
    const url = new URL('./', location.href).href; // app home, without any file or query
    const data = {
      title: 'TIFF Viewer',
      text: 'TIFF Viewer: buka & konversi file TIFF di HP (PDF, JPG, PNG). Gratis, bisa offline, file tidak diunggah ke mana pun.',
      url,
    };
    if (navigator.share && (!navigator.canShare || navigator.canShare(data))) {
      try { await navigator.share(data); return; }
      catch (err) { if (err.name === 'AbortError') return; } // otherwise fall back to copying
    }
    try {
      await navigator.clipboard.writeText(url);
    } catch (_) {
      const t = document.createElement('textarea');
      t.value = url;
      t.setAttribute('readonly', '');
      t.style.position = 'fixed';
      t.style.opacity = '0';
      document.body.appendChild(t);
      t.select();
      document.execCommand('copy');
      t.remove();
    }
    toast('Link aplikasi disalin: ' + url);
  }

  /* ---------------- licenses ---------------- */
  let licensesLoaded = false;

  /* License files are hard-wrapped at ~80 columns, which breaks lines raggedly
   * on a phone. Re-join the lines of each paragraph; keep separators and
   * numbered lists as they are. */
  function reflow(text) {
    return text.replace(/\r\n?/g, '\n').trim().split(/\n\s*\n/).map((para) => {
      const lines = para.split('\n');
      const keep = lines.some((l) => /^\s*[=\-]{5,}\s*$/.test(l)) ||
        lines.filter((l) => /^\s*\d+\.\s/.test(l)).length >= 2;
      return keep ? para : lines.map((l) => l.trim()).join(' ');
    }).join('\n\n');
  }
  async function showLicenses(e) {
    if (e) e.preventDefault(); // shown in-app: works offline and stays inside the installed app
    const dlg = $('license-dialog');
    if (el.info.open) el.info.close();
    dlg.showModal();
    dlg.querySelector('.license-body').scrollTop = 0;
    if (licensesLoaded) return;
    const load = async (url, target) => {
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error(res.status);
        $(target).textContent = reflow(await res.text());
        return true;
      } catch (_) {
        $(target).textContent = 'Tidak bisa memuat teks lisensi. Sambungkan ke internet lalu coba lagi.';
        return false;
      }
    };
    const ok = await Promise.all([load('LICENSE', 'license-app'), load('THIRD_PARTY_NOTICES.txt', 'license-third')]);
    licensesLoaded = ok.every(Boolean);
  }
  document.querySelectorAll('[data-licenses]').forEach((a) => a.addEventListener('click', showLicenses));
  $('btn-license-close').addEventListener('click', () => $('license-dialog').close());
  $('license-dialog').addEventListener('click', (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });

  /* ---------------- info sheet ---------------- */
  function showInfo() {
    if (!doc) return;
    const m = doc.pages[doc.index];
    const bits = m.bitsPerSample === 1 ? '1 bit (hitam-putih)'
      : m.bitsPerSample + ' bit' + (m.samples > 1 ? ' × ' + m.samples + ' kanal' : '');
    const rows = [
      ['Nama file', doc.name],
      ['Ukuran file', formatBytes(doc.size)],
      ['Halaman', (doc.index + 1) + ' dari ' + doc.pages.length],
      ['Dimensi', m.width + ' × ' + m.height + ' px'],
      ['Warna', m.photometric],
      ['Kedalaman', bits],
      ['Kompresi', m.compression],
      ['Resolusi', m.dpi ? m.dpi + ' DPI' : null],
      ['Nama halaman', m.pageName],
      ['Deskripsi', m.description],
      ['Kamera/alat', [m.make, m.model].filter(Boolean).join(' ') || null],
      ['Software', m.software],
      ['Tanggal', m.dateTime],
      ['Rotasi tampilan', rotation ? rotation + '°' : null],
      ['Versi aplikasi', APP_VERSION],
    ];
    el.infoList.textContent = '';
    for (const [k, v] of rows) {
      if (v == null || v === '') continue;
      const dt = document.createElement('dt'); dt.textContent = k;
      const dd = document.createElement('dd'); dd.textContent = v;
      el.infoList.append(dt, dd);
    }
    if (image && image.w * image.h < image.origW * image.origH) {
      const note = document.createElement('p');
      note.className = 'note';
      const w = rotation % 180 ? image.h : image.w, h = rotation % 180 ? image.w : image.h;
      note.textContent = 'Halaman ini ditampilkan diperkecil menjadi ' + w + ' × ' + h + ' px agar muat di memori HP. Hasil konversi juga berukuran ini.';
      el.infoList.append(note);
    }
    el.info.showModal();
  }
  el.info.addEventListener('click', (e) => { if (e.target === el.info) el.info.close(); });

  /* ---------------- wiring ---------------- */
  const pick = () => { el.input.value = ''; el.input.click(); };
  $('btn-open').addEventListener('click', pick);
  $('btn-open-big').addEventListener('click', pick);
  el.input.addEventListener('change', () => { const f = el.input.files[0]; el.input.value = ''; openFile(f); });
  el.btnPrev.addEventListener('click', () => doc && showPage(doc.index - 1));
  el.btnNext.addEventListener('click', () => doc && showPage(doc.index + 1));
  $('btn-pages').addEventListener('click', () => {
    if (!doc || doc.pages.length < 2) return;
    el.thumbs.hidden = !el.thumbs.hidden;
    if (!el.thumbs.hidden) { updatePageUi(); queueVisibleThumbs(); }
  });
  $('btn-rotl').addEventListener('click', () => rotate(-90));
  $('btn-rotr').addEventListener('click', () => rotate(90));
  $('btn-fit').addEventListener('click', () => {
    if (!image) return;
    view.fit = fitScale();
    animateTo(view.fit, 0, 0);
  });
  $('btn-convert').addEventListener('click', openConvert);
  $('btn-convert-close').addEventListener('click', () => el.convert.close());
  el.scope.addEventListener('click', (e) => {
    const b = e.target.closest('[data-scope]');
    if (b) { scope = b.dataset.scope; openConvert(); }
  });
  el.convert.querySelectorAll('[data-fmt]').forEach((b) => b.addEventListener('click', () => convert(b.dataset.fmt)));
  const pickImages = () => { el.imageInput.value = ''; el.imageInput.click(); };
  $('btn-make-tiff').addEventListener('click', pickImages);
  $('btn-make-tiff-2').addEventListener('click', pickImages);
  el.imageInput.addEventListener('change', () => { const l = [...el.imageInput.files]; el.imageInput.value = ''; makeTiff(l); });
  el.btnCancel.addEventListener('click', () => { cancelled = true; el.loadingText.textContent = 'Membatalkan…'; });
  el.btnDoneShare.addEventListener('click', shareResult);
  el.btnDoneSave.addEventListener('click', saveResult);
  el.btnDoneOpen.addEventListener('click', () => {
    const f = result && result.files[0];
    el.done.close();
    if (f) openFile(f);
  });
  $('btn-done-close').addEventListener('click', () => el.done.close());
  [el.convert, el.done].forEach((d) => d.addEventListener('click', (e) => { if (e.target === d) d.close(); }));
  el.btnInfo.addEventListener('click', showInfo);
  $('btn-share-app').addEventListener('click', shareApp);
  $('btn-info-close').addEventListener('click', () => el.info.close());

  document.addEventListener('keydown', (e) => {
    if (document.querySelector('dialog[open]') || busy) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') { e.preventDefault(); pick(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey || !image) return;
    const v = vpSize();
    switch (e.key) {
      case 'ArrowLeft': case 'PageUp': if (doc) showPage(doc.index - 1); break;
      case 'ArrowRight': case 'PageDown': if (doc) showPage(doc.index + 1); break;
      case '+': case '=': zoomAt(view.s * 1.25, v.w / 2, v.h / 2); break;
      case '-': case '_': zoomAt(view.s / 1.25, v.w / 2, v.h / 2); break;
      case '0': fitView(); break;
      case 'r': rotate(90); break;
      case 'R': rotate(-90); break;
      default: return;
    }
    e.preventDefault();
  });

  // Drag & drop (desktop / tablets).
  ['dragenter', 'dragover'].forEach((t) => el.viewport.addEventListener(t, (e) => {
    e.preventDefault(); el.viewport.classList.add('drop-over');
  }));
  ['dragleave', 'drop'].forEach((t) => el.viewport.addEventListener(t, () => el.viewport.classList.remove('drop-over')));
  el.viewport.addEventListener('drop', (e) => {
    e.preventDefault();
    const list = e.dataTransfer ? [...e.dataTransfer.files] : [];
    if (!list.length) return;
    if (isTiffFile(list[0]) || !isImageFile(list[0])) openFile(list[0]); // non-images get the "not a TIFF" message
    else makeTiff(list);
  });
  if (matchMedia('(pointer: coarse)').matches) $('drop-hint').hidden = true;

  /* ---------------- PWA ---------------- */
  // Desktop Chrome/Edge: "Open with TIFF Viewer" after installing.
  if ('launchQueue' in window) {
    window.launchQueue.setConsumer(async (params) => {
      if (params.files && params.files.length) openFile(await params.files[0].getFile());
    });
  }

  // Android: file arrived through the share sheet (stored by sw.js).
  async function takeSharedFile() {
    if (!new URLSearchParams(location.search).has('share-target')) return;
    history.replaceState(null, '', location.pathname);
    try {
      const cache = await caches.open('tiff-viewer-shared');
      const res = await cache.match('shared-file');
      if (!res) { toast('File yang dibagikan tidak ditemukan. Coba bagikan lagi.', true); return; }
      const name = decodeURIComponent(res.headers.get('X-File-Name') || 'dibagikan.tif');
      const blob = await res.blob();
      await cache.delete('shared-file');
      openFile(new File([blob], name, { type: blob.type }));
    } catch (err) {
      toast('Gagal menerima file yang dibagikan.', true);
    }
  }
  takeSharedFile();

  // updateViaCache 'none': update checks always ask the server for sw.js and
  // js/version.js. Otherwise a release that only raises the version could wait
  // up to 10 minutes (GitHub Pages' browser-cache time) before phones see it.
  if ('serviceWorker' in navigator && window.isSecureContext) {
    // A new version took over (an update, not the first install): show it.
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController) return;
      if (!doc && !busy) location.reload(); // nothing open yet: switch now
      else toast('Versi baru aplikasi sudah terpasang. Tutup lalu buka lagi untuk memakainya.');
    });
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => { /* offline mode unavailable */ });
    });
  }

  // Exposed for automated tests only.
  window.__tiffViewer = { openFile, setCallTimeout: (ms) => { callTimeoutMs = ms; }, baseOf, get state() { return { doc, image, rotation, loads, thumbsMade, decodes, view: Object.assign({}, view) }; } };
})();

/* End-to-end test in headless Chromium with phone emulation.
 *   python3 tests/make_samples.py
 *   node tests/e2e.cjs
 * Starts a local static server, opens every fixture, checks pixels, gestures,
 * page navigation, rotation, the info sheet and PNG export, and saves
 * screenshots to tests/out/. */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium, devices } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const FIX = path.join(__dirname, 'fixtures');
const OUT = path.join(__dirname, 'out');
fs.mkdirSync(OUT, { recursive: true });

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png',
  '.webmanifest': 'application/manifest+json', '.tif': 'image/tiff', '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml' }; // same types GitHub Pages sends
const server = http.createServer((req, res) => {
  const p = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  const file = fs.existsSync(p) && fs.statSync(p).isDirectory() ? path.join(p, 'index.html') : p;
  if (!file.startsWith(ROOT) || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});

let failures = 0;
const outputs = []; // converted files checked by tests/verify_outputs.py
function check(cond, msg) {
  console.log((cond ? '  ok   ' : '  FAIL ') + msg);
  if (!cond) failures++;
}

async function openFixture(page, name) {
  const before = await page.evaluate(() => window.__tiffViewer.state.loads);
  await page.setInputFiles('#file-input', path.join(FIX, name));
  await page.waitForFunction((n) => window.__tiffViewer.state.loads > n, before, { timeout: 20000 });
}
async function waitPage(page, label) {
  await page.waitForFunction((l) => document.querySelector('#page-ind').textContent === l &&
    document.querySelector('#loading').hidden && window.__tiffViewer.state.doc.index + 1 === +l.split(' ')[0], label);
  await page.waitForTimeout(50);
}

/* Read a pixel of the decoded canvas at fractional position (fx, fy). */
function pixel(page, fx, fy) {
  return page.evaluate(([fx, fy]) => {
    const c = document.querySelector('#canvas');
    const d = c.getContext('2d').getImageData(Math.floor(c.width * fx), Math.floor(c.height * fy), 1, 1).data;
    return [d[0], d[1], d[2]];
  }, [fx, fy]);
}
const near = (a, b, tol = 40) => a.every((v, i) => Math.abs(v - b[i]) <= tol);

(async () => {
  await new Promise((r) => server.listen(0, r));
  const base = 'http://localhost:' + server.address().port + '/';
  const browser = await chromium.launch();

  for (const devName of ['Pixel 7', 'iPhone 14']) {
    console.log('\n== ' + devName + ' ==');
    const ctx = await browser.newContext({ ...devices[devName], acceptDownloads: true, permissions: ['clipboard-read', 'clipboard-write'] });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (/Content Security Policy/i.test(m.text())) errors.push('CSP: ' + m.text()); });
    await page.goto(base);
    const slug = devName.replace(/\s+/g, '-').toLowerCase();
    await page.screenshot({ path: path.join(OUT, slug + '-0-empty.png') });

    // Content Security Policy is active: an injected inline script is blocked and the
    // browser reports the violation. (eval cannot be tested from here: Playwright's own
    // evaluate() runs through the debugger, which CSP does not apply to.)
    const csp = await page.evaluate(() => new Promise((resolve) => {
      window.__injected = false;
      document.addEventListener('securitypolicyviolation', (ev) => resolve({ blocked: ev.violatedDirective, injected: window.__injected }), { once: true });
      const sc = document.createElement('script'); sc.textContent = 'window.__injected = true'; document.body.appendChild(sc);
      setTimeout(() => resolve({ blocked: null, injected: window.__injected }), 1000);
    }));
    errors.splice(0); // the blocked attempt above is an expected CSP report
    check(/^script-src/.test(csp.blocked || '') && csp.injected === false, 'CSP blocks injected inline scripts ' + JSON.stringify(csp));

    // App version: one source (js/version.js), shown on the start screen.
    const VERSION = fs.readFileSync(path.join(ROOT, 'js/version.js'), 'utf8').match(/APP_VERSION = '([^']+)'/)[1];
    check((await page.textContent('.app-version')).trim() === 'Versi ' + VERSION, 'start screen shows version ' + VERSION);

    // Share-app button: no Web Share here -> link copied to the clipboard.
    await page.click('#btn-share-app');
    await page.waitForFunction(() => /Link aplikasi disalin/.test(document.querySelector('#toast').textContent));
    check((await page.evaluate(() => navigator.clipboard.readText())) === base, 'share-app copies app link ' + base);
    // With Web Share available it is used, with the app's home URL.
    await page.evaluate(() => { navigator.share = (d) => { window.__shared = d; return Promise.resolve(); }; });
    await page.click('#btn-share-app');
    const shared = await page.evaluate(() => window.__shared);
    check(shared && shared.url === base && /TIFF Viewer/.test(shared.text), 'share-app uses Web Share with app URL');
    const lic = await page.request.get(base + (await page.getAttribute('.legal a', 'href')));
    const licText = await lic.text();
    check(lic.ok() && /Apache License/.test(licText) && /Photopea/.test(licText) && /Zlib|zlib/.test(licText),
      'license link serves third-party notices (UTIF, PDF.js Apache 2.0, pako/zlib)');

    // Colour checks: left = red, right = blue, bottom = green.
    for (const f of ['rgb_lzw.tif', 'rgb_jpeg.tif', 'ycbcr_jpeg.tif', 'rgb_none.tif', 'palette_packbits.tif', 'cmyk.tif']) {
      await openFixture(page, f);
      const st = await page.evaluate(() => window.__tiffViewer.state);
      check(st.image && st.image.w === 900 && st.image.h === 600, f + ' opened 900x600');
      const l = await pixel(page, 0.25, 0.5), r = await pixel(page, 0.75, 0.5), b = await pixel(page, 0.5, 0.95);
      check(near(l, [220, 30, 30]) && near(r, [30, 60, 220]) && near(b, [20, 170, 60]),
        f + ' colours correct ' + JSON.stringify([l, r, b]));
    }
    await page.screenshot({ path: path.join(OUT, slug + '-1-rgb.png') });

    await openFixture(page, 'gray_deflate.tif');
    const g = await pixel(page, 0.25, 0.5);
    check(g[0] === g[1] && g[1] === g[2] && g[0] > 40 && g[0] < 120, 'gray_deflate.tif grayscale ' + JSON.stringify(g));

    await openFixture(page, 'gray16.tif');
    const g16l = await pixel(page, 0.5, 0.02), g16r = await pixel(page, 0.5, 0.98);
    check(g16l[0] < 20 && g16r[0] > 230, 'gray16.tif (12-bit range) stretched to full contrast ' + JSON.stringify([g16l, g16r]));

    // Multi-page G4 scan.
    await openFixture(page, 'scan_g4_3pages.tif');
    let st = await page.evaluate(() => window.__tiffViewer.state);
    check(st.doc.pages.length === 3, 'scan has 3 pages');
    check(await page.textContent('#page-ind') === '1 / 3', 'page indicator 1 / 3');
    check(near(await pixel(page, 0.9, 0.95), [255, 255, 255], 5), 'G4 page background is white');
    const border = await pixel(page, 60.5 / 1240, 0.5);
    check(near(border, [0, 0, 0], 10), 'G4 frame line is black ' + JSON.stringify(border));
    await page.waitForFunction(() => document.querySelectorAll('.thumb canvas').length === 3, null, { timeout: 15000 });
    check(true, 'all 3 thumbnails rendered');
    // Page 1 and its thumbnail come from one decode: 3 pages -> 3 decodes in total.
    const dec = await page.evaluate(() => window.__tiffViewer.state.decodes);
    check(dec === 3, 'no page decoded twice for page + thumbnail (decodes: ' + dec + ')');
    await page.screenshot({ path: path.join(OUT, slug + '-2-scan.png') });

    await page.click('#btn-next');
    await waitPage(page, '2 / 3');
    check(true, 'next button -> page 2');

    // Real touch input through the DevTools protocol (same path as a finger).
    const cdp = await ctx.newCDPSession(page);
    const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', {
      type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })),
    });
    const vp = await page.$eval('#viewport', (e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
    const cx = vp.x + vp.w / 2, cy = vp.y + vp.h / 2;

    // Swipe left -> page 3.
    await touch('touchStart', [[vp.x + vp.w * 0.8, cy]]);
    for (let i = 1; i <= 5; i++) await touch('touchMove', [[vp.x + vp.w * (0.8 - i * 0.1), cy]]);
    await touch('touchEnd', []);
    await waitPage(page, '3 / 3');
    check(true, 'swipe left -> page 3');
    await page.click('.thumb:nth-child(1)');
    await waitPage(page, '1 / 3');
    check(true, 'thumbnail tap -> page 1');

    // Pinch: fingers 60px apart -> 240px apart = x4.
    const s0 = (await page.evaluate(() => window.__tiffViewer.state)).view.s;
    await touch('touchStart', [[cx - 30, cy], [cx + 30, cy]]);
    for (let i = 1; i <= 10; i++) await touch('touchMove', [[cx - 30 - i * 9, cy], [cx + 30 + i * 9, cy]]);
    await touch('touchEnd', []);
    await page.waitForTimeout(50);
    const s1 = (await page.evaluate(() => window.__tiffViewer.state)).view.s;
    check(s1 > s0 * 3.5 && s1 < s0 * 4.5, 'pinch zoom x4 (' + (s1 / s0).toFixed(2) + ')');
    await page.screenshot({ path: path.join(OUT, slug + '-3-zoomed.png') });
    // Pan while zoomed must not change page.
    await touch('touchStart', [[cx + 100, cy]]);
    for (let i = 1; i <= 5; i++) await touch('touchMove', [[cx + 100 - i * 40, cy]]);
    await touch('touchEnd', []);
    await page.waitForTimeout(300);
    check((await page.evaluate(() => window.__tiffViewer.state.doc.index)) === 0, 'drag while zoomed pans instead of changing page');
    await page.click('#btn-fit');
    await page.waitForTimeout(400);
    // Double-tap zooms in, double-tap again returns to fit.
    for (let k = 0; k < 2; k++) { await page.touchscreen.tap(cx, cy); await page.waitForTimeout(60); }
    await page.waitForTimeout(400);
    const sd = (await page.evaluate(() => window.__tiffViewer.state)).view.s;
    check(sd > s0 * 2, 'double-tap zooms in (x' + (sd / s0).toFixed(2) + ')');
    for (let k = 0; k < 2; k++) { await page.touchscreen.tap(cx, cy); await page.waitForTimeout(60); }
    await page.waitForTimeout(400);
    const s2 = (await page.evaluate(() => window.__tiffViewer.state)).view.s;
    check(Math.abs(s2 - s0) < 1e-6, 'fit button restores fit scale');

    // Rotation.
    await page.click('#btn-rotr');
    st = await page.evaluate(() => window.__tiffViewer.state);
    check(st.rotation === 90 && st.image.w === 1754 && st.image.h === 1240, 'rotate right swaps dimensions');
    await page.click('#btn-rotl');
    st = await page.evaluate(() => window.__tiffViewer.state);
    check(st.rotation === 0 && st.image.w === 1240, 'rotate left restores');

    // Info sheet.
    await page.click('#btn-info');
    const info = await page.textContent('#info-list');
    check(/CCITT Group 4/.test(info) && /150 DPI/.test(info) && /1240 × 1754/.test(info), 'info sheet shows compression, DPI, size');
    check(info.includes('Versi aplikasi') && info.includes(VERSION), 'info sheet shows app version');
    await page.waitForTimeout(400); // let the sheet animation finish
    await page.screenshot({ path: path.join(OUT, slug + '-4-info.png') });
    await page.click('#btn-info-close');

    // ---- Conversions (headless has no Web Share, so results are downloaded) ----
    const runConvert = async (scopeName, fmt, shot) => {
      await page.click('#btn-convert');
      await page.waitForSelector('#convert-dialog[open]');
      if (scopeName) await page.click('[data-scope="' + scopeName + '"]');
      if (shot) { await page.waitForTimeout(350); await page.screenshot({ path: path.join(OUT, slug + '-6-convert.png') }); }
      await page.click('[data-fmt="' + fmt + '"]');
      await page.waitForSelector('#done-dialog[open]', { timeout: 60000 });
      if (shot) { await page.waitForTimeout(350); await page.screenshot({ path: path.join(OUT, slug + '-7-done.png') }); }
      const dl = page.waitForEvent('download', { timeout: 20000 });
      await page.click('#btn-done-save');
      const d = await dl;
      const dest = path.join(OUT, slug + '-' + d.suggestedFilename());
      await d.saveAs(dest);
      return { name: d.suggestedFilename(), file: dest };
    };
    let res = await runConvert('all', 'pdf', true);
    check(res.name === 'scan_g4_3pages.pdf', 'all pages -> PDF: ' + res.name);
    outputs.push(['pdf3', res.file]);
    res = await runConvert('page', 'jpg');
    check(res.name === 'scan_g4_3pages-hal1.jpg', 'this page -> JPG: ' + res.name);
    const jpgFile = res.file.replace(/\.jpg$/, '-page.jpg');
    fs.renameSync(res.file, jpgFile);
    outputs.push(['jpg1', jpgFile]);
    res = await runConvert('all', 'png');
    check(res.name === 'scan_g4_3pages-png.zip', 'all pages -> PNG zip: ' + res.name);
    outputs.push(['pngzip', res.file]);
    await page.click('#btn-rotr');
    res = await runConvert('page', 'jpg');
    const rotFile = res.file.replace(/\.jpg$/, '-rotated.jpg');
    fs.renameSync(res.file, rotFile);
    outputs.push(['jpgrot', rotFile]);
    await page.click('#btn-rotl');

    // Images -> TIFF (2 images -> 2-page TIFF), then open it in the viewer.
    await page.setInputFiles('#image-input', [path.join(FIX, 'photo.jpg'), path.join(FIX, 'logo_alpha.png')]);
    await page.waitForSelector('#done-dialog[open]', { timeout: 60000 });
    check((await page.textContent('#done-name')) === 'gabungan-2-halaman.tif', 'images -> TIFF named gabungan-2-halaman.tif');
    const tdl = page.waitForEvent('download');
    await page.click('#btn-done-save');
    const td = await tdl;
    const tfile = path.join(OUT, slug + '-' + td.suggestedFilename());
    await td.saveAs(tfile);
    outputs.push(['tiff2', tfile]);
    await page.setInputFiles('#image-input', [path.join(FIX, 'photo.jpg'), path.join(FIX, 'logo_alpha.png')]);
    await page.waitForSelector('#done-dialog[open]', { timeout: 60000 });
    const before = await page.evaluate(() => window.__tiffViewer.state.loads);
    await page.click('#btn-done-open');
    await page.waitForFunction((n) => window.__tiffViewer.state.loads > n, before);
    st = await page.evaluate(() => window.__tiffViewer.state);
    check(st.doc.pages.length === 2 && st.image.w === 640 && st.image.h === 480, 'created TIFF opens in viewer (2 pages, 640x480)');
    const tp = await pixel(page, 0.25, 0.5);
    check(near(tp, [220, 30, 30], 30), 'created TIFF page 1 colours ' + JSON.stringify(tp));

    // Huge page is downscaled under the canvas limit.
    await openFixture(page, 'big_g4.tif');
    st = await page.evaluate(() => window.__tiffViewer.state);
    check(st.image.origW === 8000 && st.image.w * st.image.h <= 16000000 && st.image.w > 3000, 'big 8000x8000 downscaled to ' + st.image.w + 'x' + st.image.h);
    check(near(await pixel(page, 0.25, 0.5), [0, 0, 0], 5) && near(await pixel(page, 0.75, 0.5), [255, 255, 255], 5), 'big page content preserved');

    // Hostile files (see tests/security.cjs): refused with a message, the open file stays usable.
    await openFixture(page, 'rgb_lzw.tif');
    for (const f of ['ifd_loop.tif', 'tag_count_huge.tif', 'huge_rgb_30k.tif']) {
      await openFixture(page, 'malicious/' + f);
      const msg = await page.textContent('#toast');
      check(/tidak aman|terlalu besar/.test(msg) && (await page.evaluate(() => window.__tiffViewer.state.doc.name)) === 'rgb_lzw.tif',
        'hostile ' + f + ' refused, current file kept: "' + msg.slice(0, 60) + '"');
    }
    await openFixture(page, 'malicious/lzw_no_eoi.tif');
    check((await page.evaluate(() => window.__tiffViewer.state.doc.name)) === 'lzw_no_eoi.tif', 'corrupt LZW strip opens without hanging');

    // Watchdog: a decode that takes too long is stopped and the app recovers.
    await page.evaluate(() => window.__tiffViewer.setCallTimeout(150));
    await openFixture(page, 'big_g4.tif');
    const wd = await page.textContent('#toast');
    check(/dihentikan setelah/.test(wd) && await page.isVisible('#empty'), 'watchdog stops a stuck decode and returns to start: "' + wd.slice(0, 50) + '"');
    await page.evaluate(() => window.__tiffViewer.setCallTimeout(60000));
    await openFixture(page, 'rgb_lzw.tif');
    check((await page.evaluate(() => window.__tiffViewer.state.image.w)) === 900, 'app works again after the watchdog');

    // File names from outside are cleaned before use in downloads / ZIP entries.
    const names = await page.evaluate(() => ['../../etc/passwd.tif', 'a\\b/c.tif', '\u0000x.tif', '..tif'].map(window.__tiffViewer.baseOf));
    check(JSON.stringify(names) === JSON.stringify(['etc_passwd', 'a_b_c', 'x', 'gambar']), 'unsafe file names cleaned ' + JSON.stringify(names));

    // Not a TIFF -> friendly error, app still usable.
    await openFixture(page, 'not_a_tiff.tif');
    const t = await page.textContent('#toast');
    check(/bukan file TIFF/.test(t), 'non-TIFF shows error: "' + t + '"');
    await page.screenshot({ path: path.join(OUT, slug + '-5-error.png') });

    check(errors.length === 0, 'no page errors ' + JSON.stringify(errors));
    await ctx.close();
  }

  // ---- Installed-app conditions: service worker active, then offline ----
  console.log('\n== Service worker / offline ==');
  const sctx = await browser.newContext({ ...devices['Pixel 7'] });
  const sp = await sctx.newPage();
  const swErrors = [];
  sp.on('pageerror', (e) => swErrors.push(e.message));
  await sp.goto(base);
  await sp.evaluate(() => navigator.serviceWorker.ready);
  await sp.reload();
  check(await sp.evaluate(() => !!navigator.serviceWorker.controller), 'page is controlled by the service worker');
  const openLicenses = async (label) => {
    await sp.click('.legal a');
    await sp.waitForSelector('#license-dialog[open]');
    await sp.waitForFunction(() => !/Memuat/.test(document.querySelector('#license-third').textContent));
    const app = await sp.textContent('#license-app'), third = await sp.textContent('#license-third');
    check(/MIT License/.test(app) && /ocidbrass/.test(app) && /Apache License/.test(third) && /Photopea/.test(third) && /zlib/i.test(third),
      'license sheet shows app + third-party licenses (' + label + ')');
  };
  await openLicenses('online');
  const swVersion = fs.readFileSync(path.join(ROOT, 'js/version.js'), 'utf8').match(/APP_VERSION = '([^']+)'/)[1];
  check((await sp.textContent('#license-dialog [data-app-version]')) === swVersion, 'license sheet shows app version');
  check((await sp.evaluate(() => caches.keys())).includes('tiff-viewer-' + swVersion), 'service worker cache is named after the app version');
  check(sp.url() === base, 'license link stays inside the app');
  await sp.waitForTimeout(350);
  await sp.screenshot({ path: path.join(OUT, 'pixel-7-8-licenses.png') });
  await sp.click('#btn-license-close');
  check(!(await sp.isVisible('#license-dialog')), 'license sheet closes');
  // Direct navigation to the text file must give the text, not the app (the reported bug).
  await sp.goto(base + 'THIRD_PARTY_NOTICES.txt');
  const txt = await sp.evaluate(() => document.body.innerText);
  check(/^TIFF Viewer - third-party notices/.test(txt), 'THIRD_PARTY_NOTICES.txt opens as text with service worker active');
  // Offline: app, licenses and decoding all keep working from the cache.
  await sctx.setOffline(true);
  await sp.goto(base);
  check((await sp.title()) === 'TIFF Viewer', 'app loads offline');
  await openLicenses('offline');
  await sp.click('#btn-license-close');
  await openFixture(sp, 'scan_g4_3pages.tif');
  check((await sp.evaluate(() => window.__tiffViewer.state.doc.pages.length)) === 3, 'TIFF opens offline');
  await sp.goto(base + 'THIRD_PARTY_NOTICES.txt');
  check(/^TIFF Viewer - third-party notices/.test(await sp.evaluate(() => document.body.innerText)), 'license text file opens offline');
  check(swErrors.length === 0, 'no page errors with service worker ' + JSON.stringify(swErrors));
  await sctx.close();

  // Dark mode screenshot.
  const dctx = await browser.newContext({ ...devices['Pixel 7'], colorScheme: 'dark' });
  const dp = await dctx.newPage();
  await dp.goto(base);
  await dp.screenshot({ path: path.join(OUT, 'pixel-7-dark-empty.png') });
  await openFixture(dp, 'rgb_lzw.tif');
  await dp.click('#btn-convert');
  await dp.waitForTimeout(400);
  await dp.screenshot({ path: path.join(OUT, 'pixel-7-dark-convert.png') });
  await dp.keyboard.press('Escape');
  await openFixture(dp, 'scan_g4_3pages.tif');
  await dp.waitForFunction(() => document.querySelectorAll('.thumb canvas').length === 3);
  await dp.screenshot({ path: path.join(OUT, 'pixel-7-dark-scan.png') });
  await dctx.close();

  await browser.close();
  server.close();

  // Verify converted files with independent readers (Pillow/libtiff, pypdf, zipfile).
  fs.writeFileSync(path.join(OUT, 'outputs.json'), JSON.stringify(outputs));
  try {
    const out = require('child_process').execFileSync('python3', [path.join(__dirname, 'verify_outputs.py'), path.join(OUT, 'outputs.json')], { encoding: 'utf8' });
    process.stdout.write(out);
    failures += (out.match(/^  FAIL/mg) || []).length;
  } catch (e) {
    console.log('  FAIL verify_outputs.py crashed\n' + (e.stdout || '') + (e.stderr || ''));
    failures++;
  }
  console.log(failures ? '\n' + failures + ' FAILED' : '\nALL PASSED');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); server.close(); process.exit(1); });

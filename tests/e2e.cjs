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
  '.webmanifest': 'application/manifest+json', '.tif': 'image/tiff' };
const server = http.createServer((req, res) => {
  const p = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  const file = fs.existsSync(p) && fs.statSync(p).isDirectory() ? path.join(p, 'index.html') : p;
  if (!file.startsWith(ROOT) || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});

let failures = 0;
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
    const ctx = await browser.newContext({ ...devices[devName], acceptDownloads: true });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(base);
    const slug = devName.replace(/\s+/g, '-').toLowerCase();
    await page.screenshot({ path: path.join(OUT, slug + '-0-empty.png') });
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
    await page.waitForTimeout(400); // let the sheet animation finish
    await page.screenshot({ path: path.join(OUT, slug + '-4-info.png') });
    await page.click('#btn-info-close');

    // PNG export (no Web Share in headless -> download).
    const dl = page.waitForEvent('download', { timeout: 10000 }).catch(() => null);
    await page.click('#btn-share');
    const d = await dl;
    check(d && d.suggestedFilename() === 'scan_g4_3pages-hal1.png', 'export PNG -> ' + (d && d.suggestedFilename()));

    // Huge page is downscaled under the canvas limit.
    await openFixture(page, 'big_g4.tif');
    st = await page.evaluate(() => window.__tiffViewer.state);
    check(st.image.origW === 8000 && st.image.w * st.image.h <= 16000000 && st.image.w > 3000, 'big 8000x8000 downscaled to ' + st.image.w + 'x' + st.image.h);
    check(near(await pixel(page, 0.25, 0.5), [0, 0, 0], 5) && near(await pixel(page, 0.75, 0.5), [255, 255, 255], 5), 'big page content preserved');

    // Not a TIFF -> friendly error, app still usable.
    await openFixture(page, 'not_a_tiff.tif');
    const t = await page.textContent('#toast');
    check(/bukan file TIFF/.test(t), 'non-TIFF shows error: "' + t + '"');
    await page.screenshot({ path: path.join(OUT, slug + '-5-error.png') });

    check(errors.length === 0, 'no page errors ' + JSON.stringify(errors));
    await ctx.close();
  }

  // Dark mode screenshot.
  const dctx = await browser.newContext({ ...devices['Pixel 7'], colorScheme: 'dark' });
  const dp = await dctx.newPage();
  await dp.goto(base);
  await dp.screenshot({ path: path.join(OUT, 'pixel-7-dark-empty.png') });
  await openFixture(dp, 'scan_g4_3pages.tif');
  await dp.waitForFunction(() => document.querySelectorAll('.thumb canvas').length === 3);
  await dp.screenshot({ path: path.join(OUT, 'pixel-7-dark-scan.png') });
  await dctx.close();

  await browser.close();
  server.close();
  console.log(failures ? '\n' + failures + ' FAILED' : '\nALL PASSED');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); server.close(); process.exit(1); });

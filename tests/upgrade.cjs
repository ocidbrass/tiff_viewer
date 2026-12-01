/* Update test: a phone that installed an OLD version gets a NEW one.
 *   git worktree add /tmp/old <old-commit>
 *   node tests/upgrade.cjs /tmp/old .   (cache name is taken from the new js/version.js)
 * Serves files with Cache-Control: max-age=600 like GitHub Pages, so a service
 * worker that installs from the HTTP cache (stale files) is caught. */

const { chromium, devices } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path');
let ROOT = process.argv[2];
const T = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const srv = http.createServer((q, r) => {
  let p = path.join(ROOT, new URL(q.url, 'http://x').pathname); if (p.endsWith('/')) p += 'index.html';
  if (!fs.existsSync(p)) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'Content-Type': T[path.extname(p)] || 'text/plain', 'Cache-Control': 'max-age=600' }); // like GitHub Pages
  fs.createReadStream(p).pipe(r);
});
let fail = 0; const check = (c, m) => { console.log((c ? '  ok   ' : '  FAIL ') + m); if (!c) fail++; };
(async () => {
  await new Promise((r) => srv.listen(0, r)); const base = 'http://localhost:' + srv.address().port + '/';
  const b = await chromium.launch(); const ctx = await b.newContext(devices['Pixel 7']); const pg = await ctx.newPage();
  await pg.goto(base); await pg.evaluate(() => navigator.serviceWorker.ready); await pg.reload();
  const OLD = (await pg.evaluate(() => caches.keys())).find((k) => /^tiff-viewer-(v\d+|\d+\.\d+\.\d+)$/.test(k));
  check(!!OLD, 'old version installed (cache ' + OLD + ')');

  ROOT = process.argv[3]; // deploy the fix
  // User opens the app again: browser checks sw.js (bypasses HTTP cache for SW scripts), installs v5.
  const verFile = path.join(process.argv[3], 'js/version.js');
  const NEW = process.argv[4] || 'tiff-viewer-' + fs.readFileSync(verFile, 'utf8').match(/APP_VERSION = '([^']+)'/)[1];
  await pg.goto(base);
  // Wait until the new worker is active and the old cache is gone.
  // Poll explicitly (waitForFunction treats an async predicate's Promise as truthy).
  const t0 = Date.now();
  for (;;) {
    // The page may reload itself when the new version takes over (newer apps do).
    const k = await pg.evaluate(() => caches.keys()).catch(() => []);
    if (k.includes(NEW) && !k.includes(OLD)) break;
    if (Date.now() - t0 > 20000) { console.log('    timeout waiting for update, keys', JSON.stringify(k)); break; }
    await pg.waitForTimeout(250);
  }
  console.log('    update took ' + (Date.now() - t0) + ' ms');
  await pg.waitForTimeout(1500);
  const selfReloaded = await pg.evaluate(() => !!document.querySelector('[data-app-version]') &&
    document.querySelector('[data-app-version]').textContent === self.APP_VERSION).catch(() => false);
  console.log('    page switched to the new version by itself: ' + (selfReloaded ? 'yes' : 'no (old app has no auto-reload)'));
  await pg.goto(base); // next app open
  const keys = await pg.evaluate(() => caches.keys());
  check(keys.includes(NEW) && !keys.includes(OLD), 'updated to ' + NEW + ', old cache removed ' + JSON.stringify(keys));
  for (const f of ['index.html', 'js/app.js', 'js/decoder-worker.js', 'css/style.css']) {
    const cached = await pg.evaluate(async (u) => { const r = await caches.match(u); return r ? r.text() : null; }, f === 'index.html' ? './' : f);
    check(cached === fs.readFileSync(path.join(process.argv[3], f), 'utf8'), 'cached ' + f + ' is the NEW file (not a stale HTTP-cached copy)');
  }
  check(await pg.evaluate(() => typeof document.querySelector('#license-dialog').showModal === 'function'), 'new version is shown on next open');
  await pg.click('.legal a'); await pg.waitForSelector('#license-dialog[open]');
  await pg.waitForFunction(() => /Apache License/.test(document.querySelector('#license-third').textContent));
  check(true, 'license sheet works after update');
  await pg.goto(base + 'THIRD_PARTY_NOTICES.txt');
  check(/third-party notices/.test(await pg.evaluate(() => document.body.innerText)), 'txt opens as text after update');
  await ctx.setOffline(true); await pg.goto(base);
  await pg.click('.legal a'); await pg.waitForFunction(() => /MIT License/.test(document.querySelector('#license-app').textContent));
  check(true, 'license sheet works offline after update');
  await b.close(); srv.close(); console.log(fail ? fail + ' FAILED' : 'UPGRADE OK'); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

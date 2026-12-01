/* Service worker: offline app shell + Android share-target receiver. */
'use strict';

// The cache name comes from js/version.js. The page registers this worker with
// updateViaCache: 'none', so a new version.js is noticed on the next app open.
self.importScripts('js/version.js');
const VERSION = 'tiff-viewer-' + self.APP_VERSION;
const SHARED = 'tiff-viewer-shared';
const SHELL = [
  './',
  'index.html',
  'css/style.css',
  'js/app.js',
  'js/version.js',
  'js/decoder-worker.js',
  'js/convert.js',
  'vendor/UTIF.js',
  'vendor/pako_inflate.min.js',
  'manifest.webmanifest',
  'THIRD_PARTY_NOTICES.txt',
  'LICENSE',
  // Launcher icons are not cached: the phone fetches them once when the app is
  // installed and keeps its own copy, so caching them only slows the first visit.
  'icons/favicon.svg',
  'icons/favicon-32.png',
];

self.addEventListener('install', (e) => {
  // cache: 'reload' skips the browser's HTTP cache (GitHub Pages allows 10 minutes),
  // otherwise a new version could be installed with the previous version's files.
  e.waitUntil(caches.open(VERSION)
    .then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== SHARED).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;

  // Files shared from another app (manifest "share_target").
  if (e.request.method === 'POST' && url.pathname.endsWith('/share-target')) {
    e.respondWith((async () => {
      try {
        const form = await e.request.formData();
        const file = form.getAll('file').find((f) => f && typeof f !== 'string');
        if (file) {
          const cache = await caches.open(SHARED);
          await cache.put('shared-file', new Response(file, {
            headers: { 'Content-Type': file.type || 'image/tiff', 'X-File-Name': encodeURIComponent(file.name || 'dibagikan.tif') },
          }));
        }
      } catch (_) { /* the page reports a missing file */ }
      return Response.redirect(new URL('./?share-target=1', self.registration.scope).href, 303);
    })());
    return;
  }

  if (e.request.method !== 'GET') return;

  // Only the app's own address (with or without index.html, any query) is the
  // app shell; every other file, e.g. the license text, is served as itself.
  const scope = new URL(self.registration.scope).pathname;
  const isApp = url.pathname === scope || url.pathname === scope + 'index.html';

  // Cache first, refreshed in the background.
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const key = isApp ? './' : e.request;
    const hit = await cache.match(key, { ignoreSearch: true });
    // Background refresh revalidates with the server (cheap 304 when unchanged).
    const net = fetch(isApp ? './' : e.request.url, { cache: 'no-cache' }).then((res) => {
      if (res.ok && res.type === 'basic') cache.put(key, res.clone());
      return res;
    }).catch(() => null);
    if (hit) { e.waitUntil(net); return hit; }
    return (await net) || new Response('Offline', { status: 503, statusText: 'Offline' });
  })());
});

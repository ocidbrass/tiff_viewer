/* Service worker: offline app shell + Android share-target receiver. */
'use strict';

const VERSION = 'tiff-viewer-v4';
const SHARED = 'tiff-viewer-shared';
const SHELL = [
  './',
  'index.html',
  'css/style.css',
  'js/app.js',
  'js/decoder-worker.js',
  'js/convert.js',
  'vendor/UTIF.js',
  'vendor/pako_inflate.min.js',
  'manifest.webmanifest',
  'THIRD_PARTY_NOTICES.txt',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/apple-touch-icon.png',
  'icons/favicon.svg',
  'icons/favicon-32.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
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

  // Cache first for the app shell, refreshed in the background.
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const req = url.pathname.endsWith('/') || e.request.mode === 'navigate' ? new Request('./', { cache: 'no-cache' }) : e.request;
    const hit = await cache.match(e.request.mode === 'navigate' ? './' : e.request, { ignoreSearch: true });
    const net = fetch(req).then((res) => {
      if (res.ok && res.type === 'basic') cache.put(e.request.mode === 'navigate' ? './' : e.request, res.clone());
      return res;
    }).catch(() => null);
    if (hit) { e.waitUntil(net); return hit; }
    return (await net) || new Response('Offline', { status: 503, statusText: 'Offline' });
  })());
});

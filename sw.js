const CACHE = 'work-hours-v7';
const ASSETS = [
  './',
  './index.html',
  './styles.css',
  './core.js',
  './app.js',
  './manifest.json',
  './privacy.html',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
  './icons/icon.svg',
  './icons/favicon-64.png'
];

self.addEventListener('install', e => {
  // Bypass the HTTP cache so a fresh deploy is precached, not stale copies.
  e.waitUntil(
    caches.open(CACHE)
      .then(c => c.addAll(ASSETS.map(u => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Network-first for same-origin GETs: a new deploy is seen on the first load;
// the cache is only a fallback when offline.
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  // Don't intercept cross-origin requests (Google APIs, accounts.google.com, ...)
  if (new URL(req.url).origin !== location.origin) return;
  const isNav = req.mode === 'navigate';
  e.respondWith(
    fetch(req).then(resp => {
      if (resp.ok && resp.type === 'basic') {
        const copy = resp.clone();
        e.waitUntil(caches.open(CACHE).then(c => c.put(req, copy)).catch(() => {}));
      }
      return resp;
    }).catch(() =>
      caches.match(req, { ignoreSearch: isNav }).then(cached => {
        if (cached) return cached;
        if (isNav) return caches.match('./index.html');
        return Response.error();
      })
    )
  );
});

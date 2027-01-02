/* OXYGEN Lite — service worker.

   Caches the app shell so the page opens instantly and works offline,
   and deliberately NEVER caches API traffic: association data must not
   be written to disk by this worker, and a stale balance is worse than
   no balance. Requests to script.google.com always go to the network.  */

const VERSION = 'oxygen-lite-2027-01-02.1';
const SHELL = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);

  // Never touch the API, and never cache anything cross-origin.
  if (url.origin !== self.location.origin) return;
  if (e.request.method !== 'GET') return;

  // version.json must ALWAYS come from the network. It is how the app
  // finds out a newer build exists; serving it from the cache would
  // mean a stale copy could never learn it was stale.
  if (url.pathname.indexOf('version.json') > -1) return;

  // Shell: cache first, then refresh in the background.
  e.respondWith(
    caches.match(e.request).then((hit) => {
      const live = fetch(e.request)
        .then((res) => {
          if (res && res.status === 200 && res.type === 'basic') {
            const copy = res.clone();
            caches.open(VERSION).then((c) => c.put(e.request, copy));
          }
          return res;
        })
        .catch(() => hit);
      return hit || live;
    })
  );
});

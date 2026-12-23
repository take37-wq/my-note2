// アプリのファイルだけを扱います。メモ(localStorage)には一切触れません。
const PREFIX = `notes-app:${self.registration.scope}:`;
const CACHE = PREFIX + 'v1';
const FILES = ['./', 'index.html', 'style.css', 'script.js', 'manifest.json', 'icons/icon-192.png', 'icons/icon-512.png'];
const URLS = FILES.map(f => new URL(f, self.location).href);

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE)
    .then(c => c.addAll(URLS.map(u => new Request(u, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith(PREFIX) && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// オンラインなら最新版、オフラインならキャッシュ
self.addEventListener('fetch', event => {
  const url = event.request.url.split(/[?#]/)[0];
  if (event.request.method !== 'GET' || !URLS.includes(url)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(url, { cache: 'no-cache' });
      if (!res.ok) return (await cache.match(url)) || res;
      cache.put(url, res.clone()).catch(() => {});
      return res;
    } catch (error) {
      return (await cache.match(url)) || Response.error();
    }
  })());
});

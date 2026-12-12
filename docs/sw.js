/* BiliMusic 云端版 Service Worker：离线可用 UI，曲库/媒体走网络优先 */
const CACHE = 'bilimusic-cloud-v1';
const SHELL = ['./', './index.html', './app.html', './app.css', './app.js', './icon.svg', './manifest.webmanifest'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  // 媒体与曲库：网络优先（支持 Range 播放），失败时回退缓存
  if (u.origin === location.origin) {
    e.respondWith(
      fetch(e.request).then(r => {
        if (r.ok && !e.request.headers.has('Range')) {
          const copy = r.clone();
          caches.open(CACHE).then(c => c.put(e.request, copy)).catch(() => {});
        }
        return r;
      }).catch(() => caches.match(e.request).then(r => r || caches.match('./app.html')))
    );
  }
});

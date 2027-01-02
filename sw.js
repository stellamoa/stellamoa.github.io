// Keeps the page itself on the phone, so it opens without the internet. The study data is not kept here.
const NAME = 'stellamoa-m-11';
const FILES = ['./', 'app.css', 'app.js', 'book.js', 'notes.js', 'config.js', 'manifest.webmanifest', 'icon-192.png',
  'Pretendard-Regular.subset.woff2', 'Pretendard-SemiBold.subset.woff2', 'Pretendard-Bold.subset.woff2'];
self.addEventListener('install', e => e.waitUntil(caches.open(NAME).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys()
  .then(all => Promise.all(all.filter(n => n.startsWith('stellamoa-m-') && n !== NAME).map(n => caches.delete(n)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // What is kept shows at once; a newer copy is fetched behind it and shows the next time.
  e.respondWith(caches.open(NAME).then(async c => {
    const kept = await c.match(e.request, { ignoreSearch: true });
    const fresh = fetch(e.request, { cache: 'no-cache' }).then(r => { if (r.ok) c.put(url.pathname, r.clone()); return r; });
    if (!kept) return fresh;
    e.waitUntil(fresh.catch(() => {}));
    return kept;
  }));
});

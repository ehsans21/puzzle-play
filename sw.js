// Offline support. Bump VERSION whenever files or pictures change.
const VERSION = 'puzzle-play-v16';
const SHELL = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  'js/app.js', 'js/puzzle.js', 'js/store.js', 'js/catalog.js',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
  'privacy.html', 'images/my-dog.jpg', 'images/my-dog-thumb.jpg',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Pages, code and styles: network first (always the newest, all from one version), cache when offline.
// Pictures and icons: cache first, refreshed in the background.
const isCode = (req, url) => req.mode === 'navigate' || /\.(html|js|css|webmanifest)$/.test(url.pathname) || url.pathname.endsWith('/');

self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(caches.open(VERSION).then(async cache => {
    const cached = async () => await cache.match(req, { ignoreSearch: true }) ||
      (req.mode === 'navigate' ? await cache.match('index.html') : null);
    const save = res => { if (res.ok && res.status === 200) cache.put(req, res.clone()).catch(() => {}); return res; };

    if (isCode(req, url)) {
      try {
        const res = await Promise.race([
          fetch(req, { cache: 'no-cache' }),
          new Promise((_, rej) => setTimeout(() => rej(new Error('slow')), 4000)),
        ]);
        return save(res);
      } catch { return (await cached()) || fetch(req).catch(() => Response.error()); }
    }

    const hit = await cached();
    const net = fetch(req).then(save).catch(() => hit || Response.error());
    if (hit) { e.waitUntil(net.catch(() => {})); return hit; }
    return net;
  }));
});

// Offline-Cache nur für die eigenen statischen Dateien. Fremde Origins (z. B. Kursabruf) werden nie angefasst.
// Netzwerk zuerst, Cache nur als Offline-Rückfall: online ist die App sofort auf dem neuesten Stand.
const CACHE = 'depot-v22';
const FILES = ['./', 'index.html', 'styles.css', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png',
  'js/app.js', 'js/csv.js', 'js/importer.js', 'js/analysis.js', 'js/db.js', 'js/pricecsv.js', 'js/series.js', 'js/reports.js', 'js/history.js', 'js/charts.js', 'js/weights.js', 'js/views_extra.js', 'js/backup.js', 'js/announced.js', 'js/theme.js', 'js/format.js'];
// cache: 'reload' umgeht den HTTP-Cache des Hosts (GitHub Pages cached ca. 10 Minuten), sonst landen veraltete Dateien im Cache.
self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then((res) => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
    return res;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});

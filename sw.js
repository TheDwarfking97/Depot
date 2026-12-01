// Offline-Cache nur für die eigenen statischen Dateien. Fremde Origins (z. B. Kursabruf) werden nie angefasst.
const CACHE = 'depot-v3';
const FILES = ['./', 'index.html', 'styles.css', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png',
  'js/app.js', 'js/csv.js', 'js/importer.js', 'js/analysis.js', 'js/db.js', 'js/quotes.js', 'js/pricecsv.js', 'js/series.js', 'js/reports.js', 'js/history.js', 'js/charts.js', 'js/format.js'];
self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request)));
});

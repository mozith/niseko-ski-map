/* Keeps a copy of the app on the phone, so it opens at once, with weak signal or none.
   16 Dec evening ("it takes a really long time to load"): v18 asked the network first and waited up to 3.5 s per
   file before using the copy. Now (Jake Archibald's offline cookbook, "lie-fi"):
   - the app's own files come from the copy on the phone straight away. They are saved together with each version
     (the ?v= number), and a new version is fetched in the background and used from the next opening;
   - map pictures (satellite, street) are kept after their first use, at most MAX_TILES of them, oldest out first,
     so the phone never runs out of room for the app itself. */
var CACHE = 'easyway-v20';
var TILES = 'easyway-tiles-1';
var TILE_HOSTS = ['cyberjapandata.gsi.go.jp', 'tile.openstreetmap.org'];
var MAX_TILES = 1500;
var V = '?v=20';
var FILES = ['./', 'index.html', 'js/i18n.js' + V, 'js/i18n/zh-core.js' + V, 'js/i18n/zh-features.js' + V, 'js/i18n/zh-record.js' + V, 'style.css' + V, 'css/kit.css' + V, 'app.js' + V, 'route.js' + V, 'js/motion.js' + V,
  'js/icons.js' + V, 'js/conditions-core.js' + V, 'js/record-core.js' + V, 'js/friends-core.js' + V, 'js/live-link.js' + V,
  'js/conditions-ui.js' + V, 'js/logbook.js' + V, 'js/record-ui.js' + V, 'js/friends-ui.js' + V, 'css/conditions.css' + V, 'css/friends.css' + V, 'css/record.css' + V, 'css/logbook.css' + V,
  'data.json', 'scene.json', 'contours.json', 'slope/legend.json',
  'vendor/maplibre-gl.js', 'vendor/maplibre-gl.css', 'manifest.webmanifest', 'icon-180.png', 'icon-512.png',
  'fonts/Noto%20Sans%20Medium/0-255.pbf', 'fonts/Noto%20Sans%20Italic/0-255.pbf',
  'fonts/Noto%20Sans%20Medium/12288-12543.pbf', 'fonts/Noto%20Sans%20Italic/12288-12543.pbf'];

self.addEventListener('install', function (e) {
  // one missing file must not stop the rest from being saved
  e.waitUntil(caches.open(CACHE).then(function (c) {
    return Promise.all(FILES.map(function (f) { return c.add(new Request(f, { cache: 'reload' })).catch(function () { /* skip it */ }); }));   // fresh, not the browser's own copy
  }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE && k !== TILES; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

var puts = 0;
function trim(c) {
  return c.keys().then(function (keys) {
    var extra = keys.length - MAX_TILES;
    return Promise.all(keys.slice(0, Math.max(0, extra)).map(function (k) { return c.delete(k); }));
  });
}
function tile(req) {
  return caches.open(TILES).then(function (c) {
    return c.match(req).then(function (hit) {
      if (hit) return hit;
      return fetch(req).then(function (res) {
        if (res && res.ok) c.put(req, res.clone()).then(function () { if (++puts % 50 === 0) trim(c); });
        return res;
      });
    });
  });
}

function save(req, res) {
  if (res && res.ok && res.type === 'basic') { var copy = res.clone(); caches.open(CACHE).then(function (c) { c.put(req, copy); }); }
  return res;
}
self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (TILE_HOSTS.indexOf(url.hostname) >= 0) { e.respondWith(tile(req)); return; }
  if (url.origin !== self.location.origin) return;
  // the copy on the phone first; only what was never saved waits for the network
  e.respondWith(caches.match(req, { ignoreSearch: req.mode === 'navigate' }).then(function (hit) {
    if (hit) return hit;
    return fetch(req).then(function (res) { return save(req, res); }).catch(function () {
      return new Response('Offline and no saved copy yet.', { status: 503 });
    });
  }));
});

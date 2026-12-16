/* Keeps a copy of the app on the phone so it still opens with weak or no signal.
   App files: fetch the newest when online (and refresh the copy); offline or slow, use the copy.
   Map pictures (satellite, street): keep each one after its first use, so places you have looked at still show. */
var CACHE = 'easyway-v18';
var TILES = 'easyway-tiles-1';
var TILE_HOSTS = ['cyberjapandata.gsi.go.jp', 'tile.openstreetmap.org'];
var V = '?v=18';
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
    return Promise.all(FILES.map(function (f) { return c.add(f).catch(function () { /* skip it */ }); }));
  }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE && k !== TILES; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

function tile(req) {
  return caches.open(TILES).then(function (c) {
    return c.match(req).then(function (hit) {
      if (hit) return hit;
      return fetch(req).then(function (res) {
        if (res && res.ok) c.put(req, res.clone());
        return res;
      });
    });
  });
}

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (TILE_HOSTS.indexOf(url.hostname) >= 0) { e.respondWith(tile(req)); return; }
  if (url.origin !== self.location.origin) return;
  e.respondWith(new Promise(function (resolve) {
    var done = false;
    var timer = setTimeout(function () {
      caches.match(req, { ignoreSearch: req.mode === 'navigate' }).then(function (hit) { if (hit && !done) { done = true; resolve(hit); } });
    }, 3500);
    fetch(req).then(function (res) {
      clearTimeout(timer);
      if (res && res.ok) { var copy = res.clone(); caches.open(CACHE).then(function (c) { c.put(req, copy); }); }
      if (!done) { done = true; resolve(res); }
    }).catch(function () {
      clearTimeout(timer);
      caches.match(req, { ignoreSearch: req.mode === 'navigate' }).then(function (hit) {
        if (!done) { done = true; resolve(hit || new Response('Offline and no saved copy yet.', { status: 503 })); }
      });
    });
  }));
});

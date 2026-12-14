/* Keeps a copy of the app on the phone so it still opens with weak or no signal.
   Online: always fetch the newest files (and refresh the copy). Offline or slow: use the copy. */
var CACHE = 'easyway-v2';
var FILES = ['./', 'index.html', 'style.css?v=2', 'app.js?v=2', 'route.js?v=2', 'data.json', 'hillshade.json',
  'hillshade.png', 'vendor/leaflet.js', 'vendor/leaflet.css', 'manifest.webmanifest', 'icon-180.png', 'icon-512.png'];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(FILES); }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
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

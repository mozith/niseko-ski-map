'use strict';
/* Smoothness test (16 Dec evening, after Charlie's "laggy, the windows keep bouncing, slow to load into me").
   A hidden Chrome plays a phone (390 x 844, CPU slowed 4 times) with a fake GPS once a second and a fake compass
   60 times a second (hand shake of about 2 degrees plus a slow drift), then measures what Charlie felt:

     A  standing, the map following you, compass on:     map redraws a second       pass under 3
     B  standing, the map turning with the phone:         map redraws a second       pass under 3
     T  turning the phone a quarter turn:                 time until the map follows pass under 0.4 s
     C  skiing at 6 m/s with the map turning:             slow frames (over 34 ms)   pass under 3 in 15 s
     D  Go tab, 15 s of GPS:                              panel or status bar moves  pass 0
     E  Map tab, 15 s of GPS:                             panel or status bar moves  pass 0
     F  pulling the panel down and up with a finger:      panel behind the finger    pass within 2 px each frame
     W  opening again with a very weak signal (every answer from the server held 4 s):
                                                          time until the map is up   pass under 3 s
                                                          opens where you last were  pass zoomed in on you

   node tools/smooth.js [--docs path/to/docs] [--throttle 4] [--only smooth|weak]
   Exit code 1 when anything misses its pass mark. A lab is not an iPhone: Safari's own quirks need the phone. */
const path = require('path');
const lib = require('./e2e-lib.js');
const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const DOCS = path.resolve(arg('--docs', path.join(__dirname, '..', 'docs')));
const THROTTLE = Number(arg('--throttle', 4));
const ONLY = arg('--only', '');
const SHOTS = path.join(require('os').tmpdir(), 'easyway-smooth');
const FAMILY = { lat: 42.860849, lon: 140.697027 };

const PROBE = `window.__P = (function () {
  var P = {};
  function reset() { P.renders = 0; P.frames = 0; P.slow = 0; P.sheetMoves = 0; P.topMoves = 0; P.max = 0; P.dotY = []; P.t0 = performance.now(); }
  reset();
  __map.on('render', function () { P.renders++; });
  var last = performance.now(), sTop = null, tBot = null;
  (function f(now) {
    var d = now - last; last = now; P.frames++; if (d > 34) P.slow++; if (d > P.max) P.max = d;
    var st = document.getElementById('sheet').getBoundingClientRect().top, tb = document.getElementById('status').getBoundingClientRect().bottom;
    if (sTop !== null && Math.abs(st - sTop) > 1) P.sheetMoves++;
    if (tBot !== null && Math.abs(tb - tBot) > 1) P.topMoves++;
    sTop = st; tBot = tb;
    var dot = document.querySelector('#map .maplibregl-marker.me:not(.stale)');
    if (dot) { var b = dot.getBoundingClientRect(); P.dotY.push(b.top + b.height / 2); }
    requestAnimationFrame(f);
  })(last);
  P.reset = reset;
  P.read = function () {
    var s = (performance.now() - P.t0) / 1000, ys = P.dotY.slice(10);
    return { renders_s: +(P.renders / s).toFixed(1), fps: +(P.frames / s).toFixed(1), slow: P.slow, maxMs: Math.round(P.max),
      sheetMoves: P.sheetMoves, topMoves: P.topMoves, dotYspread: ys.length ? Math.round(Math.max.apply(null, ys) - Math.min.apply(null, ys)) : null };
  };
  return P;
})(), true`;

/* the fake phone: GPS once a second with drift and jitter; compass 60 times a second with hand shake */
const FEED = `window.__F = (function () {
  var M = 110540, mLon = Math.cos(42.86 * Math.PI / 180) * 111320, a = 7;
  function r() { a = (a * 16807) % 2147483647; return a / 2147483647; }
  function g() { var u = r() || 1e-9, v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }
  var gt = 0, ct = 0, dx = 0, dy = 0, base = 30, t0 = performance.now();
  function fire(h) { var e = new Event('deviceorientation'); e.webkitCompassHeading = (h + 360) % 360; e.webkitCompassAccuracy = 10; window.dispatchEvent(e); }
  var F = {
    still: function (lat, lon) { clearInterval(gt);
      gt = setInterval(function () { dx = dx * 0.93 + g() * 1.2; dy = dy * 0.93 + g() * 1.2;
        Ski.test.pos({ lat: lat + (dy + g() * 2.5) / M, lon: lon + (dx + g() * 2.5) / mLon, acc: 9, speed: Math.abs(g() * 0.15), course: null, t: Date.now() }); }, 1000); },
    move: function (pts, speed) { clearInterval(gt); var i = 0, seg = [];
      for (var j = 1; j < pts.length; j++) seg.push(Math.hypot((pts[j][0] - pts[j-1][0]) * M, (pts[j][1] - pts[j-1][1]) * mLon));
      function at(d) { for (var j = 0; j < seg.length; j++) { if (d <= seg[j]) { var u = d / seg[j]; return { lat: pts[j][0] + (pts[j+1][0] - pts[j][0]) * u, lon: pts[j][1] + (pts[j+1][1] - pts[j][1]) * u }; } d -= seg[j]; } var e = pts[pts.length - 1]; return { lat: e[0], lon: e[1] }; }
      gt = setInterval(function () { var p = at(i++ * speed); dx = dx * 0.93 + g() * 1.2; dy = dy * 0.93 + g() * 1.2;
        Ski.test.pos({ lat: p.lat + (dy + g() * 2.5) / M, lon: p.lon + (dx + g() * 2.5) / mLon, acc: 9, speed: speed + g() * 0.3, t: Date.now() }); }, 1000); },
    // hand shake about 2 degrees, plus a slow drift of about a degree and a half
    compass: function (on) { clearInterval(ct); if (on) ct = setInterval(function () { var s = (performance.now() - t0) / 1000; fire(base + 1.5 * Math.sin(s / 1.9) + g() * 2); }, 16); },
    turn: function (deg) { base += deg; return base; },
    stop: function () { clearInterval(gt); clearInterval(ct); }
  };
  return F;
})(); true`;

const centred = `(function () { var d = document.querySelector('#map .maplibregl-marker.me:not(.stale)'); if (!d || !__ski.pos) return false;
  var b = d.getBoundingClientRect(), y = b.top + b.height / 2, x = b.left + b.width / 2;
  var top = document.getElementById('status').getBoundingClientRect().bottom, bot = document.getElementById('sheet').getBoundingClientRect().top;
  return Math.abs(x - innerWidth / 2) < 30 && Math.abs(y - (top + bot) / 2) < 40 && !__map.isMoving(); })()`;

const results = [];
function judge(id, what, value, pass, unit) { results.push({ id, what, value, unit: unit || '', pass: !!pass }); }

async function smooth(chrome) {
  const srv = await lib.startServer(DOCS);
  const out = {};
  const res = await lib.runScenario(chrome, { name: 'smooth', timeout: 300000, run: async (t) => {
    await t.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE });
    await t.geo.grant();
    await t.geo.set(FAMILY.lat, FAMILY.lon, { accuracy: 9 });
    await t.goto('');
    await t.tap('#btn-browse');
    await t.ready(60000);
    await t.js(PROBE, 'probe');
    await t.js(FEED, 'fake phone');
    await t.js("DeviceOrientationEvent.requestPermission = function () { return Promise.resolve('granted'); }; true");
    await t.tap('#btn-locate');
    await t.waitFor(centred, 'the map centred on me', 20000);
    await t.tap('#tabs [data-tab="map"]');               // a tap lets the compass start
    await t.js(`__F.still(${FAMILY.lat}, ${FAMILY.lon}); __F.compass(true); true`);
    await t.wait(3000);
    await t.js('__P.reset(); true'); await t.wait(15000);
    out.A = await t.js('__P.read()');
    await t.tap('#btn-locate');                          // second press: the map turns with the phone
    await t.waitFor(`__ski.follow === 'compass'`, 'compass mode', 4000);
    await t.wait(3000);
    await t.js('__P.reset(); true'); await t.wait(15000);
    out.B = await t.js('__P.read()');
    // a quarter turn: how long until the map is within 5 degrees of the new heading
    out.T = await t.js(`new Promise(function (done) {
      var want = __F.turn(90), t0 = performance.now();
      (function f() { var off = Math.abs(((__map.getBearing() - want) % 360 + 540) % 360 - 180);
        if (off <= 5) return done(Math.round(performance.now() - t0)); if (performance.now() - t0 > 3000) return done(9999); requestAnimationFrame(f); })();
    })`);
    await t.wait(1500);
    const pts = await t.js(`(function () { var best = null, bd = 1e9; __ski.data.runs.forEach(function (r) { if (r.name !== 'Family') return; r.pts.forEach(function (p) { var d = Math.hypot(p[0] - ${FAMILY.lat}, p[1] - ${FAMILY.lon}); if (d < bd) { bd = d; best = r; } }); }); return best.pts; })()`);
    await t.js(`__F.move(${JSON.stringify(pts)}, 6); true`);
    await t.wait(3000);
    await t.js('__P.reset(); true'); await t.wait(15000);
    out.C = await t.js('__P.read()');
    await t.js(`__F.still(${FAMILY.lat}, ${FAMILY.lon}); true`);
    await t.tap('#tabs [data-tab="go"]');
    await t.wait(2500);
    await t.js('__P.reset(); true'); await t.wait(15000);
    out.D = await t.js('__P.read()');
    await t.tap('#tabs [data-tab="map"]');
    await t.wait(2500);
    await t.js('__P.reset(); true'); await t.wait(15000);
    out.E = await t.js('__P.read()');
    await t.js('__F.stop(); true');
    // F: a finger pulls the panel down 150 px, then back up; after each move (and one screen frame) the panel's top
    // should sit where the finger put it
    await t.wait(1000);
    const grab = await t.js(`(function () { var b = document.getElementById('sheet-grab').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2, top: document.getElementById('sheet').getBoundingClientRect().top }; })()`);
    const lagOf = async (from, dir) => {
      let worst = 0;
      const pt = (y) => ({ x: grab.x, y, id: 1, radiusX: 7, radiusY: 7, force: 1 });
      await t.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [pt(from.y)] });
      const top0 = await t.js(`document.getElementById('sheet').getBoundingClientRect().top`);
      for (let i = 1; i <= 10; i++) {
        const y = from.y + dir * 15 * i;
        await t.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [pt(y)] });
        const top = await t.js(`new Promise(function (r) { requestAnimationFrame(function () { requestAnimationFrame(function () { r(document.getElementById('sheet').getBoundingClientRect().top); }); }); })`);
        if (i >= 2) worst = Math.max(worst, Math.abs((top - top0) - dir * 15 * i) - (i === 2 ? 6 : 0));
      }
      await t.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      return Math.round(worst);
    };
    await t.js('__P.reset(); true');
    out.Fdown = await lagOf(grab, 1);
    await t.wait(900);
    out.FsmallAfterDown = await t.js(`document.getElementById('sheet').classList.contains('is-small')`);
    const grab2 = await t.js(`(function () { var b = document.getElementById('sheet-grab').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
    out.Fup = await lagOf(grab2, -1);
    await t.wait(900);
    out.FlargeAfterUp = await t.js(`!document.getElementById('sheet').classList.contains('is-small')`);
    out.Fsettled = await t.js(`Math.abs(document.getElementById('sheet').getBoundingClientRect().top - ${grab.top}) < 2`);
    out.F = await t.js('__P.read()');
    await t.shot('after-drag');
  } }, { base: srv.base, shots: SHOTS, docs: DOCS, allow: ['cyberjapandata', 'openstreetmap', 'yukiyama', 'open-meteo'], verbose: false });
  await srv.close();
  if (!res.ok) { judge('smooth', 'scenario ran: ' + res.failure + ' @ ' + res.step, 'failed', false); return out; }
  judge('A', 'standing, map following, compass on: map redraws a second', out.A.renders_s, out.A.renders_s < 3, '/s');
  judge('B', 'standing, map turning with the phone: map redraws a second', out.B.renders_s, out.B.renders_s < 3, '/s');
  judge('T', 'a quarter turn of the phone: the map follows within 5 degrees', out.T / 1000, out.T < 400, 's');
  judge('C', 'skiing with the map turning: slow frames in 15 s', out.C.slow, out.C.slow < 3);
  judge('D', 'Go tab, 15 s of GPS: panel and status bar moves', out.D.sheetMoves + out.D.topMoves, out.D.sheetMoves + out.D.topMoves === 0);
  judge('E', 'Map tab, 15 s of GPS: panel and status bar moves', out.E.sheetMoves + out.E.topMoves, out.E.sheetMoves + out.E.topMoves === 0);
  judge('F', 'pulling the panel: worst gap behind the finger', Math.max(out.Fdown, out.Fup), Math.max(out.Fdown, out.Fup) <= 2, 'px');
  judge('F2', 'pull down makes it small, pull up makes it large again, back exactly', [out.FsmallAfterDown, out.FlargeAfterUp, out.Fsettled].join('/'), out.FsmallAfterDown && out.FlargeAfterUp && out.Fsettled);
  return out;
}

async function weak(chrome) {
  let delay = 0;
  const waited = [];
  const srv = await lib.startServer(DOCS, { delay: (req) => { if (delay) waited.push(req.url); return delay; } });
  const base = srv.base.replace('127.0.0.1', 'localhost');       // a service worker needs https or localhost
  const out = {};
  const res = await lib.runScenario(chrome, { name: 'weak-signal', timeout: 180000, run: async (t) => {
    await t.send('Network.setBypassServiceWorker', { bypass: false });   // the other tests skip the offline copy; this one is about it
    await t.geo.grant();
    await t.geo.set(FAMILY.lat, FAMILY.lon, { accuracy: 9 });
    await t.goto('');
    await t.tap('#btn-start');
    await t.ready(60000);
    await t.waitFor(`!!__ski.pos`, 'the phone found me', 15000);
    await t.wait(16000);                                       // the app saves where you are every 15 s
    await t.waitFor(`!!navigator.serviceWorker.controller`, 'the offline copy is in charge', 20000);
    await t.waitFor(`caches.keys().then(function (k) { return Promise.all(k.map(function (n) { return caches.open(n).then(function (c) { return c.keys(); }); })); }).then(function (l) { return l.reduce(function (a, b) { return a + b.length; }, 0) > 25; })`, 'the offline copy saved', 20000);
    await t.geo.lose();                                        // and no GPS fix arrives on the next opening
    delay = 4000;                                              // every answer from the server now takes 4 s
    const t0 = Date.now();
    await t.goto('');
    await t.ready(60000);
    out.openS = +((Date.now() - t0) / 1000).toFixed(1);
    out.cam = await t.js(`(function () { var p = __map.project([${FAMILY.lon}, ${FAMILY.lat}]), top = document.getElementById('status').getBoundingClientRect().bottom, bot = document.getElementById('sheet').getBoundingClientRect().top;
      return { zoom: +__map.getZoom().toFixed(1), stale: !!document.querySelector('.me.stale'), off: Math.round(Math.hypot(p.x - innerWidth / 2, p.y - (top + bot) / 2)) }; })()`);
    await t.shot('weak-open');
    delay = 0;
    out.waited = waited.slice(0, 40);
  } }, { base, shots: SHOTS, docs: DOCS, allow: ['cyberjapandata', 'openstreetmap', 'yukiyama', 'open-meteo'], verbose: false });
  await srv.close();
  if (!res.ok) { judge('W', 'weak-signal scenario ran: ' + res.failure + ' @ ' + res.step, 'failed', false); return out; }
  judge('W', 'opening again on a very weak signal: until the map is up', out.openS, out.openS < 3, 's');
  judge('W2', 'it opens where you last were, zoomed in, with a grey "last seen" dot', `zoom ${out.cam.zoom}, ${out.cam.off} px from the middle of the map, grey dot ${out.cam.stale}`, out.cam.zoom >= 15 && out.cam.off < 60 && out.cam.stale);
  return out;
}

(async () => {
  const chrome = await lib.startChrome();
  const raw = {};
  try {
    if (!ONLY || ONLY === 'smooth') raw.smooth = await smooth(chrome);
    if (!ONLY || ONLY === 'weak') raw.weak = await weak(chrome);
  } finally { await chrome.close(); }
  console.log('Smoothness test: ' + DOCS + ' (CPU slowed ' + THROTTLE + 'x)');
  results.forEach((r) => console.log((r.pass ? 'pass ' : 'FAIL ') + r.id.padEnd(3) + ' ' + r.what + ': ' + (typeof r.value === 'number' ? r.value : r.value) + (r.unit ? ' ' + r.unit : '')));
  if (args.includes('--raw')) console.log(JSON.stringify(raw, null, 1));
  const failed = results.filter((r) => !r.pass).length;
  console.log(failed ? '\n' + failed + ' of ' + results.length + ' missed the mark' : '\nAll ' + results.length + ' passed');
  process.exit(failed ? 1 : 0);
})();

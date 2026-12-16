'use strict';
/* The steadier dot and compass in the real app (16 Dec, after Charlie's first day: the dot drifted left and right
   and went on and off the gondola; the arrow turned slowly). Wobbly fake GPS and compass readings go in through the
   test hooks; the checks look at what the app shows. The same behaviour is checked in depth by tests/motion.test.js. */

/* In the page: seeded fake GPS with slow drift, jitter and the odd wild jump, plus the phone's own speed and direction. */
const FAKE = `window.__fake = (function () {
  var clock = Date.now() - 7200000, M_LAT = 110540;
  function mLon(lat) { return Math.cos(lat * Math.PI / 180) * 111320; }
  function rng(seed) { var a = seed >>> 0 || 1; var r = function () { a = (a + 0x6D2B79F5) >>> 0; var t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    r.g = function () { var u = 0, v = 0; while (!u) u = r(); while (!v) v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }; return r; }
  function path(pts, speed, still) {
    var sh = SkiMotion.shape(pts), out = [], n = still ? still : Math.max(1, Math.round(sh.len / speed));
    for (var i = 0; i <= n; i++) {
      var at = still ? 0 : i / n, p = SkiMotion.pointAt(sh, at), q = SkiMotion.pointAt(sh, Math.min(1, at + 0.01));
      out.push({ lat: p.lat, lon: p.lon, at: at, speed: still ? 0 : speed,
        course: still ? null : (Math.atan2((q.lon - p.lon) * mLon(p.lat), (q.lat - p.lat) * M_LAT) * 180 / Math.PI + 360) % 360 });
    }
    return out;
  }
  function noisy(truth, seed, drift, jitter) {
    var r = rng(seed), k = Math.exp(-1 / 15), qd = drift * Math.sqrt(1 - k * k), dx = r.g() * drift, dy = r.g() * drift;
    return truth.map(function (p) {
      dx = dx * k + qd * r.g(); dy = dy * k + qd * r.g();
      var ex = dx + r.g() * jitter, ey = dy + r.g() * jitter;
      if (r() < 0.03) { var a = r() * 6.283, m = 60 + r() * 80; ex += Math.cos(a) * m; ey += Math.sin(a) * m; }
      clock += 1000;
      return { lat: p.lat + ey / M_LAT, lon: p.lon + ex / mLon(p.lat), acc: Math.sqrt(drift * drift + jitter * jitter) / 0.7, t: clock,
        speed: Math.max(0, p.speed + r.g() * 0.25), course: p.course == null ? null : (p.course + r.g() * 4 + 360) % 360 };
    });
  }
  function jitter(list, truth) {
    var sum = 0;
    for (var i = 1; i < list.length; i++) {
      var sx = (list[i].lon - list[i - 1].lon) * mLon(list[i].lat), sy = (list[i].lat - list[i - 1].lat) * M_LAT;
      var tx = (truth[i].lon - truth[i - 1].lon) * mLon(list[i].lat), ty = (truth[i].lat - truth[i - 1].lat) * M_LAT;
      sum += Math.hypot(sx - tx, sy - ty);
    }
    return sum / (list.length - 1);
  }
  function fire(h, acc) { var e = new Event('deviceorientation'); e.webkitCompassHeading = h; e.webkitCompassAccuracy = acc == null ? 8 : acc; window.dispatchEvent(e); }
  function lift(name) { return __ski.data.lifts.filter(function (l) { return l.name === name; })[0]; }
  return { path: path, noisy: noisy, jitter: jitter, fire: fire, lift: lift };
})(); true`;

async function open(t) {
  await t.goto('');
  await t.tap('#btn-browse');
  await t.ready();
  await t.js(FAKE, 'load the fake GPS and compass');
}

module.exports = [
  {
    name: 'steady-dot',
    about: 'Wobbly GPS standing, skiing and riding: the dot barely jumps, the run name holds, the gondola ride is held from the bottom to the top with "how far up", and the dot sits on the cable.',
    run: async (t) => {
      await open(t);
      // 1. standing still at the Ace Family base among buildings: drift 9 m, jitter 6 m, wild jumps
      const still = await t.js(`(function () {
        var truth = __fake.path([[42.8581, 140.7016], [42.8581, 140.7017]], 0, 90), fixes = __fake.noisy(truth, 7, 9, 6), shown = [], rawOk = true;
        fixes.forEach(function (f) { Ski.test.pos(f); shown.push({ lat: __ski.pos.lat, lon: __ski.pos.lon }); if (!__ski.pos.raw || __ski.pos.raw.lat !== f.lat) rawOk = false; });
        return { raw: __fake.jitter(fixes, truth), app: __fake.jitter(shown, truth), rawOk: rawOk };
      })()`, 'stand still for 90 s with wobbly GPS');
      t.log(`      standing still: the dot moves ${still.app.toFixed(1)} m a second, raw GPS ${still.raw.toFixed(1)} m`);
      await t.expect(`${still.app} <= ${still.raw} * 0.4`, `standing still the dot jumps at least 60% less than raw GPS (${still.app.toFixed(1)} against ${still.raw.toFixed(1)} m a second)`);
      await t.expect(`${still.rawOk}`, 'what the phone really said is kept for the day recorder (pos.raw)');

      // 2. skiing Family with wobbly GPS: the run name holds
      const ski = await t.js(`(function () {
        var fam = __ski.data.runs.filter(function (r) { return r.name === 'Family' && r.resort === 'Grand Hirafu'; }).sort(function (a, b) { return b.len - a.len; })[0];
        var truth = __fake.path(fam.pts, 7), fixes = __fake.noisy(truth, 11, 9, 6), names = [], rawNames = [];
        fixes.forEach(function (f) {
          Ski.test.pos(f);
          names.push(document.getElementById('status').firstChild.textContent);
          var r = SkiRoute.locate(__ski.net, f.lat, f.lon).run; rawNames.push(r ? r.name : '-');
        });
        var flips = function (a) { var n = 0; for (var i = 1; i < a.length; i++) if (a[i] !== a[i - 1]) n++; return n; };
        var fam2 = names.filter(function (n) { return n === 'Family'; }).length;
        return { flips: flips(names), rawFlips: flips(rawNames), family: fam2 / names.length, n: names.length };
      })()`, 'ski down Family with wobbly GPS');
      t.log(`      skiing Family: name changed ${ski.flips} times (raw GPS would have changed it ${ski.rawFlips} times); "Family" shown ${Math.round(ski.family * 100)}% of the time`);
      await t.expect(`${ski.flips} <= ${ski.rawFlips} * 0.4`, `the run name flickers at least 60% less than raw GPS (${ski.flips} against ${ski.rawFlips} changes)`);
      await t.expect(`${ski.family} >= 0.85`, `the status bar says Family most of the way down (${Math.round(ski.family * 100)}%)`);

      // 3. riding Ace Gondola with cabin GPS: drift 12 m, jitter 7 m, wild jumps
      const ride = await t.js(`(function () {
        var l = __fake.lift('Ace Gondola'), b = l.pts[0];
        var truth = __fake.path([b, [b[0] + 0.00001, b[1]]], 0, 40).concat(__fake.path(l.pts, l.len / (l.minutes * 60)).map(function (p) { p.ride = true; return p; }));
        var fixes = __fake.noisy(truth, 23, 12, 7), misses = [], queue = 0, bars = [], pct = [];
        fixes.forEach(function (f, i) {
          Ski.test.pos(f);
          var st = document.getElementById('status'), txt = st.innerText, on = txt.indexOf('On Ace Gondola') >= 0, bar = st.querySelector('.ride-bar b');
          if (!truth[i].ride && __ski.lock) queue++;
          if (truth[i].ride && truth[i].at >= 0.15 && truth[i].at <= 0.97 && !(on && /% of the way up/.test(txt) && bar)) misses.push(Math.round(truth[i].at * 100));
          if (bar) bars.push(parseFloat(bar.style.width));
          if (truth[i].ride && Math.abs(truth[i].at - 0.5) < 0.004) pct.push(__ski.lock ? Math.round(__ski.lock.at * 100) : -1);
          if (truth[i].ride && Math.abs(truth[i].at - 0.5) < 0.004) window.__half = { status: txt };
        });
        var forward = bars.every(function (w, i) { return i === 0 || w >= bars[i - 1]; });
        return { misses: misses, queue: queue, forward: forward, bars: bars.length, half: pct[0], halfStatus: window.__half && window.__half.status };
      })()`, 'ride Ace Gondola with wobbly cabin GPS');
      t.log(`      gondola: halfway the app says ${ride.half}% ("${String(ride.halfStatus).replace(/\n/g, ' | ')}")`);
      await t.expect(`${JSON.stringify(ride.misses)}.length === 0`, 'from 15% of the way up to the top, every reading says "On Ace Gondola" with how far up and a progress bar' + (ride.misses.length ? ' (missed at ' + ride.misses.slice(0, 8).join('%, ') + '%)' : ''));
      await t.expect(`${ride.queue} === 0`, 'standing in the queue at the bottom is not riding');
      await t.expect(`${ride.forward} && ${ride.bars} > 50`, 'the progress bar only ever moves forward');
      await t.expect(`${ride.half} >= 40 && ${ride.half} <= 60`, `halfway up it says about halfway (${ride.half}%)`);
      await t.wait(1100);
      await t.expect(`(function () { var d = Ski.test.dot(), l = __fake.lift('Ace Gondola'); return !!d && SkiMotion.project(SkiMotion.shape(l.pts), d.lat, d.lon).d < 2; })()`, 'the blue dot is drawn on the gondola cable (within 2 m)');
      await t.expect(`!!document.querySelector('#map .maplibregl-marker.me.riding')`, 'the dot is marked as riding');
      await t.shot('riding-ace-gondola');
      await t.clean('after the steady-dot checks');
    }
  },
  {
    name: 'steady-dot-mid-ride',
    about: 'A picture halfway up the gondola, and the same in Chinese: the status bar shows how far up, in both languages, with nothing untranslated.',
    run: async (t) => {
      for (const lang of ['en', 'zh']) {
        await t.goto(lang === 'zh' ? '?lang=zh' : '');
        if (await t.js(`!document.getElementById('welcome').hidden`, 'is the welcome card up?')) await t.tap('#btn-browse');
        await t.ready();
        await t.js(FAKE, 'load the fake GPS');
        await t.js(`(function () { var l = __fake.lift('Ace Gondola'), tr = __fake.path(l.pts, l.len / (l.minutes * 60)); window.__ride = __fake.noisy(tr.slice(0, Math.round(tr.length * 0.55)), 5, 12, 7);
          Ski.test.pos(__ride[0]); return true; })()`, 'stand at the bottom of Ace Gondola');
        await t.tap('#btn-locate');
        await t.js(`(function () { __ride.slice(1).forEach(function (f) { Ski.test.pos(f); }); return true; })()`, 'ride halfway up Ace Gondola');
        await t.wait(1200);
        await t.expect(`!!__ski.lock && __ski.lock.lift.name === 'Ace Gondola'`, 'riding Ace Gondola');
        if (lang === 'zh') {
          await t.expect(`document.getElementById('status').innerText.indexOf('已上行') >= 0`, 'the status bar says how far up in Chinese');
          await t.expect(`!window.SkiI18n || !SkiI18n.missing || SkiI18n.missing().length === 0`, 'no untranslated text on the screen');
        } else await t.expect(`/\\d+% of the way up · about \\d+ min to the top/.test(document.getElementById('status').innerText)`, 'the status bar says how far up and how long to the top');
        await t.shot('halfway-up-' + lang);
        await t.clean('halfway up, ' + lang);
      }
    }
  },
  {
    name: 'steady-compass',
    about: 'Compass readings: the arrow follows a quarter turn quickly, the map turns smoothly in compass mode, and the app says what to do when the compass is missing or needs calibrating.',
    run: async (t) => {
      await open(t);
      await t.js(`Ski.test.pos({ lat: 42.8581, lon: 140.7016, acc: 6, speed: 0 }); true`, 'stand at the Ace Family base');
      // no compass readings yet: the second press says why the map cannot turn
      await t.tap('#btn-locate');
      await t.waitFor(`__ski.follow === 'fixed'`, 'following the dot', 3000);
      await t.wait(700);
      await t.tap('#btn-locate');
      await t.waitFor(`!document.getElementById('toast').hidden && document.getElementById('toast').textContent.indexOf('No compass reading yet') >= 0`, 'a message that there is no compass reading yet', 3000);
      await t.expect(`__ski.follow === 'fixed'`, 'the map stays in follow mode rather than pretending to turn');
      // a quarter turn of the phone
      const turn = await t.js(`new Promise(function (done) {
        var t0 = performance.now(), phase = 0, h = 0, hit = null;
        var iv = setInterval(function () {
          var now = performance.now();
          if (phase === 0 && now - t0 > 400) { phase = 1; t0 = now; h = 90; }
          __fake.fire(h);
          var d = Ski.test.dot();
          if (phase === 1 && hit === null && d && d.heading !== null && Math.abs(SkiMotion.angDiff(d.heading, 90)) <= 5) hit = now - t0;
          if (phase === 1 && now - t0 > 1500) { clearInterval(iv); done(hit); }
        }, 16);
      })`, 'turn the phone a quarter turn (compass readings 60 a second)');
      t.log(`      the arrow was within 5 degrees after ${turn === null ? 'never' : Math.round(turn) + ' ms'}`);
      await t.expect(`${turn} !== null && ${turn} <= 350`, `the arrow follows a quarter turn within 0.35 s (${turn === null ? 'never' : Math.round(turn) + ' ms'})`);
      // compass mode: the map turns with the phone
      await t.tap('#btn-locate');
      await t.waitFor(`__ski.follow === 'compass'`, 'the map to switch to turning with the phone', 3000);
      await t.wait(800);
      const mapTurn = await t.js(`new Promise(function (done) {
        // looked at once a screen frame, like an eye would
        var t0 = performance.now(), hit = null, steps = 0, jump = 0, last = __map.getBearing();
        (function look() {
          var now = performance.now(); __fake.fire(180);
          var b = __map.getBearing(), d = Math.abs(SkiMotion.angDiff(b, last)); if (d > 0.01) steps++; if (d > jump) jump = d; last = b;
          if (hit === null && Math.abs(SkiMotion.angDiff(b, 180)) <= 5) hit = now - t0;
          if (now - t0 > 1500) done({ hit: hit, steps: steps, jump: jump }); else requestAnimationFrame(look);
        })();
      })`, 'turn the phone to face south in compass mode');
      t.log(`      the map was within 5 degrees after ${mapTurn.hit === null ? 'never' : Math.round(mapTurn.hit) + ' ms'}, turning in ${mapTurn.steps} steps, the biggest ${Math.round(mapTurn.jump)} degrees`);
      await t.expect(`${mapTurn.hit} !== null && ${mapTurn.hit} <= 450`, `in compass mode the map follows a half turn within 0.45 s (${mapTurn.hit === null ? 'never' : Math.round(mapTurn.hit) + ' ms'})`);
      await t.expect(`${mapTurn.steps} >= 3 && ${mapTurn.jump} <= 45`, `the map glides round, frame by frame, never jumping more than 45 degrees at once (${mapTurn.steps} steps, biggest ${Math.round(mapTurn.jump)} degrees)`);
      await t.expect(`Math.abs(SkiMotion.angDiff(Ski.test.dot().heading, 180)) <= 3`, 'the arrow points the way the phone faces');
      // an unsure compass gets a tip
      await t.js(`__fake.fire(180, -1); true`, 'the iPhone says its compass needs calibrating');
      await t.waitFor(`!document.getElementById('toast').hidden && document.getElementById('toast').textContent.indexOf('figure of 8') >= 0`, 'a tip to wave the phone in a figure of 8', 3000);
      await t.shot('compass-mode-facing-south');
      await t.clean('after the compass checks');
    }
  }
];

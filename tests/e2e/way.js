'use strict';
/* The way ahead at the top while navigating (17 Dec, Charlie: "stop auto rotating the navigation, it should set me in
   the same direction where I'm supposed to be going towards, like in Google Maps"; "still a bit laggy"). */
const { phone, tapVisible } = require('./_mobile');

const SETUP = `(function () {
  window.__off = function (a, b) { return Math.abs(((a - b) % 360 + 540) % 360 - 180); };
  // the way ahead, measured here on its own: from the dot to the point 160 m further along the drawn route
  window.__ahead = function () { var c = __ski.route && __ski.route.coords, d = Ski.test.dot(); if (!c || !d) return null;
    var M = 110540, k = Math.cos(d.lat * Math.PI / 180) * 111320, bi = 0, bd = 1e9;
    for (var i = 0; i < c.length; i++) { var dd = Math.hypot((c[i][1] - d.lat) * M, (c[i][0] - d.lon) * k); if (dd < bd) { bd = dd; bi = i; } }
    var acc = 0, j = bi; while (j + 1 < c.length && acc < 160) { acc += Math.hypot((c[j + 1][1] - c[j][1]) * M, (c[j + 1][0] - c[j][0]) * k); j++; }
    var t = c[j]; return (Math.atan2((t[0] - d.lon) * k, (t[1] - d.lat) * M) * 180 / Math.PI + 360) % 360; };
  window.__fire = function (h) { var e = new Event('deviceorientation'); e.webkitCompassHeading = (h + 360) % 360; e.webkitCompassAccuracy = 10; window.dispatchEvent(e); };
  window.__rebuilds = 0;
  new MutationObserver(function (l) { l.forEach(function (m) { if (m.removedNodes.length > 2) __rebuilds++; }); }).observe(document.getElementById('sheet-body'), { childList: true });
  return true; })()`;

module.exports = [
  {
    name: 'way-ahead',
    about: '320×568, navigating from the top of the King Gondola to the Ace Family lift: the whole way shows start at the bottom and end at the top; following, the way ahead is at the top; turning the phone never turns the map, and a second tap does not switch to compass mode; skiing keeps the way ahead at the top without rebuilding the panel; the north button gives north up and back.',
    run: async (t) => {
      await phone(t);
      await t.js(SETUP, 'helpers');
      await t.js(`DeviceOrientationEvent.requestPermission = function () { return Promise.resolve('granted'); }; true`);
      const top = await t.js(`(function () { var l = __ski.data.lifts.filter(function (x) { return x.name === 'King Gondola'; })[0]; return l.pts[l.pts.length - 1]; })()`);
      for (let i = 0; i < 3; i++) { await t.js(`Ski.test.pos({ lat: ${top[0]}, lon: ${top[1]}, acc: 6, speed: 0 }); true`); await t.wait(300); }
      await t.expect(`(function () { var L = __ski.data.lifts, i = L.map(function (x) { return x.name; }).indexOf('Ace Family Quad #1'); return Ski.goTo({ name: L[i].name, nodes: [L[i].b], lift: i }); })()`, 'a way is found to the Ace Family lift');
      await t.waitFor(`!!(__ski.route && __ski.route.coords) && !__map.isMoving()`, 'the whole way shown', 8000);
      await t.wait(500);
      await t.expect(`(function () { var c = __ski.route.coords, far = c[0], fd = -1; c.forEach(function (p) { var d = Math.hypot(p[0] - c[0][0], p[1] - c[0][1]); if (d > fd) { fd = d; far = p; } });
        var a = __map.project(c[0]), b = __map.project(far); return a.y > b.y + 60 && Math.abs(a.x - b.x) < Math.abs(a.y - b.y) * 0.35; })()`, 'the whole way: the start at the bottom of the screen, the far end straight above it');
      await t.shot('whole-way');
      // following: the way ahead at the top
      await tapVisible(t, '#btn-locate');
      await t.waitFor(`__ski.follow === 'fixed' && !__map.isMoving()`, 'following me', 4000);
      await t.wait(1800);
      await t.expect(`__off(__map.getBearing(), __ahead()) <= 22`, 'the way ahead is at the top (' + Math.round(await t.js(`__off(__map.getBearing(), __ahead())`)) + ' degrees off)');
      // the phone turns: compass readings 60 a second, a quarter turn then a half turn; the map does not move
      const b0 = await t.js('__map.getBearing()');
      await t.js(`(function () { var i = 0, iv = setInterval(function () { __fire(i < 60 ? 30 : i < 120 ? 120 : 210); if (++i > 180) clearInterval(iv); }, 16); })(); true`);
      await t.wait(3300);
      await t.expect(`__off(__map.getBearing(), ${b0}) < 1`, 'turning the phone round does not turn the map (' + (await t.js(`__off(__map.getBearing(), ${b0})`)).toFixed(1) + ' degrees)');
      await t.expect(`Math.abs(SkiMotion.angDiff(Ski.test.dot().heading, 210)) <= 5`, 'the cone on the dot still shows which way the phone faces');
      await tapVisible(t, '#btn-locate');
      await t.wait(600);
      await t.expect(`__ski.follow === 'fixed'`, 'a second tap keeps following (no "the map turns with you" while navigating)');
      // ski 25 readings down the way: the way ahead stays at the top; the panel is updated, never rebuilt
      await t.js(`window.__rebuilds = 0; window.__err = []; window.__said = {}; (function () {
        var c = __ski.route.coords, M = 110540, k = Math.cos(c[0][1] * Math.PI / 180) * 111320, seg = [];
        for (var j = 1; j < c.length; j++) seg.push(Math.hypot((c[j][1] - c[j - 1][1]) * M, (c[j][0] - c[j - 1][0]) * k));
        function at(d) { for (var j = 0; j < seg.length; j++) { if (d <= seg[j]) { var u = d / seg[j]; return [c[j][1] + (c[j + 1][1] - c[j][1]) * u, c[j][0] + (c[j + 1][0] - c[j][0]) * u]; } d -= seg[j]; } return [c[c.length - 1][1], c[c.length - 1][0]]; }
        var i = 0, iv = setInterval(function () { var p = at(20 + i * 9); Ski.test.pos({ lat: p[0], lon: p[1], acc: 6, speed: 9 });
          var m = document.querySelector('#sheet-body ol.steps li.now .m'); if (m) __said[m.textContent] = 1;
          if (i > 3 && !__map.isMoving()) __err.push(__off(__map.getBearing(), __ahead()));
          if (++i >= 25) { clearInterval(iv); window.__skied = true; } }, 400); })(); true`);
      await t.waitFor(`window.__skied === true`, 'skiing 25 readings down the way', 15000);
      await t.wait(1500);
      const err = await t.js(`(function () { var e = __err.slice().sort(function (a, b) { return a - b; }); return { mean: Math.round(e.reduce(function (a, b) { return a + b; }, 0) / (e.length || 1)), max: Math.round(e[e.length - 1] || 0), n: e.length }; })()`);
      await t.expect(`${err.n} >= 10 && ${err.mean} <= 20 && ${err.max} <= 45`, `skiing, the way ahead stays at the top (typically ${err.mean} degrees off, at most ${err.max})`);
      await t.expect(`__rebuilds === 0`, 'the Go panel was updated in place, never rebuilt (' + await t.js('__rebuilds') + ' rebuilds)');
      await t.expect(`Object.keys(__said).length >= 2`, 'and what it says did change: ' + await t.js(`Object.keys(__said).join(' / ')`));
      await t.shot('skiing-way-up');
      // the north button: north at the top, and it stays there while you ski on; again: the way ahead
      await tapVisible(t, '#btn-compass');
      await t.waitFor(`!__map.isMoving() && __off(__map.getBearing(), 0) < 1`, 'north at the top', 3000);
      await t.js(`(function () { var c = __ski.route.coords, n = Math.floor(c.length * 0.45); Ski.test.pos({ lat: c[n][1], lon: c[n][0], acc: 6, speed: 9 }); })(); true`);
      await t.wait(1500);
      await t.expect(`__off(__map.getBearing(), 0) < 1`, 'north stays at the top while navigating on');
      await tapVisible(t, '#btn-compass');
      await t.waitFor(`!__map.isMoving() && __off(__map.getBearing(), __ski.route.view) < 2`, 'the north button again: back to the way ahead at the top', 4000);
      // ending the way: back to normal, and the second tap may turn the map with the phone again
      await t.js(`(function () { var b = document.querySelector('#sheet [data-act="end"]'); if (b) b.click(); return true; })()`);
      await t.waitFor(`!__ski.route`, 'the way ended', 3000);
      await t.js(`(function () { var i = 0, iv = setInterval(function () { __fire(90); if (++i > 30) clearInterval(iv); }, 16); })(); true`);
      await t.wait(600);
      await tapVisible(t, '#btn-locate');
      await t.wait(400);
      await t.expect(`__ski.follow === 'compass'`, 'not navigating, the second tap still turns the map with the phone, as before');
      await t.clean('after the way-ahead checks');
    }
  }
];

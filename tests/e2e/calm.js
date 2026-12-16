'use strict';
/* A calmer, steadier app (16 Dec evening, Charlie: "the windows keep bouncing up and down", "a delay in pulling the
   bar down", "too much visuals", "remove the restaurants' names in Hirafu town, no restaurant images"). */
const { phone, hittable, tapVisible, drag } = require('./_mobile');

const VIS = `(document.querySelector('#tabs').getBoundingClientRect().top - document.querySelector('#sheet').getBoundingClientRect().top)`;
const FOOD_LAYERS = "['places-icon', 'places-label', 'pois-dot', 'pois-label']";

module.exports = [
  {
    name: 'calm-town-food',
    about: 'No restaurant names, dots or pictures in Hirafu town, even zoomed right in; the mountain huts still show once you zoom in, and not from far out; street-block names are gone.',
    run: async (t) => {
      await phone(t);
      await t.waitFor(`!!__map.getLayer('places-icon')`, 'the place pictures are on the map', 8000);
      // Hirafu town, below the Ace and King lifts, close up
      for (const [lon, lat] of [[140.7025, 42.8590], [140.7090, 42.8615], [140.6985, 42.8627]]) {
        await t.js(`__map.jumpTo({ center: [${lon}, ${lat}], zoom: 17, bearing: 0, pitch: 0 }); true`);
        await t.waitFor(`!__map.isMoving() && __map.loaded()`, 'the town view drawn', 8000);
        await t.wait(400);
        await t.expect(`__map.queryRenderedFeatures({ layers: ${FOOD_LAYERS} }).filter(function (f) { return f.properties.kind === 'food'; }).length === 0`, 'no restaurant in Hirafu town at ' + lat + ', ' + lon);
        await t.expect(`__map.queryRenderedFeatures({ layers: ['towns-small'] }).filter(function (f) { return /jo|chome/.test(f.properties.name); }).length === 0`, 'no street-block names');
      }
      await t.shot('town-close-up');
      // The Lookout Cafe (922 m) on the mountain: shown zoomed in, not from far away
      const hut = [140.6663, 42.8619];
      await t.js(`__map.jumpTo({ center: [${hut[0]}, ${hut[1]}], zoom: 15.8, bearing: 0, pitch: 0 }); true`);
      await t.waitFor(`!__map.isMoving() && __map.loaded()`, 'the hut view drawn', 8000);
      await t.wait(600);
      await t.expect(`__map.queryRenderedFeatures({ layers: ['places-icon'] }).some(function (f) { return f.properties.kind === 'food'; })`, 'the mountain hut shows when zoomed in');
      await t.expect(`__map.queryRenderedFeatures({ layers: ['places-label'] }).some(function (f) { return /Lookout/.test(f.properties.label); })`, 'with its name');
      await t.js(`__map.jumpTo({ center: [${hut[0]}, ${hut[1]}], zoom: 13.8, bearing: 0, pitch: 0 }); true`);
      await t.waitFor(`!__map.isMoving() && __map.loaded()`, 'the far view drawn', 8000);
      await t.wait(600);
      await t.expect(`(function () { var p = __map.project(${JSON.stringify(hut)}); return __map.queryRenderedFeatures([[p.x - 30, p.y - 30], [p.x + 30, p.y + 30]], { layers: ['places-label'] }).every(function (f) { return f.properties.kind !== 'food'; }); })()`, 'no hut names from far out');
      await t.clean('after the town food check');
    }
  },
  {
    name: 'calm-panel',
    about: '320×568: the panel rests at the same two heights whatever is in it; GPS updates never move it or the status bar; dragging the content down at the top makes it small, dragging up makes it large again.',
    run: async (t) => {
      await phone(t);
      const heights = {};
      for (const id of ['map', 'go', 'record', 'friends', 'more']) {
        await tapVisible(t, '#tabs [data-tab="' + id + '"]');
        await t.waitFor(`__ski.tab === '${id}' && !document.querySelector('#sheet').classList.contains('is-small')`, id + ' tab open with the large panel', 3000);
        await t.wait(600);
        heights[id] = await t.js(`Math.round(${VIS})`);
      }
      const hs = Object.values(heights);
      await t.expect(`${Math.max(...hs) - Math.min(...hs)} === 0`, 'the large panel is the same height on every tab: ' + JSON.stringify(heights));
      // twenty GPS readings, standing and walking: nothing moves
      await tapVisible(t, '#tabs [data-tab="go"]');
      await t.js(`window.__moves = 0; (function () { var s = null, b = null; (function f() { var st = document.getElementById('sheet').getBoundingClientRect().top, tb = document.getElementById('status').getBoundingClientRect().bottom;
        if (s !== null && (Math.abs(st - s) > 1 || Math.abs(tb - b) > 1)) __moves++; s = st; b = tb; requestAnimationFrame(f); })(); })(); true`);
      await t.js(`(function () { var i = 0; var iv = setInterval(function () { var lat = 42.8608 + i * 0.00004, lon = 140.6970 + i * 0.00002; Ski.test.pos({ lat: lat, lon: lon, acc: 8 + (i % 5) * 9, speed: i % 7 ? 1.3 : 0, t: Date.now() }); if (++i >= 20) clearInterval(iv); }, 250); })(); true`);
      await t.wait(6000);
      await t.expect(`__moves === 0`, 'twenty GPS readings never moved the panel or the status bar');
      await tapVisible(t, '#tabs [data-tab="map"]');
      await t.waitFor(`__ski.tab === 'map' && document.getElementById('sheet-body').scrollTop === 0`, 'the Map tab, content at the top', 3000);
      const body = await t.js(`(function () { var b = document.getElementById('sheet-body').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + 30 }; })()`);
      await drag(t, body, { x: body.x, y: body.y + 110 });
      await t.waitFor(`document.getElementById('sheet').classList.contains('is-small')`, 'dragging the content down at the top makes the panel small', 2000);
      await t.wait(600);
      await t.expect(hittable('#tabs [data-tab="go"]'), 'the tab bar stays on top of the small panel');
      const body2 = await t.js(`(function () { var b = document.getElementById('sheet-body').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + 20 }; })()`);
      await drag(t, body2, { x: body2.x, y: body2.y - 110 });
      await t.waitFor(`!document.getElementById('sheet').classList.contains('is-small')`, 'dragging the small panel up makes it large again', 2000);
      await t.wait(600);
      await t.expect(`Math.abs(Math.round(${VIS}) - ${heights.map}) < 2`, 'back to exactly the large height');
      await t.shot('panel-large-again');
      await t.clean('after the calm panel check');
    }
  }
];

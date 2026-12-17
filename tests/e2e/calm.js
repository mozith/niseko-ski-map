'use strict';
/* A calmer, steadier app (16 Dec evening, Charlie: "the windows keep bouncing up and down", "a delay in pulling the
   bar down", "too much visuals", "remove the restaurants' names in Hirafu town, no restaurant images"; 17 Dec: "remove
   all of the places irrelevant to the ski locations; cafes on the mountain can stay; bathrooms, ticketing booths"). */
const { phone, hittable, tapVisible, drag } = require('./_mobile');

const VIS = `(document.querySelector('#tabs').getBoundingClientRect().top - document.querySelector('#sheet').getBoundingClientRect().top)`;
const FOOD_LAYERS = "['places-icon', 'places-label', 'pois-dot', 'pois-label']";

module.exports = [
  {
    name: 'calm-town-food',
    about: 'Only places that belong on a ski map (17 Dec): no restaurant in any village or base lodge at any of the five resorts, even zoomed right in; the five huts up the hill show once you zoom in, with their names, and not from far out; ticket counters, toilets and ski patrol show; no street-block names.',
    run: async (t) => {
      await phone(t);
      await t.waitFor(`!!__map.getLayer('places-icon')`, 'the place pictures are on the map', 8000);
      const view = async (lon, lat, zoom, what) => {
        await t.js(`__map.jumpTo({ center: [${lon}, ${lat}], zoom: ${zoom}, bearing: 0, pitch: 0 }); true`);
        await t.waitFor(`!__map.isMoving() && __map.loaded()`, what + ' drawn', 8000);
        await t.wait(450);
      };
      const food = `__map.queryRenderedFeatures({ layers: ${FOOD_LAYERS} }).filter(function (f) { return f.properties.kind === 'food'; })`;
      // Hirafu town (three spots), Hirafu base lodges, Hanazono 308, Niseko Village base, Annupuri base, Moiwa base
      const villages = [['Hirafu town', 140.7025, 42.8590], ['Hirafu town east', 140.7090, 42.8615], ['Hirafu gondola base', 140.6985, 42.8627],
        ['Hanazono 308', 140.6999, 42.8930], ['Niseko Village base', 140.6834, 42.8455], ['Annupuri base', 140.6460, 42.8487], ['Moiwa base', 140.6290, 42.8482]];
      for (const [name, lon, lat] of villages) {
        await view(lon, lat, 17, name);
        await t.expect(`${food}.length === 0`, 'no restaurant at ' + name + ' (' + await t.js(`${food}.map(function (f) { return f.properties.label || f.properties.name; }).join(', ') || 'none'`) + ')');
        await t.expect(`__map.queryRenderedFeatures({ layers: ['towns-small'] }).filter(function (f) { return /jo|chome/.test(f.properties.name); }).length === 0`, 'no street-block names at ' + name);
      }
      await t.shot('village-close-up');
      // the huts up the hill: each shown with its name when zoomed in
      for (const [name, lon, lat] of [['Lookout', 140.6663, 42.8619], ['1000m Hut', 140.6692, 42.8681], ['NEST813', 140.6801, 42.8678], ['Boyoso', 140.6934, 42.8680], ['Paradise Hut', 140.6524, 42.8563]]) {
        await view(lon, lat, 15.8, name);
        await t.expect(`__map.queryRenderedFeatures({ layers: ['places-label'] }).some(function (f) { return f.properties.kind === 'food' && f.properties.label.indexOf(${JSON.stringify(name.replace('m Hut', ''))}) >= 0; })`, 'the hut ' + name + ' shows with its name');
      }
      const hut = [140.6663, 42.8619];
      await view(hut[0], hut[1], 13.8, 'the far view');
      await t.expect(`(function () { var p = __map.project(${JSON.stringify(hut)}); return __map.queryRenderedFeatures([[p.x - 30, p.y - 30], [p.x + 30, p.y + 30]], { layers: ['places-label'] }).every(function (f) { return f.properties.kind !== 'food'; }); })()`, 'no hut names from far out');
      // ticket counters, toilets and ski patrol are on the map
      await view(140.6984, 42.8620, 16.2, 'Grand Hirafu .Base');
      await t.expect(`__map.queryRenderedFeatures({ layers: ['places-icon'] }).some(function (f) { return f.properties.kind === 'ticket'; })`, 'the .Base ticket counter shows');
      await t.expect(`__map.queryRenderedFeatures({ layers: ['places-label'] }).some(function (f) { return f.properties.kind === 'ticket' && /ticket/i.test(f.properties.label); })`, 'labelled Lift tickets');
      await t.expect(`__map.queryRenderedFeatures({ layers: ['places-icon'] }).some(function (f) { return f.properties.kind === 'toilets'; })`, 'the toilets there show');
      await t.shot('tickets-and-toilets');
      await t.expect(`__ski.data.places.filter(function (p) { return p.kind === 'ticket'; }).length === 6`, 'six ticket counters: three at Grand Hirafu, Hanazono, Niseko Village, Annupuri');
      await t.expect(`__map.getSource('places')._data.features.filter(function (f) { return f.properties.kind === 'firstaid'; }).length >= 3`, 'the ski patrol huts are on the map');
      await t.expect(`__map.getSource('places')._data.features.filter(function (f) { return f.properties.kind === 'food'; }).length === 5`, 'exactly the five mountain huts among the food places: ' + await t.js(`__map.getSource('places')._data.features.filter(function (f) { return f.properties.kind === 'food'; }).map(function (f) { return f.properties.label; }).join(', ')`));
      // search still finds a village restaurant by its name
      await t.js(`Ski.open('search', 'Ginger'); true`);
      await t.waitFor(`/Ginger/.test(document.getElementById('sheet-body').textContent)`, 'search still finds the restaurant Ginger by name', 3000);
      await t.clean('after the places check');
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

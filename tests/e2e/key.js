'use strict';
/* The key for every kind of line, lift badges and route colours (16 Dec, Charlie: "have indicators on the types
   of line, or a line that tells you what is which"). */
const { AT, phone, hittable, tapVisible } = require('./_mobile');

const ROUTE = { run: '#2f86ff', lift: '#8b5cf6', walk: '#8a94a6', above: '#ff3b30' };
const rgb = (hex) => 'rgb(' + [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ') + ')';

module.exports = [
  {
    name: 'key-everywhere',
    about: '320×568: the key button is on the map and reachable from every tab; it opens the full key with every kind of line, dot and badge; the Full key chip opens it too.',
    run: async (t) => {
      await phone(t);
      for (const id of ['map', 'go', 'record', 'friends', 'more']) {
        await tapVisible(t, '#tabs [data-tab="' + id + '"]');
        await t.waitFor(`__ski.tab === '${id}'`, id + ' tab opens', 3000);
        await t.expect(hittable('#btn-key'), 'the key button can be tapped on the ' + id + ' tab');
        await tapVisible(t, '#btn-key');
        await t.waitFor(`__ski.view === 'key'`, 'the key opens from the ' + id + ' tab', 3000);
        await t.expect(`document.querySelectorAll('#sheet-body .key-row').length >= 26 && document.querySelectorAll('#sheet-body .key-h').length === 6`, 'the key has all six sections and every line, dot and badge');
        await tapVisible(t, '#btn-key');
        await t.waitFor(`__ski.view !== 'key'`, 'tapping the key button again closes it', 3000);
      }
      await tapVisible(t, '#tabs [data-tab="map"]');
      await t.tap('#sheet-body [data-act="key"]');
      await t.waitFor(`__ski.view === 'key'`, 'the "Full key" chip under the colour key opens it', 3000);
      // the samples are drawn in the map's own colours
      await t.expect(`(function () { var h = document.getElementById('sheet-body').innerHTML; return ['#1faa59', '#e5343a', '#3a3f4b', '${ROUTE.run}', '${ROUTE.lift}', '${ROUTE.walk}', '${ROUTE.above}'].every(function (c) { return h.indexOf(c) >= 0; }); })()`, 'the key shows the same colours as the map for runs, lifts and each part of a route');
      await t.expect(`document.querySelectorAll('#sheet-body .key-b svg').length >= 5`, 'the gondola, chair, food, toilet and first aid badges are drawn');
      await t.expect(`(function () { var b = document.getElementById('sheet-body'); return getComputedStyle(b).overflowX === 'hidden' && b.scrollLeft === 0; })()`, 'the key panel cannot be pushed sideways by a finger, and sits straight');
      await t.shot('key-small-phone');
      await t.clean('after the key checks');
    }
  },
  {
    name: 'key-chinese',
    about: 'The key and the new labels in Chinese: nothing untranslated.',
    run: async (t) => {
      await t.goto(AT + '&lang=zh&open=key');
      await t.ready();
      await t.waitFor(`__ski.view === 'key'`, 'the key is open', 5000);
      await t.expect(`document.getElementById('sheet-body').innerText.indexOf('吊厢缆车') >= 0 && document.getElementById('sheet-body').innerText.indexOf('紫色') >= 0`, 'the key reads in Chinese');
      await t.expect(`!window.SkiI18n || !SkiI18n.missing || SkiI18n.missing().length === 0`, 'no untranslated text (SkiI18n.missing)');
      await t.shot('key-chinese');
      await t.clean('after the Chinese key');
    }
  },
  {
    name: 'lift-badges',
    about: 'Each lift line shows what kind of lift it is: gondola cabins on gondolas, chairs on chairlifts.',
    run: async (t) => {
      await t.goto(AT + '&cam=140.690,42.863,15.2,0,0');
      await t.ready();
      await t.waitFor(`!!__map.getLayer('lifts-icon')`, 'the lift badges layer', 8000);
      await t.waitFor(`(function () { var f = __map.queryRenderedFeatures({ layers: ['lifts-icon'] }); return f.some(function (x) { return x.properties.kind === 'gondola' && /Ace Gondola/.test(x.properties.name); }); })()`, 'a gondola badge on Ace Gondola', 8000);
      await t.js(`__map.jumpTo({ center: [140.6985, 42.8598], zoom: 15.3 }), true`, 'look at the Ace Family Quad');
      await t.waitFor(`__map.queryRenderedFeatures({ layers: ['lifts-icon'] }).some(function (x) { return x.properties.kind === 'chair' && /Ace Family Quad/.test(x.properties.name); })`, 'a chair badge on Ace Family Quad', 8000);
      await t.expect(`__ski.data.lifts.every(function (l) { var f = __map.querySourceFeatures('lifts').filter(function (x) { return x.properties.name === l.name.replace(/\\s+#\\d+$/, '') || x.properties.name === l.name; })[0]; return !f || f.properties.kind === (/gondola|mixed_lift|cable_car/.test(l.type) ? 'gondola' : l.type === 'magic_carpet' ? 'carpet' : 'chair'); })`, 'every lift line knows whether it is a gondola or a chairlift');
      await t.shot('lift-badges');
      await t.clean('after the lift badges');
    }
  },
  {
    name: 'route-colours',
    about: 'A route with a lift ride: ski parts blue, the lift part violet, numbered dots on the map that match the numbered list in colour and count.',
    run: async (t) => {
      await t.goto(AT + '&go=1');                       // to King Holiday Pair #1: walk, Ace Gondola up, then runs
      await t.ready();
      await t.waitFor(`!!__ski.route`, 'a route', 5000);
      const kinds = await t.js(`__ski.route.plan.steps.map(function (s) { return s.above ? 'above' : s.kind === 'up' || s.kind === 'down' ? 'lift' : s.kind; })`, 'the kinds of step');
      await t.expect(`${JSON.stringify(kinds)}.indexOf('lift') >= 0 && ${JSON.stringify(kinds)}.indexOf('run') >= 0`, 'the route has a lift ride and runs (' + kinds.join(', ') + ')');
      await t.expect(`__map.querySourceFeatures('route').length > 0 && __map.querySourceFeatures('route').every(function (f) { return ['run', 'lift', 'walk'].indexOf(f.properties.kind) >= 0; })`, 'each piece of the route on the map knows what you do on it');
      await t.expect(`JSON.stringify(__map.getPaintProperty('route-halo', 'line-color')).indexOf('${ROUTE.lift}') >= 0`, 'lift parts of the route are drawn violet');
      await t.tap('#tabs [data-tab="go"]');
      await t.waitFor(`__ski.view === 'route' && document.querySelectorAll('#sheet-body ol.steps li').length === ${kinds.length}`, 'the list of steps', 5000);
      await t.tap('#sheet-body [data-act="fit"]');
      await t.waitFor(`!__map.isMoving()`, 'the whole way in view', 5000);
      await t.wait(400);
      await t.expect(`__map.queryRenderedFeatures({ layers: ['route-num-bg'] }).length === ${kinds.length}`, `one numbered dot on the map for each of the ${kinds.length} steps`);
      const want = kinds.map((k) => rgb(ROUTE[k] || ROUTE.run));
      await t.expect(`(function () { var want = ${JSON.stringify(want)}; return Array.prototype.every.call(document.querySelectorAll('#sheet-body ol.steps .n'), function (n, i) { return getComputedStyle(n).backgroundColor === want[i]; }); })()`, 'each number in the list has the same colour as its piece of the route');
      await t.shot('route-colours');
      await t.clean('after the route colours');
    }
  }
];

'use strict';
const { FAMILY, phone, hittable, tapVisible, drag } = require('./_mobile');

module.exports = [
  {
    name: 'mobile-controls',
    about: '320×568: all five tabs, panel close/return, map looks and 3D controls respond to real touches.',
    run: async (t) => {
      await phone(t);
      for (const id of ['go', 'record', 'friends', 'more', 'map']) {
        await tapVisible(t, '#tabs [data-tab="' + id + '"]');
        await t.waitFor(`__ski.tab === '${id}' && document.body.dataset.tab === '${id}'`, id + ' tab opens', 3000);
        await t.expect(`!!document.querySelector('#tabs [data-tab="${id}"][aria-current="page"]') && document.querySelector('#sheet-body').innerText.trim().length > 0`, id + ' is selected and has content');
      }
      await tapVisible(t, '#btn-look');
      await t.waitFor(`__ski.view === 'look'`, 'Map look opens', 3000);
      for (const look of ['photo', 'street', 'trail']) {
        await t.tap('#s-look [data-v="' + look + '"]');
        await t.waitFor(`__ski.look === '${look}' && !!document.querySelector('#s-look [data-v="${look}"].on')`, look + ' is selected', 3000);
      }
      await t.tap('#sheet-body [data-act="close"]');
      await t.waitFor(`__ski.tab === 'map' && __ski.view === 'idle'`, 'Done returns to Map', 3000);
      await tapVisible(t, '#btn-view');
      await t.waitFor('__ski.tilt && __map.getPitch() > 20 && !__map.isMoving()', '3D tilts the map', 5000);
      await tapVisible(t, '#btn-view');
      await t.waitFor('!__ski.tilt && __map.getPitch() < 1 && !__map.isMoving()', '2D flattens the map', 5000);
      await t.tap('#sheet-body [data-act="search"]');
      await t.waitFor(`__ski.view === 'search'`, 'search opens', 3000);
      await tapVisible(t, '#tabs [data-tab="map"]');
      await t.waitFor(`__ski.view === 'idle'`, 'current Map tab returns from search', 3000);
      await t.shot('short-phone-map');
      await t.clean('after mobile controls');
    }
  },
  {
    name: 'mobile-scroll',
    about: '320×568: a finger scrolls long Go and Map look panels without moving the map; bottom tabs remain reachable.',
    run: async (t) => {
      await phone(t);
      for (const panel of ['go', 'look']) {
        if (panel === 'go') await tapVisible(t, '#tabs [data-tab="go"]');
        else { await tapVisible(t, '#tabs [data-tab="map"]'); await tapVisible(t, '#btn-look'); }
        await t.waitFor(`document.querySelector('#sheet-body').scrollHeight > document.querySelector('#sheet-body').clientHeight + 60`, panel + ' has scrollable overflow', 3000);
        const start = await t.js(`(function () { var b = document.querySelector('#sheet-body').getBoundingClientRect(), c = __map.getCenter(); return { x: b.left + b.width / 2, top: b.top, bottom: Math.min(b.bottom, document.querySelector('#tabs').getBoundingClientRect().top), lon: c.lng, lat: c.lat }; })()`);
        await drag(t, { x: start.x, y: start.bottom - 25 }, { x: start.x, y: start.top + 35 });
        await t.waitFor(`document.querySelector('#sheet-body').scrollTop > 40`, panel + ' content scrolls under a real touch drag', 3000);
        await t.expect(`Math.abs(__map.getCenter().lng - ${start.lon}) < 0.00001 && Math.abs(__map.getCenter().lat - ${start.lat}) < 0.00001`, 'scrolling the panel does not pan the map');
        await t.expect(hittable('#tabs [data-tab="map"]'), 'Map tab remains uncovered after scrolling ' + panel);
        await t.shot(panel + '-scrolled');
      }
      await tapVisible(t, '#tabs [data-tab="map"]');
      await t.waitFor(`__ski.view === 'idle'`, 'Map tab closes the scrolled panel', 3000);
      await t.clean('after mobile panel drags');
    }
  },
  {
    name: 'mobile-location',
    about: '320×568: denied location recovers through Try again using synthetic GPS, then the blue dot is visible.',
    run: async (t) => {
      await t.geo.deny();
      await phone(t, '');
      await tapVisible(t, '#btn-locate');
      await t.waitFor(`__ski.view === 'lochelp' && __ski.gpsFail === 1`, 'denied location shows help', 5000);
      await t.geo.grant();
      await t.geo.set(FAMILY.lat, FAMILY.lon);
      await t.tap('#sheet-body [data-act="locate-retry"]');
      await t.waitFor(`__ski.pos && __ski.pos.source === 'gps' && __ski.view === 'idle' && !__map.isMoving()`, 'retry finds synthetic GPS and closes help', 10000);
      await t.waitFor(`(function () { var e = document.querySelector('#map .maplibregl-marker.me .dot'); if (!e) return false; var b = e.getBoundingClientRect(), x = b.left + b.width / 2, y = b.top + b.height / 2; var hit = document.elementFromPoint(x, y); return x > 0 && x < innerWidth && y > 0 && y < innerHeight && hit && !!hit.closest('#map'); })()`, 'the location dot is on screen and not behind the sheet', 4000);
      await t.shot('short-phone-located');
      await t.clean('after location recovery');
    }
  }
];

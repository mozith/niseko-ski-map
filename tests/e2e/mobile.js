'use strict';
const { FAMILY, AT, phone, hittable, tapVisible, drag } = require('./_mobile');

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
    name: 'mobile-sheet-drag',
    about: '320×568: dragging the handle resizes Go and Map look without losing the panel, scroll position or map position.',
    run: async (t) => {
      await phone(t);
      for (const panel of ['go', 'look']) {
        if (panel === 'go') await tapVisible(t, '#tabs [data-tab="go"]');
        else { await tapVisible(t, '#tabs [data-tab="map"]'); await tapVisible(t, '#btn-look'); }
        const body = await t.js(`(function () { var b = document.querySelector('#sheet-body').getBoundingClientRect(); return { x: b.left + b.width / 2, top: b.top, bottom: b.bottom }; })()`);
        await drag(t, { x: body.x, y: body.bottom - 20 }, { x: body.x, y: body.top + 20 });
        await t.waitFor(`document.querySelector('#sheet-body').scrollTop > 30`, panel + ' is scrolled before resizing', 3000);
        // the panel now slides behind the tab bar instead of changing its height, so measure the part you can see
        const before = await t.js(`(function () { var c = __map.getCenter(); return { height: (document.querySelector('#tabs').getBoundingClientRect().top - document.querySelector('#sheet').getBoundingClientRect().top), scroll: document.querySelector('#sheet-body').scrollTop, tab: __ski.tab, view: __ski.view, lon: c.lng, lat: c.lat }; })()`);
        for (const down of [true, false]) {
          await t.expect(hittable('#sheet-grab'), 'the handle is reachable with ' + panel + ' content scrolled');
          const grab = await t.js(`(function () { var b = document.querySelector('#sheet-grab').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
          await drag(t, grab, { x: grab.x, y: grab.y + (down ? 75 : -100) });
          await t.waitFor(`document.querySelector('#sheet').classList.contains('is-small') === ${down} && document.querySelector('#sheet-grab').getAttribute('aria-expanded') === '${!down}'`, 'handle drag ' + (down ? 'collapses ' : 'expands ') + panel, 3000);
          await t.waitFor(down
            ? `(document.querySelector('#tabs').getBoundingClientRect().top - document.querySelector('#sheet').getBoundingClientRect().top) < ${before.height - 30}`
            : `Math.abs((document.querySelector('#tabs').getBoundingClientRect().top - document.querySelector('#sheet').getBoundingClientRect().top) - ${before.height}) < 2`, 'the sheet visibly ' + (down ? 'shrinks' : 'returns to its expanded height'), 2000);
          await t.expect(`__ski.tab === ${JSON.stringify(before.tab)} && __ski.view === ${JSON.stringify(before.view)} && Math.abs(document.querySelector('#sheet-body').scrollTop - ${before.scroll}) < 2`, 'resizing keeps the active panel and its scroll position');
          await t.expect(`Math.abs(__map.getCenter().lng - ${before.lon}) < 0.00001 && Math.abs(__map.getCenter().lat - ${before.lat}) < 0.00001`, 'dragging the handle does not pan the map');
          await t.expect(hittable('#tabs [data-tab="map"]'), 'bottom navigation stays reachable after resizing');
        }
        await t.shot(panel + '-drag-restored');
      }
      await tapVisible(t, '#tabs [data-tab="map"]');
      await t.clean('after dragging the sheet handle');
    }
  },
  {
    name: 'mobile-route-controls',
    about: '320×568: choose a lift, change route detail, fit the route, return from Map to Go, then End clears it.',
    run: async (t) => {
      await phone(t);
      await tapVisible(t, '#tabs [data-tab="go"]');
      await t.tap('#sheet-body [data-lift]');
      await t.waitFor(`!!__ski.route && __ski.view === 'route'`, 'choosing a lift opens directions', 5000);
      const goal = await t.js('JSON.stringify(__ski.route.goal)', 'remember the chosen route');
      const small = await t.js('__ski.small', 'remember route detail setting');
      await t.tap('#sheet-body [data-act="toggle-small"]');
      await t.expect(`__ski.small === ${!small}`, 'the route detail toggle changes the displayed steps');
      await t.waitFor('!__map.isMoving()', 'initial route camera settles', 5000);
      const camera = await t.js(`(function () { var c = __map.getCenter(); return { lon: c.lng, lat: c.lat }; })()`);
      await drag(t, { x: 135, y: 200 }, { x: 220, y: 200 });
      await t.waitFor(`!__map.isMoving() && Math.hypot(__map.getCenter().lng - ${camera.lon}, __map.getCenter().lat - ${camera.lat}) > 0.00001`, 'a map touch drag moves the camera away from the route fit', 5000);
      await t.tap('#sheet-body [data-act="fit"]');
      await t.waitFor('!__map.isMoving()', 'fit route animation finishes', 5000);
      await t.expect(`(function () { var top = document.querySelector('#top').getBoundingClientRect().bottom, bottom = document.querySelector('#sheet').getBoundingClientRect().top; return __ski.route.coords.length > 1 && __ski.route.coords.every(function (c) { var p = __map.project(c); return p.x >= 0 && p.x <= innerWidth && p.y >= top && p.y <= bottom; }); })()`, 'See whole way brings the complete route into the visible map area');
      await t.expect(`JSON.stringify(__ski.route.goal) === ${JSON.stringify(goal)}`, 'fitting the route keeps its destination');
      await tapVisible(t, '#tabs [data-tab="map"]');
      await t.waitFor(`__ski.tab === 'map' && __ski.view === 'idle' && !!__ski.route`, 'Map keeps the active route', 3000);
      await t.tap('#sheet-body [data-act="open-go"]');
      await t.waitFor(`__ski.tab === 'go' && __ski.view === 'route'`, 'the Map direction banner returns to Go', 3000);
      await t.tap('#sheet-body [data-act="end"]');
      await t.expect(`__ski.route === null && !document.querySelector('#sheet-body ol.steps')`, 'End removes the route and directions');
      await t.shot('route-ended');
      await t.clean('after route controls');
    }
  },
  {
    name: 'mobile-logbook-back',
    about: '320×568: synthetic logbook day opens, Back returns to the day list, and Close returns to the underlying tab.',
    run: async (t) => {
      await phone(t, AT + '&logbookdemo=1');
      await t.waitFor(`__ski.view === 'logbook' && !!document.querySelector('[data-lb-day]')`, 'synthetic logbook days appear', 10000);
      const tab = await t.js('__ski.tab', 'remember the underlying tab');
      await t.tap('[data-lb-day]');
      await t.waitFor(`__ski.view === 'logbook-day' && !!document.querySelector('#lb-root')`, 'a day opens', 5000);
      await t.tap('#sheet-body [data-lb="back"]');
      await t.waitFor(`__ski.view === 'logbook' && !!document.querySelector('[data-lb-day]')`, 'Back restores the day list', 5000);
      await t.tap('#sheet-body [data-act="close"]');
      await t.waitFor(`__ski.tab === ${JSON.stringify(tab)} && __ski.view === 'idle'`, 'Close restores the underlying tab', 3000);
      await t.clean('after logbook forward and back navigation');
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

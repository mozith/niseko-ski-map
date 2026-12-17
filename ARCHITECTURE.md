# How the app is put together

A plain web page: no build step, no npm packages in the page, no framework. Everything under `docs/` is served as is by GitHub Pages.

## Rules for every module
- One feature, one file, in `docs/js/`. A feature's own styles go at the end of its JS file's sibling `docs/css/<feature>.css` only if the design kit does not cover it; tell the integrator so the stylesheet gets linked.
- Logic files (the `-core.js` ones) run in the phone and in Node tests, so they use this wrapper:
  ```js
  (function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.SkiThing = factory();
  })(typeof self !== 'undefined' ? self : this, function () { 'use strict'; /* ... */ return api; });
  ```
- Screen files are plain browser scripts that call `Ski.feature({...})` once when they load.
- iPhone Safari 16 and later is the floor. No build tools, no outside libraries, no web fonts.
- No personal data in code, tests or fixtures. Test people are Sam, Mika, Jo.
- Every logic module has `tests/<name>.test.js`, run with `node tests/<name>.test.js`, exit code 0 on success, no test framework.
- Text a person reads: short plain words, no jargon, no em dashes. The readers are a family of beginners, some reading English as a second language.
- Our own design. Do not copy another app's artwork, icons, wording or screens.
- `docs/index.html`, `docs/app.js`, `docs/style.css`, `docs/route.js`, `docs/sw.js` belong to the integrator. Do not edit them; say in your hand-over note what you need changed.

## Files
| File | What it is | Global |
|---|---|---|
| `docs/app.js` | the core: state, events, map, GPS, status bar, tabs, the bottom sheet, way-finder screens, search, lift board | `Ski` |
| `docs/route.js` | way-finder and "which run am I on" (tested) | `SkiRoute` |
| `docs/js/motion.js` | steadier location and compass: GPS smoothing, lift lock (dot on the cable, how far up), run name hold, compass arrow (tested: `tests/motion.test.js`) | `SkiMotion` |
| `docs/js/icons.js` | our own pictograms | `SkiIcons` |
| `docs/css/kit.css` | the design kit: colours, type, every shared component (`k-` classes) | |
| `docs/js/record-core.js` | position samples in, lifts, runs and stats out | `SkiRecord` |
| `docs/js/record-ui.js` | Record tab, pocket mode, day summary, replay | feature `record` |
| `docs/js/logbook.js` | saved days, season totals | feature `logbook` |
| `docs/js/friends-core.js` | encrypted family location sharing over a relay | `SkiFriends` |
| `docs/js/live-link.js` | fast encrypted location updates over WebSocket | `SkiLiveLink` |
| `docs/js/friends-ui.js` | Friends tab and family markers on the map | feature `friends` |
| `docs/js/conditions-core.js` | weather, snow forecast, resort facts | `SkiWeather` |
| `docs/js/conditions-ui.js` | Snow and weather screen | feature `conditions` |
| `docs/slope/` | steepness overlay tiles and `legend.json` | |
| `docs/data.json`, `scene.json`, `contours.json`, `terrain/`, `fonts/` | map data built by `tools/` | |

Script order in `index.html`: maplibre, icons, route, motion, app (core), then each `-core.js`, then each screen file.

Routes (16 Dec): `SkiRoute.planVia(net, start, stops, opts)` plans leg by leg through stops (each a list of goal nodes) and returns the usual plan plus `legs`; `planLap` is "ride this lift up, the easy way back down to its bottom". The Go tab's From / To card keeps its choices in `Ski.state.plan` (`from` null means where you are); a route planned from somewhere else has `route.preview` and does not follow the dot. `progress()` measures to each step's line, so a gondola ride is on the way all along.

Positions (16 Dec): `Ski.state.pos` is the smoothed position; the phone's own reading is `pos.raw` (the day recorder uses it). `Ski.state.lock` is the lift you are riding, if any (`lift`, `on` up or down, `at` 0 to 1, `secsLeft`). The dot glides and the camera follows once a screen frame; nothing else should move the camera while following.

Friends loads `live-link.js` after `friends-core.js`. The `easyway-live-relay` meta tag in `docs/index.html` points at the Worker's `wss://` endpoint ending in `/friends`. The fast channel sends encrypted updates while the map is open, at most once every three seconds. It derives a separate room ID from the family code. The Worker forwards ciphertext between connected peers without storing the updates. The existing ntfy relay continues to carry updates for late joiners and older clients.

Run `node tests/live-link.test.js` to check movement, ordering, opt-out and the ntfy fallback. With Node 24, set `EASYWAY_TEST_RELAY` to the WebSocket endpoint ending in `/friends` to repeat the exchange using generated test positions. The test sends the origin `https://mozith.github.io` unless `EASYWAY_TEST_ORIGIN` is set. Deploy the Worker with `npx wrangler deploy --config relay/wrangler.toml` from the app folder. `GET /health` checks the deployed Worker.

## The screen layout
- Full-screen map. A status bar at the top (which run you are on). Round buttons at the sides.
- A bottom sheet above a tab bar. Tabs: **Map**, **Go**, **Record**, **Friends**, **More**.
- The sheet shows the current tab's own content, or a panel pushed over it (a run's details, directions, settings). Closing a panel returns to the tab.
- The sheet rests at two fixed heights (large and small) and moves with a transform, never by changing its height (16 Dec, version 19: it bounced when content changed). Do not size it, animate it or read its height to lay out your content; your content scrolls inside the sheet body. In the small state the body does not scroll, and the hidden part sits behind the tab bar.
- The status bar (`#status`) is one fixed height (58 px); its lines are cut with "…" rather than wrapped, except an alarm.
- Keep the map calm: anything that changes the map every screen frame costs battery and makes the phone laggy. The compass (`SkiMotion.Heading`) ignores turns under 5 degrees and the dot holds still through GPS wander under 2.5 m when you stand. Check with `node tools/smooth.js` (redraws a second, panel moves, finger drag, navigating, zooming, weak-signal opening).
- While navigating, the top of the map is the way ahead (17 Dec, version 20): `SkiRoute.progress()` gives `ahead`, the direction along the next 160 m of the way, and `SkiMotion.WayUp` keeps it still until the way bends more than 20 degrees, then turns it in one glide. The compass never turns the map while navigating (the cone on the dot still shows where the phone faces), and "see whole way" puts the start at the bottom. Only the core moves the camera; do not set the bearing yourself.
- Showing the same panel again patches it, it does not rebuild it (17 Dec, version 20: the Go panel was rebuilt once a second while navigating). The core's own tabs are marked `patch: true`; a feature that redraws a live panel uses `Ski.sheet.patchChildren(parent, next, key)`, as conditions, friends and the logbook do. Show distances while navigating with the coarser rounding (10 m, 50 m, 100 m) so the words do not change every second.
- Places on the map: a cafe or restaurant shows only when it is on the slopes (within 150 m of a run or lift and at least 100 m above its resort's lowest lift); toilets, ski patrol and lift ticket counters always show; search finds everything (17 Dec, Charlie). Scenery sources (forest, water, contours, roads, buildings and labels) are tiled only down to zoom 14 or 15 and enlarged beyond.

## The core API (`Ski`), exactly as it exists
```js
Ski.feature({
  id: 'record',
  init: function (Ski) {},                 // called once, when the map and data are ready (or at once if they already are)
  tab: { id: 'record', label: 'Record', icon: 'record', order: 30, render: function (el) {} },
       // optional. `id` must be one of the existing tab ids to take it over ('record', 'friends') or a new one.
       // render(el) is called every time the tab is shown or re-rendered; fill el (the sheet body) and attach your own listeners.
  actions: [{ id: 'snow', label: 'Snow', icon: 'snow', order: 30, tone: '' /* or 'primary' | 'alert' */, run: function () {} }],   // tiles on the Map tab
  more:    [{ id: 'logbook', label: 'Logbook', sub: 'Your recorded days', icon: 'logbook', order: 20, run: function () {} }]      // rows on the More tab
});

Ski.state            // live state. Useful fields: data (data.json), net (SkiRoute network), ready, level (0 green only, 1 green+red, 3 all),
                     // ride ('ski'|'board'), pos, heading (compass degrees or null), route (active directions or null), live (lift feed),
                     // tab, view ('idle' when a tab's own content shows, else a panel id), practice, scene (scene.json once loaded)
Ski.pos              // latest position or null: { lat, lon, acc (m), alt (m or null), speed (m/s or null), moveHeading, t (ms), source: 'gps' | 'pretend' }
Ski.on(name, fn)     // events: 'ready', 'pos' (position), 'tick' (once a second while the page is visible, payload Date.now()),
                     //         'tab' (tab id), 'route' (route or null), 'level', 'look', 'live'
Ski.emit(name, payload)                    // you may emit your own events; prefix them with your feature id, e.g. 'record:state'
Ski.store.get(key, fallback) / Ski.store.set(key, value)     // small JSON settings in localStorage. Big things (recorded days) go in IndexedDB.
Ski.sheet.show(html, { id, title, closeLabel })   // push a panel; returns the sheet body element so you can attach listeners. A button with data-act="close" closes it.
Ski.sheet.close()                          // back to the tab
Ski.sheet.rerender()                       // redraw the current tab if no panel is open
Ski.tab(id)                                // switch tab
Ski.setBadge(tabId, true|false)            // small dot on a tab
Ski.toast(text, ms)
Ski.esc(text)                              // make text safe inside HTML. Use it on every name that comes from data or from a person.
Ski.icon(name, size, color)                // SVG string ('' if the icon set is missing)
Ski.fmt.metres(m), .km(m), .speed(mps) -> 'NN km/h', .dur(ms) -> '1 h 05 min', .clock(ms) -> '14:05', .level(diff) -> 'Green', .levelColor(diff)
Ski.map                                    // the MapLibre GL JS v4 map
Ski.mapview.addSource(id, geojson), .setData(id, geojson), .addLayer(layerSpec, beforeId), .removeLayer(id),
           .flyTo({ lat, lon, zoom }), .fit([[lon, lat], ...]), .marker(id, lat, lon, html, { cls, anchor }) (lat null removes it), .moveMarker(id, lat, lon)
Ski.locate(lat, lon)                       // SkiRoute.locate: { run, lift, runDist, liftDist, liftAt, nearRun }
Ski.goTo({ name, nodes: [networkPointIndex] })   // start directions to a point of the network
Ski.keepAwake(true|false)                  // screen wake lock
Ski.startGPS()                             // ask for location (call from a tap)
Ski.info({ kind: 'run'|'lift'|'spot', ... })     // open the core's details card
Ski.open('lifts'|'search'|'look'|'settings'|'key'|'food'|'toilets'|'patrol', arg)   // open one of the core's own panels
Ski.liftCounts()                           // { 'Grand Hirafu': { total, open, closed, waiting, unknown }, ... } from the live lift feed (waiting = on standby)
Ski.test.pos({ lat, lon, alt, speed, acc, t })   // for tests only: feed a fake GPS position
```
Map layer ids you can place your own layers before: `roads-case` (above ground and forest), `route-halo` (just under the runs), `runs-casing`, `lifts-line`, `lift-ends`, `route-dots`, `buildings`, `runs-label` (first label layer).

### Taps
The sheet has one shared click handler for the core's own attributes: `data-act`, `data-tile`, `data-more`, `data-hit`, `data-filter`, `data-lift`, `data-liftinfo`, `data-place`, `data-tab`. Do not reuse those names (except `data-act="close"`). Use attributes named after your feature, for example `data-rec="start"`, and attach your own listener to the element you rendered into.

### Recording and the logbook: who does what
- `record-ui.js` owns the live part: starting, pausing and stopping a day, the live numbers, pocket mode, the day's track on the map. While recording it emits `Ski.emit('record:state', { status, mode, name, diff, speed, totals })` at most once a second.
- `logbook.js` owns everything after: storing days, the day summary screen, the list of days, season totals, replay, share card, GPX. It publishes:
  ```js
  window.SkiLogbook = {
    save(day)        // -> Promise of the saved day's id. Also used to save a day in progress every minute or so (same id replaces).
    list()           // -> Promise of [{ id, startedAt, endedAt, sport, resort, totals }] newest first (no tracks)
    get(id)          // -> Promise of the full day
    remove(id)       // -> Promise
    showDay(idOrDay) // open the day summary screen
    open()           // open the logbook list
  };
  ```
- A day is `{ id, startedAt (ms), endedAt (ms or null while in progress), sport ('ski'|'board'), resort, totals (rec.totals()), segments (rec.segments()), rec (rec.toJSON()) }`. `id` is `'d' + startedAt`.

### Native shell
When the page runs inside the iPhone shell, `window.__easywayNative` exists (see `ios/README.md` and `build/status/ios-shell.md`). In a browser it does not, and everything must still work.

## Testing
- Logic: `node tests/<name>.test.js`.
- Screens: serve `docs/` (`python3 -m http.server <your own port> --bind 127.0.0.1`), then `node tools/shot.js out.png "<url>" [wait ms] ["js to run first"]` takes a phone-sized picture in a hidden Chrome and prints the app state, failed downloads and errors. Set the env var `SHOT_PROFILE` to a folder of your own under `/private/tmp` so you do not share a browser profile with another agent.
- URL test hooks: `?at=lat,lon` (practice position), `&tab=record` (open a tab), `&look=trail|photo|street`, `&cam=lon,lat,zoom,bearing,pitch`, `&go=<lift number>`, `&open=dest|look|key|settings|lifts|search|food|patrol`, `&q=text` with `open=search`.
- A spot on a green run: `42.860849,140.697027` (Family, Grand Hirafu).

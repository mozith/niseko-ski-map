/* End-to-end check of the app in a hidden, phone-sized Chrome. Run it after every change, before publishing.

   node tools/e2e.js [scenario ...] [--base http://127.0.0.1:8765/] [--strict] [--allow text[,text]] [--verbose] [--list] [--keep]

   No names: every scenario runs. No --base: the driver serves docs/ itself on a free port.
   Exit code 0 only if every scenario passed. Pictures: ../build/shots/e2e/<scenario>/.
   --strict   nothing is allowed to be missing (use this for the last run before publishing)
   --allow    a download whose address contains this text may fail without failing the run (also env E2E_ALLOW)
   --ua chrome   keep Chrome's own browser name; the default says it is an iPhone, like the family's phones
   --keep     leave Chrome and the file server running afterwards, to look around by hand; Ctrl-C ends them
   Engine and step helpers: tools/e2e-lib.js. How to add a scenario: see ADD A SCENARIO below and tests/e2e/_example.js. */
'use strict';
const fs = require('fs');
const path = require('path');
const lib = require('./e2e-lib.js');

const APP = path.resolve(__dirname, '..');
const DOCS = path.join(APP, 'docs');
const SHOTS = path.resolve(APP, '..', 'build', 'shots', 'e2e');
const EXTRA = path.join(APP, 'tests', 'e2e');

const FAMILY = { lat: 42.860849, lon: 140.697027 };                 // a spot on the green run "Family", Grand Hirafu
const AT = '?at=' + FAMILY.lat + ',' + FAMILY.lon;
const TABS = ['map', 'go', 'record', 'friends', 'more'];
const OUTSIDE = ['*cyberjapandata.gsi.go.jp*', '*tile.openstreetmap.org*', '*web-api.yukiyama.biz*'];   // map pictures and the lift feed

/* Small page checks used by several scenarios (written as JavaScript that runs in the page). */
const visible = (sel) => `(function () { var e = document.querySelector(${JSON.stringify(sel)}); if (!e || e.hidden) return false; var b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0; })()`;
const count = (sel) => `document.querySelectorAll(${JSON.stringify(sel)}).length`;
const RUNS_DRAWN = `__map.queryRenderedFeatures({ layers: ['runs-line'] }).length > 20`;
const STATUS_SAYS = (word) => `document.getElementById('status').textContent.indexOf(${JSON.stringify(word)}) >= 0`;
/* The middle of the blue dot is on the screen and the map (not a panel, bar or button) is what a finger would hit there. */
const BLUE_DOT_SEEN = `(function () { var d = document.querySelector('#map .maplibregl-marker.me .dot') || document.querySelector('#map .maplibregl-marker.me'); if (!d) return false;
  var b = d.getBoundingClientRect(), x = b.left + b.width / 2, y = b.top + b.height / 2; if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return false;
  var top = document.elementFromPoint(x, y); return !!top && !!top.closest('#map'); })()`;
const layerShown = (id) => `(!!__map.getLayer('${id}') && __map.getLayoutProperty('${id}', 'visibility') !== 'none')`;

/* ================================================================== the scenarios */
const scenarios = [
  {
    name: 'smoke',
    about: 'First open: welcome card, "Just look at the map" closes it, map ready with runs drawn, the five tabs exist and each opens without errors.',
    run: async (t) => {
      await t.goto('');
      await t.waitFor(visible('#welcome'), 'the welcome card to show on a first open');
      await t.expect(visible('#btn-browse') + ' && ' + visible('#btn-start'), 'the welcome card has both of its buttons');
      await t.shot('welcome');
      await t.tap('#btn-browse');
      await t.expect('document.getElementById("welcome").hidden === true', 'the welcome card is closed after "Just look at the map"');
      await t.ready();
      await t.expect(RUNS_DRAWN, 'more than 20 runs are drawn on the map');
      await t.expect(TABS.map((id) => `!!document.querySelector('#tabs [data-tab="${id}"]')`).join(' && '), 'the five tabs exist: ' + TABS.join(', '));
      await t.clean('after the first open');
      for (const id of TABS) {
        await t.tap(`#tabs [data-tab="${id}"]`);
        await t.waitFor(`__ski.tab === '${id}' && document.body.getAttribute('data-tab') === '${id}'`, 'the ' + id + ' tab to be the open one', 5000);
        await t.expect(`document.getElementById('sheet-body').children.length > 0 && document.getElementById('sheet-body').innerText.trim().length > 0`, 'the ' + id + ' tab shows something');
        await t.expect(`!!document.querySelector('#tabs [data-tab="${id}"][aria-current="page"]')`, 'the ' + id + ' tab is marked as the current one');
        await t.shot('tab-' + id);
        await t.clean('after opening the ' + id + ' tab');
      }
    }
  },
  {
    name: 'practice',
    about: 'Opened at a practice spot on Family: the status bar names the run, and the Map tab shows the search field, the tiles and the colour key.',
    run: async (t) => {
      await t.goto(AT);
      await t.ready();
      await t.expect('document.getElementById("welcome").hidden === true', 'no welcome card when a practice spot is given');
      await t.expect(`!!__ski.pos && __ski.pos.source === 'pretend'`, 'the position is a practice one');
      await t.waitFor(STATUS_SAYS('Family'), 'the status bar to name the run Family', 5000);
      await t.expect(`__ski.tab === 'map' && __ski.view === 'idle'`, 'the Map tab is the one showing');
      await t.expect(visible('#sheet-body [data-act="search"]'), 'the Map tab shows the search field');
      await t.expect(count('#sheet-body [data-tile]') + ' >= 3 && ' + visible('#sheet-body [data-tile="lifts"]') + ' && ' + visible('#sheet-body [data-tile="go"]'), 'the Map tab shows the tiles (at least 3, with Lifts and Easy way)');
      await t.expect(visible('#sheet-body .k-legend') + ' && ' + count('#sheet-body .k-legend .k-chip') + ' >= 4', 'the Map tab shows the colour key (green, red, black, lift)');
      await t.shot('practice-on-family');
    }
  },
  {
    name: 'directions',
    about: 'From the practice spot: Go tab, the first lift in the list, a route with steps is shown, then End clears it.',
    run: async (t) => {
      await t.goto(AT);
      await t.ready();
      await t.tap('#tabs [data-tab="go"]');
      await t.waitFor(count('#sheet-body [data-lift]') + ' > 0', 'the Go tab to list lifts', 8000);
      await t.shot('go-list');
      await t.tap('#sheet-body [data-lift]');
      await t.waitFor('!!__ski.route', 'a route to be set after picking the first lift', 8000);
      await t.expect(`__ski.view === 'route' && __ski.route.plan.steps.length > 0`, 'the route panel is open and the plan has steps');
      await t.expect(count('#sheet-body ol.steps li') + ' > 0', 'the steps are listed on the screen');
      await t.expect(`Array.isArray(__ski.route.coords) && __ski.route.coords.length > 1`, 'the route has a line to draw on the map');
      await t.shot('route');
      await t.tap('#sheet-body [data-act="end"]');
      await t.waitFor('__ski.route === null', 'the route to be gone after End', 5000);
      await t.expect(count('#sheet-body ol.steps') + ' === 0', 'the steps are no longer on the screen');
    }
  },
  {
    name: 'search',
    about: 'Search: typing "fam" finds the run Family; tapping it opens its details card.',
    run: async (t) => {
      await t.goto(AT);
      await t.ready();
      await t.tap('#sheet-body [data-act="search"]');
      await t.waitFor(`__ski.view === 'search' && ` + visible('#q'), 'the search panel with its text field', 5000);
      await t.tap('#q');
      await t.type('fam');
      await t.expect(`document.getElementById('q').value === 'fam'`, 'the field holds what was typed');
      const n = await t.waitFor(`(function () { var i = (__ski.hits || []).findIndex(function (h) { return h.kind === 'run' && h.name === 'Family'; });
        return i >= 0 && document.querySelector('#q-rows [data-hit="' + i + '"]') ? String(i) : false; })()`, 'results that include a run called Family', 5000);
      await t.shot('results');
      await t.tap(`#q-rows [data-hit="${n}"]`);
      await t.waitFor(`__ski.view === 'info' && !!__ski.info && __ski.info.kind === 'run' && __ski.info.run.name === 'Family'`, 'the details card for the run Family', 5000);
      await t.expect(visible('#sheet-body [data-act="go-info"]') + ' && ' + visible('#sheet-body .facts'), 'the card shows its facts and a "take me here" button');
      await t.shot('family-card');
    }
  },
  {
    name: 'lifts',
    about: 'Lift board from the Lifts tile: at least 20 lift rows; opening one shows its card.',
    run: async (t) => {
      await t.goto(AT);
      await t.ready();
      await t.tap('#sheet-body [data-tile="lifts"]');
      await t.waitFor(`__ski.view === 'lifts'`, 'the lift board to open', 5000);
      await t.expect(count('#sheet-body [data-liftinfo]') + ' >= 20', 'the lift board has at least 20 lift rows');
      await t.shot('lift-board');
      const i = await t.js(`document.querySelector('#sheet-body [data-liftinfo]').getAttribute('data-liftinfo')`, 'note which lift is first');
      await t.tap('#sheet-body [data-liftinfo]');
      await t.waitFor(`__ski.view === 'info' && !!__ski.info && __ski.info.kind === 'lift' && __ski.info.lift === __ski.data.lifts[${Number(i)}]`, 'the card of the lift that was tapped', 5000);
      await t.expect(visible('#sheet-body [data-act="go-info"]') + ' && ' + visible('#sheet-body .facts'), 'the lift card shows its facts and a "take me to this lift" button');
      await t.shot('lift-card');
    }
  },
  {
    name: 'looks',
    about: 'Map looks: satellite, street and trail, then 3D and flat, all without errors and with the runs still drawn.',
    run: async (t) => {
      await t.goto(AT);
      await t.ready();
      await t.tap('#btn-look');
      await t.waitFor(`__ski.view === 'look' && ` + visible('#s-look'), 'the look panel to open', 5000);
      for (const [look, layer] of [['photo', 'photo'], ['street', 'street'], ['trail', 'contours']]) {
        await t.tap(`#s-look [data-v="${look}"]`);
        await t.waitFor(`__ski.look === '${look}' && ${layerShown(layer)}`, 'the ' + look + ' look to be on', 5000);
        await t.expect(`${layerShown('photo')} === ${look === 'photo'} && ${layerShown('street')} === ${look === 'street'}`, 'only the ' + look + ' background is switched on');
        await t.expect(`!!document.querySelector('#s-look [data-v="${look}"].on')`, 'the ' + look + ' button is marked as chosen');
        await t.shot('look-' + look);
        await t.expect(RUNS_DRAWN, 'the runs are still drawn in the ' + look + ' look');
        await t.clean('after switching to the ' + look + ' look');
      }
      await t.tap('#sheet-body [data-act="close"]');                  // the round look and 3D buttons are hidden while a panel is open
      await t.waitFor(`__ski.view === 'idle'`, 'the look panel to close', 5000);
      await t.tap('#btn-view');
      await t.waitFor(`__ski.tilt === true && __map.getPitch() > 20 && !__map.isMoving()`, 'the map to tilt into 3D', 8000);
      await t.shot('3d');
      await t.expect(RUNS_DRAWN, 'the runs are still drawn in 3D');
      await t.tap('#btn-view');
      await t.waitFor(`__ski.tilt === false && __map.getPitch() < 1 && !__map.isMoving()`, 'the map to go flat again', 8000);
      await t.shot('flat');
      await t.expect(RUNS_DRAWN, 'the runs are still drawn when flat');
    }
  },
  {
    name: 'gps',
    about: 'Real location path: refused gives the help panel; allowed at the Family spot gives the blue dot and the run name; then a fake track is fed in.',
    run: async (t) => {
      await t.geo.deny();
      await t.goto('');
      await t.tap('#btn-browse');
      await t.ready();
      await t.tap('#btn-locate');
      await t.waitFor(`__ski.view === 'lochelp' && __ski.gpsFail === 1`, 'the help panel after location was refused', 8000);
      await t.expect(visible('#sheet-body [data-act="locate-retry"]') + ' && ' + visible('#sheet-body [data-act="practice-on"]'), 'the help panel offers Try again and Practice');
      await t.expect('__ski.pos === null', 'no position while location is refused');
      await t.shot('location-refused');
      await t.geo.grant();
      await t.geo.set(FAMILY.lat, FAMILY.lon);
      await t.tap('#btn-locate');
      await t.waitFor(`!!__ski.pos && __ski.pos.source === 'gps'`, 'a real GPS position (the blue dot)', 12000);
      await t.expect(`Math.abs(__ski.pos.lat - ${FAMILY.lat}) < 1e-4 && Math.abs(__ski.pos.lon - ${FAMILY.lon}) < 1e-4`, 'the position is the one the phone gave');
      await t.waitFor(STATUS_SAYS('Family'), 'the status bar to say Family', 5000);
      await t.expect(`!!document.querySelector('#map .maplibregl-marker.me')`, 'the blue dot marker is on the map');
      await t.shot('located-help-still-open');
      // the help panel has done its job once a position arrives; say so if it is still up, then close it like a person would
      if (!(await t.soft(`__ski.view !== 'lochelp'`, 'the "Location is not coming through" panel closes by itself once the location arrives'))) await t.tap('#sheet-body [data-act="close"]');
      await t.waitFor(`__ski.view === 'idle' && !__map.isMoving()`, 'the Map tab to be back and the map to come to rest', 8000);
      await t.expect(BLUE_DOT_SEEN, 'the blue dot can be seen: on the screen and not under the panel or the bars');
      await t.shot('located-on-family');
      // a short fake track down the same run, through the test hook
      const pts = await t.js(`(function () {
        var best = null, bd = 1e9;
        __ski.data.runs.forEach(function (r) { if (r.name !== 'Family') return; r.pts.forEach(function (p) { var d = Math.hypot(p[0] - ${FAMILY.lat}, p[1] - ${FAMILY.lon}); if (d < bd) { bd = d; best = r; } }); });
        // one reading a second at a real 6 m/s along the run (the dot is smoothed, so the readings must move like a skier)
        var sh = SkiMotion.shape(best.pts), out = [];
        for (var i = 0; i < 20; i++) { var q = SkiMotion.pointAt(sh, Math.min(1, (i * 6) / sh.len)); out.push({ lat: q.lat, lon: q.lon, speed: 6 }); }
        return out;
      })()`, 'take points along the run Family');
      await t.track(pts);
      const last = pts[pts.length - 1];
      // the dot is smoothed (js/motion.js), so it ends near the last reading; the reading itself is kept as pos.raw
      await t.expect(`__ski.pos.source === 'gps' && !!__ski.pos.raw && Math.abs(__ski.pos.raw.lat - ${last.lat}) < 1e-6 && Math.abs(__ski.pos.raw.lon - ${last.lon}) < 1e-6`, 'the phone\'s last reading is the end of the track');
      await t.expect(`SkiRoute.dist(__ski.pos.lat, __ski.pos.lon, ${last.lat}, ${last.lon}) < 12`, 'the smoothed dot follows the track to within 12 m of its end');
      await t.expect(STATUS_SAYS('Family'), 'the status bar still says Family at the end of the track');
    }
  },
  {
    name: 'offline-ish',
    about: 'After one normal load, the outside map pictures and the lift feed are cut off; a reload still gives a ready app with runs drawn in the default look.',
    run: async (t) => {
      await t.geo.grant();
      await t.geo.set(FAMILY.lat, FAMILY.lon);
      await t.goto('');
      await t.tap('#btn-browse');
      await t.ready();
      const look = await t.js('__ski.look', 'note the default look');
      await t.block(OUTSIDE);
      await t.reload();
      await t.ready();
      await t.expect('document.getElementById("welcome").hidden === true', 'no welcome card on the second open');
      await t.expect(`__ski.look === ${JSON.stringify(look)} && __ski.look === 'trail'`, 'the default look (trail map) is on');
      // the second open zooms in on you, so count what is loaded as well as what is on screen
      await t.expect(`__map.queryRenderedFeatures({ layers: ['runs-line'] }).length > 5 && __map.querySourceFeatures('runs').length > 20`, 'runs are drawn without the outside hosts');
      await t.expect(`__ski.live.ok === false`, 'the app knows the lift feed did not answer');
      await t.waitFor(`!!__ski.pos && __ski.pos.source === 'gps'`, 'the blue dot to come back by itself', 12000);
      await t.tap('#sheet-body [data-tile="lifts"]');
      await t.waitFor(`__ski.view === 'lifts' && ${count('#sheet-body [data-liftinfo]')} >= 20`, 'the lift board to still list the lifts', 5000);
      await t.shot('no-outside-hosts');
    }
  }

  /* ---------------------------------------------------------------- ADD A SCENARIO
     Record, Friends and Snow screens: put each scenario in its own file, tests/e2e/<name>.js, and it is picked up by itself
     (copy tests/e2e/_example.js; files that start with "_" are skipped). Or add an object here:
       { name: 'record', about: 'one line: what it proves', run: async (t) => { await t.goto('?at=...&tab=record'); await t.ready(); ... } }
     Steps: t.goto(rel)  t.reload()  t.ready()  t.waitFor(js, message, ms)  t.expect(js, message)  t.tap(css)  t.type(text)
            t.js(code)  t.shot(name)  t.clean(what)  t.wait(ms)  t.block([patterns])
            t.geo.deny()  t.geo.grant()  t.geo.set(lat, lon, { accuracy })  t.geo.lose()  t.track([{ lat, lon, alt, speed, acc, t }])
            t.soft(js, message) and t.note(text): things to tell the integrator that do not fail the run
     Select by ids, data- attributes and the Ski state (__ski), not by the words on the screen.
     Places kept for the screens being built tonight:
       RECORD  (tests/e2e/record.js)   start, feed a track with t.track, stop, expect a saved day
       FRIENDS (tests/e2e/friends.js)  make a family, expect the marker layer; never a real relay: t.block(['*ntfy.sh*']) or a fake
       SNOW    (tests/e2e/snow.js)     open the Snow tile [data-tile=snow], expect a forecast or a clear "no signal" message
     ---------------------------------------------------------------- */
];

/* Scenario files of other features: tests/e2e/*.js, each exporting one scenario or a list of them. */
function loadExtra() {
  let files = [];
  try { files = fs.readdirSync(EXTRA).filter((f) => /\.js$/.test(f) && f[0] !== '_').sort(); } catch (e) { return; }
  files.forEach((f) => {
    let got;
    try { got = require(path.join(EXTRA, f)); } catch (e) { console.error('Could not load tests/e2e/' + f + ': ' + e.message); process.exitCode = 2; return; }
    [].concat(got).forEach((sc) => {
      if (!sc || !sc.name || typeof sc.run !== 'function') { console.error('tests/e2e/' + f + ' does not export { name, about, run }'); process.exitCode = 2; return; }
      if (scenarios.some((x) => x.name === sc.name)) { console.error('tests/e2e/' + f + ': the name "' + sc.name + '" is already taken'); process.exitCode = 2; return; }
      scenarios.push(Object.assign({ file: 'tests/e2e/' + f }, sc));
    });
  });
}

/* ================================================================== the run */
function parse(argv) {
  const o = { names: [], base: null, keep: false, strict: false, verbose: false, list: false, ua: 'iphone', shots: SHOTS,
    allow: (process.env.E2E_ALLOW || '').split(',').map((s) => s.trim()).filter(Boolean) };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], next = () => { if (i + 1 >= argv.length) { console.error(a + ' needs a value'); process.exit(2); } return argv[++i]; };
    if (a === '--base') o.base = next();
    else if (a.startsWith('--base=')) o.base = a.slice(7);
    else if (a === '--allow') o.allow.push(...next().split(',').map((s) => s.trim()).filter(Boolean));
    else if (a.startsWith('--allow=')) o.allow.push(...a.slice(8).split(',').map((s) => s.trim()).filter(Boolean));
    else if (a === '--shots') o.shots = path.resolve(next());
    else if (a === '--ua') o.ua = next();
    else if (a === '--keep') o.keep = true;
    else if (a === '--strict') o.strict = true;
    else if (a === '--verbose' || a === '-v') o.verbose = true;
    else if (a === '--list') o.list = true;
    else if (a === '--help' || a === '-h') { console.log(fs.readFileSync(__filename, 'utf8').split("'use strict'")[0]); process.exit(0); }
    else if (a.startsWith('-')) { console.error('Unknown option ' + a); process.exit(2); }
    else o.names.push(a);
  }
  if (o.base && !/\/$/.test(new URL(o.base).pathname) && !/\.html$/.test(new URL(o.base).pathname)) o.base += '/';
  return o;
}

async function main() {
  const o = parse(process.argv.slice(2));
  loadExtra();
  if (o.list) { scenarios.forEach((s) => console.log(s.name.padEnd(14) + s.about)); return process.exitCode || 0; }
  const unknown = o.names.filter((n) => !scenarios.some((s) => s.name === n));
  if (unknown.length) { console.error('No scenario called: ' + unknown.join(', ') + '\nThere are: ' + scenarios.map((s) => s.name).join(', ')); return 2; }
  const todo = o.names.length ? o.names.map((n) => scenarios.find((s) => s.name === n)) : scenarios;

  let chrome = null, server = null, closing = null;
  const cleanup = () => closing || (closing = (async () => {
    if (chrome) await chrome.close().catch(() => {});
    if (server) await server.close().catch(() => {});
  })());
  const stop = (sig, code) => { console.error('\nStopped (' + sig + '). Closing Chrome…'); cleanup().then(() => process.exit(code)); setTimeout(() => { if (chrome) chrome.kill(); process.exit(code); }, 4000).unref(); };
  process.on('SIGINT', () => stop('Ctrl-C', 130));
  process.on('SIGTERM', () => stop('terminated', 143));
  process.on('SIGHUP', () => stop('hang-up', 129));
  process.on('exit', () => { if (chrome && !o.keepOpen) { chrome.kill(); chrome.removeProfile(); } });        // the last safety net

  const started = Date.now(), results = [];
  try {
    if (!o.base) { server = await lib.startServer(DOCS); o.base = server.base; }
    else {
      try { const r = await fetch(o.base, { signal: AbortSignal.timeout(5000) }); if (!r.ok) throw new Error('HTTP ' + r.status); }
      catch (e) { console.error('Nothing answers at ' + o.base + ' (' + e.message + '). Start a server there, or leave --base out and the driver serves docs/ itself.'); return 2; }
    }
    chrome = await lib.startChrome();
    console.log('e2e: ' + todo.length + ' scenario' + (todo.length === 1 ? '' : 's') + ' against ' + o.base + (server ? ' (own server for docs/)' : '') +
      ', hidden Chrome on port ' + chrome.port + (o.strict ? ', strict' : '') + (o.allow.length ? ', allowing: ' + o.allow.join(', ') : ''));
    for (const sc of todo) {
      if (o.verbose) console.log('  ' + sc.name + ': ' + sc.about);
      const r = await lib.runScenario(chrome, sc, { base: o.base, shots: o.shots, allow: o.allow, strict: o.strict, docs: fs.existsSync(DOCS) ? DOCS : null, ua: o.ua, verbose: o.verbose });
      results.push(r);
      console.log('  ' + (r.ok ? 'PASS' : 'FAIL') + '  ' + r.name.padEnd(13) + (r.ms / 1000).toFixed(1).padStart(5) + ' s' + (r.ok ? '' : '   at step ' + r.step));
    }
  } catch (e) {
    console.error('e2e could not run: ' + (e && e.stack || e));
    await cleanup();
    return 2;
  }

  /* ---- summary */
  const failed = results.filter((r) => !r.ok);
  const uniq = (list) => [...new Set(list)];
  const of = (kind) => uniq(results.flatMap((r) => r.problems.filter((p) => p.kind === kind).map((p) => p.text)));
  console.log('\n' + '='.repeat(72));
  console.log((failed.length ? 'FAILED: ' + failed.length + ' of ' + results.length + ' scenarios' : 'PASSED: all ' + results.length + ' scenarios') +
    '   (' + ((Date.now() - started) / 1000).toFixed(1) + ' s)');
  results.forEach((r) => {
    console.log('  ' + (r.ok ? 'PASS' : 'FAIL') + '  ' + r.name.padEnd(13) + (r.ms / 1000).toFixed(1).padStart(5) + ' s   ' + r.pictures.length + ' pictures   ' + r.about);
  });
  failed.forEach((r) => {
    console.log('\n  FAIL  ' + r.name + (r.file ? '  (' + r.file + ')' : ''));
    console.log('    step:    ' + r.step);
    console.log('    reason:  ' + r.failure);
    if (r.failPicture) console.log('    picture: ' + r.failPicture);
    const more = uniq(r.problems.filter(lib.isFailure).map((p) => p.text + '   [step ' + p.step + ']'));
    if (more.length) { console.log('    page errors and failed downloads (' + more.length + '):'); more.slice(0, 12).forEach((m) => console.log('      ' + m)); if (more.length > 12) console.log('      … and ' + (more.length - 12) + ' more'); }
    console.log('    steps before it: ' + r.steps.slice(-5, -1).join('  >  '));
  });
  const noticed = of('noticed');
  if (noticed.length) { console.log('\n  Noticed (not counted, worth a look): ' + noticed.length); noticed.forEach((n) => console.log('    ' + n)); }
  const allowed = of('allowed'), warnings = of('warning'), blocked = of('blocked'), aborted = of('aborted');
  if (allowed.length) { console.log('\n  Allowed to fail (not counted; use --strict before publishing): ' + allowed.length); allowed.forEach((a) => console.log('    ' + a)); }
  if (warnings.length) { console.log('\n  Console warnings (not counted): ' + warnings.length); warnings.slice(0, 10).forEach((w) => console.log('    ' + w)); if (warnings.length > 10) console.log('    … and ' + (warnings.length - 10) + ' more'); }
  if (blocked.length) console.log('\n  Cut off on purpose by a scenario: ' + blocked.length + ' downloads (' + uniq(blocked.map((b) => { try { return new URL(b.split(': ')[1]).host; } catch (e) { return '?'; } })).join(', ') + ')');
  if (aborted.length && o.verbose) console.log('\n  Stopped early by the page (normal on a reload): ' + aborted.length);
  console.log('\n  Pictures: ' + o.shots + '/<scenario>/');
  console.log('='.repeat(72));

  if (o.keep) {
    console.log('--keep: Chrome is still running (chrome://inspect, port ' + chrome.port + ') and the app is at ' + o.base + ' . Ctrl-C to end.');
    process.exitCode = failed.length ? 1 : 0;
    await new Promise(() => {});                                     // until Ctrl-C
  }
  await cleanup();
  return failed.length ? 1 : (process.exitCode || 0);
}

main().then((code) => process.exit(code), (e) => { console.error('e2e crashed: ' + (e && e.stack || e)); process.exit(2); });

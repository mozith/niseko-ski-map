/* Real-world check of the parts that matter on the mountain, in hidden phone-sized Chrome browsers.
   Location comes in through the browser's real location system (not the app's practice mode), so the
   permission prompt, watchPosition and the map following you are all exercised for real.
   Friends uses two separate browsers and the real ntfy.sh relay (about 10 messages).

   node tools/live_check.js [--base https://mozith.github.io/niseko-ski-map/] [--only name,name] [--no-friends]
   Pictures and a results file go to ../build/shots/live-check/. Exit code 0 only if every check passed. */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const BASE = (opt('--base', 'https://mozith.github.io/niseko-ski-map/')).replace(/\/?$/, '/');
const ONLY = opt('--only', '') ? opt('--only', '').split(',') : null;
const NO_FRIENDS = args.includes('--no-friends');
const ORIGIN = new URL(BASE).origin;
const OUT = path.resolve(__dirname, '..', '..', 'build', 'shots', 'live-check');
fs.mkdirSync(OUT, { recursive: true });
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const data = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs', 'data.json'), 'utf8'));

/* ---------------------------------------------------------------- places used by the checks */
function dist(a, b) {
  const la = (a[0] + b[0]) / 2 * Math.PI / 180;
  return Math.hypot((b[1] - a[1]) * Math.cos(la) * 111320, (b[0] - a[0]) * 110540);
}
const lift = (n) => data.lifts.find((l) => l.name === n);
const run = (n, resort) => data.runs.filter((r) => r.name === n && (!resort || r.resort === resort)).sort((a, b) => b.len - a.len)[0];
const mid = (pts) => pts[Math.floor(pts.length / 2)];
const AFQ = lift('Ace Family Quad #1'), FAMILY = run('Family', 'Grand Hirafu'), GREEN = run('Green', 'Grand Hirafu');
const KING = lift('King Gondola'), JUICY = run('Juicy Fruit', 'Hanazono');
/* points every ~step metres along a line, so a walk down a run is smooth like real GPS */
function along(pts, step) {
  const out = [pts[0]];
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1], d = dist(a, b), n = Math.max(1, Math.round(d / step));
    for (let j = 1; j <= n; j++) out.push([a[0] + (b[0] - a[0]) * j / n, a[1] + (b[1] - a[1]) * j / n]);
  }
  return out;
}

/* ---------------------------------------------------------------- one hidden Chrome */
async function browser(label) {
  const port = 9500 + Math.floor(Math.random() * 400);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ski-live-' + label + '-'));
  const proc = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    '--no-first-run', '--disable-extensions', '--window-size=390,844', 'about:blank'], { stdio: 'ignore' });
  let target = null;
  for (let i = 0; i < 80 && !target; i++) {
    await sleep(250);
    try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page'); } catch (e) { /* starting */ }
  }
  if (!target) throw new Error(label + ': Chrome did not start');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => { ws.onopen = r; });
  let id = 0;
  const waiting = new Map(), errors = [], requests = [];
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); }
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    if (m.method === 'Network.requestWillBeSent') requests.push({ url: m.params.request.url, method: m.params.request.method, body: m.params.request.postData || '' });
  };
  const send = (method, params) => new Promise((r, j) => {
    const n = ++id;
    waiting.set(n, (m) => (m.error ? j(new Error(method + ': ' + m.error.message)) : r(m.result)));
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  // a plain browser connection to manage permissions for the whole browser
  const bver = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  const bws = new WebSocket(bver.webSocketDebuggerUrl);
  await new Promise((r) => { bws.onopen = r; });
  let bid = 0;
  const bwait = new Map();
  bws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && bwait.has(m.id)) { bwait.get(m.id)(m); bwait.delete(m.id); } };
  const bsend = (method, params) => new Promise((r, j) => { const n = ++bid; bwait.set(n, (m) => (m.error ? j(new Error(method + ': ' + m.error.message)) : r(m.result))); bws.send(JSON.stringify({ id: n, method, params })); });

  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  const b = {
    label, errors, requests, send,
    async go(url) { await send('Page.navigate', { url }); await sleep(1500); },
    async eval(expr) {
      const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error('page: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
      return r.result.value;
    },
    async wait(expr, ms, what) {
      const end = Date.now() + (ms || 15000);
      let last;
      while (Date.now() < end) {
        try { last = await b.eval(expr); if (last) return last; } catch (e) { last = e.message; }
        await sleep(300);
      }
      throw new Error((what || expr) + ' (still ' + JSON.stringify(last) + ' after ' + (ms || 15000) / 1000 + ' s)');
    },
    async tap(sel) {
      const ok = await b.eval(`(function(){ var e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; e.scrollIntoView({ block: 'center' }); e.click(); return true; })()`);
      if (!ok) throw new Error('nothing to tap at ' + sel);
      await sleep(350);
    },
    async geo(lat, lon, acc, extra) {
      await send('Emulation.setGeolocationOverride', Object.assign({ latitude: lat, longitude: lon, accuracy: acc || 6 }, extra || {}));
    },
    async allow(on) {
      await bsend('Browser.setPermission', { permission: { name: 'geolocation' }, setting: on ? 'granted' : 'denied', origin: ORIGIN });
    },
    async shot(name) {
      const s = await send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(OUT, name + '.png'), Buffer.from(s.data, 'base64'));
    },
    async close() { try { ws.close(); bws.close(); } catch (e) { /* closing */ } proc.kill(); }
  };
  return b;
}

/* ---------------------------------------------------------------- reporting */
const results = [];
let current = null;
function check(ok, what, detail) {
  results.push({ test: current, ok: !!ok, what, detail: detail === undefined ? '' : detail });
  console.log(`   ${ok ? 'ok  ' : 'FAIL'} ${what}${detail !== undefined && detail !== '' ? '  (' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) + ')' : ''}`);
  return ok;
}
async function test(name, fn) {
  if (ONLY && !ONLY.includes(name)) return;
  current = name;
  console.log(`\n== ${name}`);
  try { await fn(); } catch (e) { check(false, 'test stopped: ' + e.message.slice(0, 300)); }
}
const POS = `(window.__ski && __ski.pos) ? { lat: __ski.pos.lat, lon: __ski.pos.lon, src: __ski.pos.source, acc: __ski.pos.acc } : null`;
const STATUS = `document.getElementById('status').innerText.replace(/\\n/g, ' | ')`;
const CENTER = `(function(){ var c = __map.getCenter(); return [c.lat, c.lng]; })()`;
// where the map shows you: the point in the middle of the visible map, between the status bar and the panel
const SEEN = `(function(){ var top = document.getElementById('top').getBoundingClientRect().bottom, bottom = document.getElementById('sheet').getBoundingClientRect().top; var p = __map.unproject([innerWidth / 2, (top + bottom) / 2]); return [p.lat, p.lng]; })()`;
const near = (p, q, m) => p && dist([p.lat, p.lon], q) <= m;

/* ================================================================ the checks */
(async () => {
  console.log('Live check against ' + BASE);

  /* 1. location: refused, then allowed, then moving, then far away, then outside Niseko */
  let A = null;
  await test('location', async () => {
    A = await browser('loc');
    await A.allow(false);
    await A.go(BASE);
    await A.wait(`window.__ski && __ski.ready`, 30000, 'map ready');
    await A.tap('#btn-start');
    await A.wait(`__ski.view === 'lochelp'`, 15000, 'help panel after refusing location');
    const helpText = await A.eval(`document.getElementById('sheet-body').innerText`);
    check(/Location is not coming through/.test(helpText), 'refused: the "Location is not coming through" help opens', helpText.split('\n')[0]);
    check(/Location is off/.test(await A.eval(STATUS)), 'refused: the status bar says location is off', await A.eval(STATUS));
    await A.shot('01-refused');

    const base = AFQ.pts[0];
    await A.allow(true);
    await A.geo(base[0], base[1], 8);
    await A.tap('[data-act="locate-retry"]');
    const p1 = await A.wait(`(${POS}) && __ski.pos.source === 'gps' ? (${POS}) : null`, 20000, 'a real GPS fix');
    check(near(p1, base, 5), 'allowed: the blue dot is where the phone says it is', Math.round(dist([p1.lat, p1.lon], base)) + ' m off');
    check(await A.eval(`__ski.view !== 'lochelp'`), 'allowed: the help panel closes by itself');
    check(await A.eval(`!!document.querySelector('.maplibregl-marker.me')`), 'allowed: a blue dot is drawn on the map');
    await sleep(1200);
    const c1 = await A.eval(SEEN);
    check(dist(c1, base) < 60, 'allowed: the map centres on you (in the visible part, above the panel)', Math.round(dist(c1, base)) + ' m off');
    await A.shot('02-allowed-at-lift-base');

    // ski down the Family run at 8 m/s, one fix a second with the phone's own speed, like real GPS. The dot is
    // smoothed (js/motion.js), so the check is that every reading reaches the app and the dot keeps up with it.
    const path1 = along(FAMILY.pts, 8).slice(0, 40);
    let fixes = 0, close = 0, onFamily = 0, follow = 0;
    for (let i = 0; i < path1.length; i++) {
      const q = path1[i];
      await A.geo(q[0], q[1], 6, { speed: 8 });
      await sleep(800);
      const raw = await A.eval(`__ski.pos && __ski.pos.raw ? { lat: __ski.pos.raw.lat, lon: __ski.pos.raw.lon } : null`);
      if (raw && near(raw, q, 3)) fixes++;
      if (near(await A.eval(POS), q, 20)) close++;
      if (/Family/.test(await A.eval(STATUS))) onFamily++;
      if (dist(await A.eval(SEEN), q) < 80) follow++;
    }
    const steps = path1.length;
    check(fixes === steps, 'moving: every new position reached the app', fixes + ' of ' + steps);
    check(close >= steps * 0.9, 'moving: the smoothed dot keeps up with you (within 20 m)', close + ' of ' + steps);
    check(onFamily >= steps * 0.8, 'moving: the status bar names the run (Family) as you ski it', onFamily + ' of ' + steps);
    check(follow >= steps * 0.8, 'moving: the map follows you', follow + ' of ' + steps);
    await A.shot('03-skiing-family');

    // jump to another resort
    const h = mid(JUICY.pts);
    await A.geo(h[0], h[1], 6);
    await A.wait(`(${POS}) && Math.abs(__ski.pos.lat - ${h[0]}) < 0.0001`, 10000, 'the jump to Hanazono');
    await sleep(1500);
    const st = await A.eval(STATUS);
    check(/Juicy Fruit/.test(st) && !/ABOVE YOUR LEVEL/.test(st), 'another resort: on green Juicy Fruit (where red Stairway to Heaven shares the snow) it says green, no false alarm', st);
    check(dist(await A.eval(SEEN), h) < 150, 'another resort: the map moved there', Math.round(dist(await A.eval(SEEN), h)) + ' m');
    await A.shot('04-moved-to-hanazono');

    // somewhere else entirely
    await A.geo(35.6812, 139.7671, 20);  // Tokyo Station
    await A.wait(`(${POS}) && Math.abs(__ski.pos.lat - 35.6812) < 0.001`, 10000, 'the jump to Tokyo');
    await sleep(800);
    const st2 = await A.eval(STATUS);
    check(/Away from the runs|Outside the Niseko map/.test(st2), 'outside Niseko: it says you are away from the runs', st2);
    check(await A.eval(`!!document.querySelector('.maplibregl-canvas')`) && A.errors.length === 0, 'outside Niseko: no errors, the map still works', A.errors.slice(0, 2));
  });

  /* 2. compass: Safari hands the heading over as webkitCompassHeading; the test sends it the same way */
  await test('compass', async () => {
    if (!A) throw new Error('needs the location test');
    const base = AFQ.pts[0];
    await A.geo(base[0], base[1], 6);
    await A.wait(`Math.abs(__ski.pos.lat - ${base[0]}) < 0.0001`, 10000, 'back at the lift');
    const send = (h) => A.eval(`(function(){ for (var i = 0; i < 25; i++) { var e = new Event('deviceorientation'); Object.defineProperty(e, 'webkitCompassHeading', { value: ${h} }); window.dispatchEvent(e); } return true; })()`);
    await send(90); await sleep(400);
    const h1 = await A.eval(`__ski.heading`);
    check(h1 !== null && Math.abs(h1 - 90) < 3, 'the phone points east: the app knows', h1 === null ? 'no heading' : Math.round(h1) + '°');
    check(await A.eval(`document.querySelector('.maplibregl-marker.me').classList.contains('has-heading')`), 'the blue fan shows which way the phone points');
    await send(200); await sleep(400);
    const h2 = await A.eval(`__ski.heading`);
    check(Math.abs(h2 - 200) < 5, 'turning the phone turns the fan', Math.round(h2) + '°');
    // target button: first press follows, second press turns the map with you
    // tap the target until the map turns with the phone (one tap if already following, two if not)
    for (let i = 0; i < 3 && (await A.eval(`__ski.follow`)) !== 'compass'; i++) await A.tap('#btn-locate');
    check((await A.eval(`__ski.follow`)) === 'compass', 'the target button switches on "map turns with you"', await A.eval(`__ski.follow`));
    await sleep(900);
    await send(200); await sleep(900);
    const bearing = await A.eval(`(__map.getBearing() + 360) % 360`);
    check(Math.abs(((bearing - 200 + 540) % 360) - 180) < 12, 'second tap on the target: the map turns with the phone', Math.round(bearing) + '°');
    await A.shot('05-compass');
  });

  /* 3. recording from real GPS: ski down Family, one fix a second */
  await test('record', async () => {
    if (!A) throw new Error('needs the location test');
    const top = FAMILY.pts[0];
    await A.geo(top[0], top[1], 6);
    await A.wait(`Math.abs(__ski.pos.lat - ${top[0]}) < 0.0001`, 10000, 'at the top of Family');
    await A.eval(`Ski.tab('record'), 1`);
    await A.tap('[data-rec="start"]');
    await A.wait(`!!document.querySelector('[data-rec="stop"]')`, 10000, 'recording started');
    const ski = along(FAMILY.pts, 6);   // about 6 m a second: a steady beginner
    for (const q of ski) { await A.geo(q[0], q[1], 6, { speed: 6 }); await sleep(1000); }
    for (let i = 0; i < 20; i++) { const q = ski[ski.length - 1]; await A.geo(q[0] + i * 0.0000001, q[1], 6, { speed: 0 }); await sleep(1000); }
    const live = await A.eval(`document.getElementById('sheet-body').innerText.replace(/\\n/g, ' ')`);
    check(/1\s*Runs?|Runs?\s*1/i.test(live) || /\b1\b/.test(live), 'the Record tab counted the run', live.slice(0, 160));
    await A.shot('06-recording');
    await A.tap('[data-rec="stop"]');
    await A.tap('[data-rec="stop-yes"]');
    await sleep(3000);
    const days = await A.eval(`window.SkiLogbook ? SkiLogbook.list().then(function (l) { return l.map(function (d) { return { runs: d.totals.runs, vertical: Math.round(d.totals.vertical), distance: Math.round(d.totals.distance), top: Math.round(d.totals.topSpeed * 3.6) }; }); }) : null`);
    check(days && days.length === 1, 'stopping saves the day to the logbook', days);
    if (days && days[0]) {
      check(days[0].runs === 1, 'the saved day has exactly one run', days[0].runs);
      check(days[0].distance > FAMILY.len * 0.75 && days[0].distance < FAMILY.len * 1.25, 'distance matches the run\'s length (' + FAMILY.len + ' m)', days[0].distance + ' m');
      check(days[0].vertical > (FAMILY.top - FAMILY.bottom) * 0.6, 'vertical matches the run\'s drop (' + (FAMILY.top - FAMILY.bottom) + ' m)', days[0].vertical + ' m');
    }
    await A.shot('07-day-saved');
    check(A.errors.length === 0, 'no page errors during location, compass and recording', A.errors.slice(0, 3));
    await A.close(); A = null;
  });

  /* 4. family sharing between two separate phones, through the real relay */
  if (!NO_FRIENDS) await test('friends', async () => {
    const S = await browser('sam'), M = await browser('mika');
    try {
      const sam = AFQ.pts[0], mika1 = mid(GREEN.pts);
      for (const [b, p] of [[S, sam], [M, mika1]]) { await b.allow(true); await b.geo(p[0], p[1], 6); }
      // Sam starts a group
      await S.go(BASE + '?tab=friends');
      await S.wait(`window.__ski && __ski.ready`, 30000, 'Sam: map ready');
      await S.tap('#btn-start');
      await S.wait(`__ski.pos && __ski.pos.source === 'gps'`, 15000, 'Sam: location');
      await S.eval(`Ski.tab('friends'), 1`);
      await S.tap('[data-fr="start"]');
      await S.eval(`document.getElementById('fr-name').value = 'Sam', 1`);
      await S.eval(`document.querySelector('form[data-fr-form="make"]').requestSubmit(), 1`);
      const code = await S.wait(`(function(){ try { return JSON.parse(localStorage.getItem('ski.friends')).code; } catch (e) { return null; } })()`, 20000, 'Sam: group made');
      check(/^[A-Z]+-[A-Z]+-[A-Z]+-\d{5}$/.test(code), 'Sam made a family group with a code', code);
      const link = await S.eval(`SkiFriends.inviteLink(location.origin + location.pathname, ${JSON.stringify(code)})`);
      check(link.indexOf(BASE) === 0 && link.indexOf('#join=' + code) > 0, 'the invite link points at the app with the code', link);
      await S.eval(`Ski.tab('friends'), 1`);
      if (await S.eval(`!!document.querySelector('.fr-share[aria-checked="false"]')`)) await S.tap('.fr-share');
      await S.wait(`!!document.querySelector('.fr-share[aria-checked="true"]')`, 10000, 'Sam: sharing on');

      // Mika opens the invite link on another phone
      await M.go(link);
      await M.wait(`window.__ski && __ski.ready`, 30000, 'Mika: map ready');
      await M.tap('#btn-start');
      await M.wait(`__ski.pos && __ski.pos.source === 'gps'`, 15000, 'Mika: location');
      const pre = await M.wait(`(function(){ var c = document.getElementById('fr-code'); return c && c.value; })()`, 10000, 'Mika: join form from the link');
      check(pre === code, 'the invite link opens Join with the code already filled in', pre);
      await M.eval(`document.getElementById('fr-name').value = 'Mika', 1`);
      await M.eval(`document.querySelector('form[data-fr-form="join"]').requestSubmit(), 1`);
      await M.wait(`(function(){ try { return JSON.parse(localStorage.getItem('ski.friends')).code === ${JSON.stringify(code)}; } catch (e) { return false; } })()`, 20000, 'Mika: joined');
      await M.eval(`Ski.tab('friends'), 1`);
      if (await M.eval(`!!document.querySelector('.fr-share[aria-checked="false"]')`)) await M.tap('.fr-share');
      await M.wait(`!!document.querySelector('.fr-share[aria-checked="true"]')`, 10000, 'Mika: sharing on');

      // each sees the other, at the right distance
      const d1 = Math.round(dist(sam, mika1));
      const samSees = await S.wait(`(function(){ Ski.tab('friends'); var t = document.getElementById('sheet-body').innerText; return /Mika/.test(t) ? t.replace(/\\n/g, ' ') : null; })()`, 60000, 'Sam sees Mika');
      check(true, 'Sam sees Mika in the family list', samSees.slice(0, 200));
      const kmShown = /(\d+(\.\d+)?)\s*km/.exec(samSees), mShown = /(\d+)\s*m\s/.exec(samSees);
      const shown = kmShown ? parseFloat(kmShown[1]) * 1000 : mShown ? parseInt(mShown[1], 10) : null;
      check(shown !== null && Math.abs(shown - d1) <= Math.max(120, d1 * 0.1), 'the distance to Mika is right (' + d1 + ' m)', shown);
      check(await S.eval(`document.querySelectorAll('.fmark').length >= 1`), 'Mika has a marker on Sam\'s map');
      await S.shot('08-sam-sees-mika');
      const mikaSees = await M.wait(`(function(){ Ski.tab('friends'); var t = document.getElementById('sheet-body').innerText; return /Sam/.test(t) ? t.replace(/\\n/g, ' ') : null; })()`, 60000, 'Mika sees Sam');
      check(true, 'Mika sees Sam in the family list', mikaSees.slice(0, 200));
      await M.shot('09-mika-sees-sam');

      // Mika moves onto the King Gondola: Sam's list should follow
      // Mika rides the King Gondola up: about 5 m a second along the cable, one fix a second
      const ride = along(KING.pts, 5).slice(0, 60);
      for (const q of ride) { await M.geo(q[0], q[1], 6, { speed: 5 }); await sleep(1000); }
      const end = ride[ride.length - 1];
      const d2 = Math.round(dist(sam, end));
      check(/King Gondola/.test(await M.eval(STATUS)), 'Mika\'s own phone knows she is riding the King Gondola', await M.eval(STATUS));
      const t0 = Date.now();
      const moved = await S.wait(`(function(){ var t = document.getElementById('sheet-body').innerText.replace(/\\n/g, ' '); return /King Gondola/.test(t) ? t : null; })()`, 90000, 'Sam sees Mika move to the King Gondola');
      check(true, 'Mika moved and Sam saw it in ' + Math.round((Date.now() - t0) / 1000) + ' s', moved.slice(0, 200));
      // the phone sends when the status changes (getting on the gondola), not every second, so the
      // distance Sam sees is from some point along the ride: it must be within the ride's range
      const dm = /Mika[^]*?(\d+(?:\.\d+)?)\s*(km|m)\b/.exec(moved);
      const shown2 = dm ? parseFloat(dm[1]) * (dm[2] === 'km' ? 1000 : 1) : null;
      const ds = ride.map((q) => dist(sam, q)), lo = Math.min.apply(null, ds) - 60, hi = Math.max.apply(null, ds) + 60;
      check(shown2 !== null && shown2 >= lo && shown2 <= hi, 'the new distance is a real point on her ride (' + Math.round(lo + 60) + ' to ' + Math.round(hi - 60) + ' m)', shown2 + ' m');
      await S.shot('10-sam-sees-mika-moved');

      // privacy: nothing readable went to the relay
      const sent = M.requests.filter((r) => /ntfy\.sh/.test(r.url) && r.method === 'POST');
      const leak = sent.filter((r) => /Mika|42\.8|140\.6|140\.7/.test(r.body + r.url));
      check(sent.length > 0 && leak.length === 0, 'privacy: messages to the relay hold no name or position in clear', sent.length + ' sent, ' + leak.length + ' readable');
      check(sent.every((r) => r.url.indexOf(code) < 0), 'privacy: the family code is not in the relay address');

      // Mika leaves: Sam's list drops her
      await M.eval(`Ski.tab('friends'), 1`);
      await M.tap('[data-fr="leave"]');
      await M.tap('[data-fr="leave-yes"]');
      await S.wait(`(function(){ Ski.tab('friends'); return !/Mika/.test(document.getElementById('sheet-body').innerText); })()`, 60000, 'Mika gone from Sam\'s list');
      check(true, 'Mika left and disappeared from Sam\'s list');
      const relayMsgs = S.requests.concat(M.requests).filter((r) => /ntfy\.sh/.test(r.url) && r.method === 'POST').length;
      check(relayMsgs <= 15, 'relay messages used by this test', relayMsgs);
      check(S.errors.length + M.errors.length === 0, 'no page errors on either phone', S.errors.concat(M.errors).slice(0, 3));
      // tidy up Sam's group too
      await S.eval(`Ski.tab('friends'), 1`);
      try { await S.tap('[data-fr="leave"]'); await S.tap('[data-fr="leave-yes"]'); } catch (e) { /* fine */ }
    } finally { await S.close(); await M.close(); }
  });

  /* 5. every link the app shows, and every file it needs */
  await test('links', async () => {
    const B = await browser('links');
    await B.go(BASE + '?at=42.860849,140.697027');
    await B.wait(`window.__ski && __ski.ready`, 30000, 'map ready');
    await B.eval(`Ski.open('look'), 1`); await sleep(500);
    let hrefs = await B.eval(`Array.from(document.querySelectorAll('a[href]')).map(function (a) { return a.href; })`);
    await B.eval(`Ski.sheet.close(), Ski.tab('more'), 1`); await sleep(400);
    await B.tap('[data-more="older"]');
    hrefs = hrefs.concat(await B.eval(`Array.from(document.querySelectorAll('a[href]')).map(function (a) { return a.href; })`));
    hrefs = hrefs.concat([BASE + 'manifest.webmanifest', BASE + 'icon-180.png', BASE + 'sw.js', BASE + 'data.json', BASE + 'scene.json', BASE + 'js/i18n/zh-core.js']);
    hrefs = hrefs.filter((h, i, a) => /^https?:/.test(h) && a.indexOf(h) === i && !/openstreetmap\.org\/copyright|maplibre\.org/.test(h));
    for (const h of hrefs) {
      let code = 0;
      try { code = (await fetch(h, { method: 'GET', redirect: 'follow' })).status; } catch (e) { code = 'error ' + e.message; }
      check(code === 200, 'link works: ' + h.replace(BASE, '/'), code);
    }
    for (const v of ['v2/', 'classic/']) {
      await B.go(BASE + v);
      const ok = await B.wait(`!!document.querySelector('.maplibregl-canvas, .leaflet-container') && document.getElementById('status') && !/did not load/.test(document.getElementById('status').innerText)`, 30000, v + ' loads');
      check(ok, 'earlier version opens: /' + v);
    }
    await B.close();
  });

  /* ---------------------------------------------------------------- summary */
  const fail = results.filter((r) => !r.ok);
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify({ base: BASE, at: new Date().toISOString(), results }, null, 1));
  console.log('\n' + '='.repeat(70));
  console.log(fail.length ? `FAILED: ${fail.length} of ${results.length} checks` : `PASSED: all ${results.length} checks`);
  fail.forEach((f) => console.log(`  ${f.test}: ${f.what}  ${JSON.stringify(f.detail).slice(0, 200)}`));
  console.log('Pictures: ' + OUT);
  if (A) await A.close();
  process.exit(fail.length ? 1 : 0);
})().catch((e) => { console.error('live check crashed:', e); process.exit(2); });

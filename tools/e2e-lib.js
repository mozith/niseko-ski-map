/* Shared engine for tools/e2e.js: a hidden Chrome driven over the DevTools protocol, a small static file server,
   and the step helpers a scenario uses. Node 22 standard library only (built-in WebSocket and fetch). */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const CHROME = process.env.E2E_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PHONE = { width: 390, height: 844, deviceScaleFactor: 2, mobile: true };
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------------ static file server */
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.pbf': 'application/x-protobuf', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.geojson': 'application/geo+json; charset=utf-8', '.wasm': 'application/wasm'
};
/* opt.delay(req): optional milliseconds to hold each answer (tools/smooth.js uses it to fake a very weak signal) */
function startServer(root, opt) {
  root = path.resolve(root);
  opt = opt || {};
  const server = http.createServer((req, res) => {
    const send = (code, type, body) => {
      const go = () => {
        if (res.destroyed) return;
        res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store, max-age=0', 'Content-Length': Buffer.byteLength(body) });
        res.end(req.method === 'HEAD' ? undefined : body);
      };
      const wait = opt.delay ? opt.delay(req) : 0;
      if (wait > 0) setTimeout(go, wait); else go();
    };
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'text/plain; charset=utf-8', 'Method not allowed');
    let rel;
    try { rel = decodeURIComponent(req.url.split('?')[0].split('#')[0]); } catch (e) { return send(400, 'text/plain; charset=utf-8', 'Bad address'); }
    let file = path.resolve(root, '.' + rel);
    if (file !== root && !file.startsWith(root + path.sep)) return send(403, 'text/plain; charset=utf-8', 'Not allowed');
    fs.stat(file, (err, st) => {
      if (!err && st.isDirectory()) file = path.join(file, 'index.html');
      fs.readFile(file, (err2, data) => {
        if (err2) return send(404, 'text/plain; charset=utf-8', 'Not found');
        send(200, TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', data);
      });
    });
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({ server, base: 'http://127.0.0.1:' + server.address().port + '/', close: () => new Promise((r) => { server.closeAllConnections && server.closeAllConnections(); server.close(() => r()); }) }));
  });
}

/* ------------------------------------------------------------------ Chrome */
async function startChrome() {
  if (!fs.existsSync(CHROME)) throw new Error('Chrome not found at ' + CHROME);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ski-e2e-'));
  // port 0: Chrome picks a free port itself and writes it to DevToolsActivePort in its profile folder
  const proc = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--no-first-run',
    '--no-default-browser-check', '--disable-extensions', '--mute-audio', '--hide-scrollbars',
    '--window-size=' + PHONE.width + ',' + PHONE.height, 'about:blank'], { stdio: 'ignore' });
  let exited = false;
  proc.on('exit', () => { exited = true; });
  let wsUrl = null, port = null;
  for (let i = 0; i < 120 && !wsUrl; i++) {
    await sleep(125);
    if (exited) break;
    try {
      const lines = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n');
      port = Number(lines[0]);
      const v = await (await fetch('http://127.0.0.1:' + port + '/json/version')).json();
      wsUrl = v.webSocketDebuggerUrl;
    } catch (e) { /* not up yet */ }
  }
  const kill = () => {
    try { if (!exited) proc.kill('SIGKILL'); } catch (e) { /* gone */ }
  };
  const removeProfile = () => { try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 }); } catch (e) { /* a throwaway folder in the temp area */ } };
  if (!wsUrl) { kill(); removeProfile(); throw new Error('Chrome did not start'); }

  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('could not connect to Chrome')); });
  let id = 0;
  const waiting = new Map();
  const sessions = new Map();           // sessionId -> event handler
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && waiting.has(m.id)) {
      const w = waiting.get(m.id); waiting.delete(m.id);
      if (m.error) w.reject(new Error(w.method + ': ' + m.error.message)); else w.resolve(m.result);
    } else if (m.method && m.sessionId && sessions.has(m.sessionId)) {
      try { sessions.get(m.sessionId)(m.method, m.params); } catch (e) { /* a handler must never break the socket */ }
    }
  };
  ws.onclose = () => { waiting.forEach((w) => w.reject(new Error(w.method + ': Chrome closed'))); waiting.clear(); };
  const send = (method, params, sessionId) => new Promise((resolve, reject) => {
    if (ws.readyState !== 1) return reject(new Error(method + ': Chrome is not connected'));
    const n = ++id;
    waiting.set(n, { resolve, reject, method });
    ws.send(JSON.stringify(sessionId ? { id: n, method, params: params || {}, sessionId } : { id: n, method, params: params || {} }));
  });
  return {
    port, profile, proc, send, sessions, kill, removeProfile,
    close: async () => {
      try { await Promise.race([send('Browser.close'), sleep(1500)]); } catch (e) { /* already gone */ }
      try { ws.close(); } catch (e) { /* closed */ }
      for (let i = 0; i < 20 && !exited; i++) await sleep(100);
      kill();
      removeProfile();
    }
  };
}

/* ------------------------------------------------------------------ one phone page with the step helpers */
class StepError extends Error {}

async function openPage(chrome, opt) {
  const base = opt.base, origin = new URL(base).origin;
  const ctx = (await chrome.send('Target.createBrowserContext', { disposeOnDetach: true })).browserContextId;   // own storage: a true first open
  const targetId = (await chrome.send('Target.createTarget', { url: 'about:blank', browserContextId: ctx, width: PHONE.width, height: PHONE.height })).targetId;
  const sid = (await chrome.send('Target.attachToTarget', { targetId, flatten: true })).sessionId;
  const send = (method, params) => chrome.send(method, params, sid);

  const t = {
    name: opt.name, base, steps: [], problems: [], pictures: [], step: '(start)', shotDir: opt.shotDir, log: opt.log || (() => {}),
    blocked: [], send, sleep
  };
  let stepNo = 0, shotNo = 0;
  const begin = (label) => { stepNo++; t.step = stepNo + '. ' + label; t.steps.push(t.step); t.log('    ' + t.step); };
  const note = (kind, text) => { t.problems.push({ kind, text: String(text).replace(/\s+/g, ' ').slice(0, 400), step: t.step }); };

  /* --- what the page reports: errors and failed downloads */
  const urls = new Map();
  const local = (u) => { try { return new URL(u).origin === origin; } catch (e) { return false; } };
  const allowed = (u, status) => {
    if (opt.strict) return null;
    let rel;
    try { const x = new URL(u); rel = x.origin === origin ? x.pathname.slice(new URL(base).pathname.length) : x.host + x.pathname; } catch (e) { return null; }
    for (const a of opt.allow || []) if (a && (rel.indexOf(a) >= 0 || u.indexOf(a) >= 0)) return 'allow-list "' + a + '"';
    // files other agents have not written yet: a 404 under js/ or css/ for a file that is not in docs/ at all
    if (local(u) && status === 404 && opt.docs && /^(js|css)\//.test(rel) && !fs.existsSync(path.join(opt.docs, decodeURIComponent(rel)))) return 'not written yet';
    return null;
  };
  chrome.sessions.set(sid, (method, p) => {
    if (method === 'Network.requestWillBeSent') urls.set(p.requestId, p.request.url);
    else if (method === 'Network.responseReceived' && p.response.status >= 400) {
      const u = decodeURIComponent(p.response.url), why = allowed(p.response.url, p.response.status);
      note(why ? 'allowed' : 'http', 'HTTP ' + p.response.status + ' ' + u + (why ? '  (' + why + ')' : ''));
    } else if (method === 'Network.loadingFailed') {
      const u = urls.get(p.requestId) || '(unknown address)';
      if (p.blockedReason === 'inspector') note('blocked', 'blocked on purpose: ' + u);
      else if (p.canceled || p.errorText === 'net::ERR_ABORTED') note('aborted', 'stopped early: ' + u);
      else { const why = allowed(u, 0); note(why ? 'allowed' : 'netfail', 'download failed (' + p.errorText + ') ' + u + (why ? '  (' + why + ')' : '')); }
    } else if (method === 'Runtime.exceptionThrown') {
      const d = p.exceptionDetails;
      note('exception', 'uncaught: ' + ((d.exception && (d.exception.description || d.exception.value)) || d.text) + (d.url ? '  at ' + d.url + ':' + d.lineNumber : ''));
    } else if (method === 'Runtime.consoleAPICalled' && (p.type === 'error' || p.type === 'warning' || p.type === 'assert')) {
      const text = p.args.map((a) => (a.value !== undefined ? (typeof a.value === 'string' ? a.value : JSON.stringify(a.value)) : a.description || a.type)).join(' ');
      note(p.type === 'warning' ? 'warning' : 'console-error', 'console.' + p.type + ': ' + text);
    }
  });

  await send('Emulation.setDeviceMetricsOverride', PHONE);
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  if (opt.ua !== 'chrome') await send('Emulation.setUserAgentOverride', { userAgent: IPHONE_UA, platform: 'iPhone' });
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Network.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true });          // always test the files as they are now
  await send('Network.setBypassServiceWorker', { bypass: true });

  /* --- helpers that do not count as steps */
  async function evaluate(expression) {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new StepError('JavaScript failed: ' + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text).split('\n')[0] + '  in: ' + expression.slice(0, 160));
    return r.result.value;
  }
  async function poll(expression, timeout) {
    const end = Date.now() + timeout;
    let last = null;
    for (;;) {
      try { const v = await evaluate(expression); if (v) return v; last = null; } catch (e) { last = e; }   // a page that is still loading may throw; keep trying
      if (Date.now() > end) return last ? { __error: last.message } : false;
      await sleep(100);
    }
  }
  async function state() {
    try {
      return await evaluate(`JSON.stringify(window.__ski ? { ready: __ski.ready, tab: __ski.tab, view: __ski.view, look: __ski.look,
        status: document.getElementById('status').innerText.replace(/\\n/g, ' | '), pos: __ski.pos ? __ski.pos.source : null, route: !!__ski.route,
        drawn: window.__map && __ski.ready ? __map.queryRenderedFeatures({ layers: ['runs-line'] }).length : -1 }
        : { page: document.title, text: document.body ? document.body.innerText.slice(0, 120) : '' })`);
    } catch (e) { return '(no state: ' + e.message + ')'; }
  }
  async function settle(ms) {
    // let the WebGL map finish its current drawing (or give up after a few seconds: outside map pictures can be slow)
    try {
      await evaluate(`new Promise(function (r) { if (!window.__map) return r('no map');
        var done = function () { requestAnimationFrame(function () { r('idle'); }); };
        if (__map.loaded() && !__map.isMoving()) return done();
        __map.once('idle', done); setTimeout(function () { r('timeout'); }, ${ms || 6000}); })`);
    } catch (e) { /* the picture is still worth taking */ }
    await sleep(250);
  }
  async function picture(name) {
    fs.mkdirSync(t.shotDir, { recursive: true });
    const file = path.join(t.shotDir, String(++shotNo).padStart(2, '0') + '-' + name.replace(/[^a-z0-9_-]+/gi, '-') + '.png');
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
    t.pictures.push(file);
    return file;
  }
  /* Where a finger would land on the element, or why it cannot. */
  function locate(selector) {
    return evaluate(`(function () {
      var el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return { err: 'nothing matches ' + ${JSON.stringify(selector)} };
      el.scrollIntoView({ block: 'center', inline: 'center' });
      var b = el.getBoundingClientRect();
      if (b.width < 1 || b.height < 1) return { err: 'it is hidden (no size)' };
      var x = b.left + b.width / 2, y = b.top + b.height / 2;
      if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return { err: 'it is off the screen at ' + Math.round(x) + ',' + Math.round(y) };
      if (el.disabled) return { err: 'it is disabled' };
      var top = document.elementFromPoint(x, y);
      if (!top || !(top === el || el.contains(top))) {
        var c = top ? top.tagName.toLowerCase() + (top.id ? '#' + top.id : '') + (typeof top.className === 'string' && top.className ? '.' + top.className.trim().split(/\\s+/).join('.') : '') : 'nothing';
        return { err: 'it is covered by ' + c + ' at ' + Math.round(x) + ',' + Math.round(y) };
      }
      return { x: x, y: y };
    })()`);
  }

  /* --- the steps a scenario uses */
  /** Open a page; the address is relative to the base ('' is the app itself, '?at=42.86,140.69' and so on). */
  t.goto = async (rel) => {
    begin('go to ' + (rel || '(app)'));
    const url = new URL(rel || '', base).href;
    const r = await send('Page.navigate', { url });
    if (r.errorText) throw new StepError('could not open ' + url + ': ' + r.errorText);
    const ok = await poll(`document.readyState === 'complete' && location.href.indexOf(${JSON.stringify(new URL(base).origin)}) === 0`, 20000);
    if (ok !== true) throw new StepError('the page did not finish loading in 20 s: ' + url);
  };
  t.reload = async () => {
    begin('reload');
    await send('Page.reload', { ignoreCache: true });
    await sleep(300);
    const ok = await poll(`document.readyState === 'complete'`, 20000);
    if (ok !== true) throw new StepError('the page did not finish reloading in 20 s');
  };
  /** Wait until a JavaScript expression becomes true. */
  t.waitFor = async (expression, message, timeout) => {
    begin('wait for ' + (message || expression));
    const v = await poll(expression, timeout || 15000);
    if (!v || v.__error) throw new StepError('waited ' + ((timeout || 15000) / 1000) + ' s but it never happened: ' + (message || expression) + (v && v.__error ? '  [' + v.__error + ']' : '') + '   state: ' + await state());
    return v;
  };
  /** The app is ready, the runs are drawn and the map has had a moment. */
  t.ready = async (timeout) => {
    begin('wait for the map to be ready with runs drawn');
    const v = await poll(`!!(window.__ski && __ski.ready && window.__map && __map.queryRenderedFeatures({ layers: ['runs-line'] }).length > 5 && __map.querySourceFeatures('runs').length > 20)`, timeout || 30000);
    if (v !== true) throw new StepError('the map was not ready with runs drawn (over 5 on screen, over 20 loaded) after ' + ((timeout || 30000) / 1000) + ' s' + (v && v.__error ? '  [' + v.__error + ']' : '') + '   state: ' + await state());
    await settle(5000);
  };
  /** Tap like a finger: real touch events at the middle of the element, after scrolling it into view. */
  t.tap = async (selector, timeout) => {
    begin('tap ' + selector);
    const end = Date.now() + (timeout || 8000);
    let at;
    for (;;) {
      try { at = await locate(selector); } catch (e) { at = { err: e.message }; }
      if (!at.err) break;
      if (Date.now() > end) throw new StepError('cannot tap ' + selector + ': ' + at.err + '   state: ' + await state());
      await sleep(150);
    }
    await sleep(60);                                                            // let a scroll come to rest, then look again
    const again = await locate(selector).catch(() => at);
    if (!again.err) at = again;
    const pt = { x: Math.round(at.x), y: Math.round(at.y), id: 1, radiusX: 8, radiusY: 8, force: 1 };
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [pt] });
    await sleep(50);
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(250);
  };
  /** Type into whatever has the keyboard (tap the field first). */
  t.type = async (text) => {
    begin('type "' + text + '"');
    const focus = await evaluate(`(function () { var a = document.activeElement; return a && /^(INPUT|TEXTAREA)$/.test(a.tagName) || (a && a.isContentEditable) ? (a.id || a.tagName) : null; })()`);
    if (!focus) throw new StepError('nothing is ready for typing: tap a text field first');
    for (const ch of text) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
      await sleep(25);
    }
    await sleep(150);
  };
  /** Run JavaScript in the page and get its value back (must be JSON-friendly). */
  t.js = async (expression, label) => { begin('run ' + (label || expression.slice(0, 70))); return evaluate(expression); };
  /** The expression must be true right now. */
  t.expect = async (expression, message) => {
    begin('expect ' + message);
    let v;
    try { v = await evaluate(expression); } catch (e) { throw new StepError('expected: ' + message + '   but the check itself failed: ' + e.message); }
    if (!v) throw new StepError('expected: ' + message + '   check: ' + expression.replace(/\s+/g, ' ').slice(0, 200) + '   state: ' + await state());
  };
  /** Take a picture, after the map has finished drawing. */
  t.shot = async (name) => { begin('picture ' + name); await settle(); return picture(name); };
  t.wait = async (ms) => { begin('pause ' + ms + ' ms'); await sleep(ms); };
  /** Location: deny it, allow it, and say where the phone is. The app's real navigator.geolocation is used. */
  t.geo = {
    deny: async () => { begin('deny location'); await chrome.send('Browser.setPermission', { permission: { name: 'geolocation' }, setting: 'denied', origin, browserContextId: ctx }); },
    grant: async () => {
      begin('allow location');
      await chrome.send('Browser.setPermission', { permission: { name: 'geolocation' }, setting: 'granted', origin, browserContextId: ctx });
      await chrome.send('Browser.grantPermissions', { permissions: ['geolocation'], origin, browserContextId: ctx });
    },
    set: async (lat, lon, more) => {
      begin('put the phone at ' + lat + ',' + lon);
      await send('Emulation.setGeolocationOverride', Object.assign({ latitude: lat, longitude: lon, accuracy: 6 }, more || {}));
    },
    lose: async () => { begin('lose the GPS signal'); await send('Emulation.setGeolocationOverride', {}); }
  };
  /** Feed a whole fake track fast through Ski.test.pos. points: [{ lat, lon, alt, speed, acc, t }]; t defaults to one second apart, ending now. */
  t.track = async (points, opt2) => {
    begin('feed a track of ' + points.length + ' points');
    const gap = (opt2 && opt2.gapMs) || 0;
    return evaluate(`(async function () {
      var pts = ${JSON.stringify(points)}, gap = ${gap}, t0 = Date.now() - (pts.length - 1) * 1000;
      for (var i = 0; i < pts.length; i++) {
        var p = Object.assign({ acc: 5, alt: null, speed: null }, pts[i]);
        if (p.t == null) p.t = t0 + i * 1000;
        Ski.test.pos(p);
        if (gap) await new Promise(function (r) { setTimeout(r, gap); });
      }
      return pts.length;
    })()`);
  };
  /** Cut off some hosts (patterns with * allowed), as if there were no signal for them. An empty list restores them. */
  t.block = async (patterns) => {
    begin(patterns.length ? 'block ' + patterns.join(', ') : 'unblock everything');
    t.blocked = patterns;
    await send('Network.setBlockedURLs', { urls: patterns });
  };
  /** Fail here if the page has reported an error or a failed download so far. */
  t.clean = async (what) => {
    begin('expect no errors ' + (what || 'so far'));
    await sleep(150);
    const bad = t.problems.filter(isFailure)[0];
    if (bad) throw new StepError('page problem during step ' + bad.step + ': ' + bad.text);
  };
  /** Something worth telling the integrator that does not fail the run. */
  t.note = (text) => { note('noticed', text + '   [' + t.name + ', step ' + t.step + ']'); t.log('      noticed: ' + text); };
  /** Like expect, but a false answer is only noted in the summary. Returns true or false. */
  t.soft = async (expression, message) => {
    begin('check ' + message);
    let v = false;
    try { v = await evaluate(expression); } catch (e) { /* counts as false */ }
    if (!v) t.note('not true: ' + message);
    return !!v;
  };
  t.state = state;
  t._failPicture = async () => { try { await sleep(300); return await picture('FAILED'); } catch (e) { return null; } };
  t._close = async () => {
    chrome.sessions.delete(sid);
    try { await chrome.send('Target.closeTarget', { targetId }); } catch (e) { /* gone */ }
    try { await chrome.send('Target.disposeBrowserContext', { browserContextId: ctx }); } catch (e) { /* gone */ }
  };
  return t;
}

const FAIL_KINDS = { exception: 1, 'console-error': 1, http: 1, netfail: 1 };
function isFailure(p) { return !!FAIL_KINDS[p.kind]; }

/* Run one scenario on its own page. Never throws: the result says what happened. */
async function runScenario(chrome, sc, opt) {
  const started = Date.now();
  const shotDir = path.join(opt.shots, sc.name);
  // start from an empty picture folder so an old picture is never mistaken for a new one (only this tool's own .png files)
  try { fs.readdirSync(shotDir).filter((f) => /^\d\d-.*\.png$/.test(f)).forEach((f) => fs.unlinkSync(path.join(shotDir, f))); } catch (e) { /* no folder yet */ }
  fs.mkdirSync(shotDir, { recursive: true });
  const res = { name: sc.name, about: sc.about || '', ok: false, ms: 0, failure: null, step: null, problems: [], pictures: [], shotDir, steps: [] };
  let t = null, timer = null;
  try {
    t = await openPage(chrome, { name: sc.name, base: opt.base, shotDir, allow: opt.allow, strict: opt.strict, docs: opt.docs, ua: opt.ua, log: opt.verbose ? console.log : null });
    const limit = (sc.timeout || 120000);
    await Promise.race([
      sc.run(t),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new StepError('the scenario took longer than ' + limit / 1000 + ' s')), limit); })
    ]);
    await sleep(400);                                    // late errors still count
    const bad = t.problems.filter(isFailure);
    if (bad.length) { res.failure = 'page problem: ' + bad[0].text; res.step = bad[0].step; }
    else res.ok = true;
  } catch (e) {
    res.failure = e instanceof StepError ? e.message : 'driver error: ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e);
    res.step = t ? t.step : '(opening the page)';
  } finally {
    clearTimeout(timer);
    if (t) {
      if (!res.ok) { const f = await t._failPicture(); if (f) res.failPicture = f; }
      res.problems = t.problems; res.pictures = t.pictures; res.steps = t.steps;
      await t._close();
    }
    res.ms = Date.now() - started;
  }
  return res;
}

module.exports = { startServer, startChrome, runScenario, isFailure, sleep, PHONE };

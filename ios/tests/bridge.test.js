/* Checks EasyWay/bridge.js on its own, with a pretend page and a pretend iPhone app.
   Run:  node tests/bridge.test.js   (exit code 0 means every check passed) */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'EasyWay', 'bridge.js'), 'utf8');
let passed = 0, failed = 0;
function ok(cond, name) {
  if (cond) passed++;
  else { failed++; console.error('FAIL: ' + name); }
}
function eq(a, b, name) { ok(JSON.stringify(a) === JSON.stringify(b), name + ' (got ' + JSON.stringify(a) + ', wanted ' + JSON.stringify(b) + ')'); }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/* A pretend browser page. opts: boot, noGeo (browser hides geolocation), noDOE (no DeviceOrientationEvent), noHandler. */
function makePage(opts) {
  opts = opts || {};
  const posted = [];
  const listeners = {};
  const realGeoCalls = [];
  function Geolocation() {}
  Geolocation.prototype.getCurrentPosition = function () { realGeoCalls.push('get'); };
  Geolocation.prototype.watchPosition = function () { realGeoCalls.push('watch'); return 99; };
  Geolocation.prototype.clearWatch = function () { realGeoCalls.push('clear'); };
  const realGeo = new Geolocation();
  function Navigator() {}
  if (!opts.noGeo) Object.defineProperty(Navigator.prototype, 'geolocation', { get: function () { return realGeo; }, configurable: true, enumerable: true });
  class Event { constructor(type) { this.type = type; } }
  class CustomEvent extends Event { constructor(type, init) { super(type); this.detail = init && init.detail; } }
  class DeviceOrientationEvent extends Event {
    constructor(type, init) { super(type); init = init || {}; this.alpha = init.alpha; this.beta = init.beta; this.gamma = init.gamma; this.absolute = !!init.absolute; }
  }
  let realPermissionAsked = 0;
  DeviceOrientationEvent.requestPermission = function () { realPermissionAsked++; return Promise.resolve('denied'); };
  const window = {
    navigator: new Navigator(),
    Event, CustomEvent,
    setTimeout, clearTimeout, Promise, Date, Object, TypeError,
    addEventListener: function (type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    dispatchEvent: function (e) { (listeners[e.type] || []).slice().forEach(function (fn) { fn(e); }); return true; }
  };
  if (!opts.noGeo) window.Geolocation = Geolocation;
  if (!opts.noDOE) window.DeviceOrientationEvent = DeviceOrientationEvent;
  if (!opts.noHandler) window.webkit = { messageHandlers: { easyway: { postMessage: function (m) { posted.push(JSON.parse(JSON.stringify(m))); } } } };
  if (opts.boot) window.__easywayBoot = opts.boot;
  window.window = window;
  window.self = window;
  const ctx = vm.createContext(window);
  /* Errors thrown later from the page's own callbacks are collected here instead of stopping the test. */
  const thrown = [];
  window.setTimeout = function (fn, ms) { return setTimeout(function () { try { fn(); } catch (e) { thrown.push(e); } }, ms); };
  vm.runInContext(SOURCE, ctx, { filename: 'bridge.js' });
  return {
    window, posted, listeners, realGeoCalls, thrown,
    native: window.__easywayNative, bridge: window.__easywayBridge, geo: window.navigator.geolocation,
    realPermissionAsked: function () { return realPermissionAsked; },
    types: function () { return posted.map(function (m) { return m.type + (('on' in m) ? ':' + m.on : ''); }); }
  };
}
const FIX = { t: 1765756800000, lat: 42.8621234, lon: 140.7045678, acc: 4.5, alt: 812.3, altAcc: 3.1, heading: 181.5, speed: 7.25 };
function sample(t) { return { t: t, lat: 42.86, lon: 140.70, acc: 5, alt: 800, speed: 6 }; }

(async function main() {
  /* ---- 1. what the page sees ---- */
  {
    const p = makePage({ boot: { version: '1.0', recording: false, permission: 'whenInUse', precise: true, source: 'live' } });
    ok(p.native && p.native.isNative === true, 'native object: isNative is true');
    eq(p.native.version, '1.0', 'native object: version comes from the app');
    eq(p.native.platform, 'ios', 'native object: platform');
    ok(typeof p.native.startRecording === 'function' && typeof p.native.stopRecording === 'function' && typeof p.native.keepAwake === 'function' && typeof p.native.resend === 'function', 'native object: has the four functions');
    eq([p.native.recording, p.native.recordingSince, p.native.permission, p.native.precise, p.native.source], [false, null, 'whenInUse', true, 'live'], 'native object: starting facts');
    ok(p.bridge && typeof p.bridge.fix === 'function', 'bridge entry points exist');
    ok(!Object.keys(p.window).includes('__easywayBridge'), 'the internal bridge is not listed on window');
    eq(p.posted, [], 'nothing is sent to the app just by loading');
  }

  /* ---- 2. geolocation is replaced, with the standard shapes ---- */
  {
    const p = makePage();
    const got = [], errs = [];
    const id = p.geo.watchPosition(function (pos) { got.push(pos); }, function (e) { errs.push(e); }, { enableHighAccuracy: true, maximumAge: 2000, timeout: 25000 });
    ok(typeof id === 'number' && id > 0, 'watchPosition returns a number');
    eq(p.realGeoCalls, [], 'the real browser geolocation is never called');
    eq(p.types(), ['location:true'], 'watchPosition asks the app for positions');
    p.bridge.fix(FIX);
    eq(got.length, 1, 'a fix reaches the watcher');
    const c = got[0].coords;
    eq([c.latitude, c.longitude, c.accuracy, c.altitude, c.altitudeAccuracy, c.heading, c.speed], [42.8621234, 140.7045678, 4.5, 812.3, 3.1, 181.5, 7.25], 'coords carry all seven standard fields');
    eq(got[0].timestamp, FIX.t, 'timestamp is the time of the fix');
    p.bridge.fix({ t: FIX.t + 1000, lat: 42.863, lon: 140.705, acc: 6, alt: null, altAcc: null, heading: null, speed: null });
    eq(got.length, 2, 'the watcher keeps getting fixes');
    const c2 = got[1].coords;
    eq([c2.altitude, c2.altitudeAccuracy, c2.heading, c2.speed], [null, null, null, null], 'unknown values are null, as in the standard');
    p.geo.clearWatch(id);
    eq(p.types(), ['location:true', 'location:false'], 'clearing the last watch tells the app to stop');
    p.bridge.fix(FIX);
    eq(got.length, 2, 'no fixes after clearWatch');
    eq(errs.length, 0, 'no errors in the normal case');
    p.geo.clearWatch(12345);
    eq(p.posted.length, 2, 'clearing an unknown watch does nothing');
    ok(p.window.Geolocation.prototype.watchPosition === p.geo.watchPosition, 'the prototype is patched too');
    // called the way the page calls it, straight from navigator
    const viaNavigator = vm.runInContext('typeof navigator.geolocation.watchPosition === "function" && ("geolocation" in navigator)', p.window);
    ok(viaNavigator === true, "'geolocation' in navigator stays true");
  }

  /* ---- 3. two watchers, and one bad callback does not stop the other ---- */
  {
    const p = makePage();
    const a = [], b = [];
    const ida = p.geo.watchPosition(function () { throw new Error('page bug'); });
    const idb = p.geo.watchPosition(function (pos) { b.push(pos); });
    ok(ida !== idb, 'each watch has its own number');
    p.bridge.fix(FIX);
    eq(b.length, 1, 'second watcher still gets the fix when the first one throws');
    await wait(5);
    eq(p.thrown.length, 1, 'the page bug still shows up as an error');
    p.geo.clearWatch(ida);
    eq(p.types().filter(function (t) { return t === 'location:false'; }).length, 0, 'still one watcher, so the app keeps going');
    p.geo.clearWatch(idb);
    eq(p.types().filter(function (t) { return t === 'location:false'; }).length, 1, 'now the app is told to stop');
    void a;
  }

  /* ---- 4. getCurrentPosition ---- */
  {
    const p = makePage();
    const got = [], errs = [];
    p.geo.getCurrentPosition(function (pos) { got.push(pos); }, function (e) { errs.push(e); }, { enableHighAccuracy: false, maximumAge: 60000, timeout: 9000 });
    eq(p.types(), ['location:true'], 'getCurrentPosition asks the app');
    p.bridge.fix(Object.assign({}, FIX, { t: Date.now() }));
    eq(got.length, 1, 'getCurrentPosition gets the next fix');
    eq(p.types(), ['location:true', 'location:false'], 'and then the app may stop');
    p.bridge.fix(Object.assign({}, FIX, { t: Date.now() }));
    eq(got.length, 1, 'only once');
    // a recent fix is reused when maximumAge allows it
    p.geo.getCurrentPosition(function (pos) { got.push(pos); }, null, { maximumAge: 60000 });
    eq(got.length, 1, 'the answer never comes in the same breath');
    await wait(5);
    eq(got.length, 2, 'a recent fix is reused when maximumAge allows');
    eq(p.posted.length, 2, 'and the app is not asked again');
    // maximumAge 0 (the default) waits for a new fix
    p.geo.getCurrentPosition(function (pos) { got.push(pos); });
    await wait(5);
    eq(got.length, 2, 'without maximumAge it waits for a new fix');
    // timeout
    const p2 = makePage();
    const e2 = [];
    p2.geo.getCurrentPosition(function () { e2.push('ok'); }, function (e) { e2.push(e); }, { timeout: 20 });
    await wait(60);
    ok(e2.length === 1 && e2[0].code === 3 && e2[0].TIMEOUT === 3, 'timeout gives error code 3');
    eq(p2.types(), ['location:true', 'location:false'], 'after a timeout the app may stop');
    p2.bridge.fix(FIX);
    eq(e2.length, 1, 'a late fix is not delivered after the timeout');
    let threw = false;
    try { p2.geo.getCurrentPosition(); } catch (e) { threw = e instanceof p2.window.TypeError; }
    ok(threw, 'calling without a function is a TypeError, as in the standard');
  }

  /* ---- 5. errors ---- */
  {
    const p = makePage();
    const errs = [], shots = [], got = [];
    p.geo.watchPosition(function (pos) { got.push(pos); }, function (e) { errs.push(e); }, { timeout: 30 });
    p.geo.getCurrentPosition(function () { shots.push('ok'); }, function (e) { shots.push(e); });
    p.bridge.error(1, 'Location is switched off for this app.');
    ok(errs.length === 1 && errs[0].code === 1 && errs[0].PERMISSION_DENIED === 1 && typeof errs[0].message === 'string', 'refusal reaches the watcher as code 1');
    ok(shots.length === 1 && shots[0].code === 1, 'and the one-off request');
    await wait(60);
    eq(errs.length, 1, 'no extra timeout error after a refusal');
    p.bridge.fix(FIX);
    eq(got.length, 1, 'the watch is still alive and gets a fix once allowed');
    // watch timeout when nothing arrives
    const p2 = makePage();
    const e2 = [];
    p2.geo.watchPosition(function () {}, function (e) { e2.push(e.code); }, { timeout: 20 });
    await wait(60);
    eq(e2, [3], 'a watch that hears nothing reports a timeout once');
  }

  /* ---- 6. a browser that hides geolocation (page not on https) ---- */
  {
    const p = makePage({ noGeo: true });
    ok(p.geo && typeof p.geo.watchPosition === 'function', 'geolocation is provided when the browser has none');
    const got = [];
    p.geo.watchPosition(function (pos) { got.push(pos); });
    p.bridge.fix(FIX);
    eq(got.length, 1, 'and it works');
  }

  /* ---- 7. compass ---- */
  {
    const p = makePage();
    const D = p.window.DeviceOrientationEvent;
    ok(typeof D.requestPermission === 'function', 'requestPermission exists');
    const answer = await D.requestPermission();
    eq(answer, 'granted', "requestPermission answers 'granted'");
    eq(p.realPermissionAsked(), 0, 'the real permission question is never shown');
    eq(p.types(), ['compass:true'], 'asking switches the compass on in the app');
    const seen = [];
    p.window.addEventListener('deviceorientation', function (e) { seen.push(e); }, true);
    eq(p.types(), ['compass:true'], 'the app is told only once');
    p.bridge.heading(271.4, 12);
    eq(seen.length, 1, 'a heading arrives as a deviceorientation event');
    eq([seen[0].type, seen[0].webkitCompassHeading, seen[0].webkitCompassAccuracy], ['deviceorientation', 271.4, 12], 'with webkitCompassHeading and its accuracy');
    ok(seen[0] instanceof D, 'it is a real DeviceOrientationEvent');
    ok(seen[0].absolute === false, 'absolute is false, so the page uses webkitCompassHeading');
    p.bridge.heading(-10, 5);
    eq(seen[1].webkitCompassHeading, 350, 'headings are kept between 0 and 360');
    p.bridge.heading(NaN, 5);
    eq(seen.length, 2, 'a bad heading is dropped');
    // the page's own way of reading it (same lines as docs/app.js onOrientation)
    const e = seen[0];
    let h = null;
    if (typeof e.webkitCompassHeading === 'number' && !isNaN(e.webkitCompassHeading)) h = e.webkitCompassHeading;
    else if (e.absolute === true && typeof e.alpha === 'number') h = 360 - e.alpha;
    eq(h, 271.4, 'the web app reads the heading the way it does today');

    // just listening is enough to start the compass
    const q = makePage();
    q.window.addEventListener('click', function () {});
    eq(q.posted, [], 'other listeners do not start the compass');
    q.window.addEventListener('deviceorientation', function () {});
    eq(q.types(), ['compass:true'], 'listening for deviceorientation starts the compass');
    ok((q.listeners.deviceorientation || []).length === 1 && (q.listeners.click || []).length === 1, 'listeners are still added as usual');

    // a browser with no DeviceOrientationEvent at all
    const r = makePage({ noDOE: true });
    ok(typeof r.window.DeviceOrientationEvent === 'function' && typeof r.window.DeviceOrientationEvent.requestPermission === 'function', 'a stand-in is provided when the browser has no DeviceOrientationEvent');
    const got = [];
    r.window.addEventListener('deviceorientation', function (ev) { got.push(ev.webkitCompassHeading); });
    r.bridge.heading(90, 3);
    eq(got, [90], 'and headings still arrive');
  }

  /* ---- 8. recording and keep awake ---- */
  {
    const p = makePage({ boot: { version: '1.0' } });
    p.native.startRecording();
    eq(p.types(), ['startRecording'], 'startRecording tells the app');
    ok(p.native.recording === true && typeof p.native.recordingSince === 'number', 'recording shows true at once');
    p.native.keepAwake(true);
    p.native.keepAwake(0);
    eq(p.posted.slice(1), [{ type: 'keepAwake', on: true }, { type: 'keepAwake', on: false }], 'keepAwake sends true or false');
    p.native.stopRecording();
    eq(p.types().pop(), 'stopRecording', 'stopRecording tells the app');
    eq([p.native.recording, p.native.recordingSince], [false, null], 'recording shows false at once');
  }

  /* ---- 9. saved positions: queue until the page is ready, then hand over once ---- */
  {
    const p = makePage();
    eq(p.bridge.samples([sample(1000), sample(2000)]), 0, 'with no onSamples the page takes nothing (the app keeps them)');
    eq(p.posted, [], 'and says nothing');
    const batches = [];
    p.native.onSamples = function (list) { batches.push(list.map(function (s) { return s.t; })); };
    eq(p.types(), ['ready'], "defining onSamples tells the app 'ready'");
    ok(typeof p.native.onSamples === 'function', 'onSamples reads back');
    eq(p.bridge.samples([sample(1000), sample(2000)]), 2000, 'the answer is the newest time taken');
    eq(batches, [[1000, 2000]], 'the page gets the batch, oldest first');
    eq(p.bridge.samples([sample(1000), sample(2000)]), 2000, 'a repeat is acknowledged');
    eq(batches.length, 1, 'but not given to the page twice');
    eq(p.bridge.samples([sample(2000), sample(3000)]), 3000, 'a batch that overlaps');
    eq(batches[1], [3000], 'gives only the new part');
    eq(p.bridge.samples([]), 0, 'an empty batch is nothing');
    const s = sample(4000);
    p.bridge.samples([s]);
    eq(Object.keys(s).sort(), ['acc', 'alt', 'lat', 'lon', 'speed', 't'], 'a sample has exactly t, lat, lon, acc, alt, speed');

    // resend: the page lost its copy
    p.native.resend();
    eq(p.types().pop(), 'resend', 'resend tells the app');
    eq(p.bridge.samples([sample(1000), sample(2000), sample(3000), sample(4000)]), 4000, 'after resend everything is taken again');
    eq(batches[batches.length - 1], [1000, 2000, 3000, 4000], 'and given to the page again');

    // a page whose handler throws keeps the samples in the app
    const q = makePage();
    let calls = 0;
    q.native.onSamples = function () { calls++; throw new Error('page bug'); };
    eq(q.bridge.samples([sample(1000)]), 0, 'if the page fails, nothing is acknowledged');
    q.native.onSamples = function () { calls++; };
    eq(q.bridge.samples([sample(1000)]), 1000, 'and the same samples are offered again later');
    eq(calls, 2, 'so nothing is lost');
    await wait(5);
    eq(q.thrown.length, 1, 'the page bug still shows up as an error');
    q.native.onSamples = null;
    eq(q.bridge.samples([sample(5000)]), 0, 'onSamples can be switched off again');
  }

  /* ---- 10. the app tells the page what changed ---- */
  {
    const p = makePage();
    const events = [];
    p.window.addEventListener('easywaynative', function (e) { events.push(e.detail); });
    p.bridge.state({ recording: true, recordingSince: 1765756800000, permission: 'always', precise: false, source: 'bundled', version: '1.0' });
    eq([p.native.recording, p.native.recordingSince, p.native.permission, p.native.precise, p.native.source], [true, 1765756800000, 'always', false, 'bundled'], 'the native object is brought up to date');
    eq(events, [{ recording: true, recordingSince: 1765756800000, permission: 'always', precise: false, source: 'bundled' }], "and an 'easywaynative' event says so");
    p.bridge.state({ recording: false, recordingSince: null });
    eq([p.native.recording, p.native.recordingSince, p.native.permission], [false, null, 'always'], 'a part update leaves the rest alone');
  }

  /* ---- 11. odd cases ---- */
  {
    const p = makePage({ noHandler: true });
    let fine = true;
    try { p.native.startRecording(); p.native.keepAwake(true); p.geo.watchPosition(function () {}); } catch (e) { fine = false; }
    ok(fine, 'with no app behind it, nothing throws');
    // loading the file twice does not start over
    const q = makePage();
    const first = q.native;
    vm.runInContext(SOURCE, q.window);
    ok(q.window.__easywayNative === first, 'injecting twice keeps the first bridge');
    // a page reload gets the facts of the moment
    const r = makePage({ boot: { version: '1.2', recording: true, recordingSince: 5, permission: 'always', precise: true, source: 'bundled' } });
    eq([r.native.version, r.native.recording, r.native.recordingSince, r.native.source], ['1.2', true, 5, 'bundled'], 'a reloaded page learns that a recording is on');
    q.bridge.fix(null); q.bridge.fix({}); q.bridge.state(null); q.bridge.samples(null);
    ok(true, 'bad input from the app is ignored');
  }

  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch(function (e) { console.error(e); process.exit(1); });

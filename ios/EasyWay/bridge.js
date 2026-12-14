/* Easy Way: the link between the iPhone app and the web page.
   The app puts this file into the page before any of the page's own scripts run.
   It does three things:
   1. navigator.geolocation is fed by the iPhone app (which may keep running in a pocket).
   2. The compass arrives as normal 'deviceorientation' events with webkitCompassHeading.
   3. window.__easywayNative lets the page start and stop a recording, keep the screen on,
      and receive the positions the app saved while the page was asleep.
   The page talks to the app through window.webkit.messageHandlers.easyway.
   The app talks to the page through window.__easywayBridge (the page must not use that one). */
(function () {
  'use strict';
  var w = window;
  if (w.__easywayBridge) return;
  var boot = w.__easywayBoot || {};

  function post(msg) {
    try { w.webkit.messageHandlers.easyway.postMessage(msg); return true; } catch (e) { return false; }
  }
  function later(fn) { setTimeout(fn, 0); }
  /* A mistake in the page's own callback must not stop the others. It still shows in the console. */
  function safe(fn, arg) {
    if (typeof fn !== 'function') return true;
    try { fn(arg); return true; } catch (e) { later(function () { throw e; }); return false; }
  }
  function num(v) { return typeof v === 'number' && isFinite(v) ? v : null; }

  /* ------------------------------------------------------------ location */
  var watchers = {}, nextId = 1, oneShots = [], lastFix = null, wantOn = false;

  function makeError(code, message) {
    return { code: code, message: message, PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 };
  }
  function toPosition(f) {
    return {
      coords: {
        latitude: f.lat, longitude: f.lon, accuracy: f.acc,
        altitude: num(f.alt), altitudeAccuracy: num(f.altAcc),
        heading: num(f.heading), speed: num(f.speed)
      },
      timestamp: f.t
    };
  }
  function isFresh(opts) {
    var maxAge = opts && typeof opts.maximumAge === 'number' ? opts.maximumAge : 0;
    return !!lastFix && maxAge > 0 && (Date.now() - lastFix.timestamp) <= maxAge;
  }
  function timeoutOf(opts) {
    var t = opts && opts.timeout;
    return typeof t === 'number' && isFinite(t) && t >= 0 ? t : null;
  }
  function want() { wantOn = true; post({ type: 'location', on: true }); }
  function release() {
    if (!wantOn || oneShots.length || Object.keys(watchers).length) return;
    wantOn = false;
    post({ type: 'location', on: false });
  }

  var geo = {
    getCurrentPosition: function (ok, err, opts) {
      if (typeof ok !== 'function') throw new TypeError('getCurrentPosition needs a function');
      if (isFresh(opts)) { var p = lastFix; later(function () { safe(ok, p); }); return; }
      var shot = { ok: ok, err: err, timer: null };
      var ms = timeoutOf(opts);
      if (ms !== null) {
        shot.timer = setTimeout(function () {
          var i = oneShots.indexOf(shot);
          if (i < 0) return;
          oneShots.splice(i, 1);
          release();
          safe(err, makeError(3, 'The phone did not find a position in time.'));
        }, ms);
      }
      oneShots.push(shot);
      want();
    },
    watchPosition: function (ok, err, opts) {
      if (typeof ok !== 'function') throw new TypeError('watchPosition needs a function');
      var id = nextId++;
      var wt = { ok: ok, err: err, timer: null };
      watchers[id] = wt;
      var ms = timeoutOf(opts);
      if (ms !== null) {
        wt.timer = setTimeout(function () {
          wt.timer = null;
          if (watchers[id] === wt) safe(err, makeError(3, 'The phone did not find a position in time.'));
        }, ms);
      }
      if (isFresh(opts)) {
        var p = lastFix;
        later(function () { if (watchers[id] === wt) { stopTimer(wt); safe(ok, p); } });
      }
      want();
      return id;
    },
    clearWatch: function (id) {
      var wt = watchers[id];
      if (!wt) return;
      stopTimer(wt);
      delete watchers[id];
      release();
    }
  };
  function stopTimer(x) { if (x.timer !== null) { clearTimeout(x.timer); x.timer = null; } }

  function rxFix(f) {
    if (!f || typeof f.lat !== 'number' || typeof f.lon !== 'number') return;
    var pos = toPosition(f);
    lastFix = pos;
    Object.keys(watchers).forEach(function (id) {
      var wt = watchers[id];
      if (!wt) return;
      stopTimer(wt);
      safe(wt.ok, pos);
    });
    var shots = oneShots;
    oneShots = [];
    shots.forEach(function (s) { stopTimer(s); safe(s.ok, pos); });
    release();
  }
  function rxError(code, message) {
    var e = makeError(code || 2, message || 'The phone could not find a position.');
    Object.keys(watchers).forEach(function (id) {
      var wt = watchers[id];
      if (!wt) return;
      stopTimer(wt);
      safe(wt.err, e);
    });
    var shots = oneShots;
    oneShots = [];
    shots.forEach(function (s) { stopTimer(s); safe(s.err, e); });
    release();
  }

  (function install() {
    var nav = w.navigator, real = null, names = ['getCurrentPosition', 'watchPosition', 'clearWatch'];
    try { real = nav.geolocation; } catch (e) { real = null; }
    names.forEach(function (n) {
      try { if (w.Geolocation && w.Geolocation.prototype) w.Geolocation.prototype[n] = geo[n]; } catch (e) { /* fixed in place */ }
      try { if (real) real[n] = geo[n]; } catch (e) { /* fixed in place */ }
    });
    var now = null;
    try { now = nav.geolocation; } catch (e) { now = null; }
    if (!now || now.watchPosition !== geo.watchPosition || now.getCurrentPosition !== geo.getCurrentPosition || now.clearWatch !== geo.clearWatch) {
      try { Object.defineProperty(nav, 'geolocation', { value: geo, configurable: true, enumerable: true }); } catch (e) { /* nothing more to try */ }
    }
  })();

  /* ------------------------------------------------------------ compass */
  var compassOn = false;
  function startCompass() {
    if (compassOn) return;
    compassOn = true;
    post({ type: 'compass', on: true });
  }
  var D = w.DeviceOrientationEvent;
  if (typeof D !== 'function') {
    D = function DeviceOrientationEvent() { /* stand-in where the browser has none */ };
    try { w.DeviceOrientationEvent = D; } catch (e) { /* leave it */ }
  }
  try { D.requestPermission = function () { startCompass(); return Promise.resolve('granted'); }; } catch (e) { /* leave it */ }

  /* Listening for the compass is enough to switch it on. */
  var realAdd = w.addEventListener;
  if (typeof realAdd === 'function') {
    w.addEventListener = function (type) {
      if (type === 'deviceorientation' || type === 'deviceorientationabsolute') startCompass();
      return realAdd.apply(this === undefined || this === null ? w : this, arguments);
    };
  }

  function rxHeading(deg, accuracy) {
    if (typeof deg !== 'number' || !isFinite(deg)) return;
    var e;
    try { e = new w.DeviceOrientationEvent('deviceorientation', { alpha: null, beta: null, gamma: null, absolute: false }); }
    catch (x) { e = null; }
    if (!e || typeof e.type !== 'string') {
      try { e = new w.Event('deviceorientation'); } catch (y) { return; }
    }
    function put(name, value) {
      try { Object.defineProperty(e, name, { value: value, enumerable: true, configurable: true }); } catch (z) { try { e[name] = value; } catch (q) { /* read only */ } }
    }
    put('webkitCompassHeading', ((deg % 360) + 360) % 360);
    put('webkitCompassAccuracy', num(accuracy));
    if (e.absolute === undefined) { put('alpha', null); put('beta', null); put('gamma', null); put('absolute', false); }
    w.dispatchEvent(e);
  }

  /* ------------------------------------------------------------ recording */
  var onSamples = null, lastT = 0;
  var native = {
    isNative: true,
    platform: 'ios',
    version: typeof boot.version === 'string' ? boot.version : '0',
    recording: !!boot.recording,
    recordingSince: num(boot.recordingSince),
    permission: typeof boot.permission === 'string' ? boot.permission : 'notDetermined',
    precise: boot.precise !== false,
    source: typeof boot.source === 'string' ? boot.source : 'live',
    startRecording: function () {
      if (!native.recording) { native.recording = true; native.recordingSince = Date.now(); }
      post({ type: 'startRecording' });
    },
    stopRecording: function () {
      native.recording = false;
      native.recordingSince = null;
      post({ type: 'stopRecording' });
    },
    keepAwake: function (on) { post({ type: 'keepAwake', on: !!on }); },
    /* Ask for every saved position of this recording again, for a page that lost its own copy. */
    resend: function () { lastT = 0; post({ type: 'resend' }); }
  };
  Object.defineProperty(native, 'onSamples', {
    enumerable: true, configurable: true,
    get: function () { return onSamples; },
    set: function (fn) {
      onSamples = typeof fn === 'function' ? fn : null;
      if (onSamples) post({ type: 'ready' });
    }
  });

  /* The app hands over saved positions, oldest first. The answer is the time of the newest one the
     page has taken; the app then stops offering those. 0 means "not taken, keep them for later". */
  function rxSamples(list) {
    if (!onSamples || !list || !list.length) return 0;
    var fresh = [];
    for (var i = 0; i < list.length; i++) if (list[i] && list[i].t > lastT) fresh.push(list[i]);
    if (!fresh.length) return lastT;
    if (!safe(onSamples, fresh)) return 0;
    lastT = fresh[fresh.length - 1].t;
    return lastT;
  }

  function rxState(s) {
    if (!s) return;
    if (typeof s.recording === 'boolean') native.recording = s.recording;
    if ('recordingSince' in s) native.recordingSince = num(s.recordingSince);
    if (typeof s.permission === 'string') native.permission = s.permission;
    if (typeof s.precise === 'boolean') native.precise = s.precise;
    if (typeof s.source === 'string') native.source = s.source;
    var detail = {
      recording: native.recording, recordingSince: native.recordingSince,
      permission: native.permission, precise: native.precise, source: native.source
    };
    var e;
    try { e = new w.CustomEvent('easywaynative', { detail: detail }); } catch (x) { return; }
    w.dispatchEvent(e);
  }

  w.__easywayNative = native;
  Object.defineProperty(w, '__easywayBridge', {
    value: { fix: rxFix, error: rxError, heading: rxHeading, samples: rxSamples, state: rxState },
    enumerable: false, configurable: false, writable: false
  });
})();

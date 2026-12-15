/* Fast Friends updates over a WebSocket. ntfy remains available for slower updates and late joiners. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./friends-core.js'));
  else root.SkiLiveLink = factory(root.SkiFriends);
})(typeof self !== 'undefined' ? self : this, function (F) {
  'use strict';

  var LIMITS = {
    moveMetres: 10,
    gapMs: 3000,
    heartbeatMs: 30000,
    pingMs: 20000,
    timeoutMs: 10000,
    maxPayload: 1024,
    maxBuffered: 16384
  };

  function due(cur, sent, since) {
    if (!cur || since < LIMITS.gapMs) return false;
    return !sent || cur.status !== sent.status || cur.where !== sent.where ||
      F.metres(cur.lat, cur.lon, sent.lat, sent.lon) >= LIMITS.moveMetres || since >= LIMITS.heartbeatMs;
  }

  function channel(opts) {
    var WS = opts.WebSocket || globalThis.WebSocket;
    if (!WS) throw new Error('This browser has no WebSocket.');
    var clock = opts.now || Date.now, random = opts.random || Math.random;
    var endpoint = new URL(opts.endpoint);
    var local = endpoint.protocol === 'ws:' && (endpoint.hostname === '127.0.0.1' || endpoint.hostname === 'localhost');
    if ((!local && endpoint.protocol !== 'wss:') || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
      throw new Error('Friends needs a secure WebSocket endpoint.');
    }

    var running = false, socket = null, keys = null, url = '';
    var openedAt = 0, lastHeardAt = 0, pingAt = null, retryAt = 0, failures = 0;
    var position = null, sentAt = null, published = false, pendingOff = null;
    var outWork = Promise.resolve(), inWork = Promise.resolve(), generation = 0;

    function up() { return !!socket && socket.readyState === 1; }

    function close() {
      var old = socket;
      socket = null;
      if (!old) return;
      old.onopen = old.onmessage = old.onerror = old.onclose = null;
      old.close();
    }

    function down() {
      close();
      position = null;
      sentAt = null;
      pingAt = null;
      retryAt = clock() + Math.min(60000, 1000 * Math.pow(2, failures++)) * (1 + 0.2 * random());
      opts.onState();
    }

    function send(text) {
      if (!up()) return false;
      if (socket.bufferedAmount > LIMITS.maxBuffered) { down(); return false; }
      try {
        socket.send(text);
        return true;
      } catch (e) { down(); return false; }
    }

    function publish(message, cancelled) {
      var mine = socket;
      outWork = outWork.then(function () {
        if (mine !== socket || !up() || cancelled()) return false;
        return F.seal(keys, message, opts.crypto).then(function (text) {
          return mine === socket && !cancelled() && send(text);
        });
      }).catch(function () { return false; });
      return outWork;
    }

    function flushOff() {
      var message = pendingOff;
      if (!message || !up()) return Promise.resolve(false);
      return publish(message, function () { return pendingOff !== message; }).then(function (ok) {
        if (ok && pendingOff === message) {
          pendingOff = null;
          published = false;
        }
        return ok;
      });
    }

    function connect() {
      openedAt = clock();
      var mine;
      try { mine = socket = new WS(url); } catch (e) { down(); return; }
      mine.onopen = function () {
        if (socket !== mine) return;
        failures = 0;
        lastHeardAt = clock();
        flushOff();
        opts.onState();
      };
      mine.onmessage = function (event) {
        if (socket !== mine || typeof event.data !== 'string') return;
        var text = event.data;
        lastHeardAt = clock();
        pingAt = null;
        if (text === 'pong' || text.length > LIMITS.maxPayload) return;
        inWork = inWork.then(function () {
          return F.unseal(keys, text, opts.crypto);
        }).then(function (message) {
          if (socket === mine) opts.onNews(message);
        }).catch(function () { /* ignore invalid or unauthenticated packets */ });
      };
      mine.onerror = mine.onclose = function () { if (socket === mine) down(); };
    }

    function tick() {
      if (!running || !keys) return;
      var now = clock();
      if (!socket) {
        if (now >= retryAt) connect();
      } else if (!up()) {
        if (now - openedAt >= LIMITS.timeoutMs) down();
      } else if (pingAt !== null) {
        if (now - pingAt >= LIMITS.timeoutMs) down();
      } else if (now - lastHeardAt >= LIMITS.pingMs && send('ping')) {
        pingAt = now;
      }
    }

    function start() {
      if (running) return Promise.resolve();
      running = true;
      return F.topicFrom(opts.code, 'ski-map friends live topic v1', 160, opts.crypto).then(function (room) {
        if (!running) return;
        keys = { key: opts.key, topic: room };
        url = endpoint.href.replace(/\/+$/, '') + '/' + room;
        tick();
      });
    }

    function offer(snapshot, make) {
      var now = clock();
      var since = sentAt === null ? Infinity : now - sentAt;
      if (!up() || !due(snapshot, position, since)) return Promise.resolve(false);
      position = snapshot;
      sentAt = now;
      var epoch = generation;
      return publish(make(), function () { return generation !== epoch; }).then(function (ok) {
        if (ok) published = true;
        return ok;
      });
    }

    function off(message) {
      generation++;
      position = null;
      sentAt = null;
      if (published) pendingOff = message;
      return flushOff();
    }

    function stop() {
      running = false;
      generation++;
      close();
    }

    return { start: start, tick: tick, stop: stop, up: up, offer: offer, off: off };
  }

  return { channel: channel };
});

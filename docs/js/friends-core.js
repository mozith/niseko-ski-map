/* Friends: share live positions inside one family group.
   Every message is locked with a key made from the family code before it leaves the phone.
   The relay (ntfy.sh) only ever sees scrambled text and a topic name it cannot turn back into the code.
   No screen code in here, so the same file runs in the phone and in the tests. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SkiFriends = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* Words a person reads go through T: Chinese in the app when it is switched on, the same English in Node. */
  var T = (typeof SkiI18n !== 'undefined' && SkiI18n.t) ? function (e, v) { return SkiI18n.t(e, v); } : function (e, v) { return v ? e.replace(/\{(\w+)\}/g, function (m, k) { return v[k] === undefined ? m : String(v[k]); }) : e; };

  var G = typeof globalThis !== 'undefined' ? globalThis : {};

  /* ---- numbers that shape the sending plan (see the hand-over note for why) ---- */
  var LIMITS = {
    relayPerDay: 250,        // ntfy.sh: messages a day for one internet address
    ipBudget: 225,           // what we let one address use, leaving some spare
    sameIp: 3,               // how many of the group we plan to be behind one address
    personMax: 120,          // most one person sends in a day, however small the group
    dayHours: 7,             // a ski day; the day's sends are spread over this
    moveMetres: 60,          // a real move
    statusGapMs: 20000,      // a status change goes out at most this often
    moveGapMs: 60000,        // a move goes out at most this often
    heartbeatMs: 300000,     // "still here" when nothing changed
    heartbeatLateMs: 540000, // last chance before others see us as stale
    staleMs: 600000,         // no news for 10 min
    dropMs: 43200000,        // no news for 12 h
    quietMs: 120000,         // relay silent this long means the line is dead
    tokenCap: 4, tokenStart: 3
  };
  var ROUNDS = 200000;
  var SALT_KEY = 'ski-map friends key v1';
  var SALT_TOPIC = 'ski-map friends topic v1';
  var MIN_CODE = 10;
  var PAD = 320, PAD_STEP = 64;
  var SENT_KEY = 'ski.friends.sent';
  var DAY_MS = 86400000;
  var STATUSES = { run: 1, lift: 1, idle: 1, paused: 1 };

  var TEXT = {
    noSignal: T('No signal. Trying again soon.'),
    busy: T('The relay is busy. Slowing down.'),
    relayDay: T('The relay has had its fill from this connection today. Others see your last spot.'),
    ownDay: T('Today\'s sharing allowance is used up. Others see your last spot.'),
    refused: T('The relay did not take the message. Trying again later.')
  };

  /* ---- family codes ---- */
  var WORDS = (
    'PINE FOX LAKE MOON SNOW BEAR WOLF DEER HAWK OWL CROW SWAN DUCK GOAT LAMB PONY SEAL CRAB FROG TOAD ' +
    'MOTH WASP ANT BEE HARE MOLE LYNX PUMA LION OTTER ELK YAK EMU KIWI DOVE LARK WREN ROBIN FINCH HERON ' +
    'EAGLE RAVEN GOOSE TROUT PIKE BASS CARP SHARK WHALE SQUID CLAM SNAIL SLUG NEWT GECKO COBRA VIPER MOUSE RAT BAT ' +
    'CAT DOG PUP COLT MARE BULL COW CALF PIG HEN CHICK STAG DOE FAWN CUB TIGER PANDA KOALA SLOTH LEMUR ' +
    'OAK ELM ASH FIR BIRCH MAPLE CEDAR PALM FERN MOSS REED VINE LEAF ROOT BARK TWIG STEM SEED BUD BLOOM ' +
    'ROSE LILY IRIS TULIP DAISY POPPY LOTUS HERB MINT SAGE BASIL THYME DILL KALE CORN RICE OAT RYE BEAN PEA ' +
    'PLUM PEAR FIG LIME LEMON PEACH MANGO GRAPE BERRY MELON APPLE OLIVE DATE NUT ALMOND CHERRY ONION LEEK BEET YAM ' +
    'RAIN HAIL MIST FOG WIND GALE STORM CLOUD FROST ICE DEW SUN STAR COMET ORBIT DAWN DUSK NOON NIGHT DAY ' +
    'HILL PEAK RIDGE CLIFF CRAG ROCK STONE SAND CLAY MUD DUNE CAVE GLEN VALE DALE MOOR FELL FORD BAY COVE ' +
    'REEF ISLE CAPE GULF POND POOL BROOK CREEK RIVER FALLS TIDE WAVE SURF FOAM SHORE COAST BEACH MARSH BOG FEN ' +
    'RED BLUE GREEN GOLD PINK GREY TEAL JADE RUBY AMBER CORAL IVORY PEARL OPAL ONYX ZINC IRON STEEL BRASS TIN ' +
    'BELL DRUM HARP FLUTE HORN LUTE PIANO SONG TUNE CHORD NOTE BEAT HUM ECHO CHIME WALTZ TANGO JAZZ FOLK POLKA ' +
    'BOAT SHIP RAFT CANOE KAYAK SAIL MAST DECK HULL KEEL OAR HELM PORT DOCK PIER BUOY RAIL TRAM BUS CAB ' +
    'BIKE SLED SKI KITE JEEP VAN TRUCK CART WAGON WHEEL ROAD PATH LANE TRAIL TRACK GATE DOOR WALL ROOF TILE ' +
    'LAMP DESK CHAIR BENCH STOOL SHELF TABLE BED COT RUG MAT QUILT SHEET TOWEL SOAP COMB BRUSH BROOM MOP ' +
    'CUP MUG BOWL DISH PLATE FORK SPOON KNIFE PAN POT JAR JUG LID TRAY OVEN STOVE GRILL TOAST BREAD ROLL ' +
    'CAKE PIE TART BUN SCONE JAM HONEY SYRUP MILK CREAM CURD CHEESE EGG SOUP STEW RAMEN NOODLE SUSHI MISO TOFU ' +
    'TEA COCOA JUICE WATER SODA SALT SPICE CURRY SALSA PASTA PIZZA TACO WRAP CHIP FUDGE CANDY MOCHI DANGO UDON SOBA ' +
    'HAT CAP SCARF GLOVE MITT SOCK BOOT SHOE COAT VEST SHIRT BELT ZIP HOOD CUFF HEM KNOT LACE WOOL SILK ' +
    'ROPE CORD NET HOOK PEG NAIL BOLT SCREW HINGE LATCH KEY LOCK SAW AXE FILE DRILL LEVER PUMP GEAR CRANK ' +
    'BOOK PAGE PEN INK MAP CHART FLAG SIGN CARD STAMP COIN BEAD RING CROWN MASK DICE GAME PUZZLE CHESS ' +
    'BALL GOAL RACE LAP JUMP DIVE SWIM RUN WALK HIKE CLIMB CAMP TENT FIRE SMOKE SPARK FLAME EMBER COAL ' +
    'NORTH SOUTH EAST WEST LEFT RIGHT UP DOWN NEAR FAR HIGH LOW WIDE LONG TALL SLIM BOLD CALM COOL WARM ' +
    'SOFT FIRM KEEN KIND GLAD BRAVE QUICK QUIET PROUD SWIFT SHARP SMART NEAT TIDY FRESH CRISP CLEAR PLAIN GRAND ROYAL ' +
    'ONE TWO SIX TEN FIRST LAST HALF PAIR TRIO SOLO DUO TEAM CREW CLAN TRIBE GUILD BAND CLUB FLEET ' +
    'ARCH DOME FORT HALL HUT INN LODGE BARN MILL SHED SHOP STALL TOWER BRIDGE WELL YARD PARK PLAZA FARM RANCH ' +
    'ATLAS BADGE CABIN DELTA EPIC FABLE GIANT HAVEN INDEX JOLLY KARMA LUNAR MAGIC NOBLE OCEAN PILOT QUEST RADAR SOLAR TOPAZ ' +
    'ULTRA VIVID WAGER XENON YODEL ZEBRA ACORN BISON CIDER DINGO EASEL FJORD GUAVA HAZEL IGLOO JUMBO KAZOO LLAMA MOOSE NINJA'
  ).split(' ').filter(function (w, i, all) { return /^[A-Z]{2,6}$/.test(w) && all.indexOf(w) === i; });
  var WORD_SET = {};
  WORDS.forEach(function (w) { WORD_SET[w] = 1; });
  var DIGITS = 5;

  function cryptoOf(c) {
    c = c || G.crypto;
    if (!c || !c.subtle || !c.getRandomValues) throw new Error(T('This browser cannot lock messages.'));
    return c;
  }

  /* A fair pick from 0 to n-1. */
  function pick(n, cr) {
    var top = Math.floor(4294967296 / n) * n, a = new Uint32Array(1);
    do { cr.getRandomValues(a); } while (a[0] >= top);
    return a[0] % n;
  }

  /* Three words and five digits: about 43 bits with the list above. */
  function newCode(cr) {
    cr = cryptoOf(cr);
    var parts = [];
    for (var i = 0; i < 3; i++) parts.push(WORDS[pick(WORDS.length, cr)]);
    var num = String(pick(Math.pow(10, DIGITS), cr));
    while (num.length < DIGITS) num = '0' + num;
    parts.push(num);
    return parts.join('-');
  }

  function codeBits() { return 3 * Math.log(WORDS.length) / Math.LN2 + DIGITS * Math.log(10) / Math.LN2; }

  /* Letters and digits only, upper case. This is what the key is made from. */
  function compact(code) { return String(code == null ? '' : code).toUpperCase().replace(/[^A-Z0-9]/g, ''); }

  /* Split a run of letters back into our words, if it is made of them. */
  function splitWords(s) {
    if (!s) return [];
    for (var n = 2; n <= 6 && n <= s.length; n++) {
      if (WORD_SET[s.slice(0, n)]) {
        var rest = splitWords(s.slice(n));
        if (rest) return [s.slice(0, n)].concat(rest);
      }
    }
    return null;
  }

  /* The tidy way to show a code: PINE-FOX-LAKE-48213. Any case, spaces or dashes in.
     Dashes are only for the eye: the key is made from the letters and digits alone. */
  function normalise(code) {
    var out = [];
    String(code == null ? '' : code).toUpperCase().split(/[^A-Z0-9]+/).forEach(function (part) {
      (part.match(/[A-Z]+|[0-9]+/g) || []).forEach(function (chunk) {
        var w = /[A-Z]/.test(chunk) && !WORD_SET[chunk] ? splitWords(chunk) : null;
        if (w) out = out.concat(w); else out.push(chunk);
      });
    });
    return out.join('-');
  }

  function valid(code) { return compact(code).length >= MIN_CODE; }

  function inviteLink(baseUrl, code) {
    return String(baseUrl || '').replace(/#.*$/, '') + '#join=' + normalise(code);
  }

  function readInvite(hash) {
    var s = String(hash == null ? '' : hash), at = s.indexOf('#');
    if (at >= 0) s = s.slice(at + 1);
    var m = /(?:^|[&?])join=([^&]*)/.exec(s);
    if (!m) return null;
    var raw;
    try { raw = decodeURIComponent(m[1]); } catch (e) { raw = m[1]; }
    return valid(raw) ? normalise(raw) : null;
  }

  /* ---- bytes and text ---- */
  var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  var B64_BACK = {};
  for (var bi = 0; bi < 64; bi++) B64_BACK[B64.charAt(bi)] = bi;

  function toB64(bytes) {
    var out = '', i, n;
    for (i = 0; i + 2 < bytes.length; i += 3) {
      n = bytes[i] << 16 | bytes[i + 1] << 8 | bytes[i + 2];
      out += B64.charAt(n >> 18) + B64.charAt(n >> 12 & 63) + B64.charAt(n >> 6 & 63) + B64.charAt(n & 63);
    }
    if (bytes.length - i === 1) { n = bytes[i] << 16; out += B64.charAt(n >> 18) + B64.charAt(n >> 12 & 63); }
    else if (bytes.length - i === 2) {
      n = bytes[i] << 16 | bytes[i + 1] << 8;
      out += B64.charAt(n >> 18) + B64.charAt(n >> 12 & 63) + B64.charAt(n >> 6 & 63);
    }
    return out;
  }

  function fromB64(text) {
    if (typeof text !== 'string' || !/^[A-Za-z0-9_-]+$/.test(text) || text.length % 4 === 1) return null;
    var out = new Uint8Array(Math.floor(text.length * 3 / 4)), o = 0, acc = 0, bits = 0;
    for (var i = 0; i < text.length; i++) {
      acc = (acc << 6 | B64_BACK[text.charAt(i)]) & 0xffffff; bits += 6;
      if (bits >= 8) { bits -= 8; out[o++] = acc >> bits & 255; }
    }
    return out;
  }

  function utf8(s) { return new TextEncoder().encode(s); }
  function hex(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
    return s;
  }

  /* ---- key and topic ----
     Two separate slow hashes of the code, with different salts.
     One gives the key (it never leaves the phone), the other the topic name.
     Knowing the topic tells you nothing about the key, and guessing the code from it is slow work. */
  function derive(code, cr) {
    cr = cryptoOf(cr);
    var c = compact(code);
    if (c.length < MIN_CODE) return Promise.reject(new Error(T('That family code is too short.')));
    return cr.subtle.importKey('raw', utf8(c), 'PBKDF2', false, ['deriveKey', 'deriveBits']).then(function (base) {
      return Promise.all([
        cr.subtle.deriveKey({ name: 'PBKDF2', salt: utf8(SALT_KEY), iterations: ROUNDS, hash: 'SHA-256' },
          base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']),
        cr.subtle.deriveBits({ name: 'PBKDF2', salt: utf8(SALT_TOPIC), iterations: ROUNDS, hash: 'SHA-256' }, base, 160)
      ]);
    }).then(function (r) {
      return { key: r[0], topic: 'sk' + hex(new Uint8Array(r[1])) };
    });
  }

  /* One more slow hash of the code with a salt of the caller's own, as hex. Used by the fast channel
     (live-link.js) for its own topic, so that topic differs from the relay's and is just as slow to guess from. */
  function topicFrom(code, salt, bits, cr) {
    cr = cryptoOf(cr);
    var c = compact(code);
    if (c.length < MIN_CODE) return Promise.reject(new Error(T('That family code is too short.')));
    if (!salt || salt === SALT_KEY || salt === SALT_TOPIC) return Promise.reject(new Error('use a salt of your own'));
    return cr.subtle.importKey('raw', utf8(c), 'PBKDF2', false, ['deriveBits']).then(function (base) {
      return cr.subtle.deriveBits({ name: 'PBKDF2', salt: utf8(salt), iterations: ROUNDS, hash: 'SHA-256' }, base, bits || 160);
    }).then(function (b) { return hex(new Uint8Array(b)); });
  }

  /* Lock one message. A new random 12-byte IV each time; padded so its length gives nothing away. */
  function seal(keys, obj, cr) {
    cr = cryptoOf(cr);
    var body = utf8(JSON.stringify(obj));
    var size = Math.max(PAD, Math.ceil(body.length / PAD_STEP) * PAD_STEP);
    var plain = new Uint8Array(size).fill(32);
    plain.set(body);
    var iv = cr.getRandomValues(new Uint8Array(12));
    return cr.subtle.encrypt({ name: 'AES-GCM', iv: iv, additionalData: utf8(keys.topic) }, keys.key, plain).then(function (ct) {
      var all = new Uint8Array(12 + ct.byteLength);
      all.set(iv); all.set(new Uint8Array(ct), 12);
      return toB64(all);
    });
  }

  /* Unlock one message. Rejects if it was not made with this code or was changed on the way. */
  function unseal(keys, text, cr) {
    cr = cryptoOf(cr);
    var all = fromB64(text);
    if (!all || all.length < 12 + 16 + 2 || all.length > 3000) return Promise.reject(new Error('not ours'));
    return cr.subtle.decrypt({ name: 'AES-GCM', iv: all.slice(0, 12), additionalData: utf8(keys.topic) }, keys.key, all.slice(12))
      .then(function (plain) { return JSON.parse(new TextDecoder().decode(plain)); });
  }

  /* ---- small helpers ---- */
  function cut(s, n) { return Array.from(String(s == null ? '' : s)).slice(0, n).join(''); }
  function num(v, places) {
    if (typeof v !== 'number' || !isFinite(v)) return null;
    var k = Math.pow(10, places || 0);
    return Math.round(v * k) / k;
  }
  function metres(aLat, aLon, bLat, bLon) {
    var la = (aLat + bLat) / 2 * Math.PI / 180;
    var dx = (bLon - aLon) * Math.cos(la) * 111320, dy = (bLat - aLat) * 110540;
    return Math.sqrt(dx * dx + dy * dy);
  }
  function goodPlace(lat, lon) {
    return typeof lat === 'number' && typeof lon === 'number' && isFinite(lat) && isFinite(lon) &&
      Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
  }

  /* ---- one group ---- */
  function create(opts) {
    opts = opts || {};
    if (!valid(opts.code)) throw new Error(T('That family code is too short.'));
    var meIn = opts.me || {};
    if (meIn.id == null || meIn.id === '') throw new Error(T('Friends needs an id for this phone.'));
    var me = { id: cut(meIn.id, 40), name: cut(meIn.name || 'Me', 20), color: cut(meIn.color || '', 20) };
    var relay = String(opts.relay || 'https://ntfy.sh').replace(/\/+$/, '');
    var fetchFn = opts.fetch || (typeof G.fetch === 'function' ? G.fetch.bind(G) : null);
    var ES = opts.EventSource || G.EventSource || null;
    var cr = cryptoOf(opts.crypto);
    var clock = opts.now || Date.now;
    var rand = opts.random || Math.random;
    var sameIp = Math.max(1, opts.sameIp || LIMITS.sameIp);
    var dayMs = (opts.dayHours || LIMITS.dayHours) * 3600000;
    var store = opts.storage;
    if (store === undefined) { try { store = G.localStorage || null; } catch (e) { store = null; } }
    if (!fetchFn) throw new Error(T('Friends needs fetch.'));
    if (!ES) throw new Error(T('Friends needs EventSource.'));

    var keys = null, running = false, timer = null;
    var listeners = { members: [], state: [] };
    var people = Object.create(null); // id -> last news (or a note that they left)
    var lastMembersSig = '', lastStateSig = '';

    // listening
    var es = null, connected = false, lastHeard = 0, lastId = null;
    var reconnectAt = null, connFails = 0, connErr = null;
    var startDone = null;
    var recvWork = Promise.resolve();

    // sending
    var sharing = false, cur = null, sent = null;
    var lastSentAt = null, inFlight = 0, blockedUntil = 0, sendFails = 0, sendErr = null;
    var shareEpoch = 0;
    var tokens = LIMITS.tokenStart, lastRefill = null;
    var sentLog = loadLog();
    var sendWork = Promise.resolve();
    var lastWireAt = -Infinity;

    // the fast channel (live-link.js), when there is one
    var live = null, liveAt = null;

    function loadLog() {
      try {
        var a = JSON.parse((store && store.getItem(SENT_KEY)) || '[]');
        return Array.isArray(a) ? a.filter(function (x) { return typeof x === 'number'; }) : [];
      } catch (e) { return []; }
    }
    function trimLog(now) {
      while (sentLog.length && (now - sentLog[0] > DAY_MS || sentLog[0] > now + 60000)) sentLog.shift();
    }
    function noteSent(now) {
      sentLog.push(now);
      try { if (store) store.setItem(SENT_KEY, JSON.stringify(sentLog)); } catch (e) { /* storage full or off */ }
    }

    function emit(name, value) {
      listeners[name].slice().forEach(function (fn) { try { fn(value); } catch (e) { /* the screen's problem */ } });
    }

    /* ---- members ---- */
    function members() {
      var now = clock(), out = [];
      Object.keys(people).forEach(function (id) {
        var p = people[id];
        if (p.off) return;
        var age = Math.max(0, now - p.ts);
        out.push({ id: p.id, name: p.name, color: p.color, lat: p.lat, lon: p.lon, acc: p.acc, heading: p.heading,
          speed: p.speed, status: p.status, where: p.where, t: p.t, seen: p.ts, ageMs: age, stale: age > LIMITS.staleMs });
      });
      out.sort(function (a, b) { return a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : 1; });
      return out;
    }
    function activeCount() {
      return members().filter(function (m) { return !m.stale; }).length;
    }
    function pushMembers(force) {
      var list = members();
      var sig = list.map(function (m) { return m.id + ':' + people[m.id].raw + ':' + m.stale; }).join('|');
      if (!force && sig === lastMembersSig) return;
      lastMembersSig = sig;
      emit('members', list);
    }
    function agePeople(now) {
      Object.keys(people).forEach(function (id) { if (now - people[id].ts > LIMITS.dropMs) delete people[id]; });
      pushMembers(false);
    }

    function takeNews(p) {
      if (!p || p.v !== 1 || typeof p.id !== 'string' || !p.id || p.id.length > 40 || p.id === me.id) return;
      if (typeof p.ts !== 'number' || !isFinite(p.ts)) return;
      var now = clock(), ts = Math.min(p.ts, now);
      if (now - ts > LIMITS.dropMs) return;
      /* Order by the sender's own clock (not cut to ours), so that with two channels an older message that
         comes in late never wins over a newer one. Capped a little ahead of our clock, so a phone whose clock
         runs far ahead cannot lock its own later news out. */
      var raw = Math.min(p.ts, now + 600000);
      var old = people[p.id];
      if (old && old.raw >= raw) return;                     // old news, or a replay
      if (!old && Object.keys(people).length >= 30) return;
      if (p.st === 'off') { people[p.id] = { id: p.id, off: true, ts: ts, raw: raw }; return; }
      if (!goodPlace(p.la, p.lo)) return;
      people[p.id] = {
        id: p.id, ts: ts, raw: raw, name: cut(p.n || '?', 20), color: cut(p.c || '', 20),
        lat: p.la, lon: p.lo, acc: num(p.ac, 0), heading: num(p.hd, 0), speed: num(p.sp, 1),
        status: STATUSES[p.st] ? p.st : 'idle', where: cut(p.w || '', 40), t: num(p.t, 0)
      };
    }

    /* One line from the relay: a JSON wrapper with our scrambled text inside. */
    function takeLine(line) {
      var m;
      try { m = JSON.parse(line); } catch (e) { return Promise.resolve(); }
      if (!m || m.event !== 'message' || typeof m.message !== 'string') return Promise.resolve();
      if (typeof m.id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(m.id)) lastId = m.id;
      return unseal(keys, m.message, cr).then(takeNews, function () { /* not ours: say nothing */ });
    }
    function queueLine(line) {
      recvWork = recvWork.then(function () { return takeLine(line); })
        .then(function () { pushMembers(false); }, function () {});
    }

    /* ---- listening ---- */
    function loadRecent() {
      return timedFetch(relay + '/' + keys.topic + '/json?poll=1&since=12h', { method: 'GET' }, 12000)
        .then(function (res) { return res.ok ? res.text() : ''; })
        .then(function (text) {
          var lines = String(text || '').split('\n').filter(Boolean);
          return lines.reduce(function (p, line) { return p.then(function () { return takeLine(line); }); }, Promise.resolve());
        })
        .then(function () { pushMembers(false); }, function () { /* no signal yet: the live line will catch up */ });
    }

    function connect() {
      if (!running || es) return;
      reconnectAt = null;
      var mine;
      try {
        mine = es = new ES(relay + '/' + keys.topic + '/sse?since=' + (lastId || '12h'));
      } catch (e) { es = null; lineDown(); return; }
      lastHeard = clock();
      var heard = function () { if (es === mine) lastHeard = clock(); };
      mine.onopen = function () {
        if (es !== mine) return;
        connected = true; connFails = 0; connErr = null; lastHeard = clock();
        if (startDone) { startDone(true); startDone = null; }
        pushState();
      };
      mine.onmessage = function (ev) {
        if (es !== mine) return;
        lastHeard = clock();
        queueLine(ev && ev.data);
      };
      mine.onerror = function () { if (es === mine) lineDown(); };
      if (mine.addEventListener) { mine.addEventListener('keepalive', heard); mine.addEventListener('open', heard); }
    }

    /* The line dropped. We close it ourselves and wait longer each time,
       so a weak signal does not eat the relay's request allowance. */
    function lineDown() {
      if (es) { try { es.close(); } catch (e) { /* already gone */ } }
      es = null; connected = false;
      var wait = Math.min(120000, 5000 * Math.pow(2, connFails));
      connFails++;
      reconnectAt = clock() + wait * (1 + 0.2 * rand());
      connErr = TEXT.noSignal;
      pushState();
    }

    /* ---- sending ---- */
    function allowance() {
      var n = 1 + activeCount();
      return Math.min(LIMITS.personMax, Math.floor(LIMITS.ipBudget / Math.min(n, sameIp)));
    }

    /* How long one send has to last, so today's allowance stretches to the end of the ski day. */
    function pace(now, left) {
      var dayStart = sentLog.length ? sentLog[0] : now;
      var timeLeft = Math.max(dayStart + dayMs - now, 3600000);
      return Math.max(LIMITS.moveGapMs, timeLeft / Math.max(left - 2, 1));
    }

    function maybeSend(now) {
      if (!running || !keys || !sharing || !cur) return;
      sendLive(now);
      if (inFlight) return;
      trimLog(now);
      var left = allowance() - sentLog.length;
      if (lastRefill === null) lastRefill = now;
      tokens = Math.min(LIMITS.tokenCap, tokens + Math.max(0, now - lastRefill) / pace(now, left));
      lastRefill = now;
      if (now < blockedUntil) return;
      if (left <= 1) { sendErr = TEXT.ownDay; return; }      // one is kept back for "I left"
      if (sendErr === TEXT.ownDay) sendErr = null;

      var since = lastSentAt === null ? Infinity : now - lastSentAt;
      var go = false;
      if (!sent) go = tokens >= 1;
      else if (cur.status !== sent.status) go = since >= LIMITS.statusGapMs && tokens >= 1;
      else if (cur.where !== sent.where || metres(cur.lat, cur.lon, sent.lat, sent.lon) >= LIMITS.moveMetres) {
        go = since >= LIMITS.moveGapMs && tokens >= 2;       // one token stays ready for a status change
      }
      if (!go && sent && since >= LIMITS.heartbeatMs) {
        go = tokens >= 2 || (since >= LIMITS.heartbeatLateMs && tokens >= 1);
      }
      if (!go) return;
      tokens -= 1;
      post(cur, false);
    }

    function wire(snap, off) {
      var ts = lastWireAt = Math.max(clock(), lastWireAt + 1);
      if (off) return { v: 1, id: me.id, st: 'off', ts: ts };
      return { v: 1, id: me.id, n: me.name, c: me.color, la: snap.lat, lo: snap.lon, ac: snap.acc, hd: snap.heading,
        sp: snap.speed, st: snap.status, w: snap.where, t: snap.t, ts: ts };
    }

    function timedFetch(url, init, ms) {
      var ctl = typeof AbortController === 'function' ? new AbortController() : null, t = null;
      if (ctl) { init.signal = ctl.signal; t = setTimeout(function () { ctl.abort(); }, ms); }
      var done = function () { if (t) clearTimeout(t); };
      return fetchFn(url, init).then(function (r) { done(); return r; }, function (e) { done(); throw e; });
    }

    /* Put one message on the relay. The body is the scrambled text and nothing else:
       no headers of ours, nothing in the address but the topic. */
    function post(snap, off) {
      inFlight++;
      var message = wire(snap, off), epoch = shareEpoch;
      var job = function () {
        return seal(keys, message, cr).then(function (body) {
          return timedFetch(relay + '/' + keys.topic, { method: 'POST', body: body, keepalive: true }, off ? 4000 : 15000);
        }).then(function (res) {
          var now = clock();
          if (res.ok) {
            noteSent(now);
            lastSentAt = now; sendFails = 0; sendErr = null; blockedUntil = 0;
            if (!off && sharing && epoch === shareEpoch) sent = snap;
            return;
          }
          if (res.status === 429) return res.text().then(null, function () { return ''; }).then(function (text) {
            tooMany(now, text, res);
          });
          sendErr = TEXT.refused;
          holdOff(now, 60000, 600000);
        }, function () {
          sendErr = TEXT.noSignal;
          holdOff(clock(), 15000, 300000);
        }).then(function () { inFlight--; pushState(); });
      };
      sendWork = sendWork.then(job, job);
      return sendWork;
    }

    function holdOff(now, first, most) {
      var wait = Math.min(most, first * Math.pow(2, sendFails));
      sendFails++;
      blockedUntil = now + wait * (1 + 0.2 * rand());
    }

    /* The relay said "too many". It may tell us how long to wait; a browser often cannot read that, so we also guess. */
    function tooMany(now, text, res) {
      var info = null, told = 0;
      try { info = JSON.parse(text); } catch (e) { /* no detail */ }
      try { told = parseInt(res.headers && res.headers.get && res.headers.get('Retry-After'), 10) * 1000 || 0; } catch (e) { told = 0; }
      var daily = !!info && (info.code === 42908 || /daily/i.test(String(info.error || '')));
      if (daily) {
        sendErr = TEXT.relayDay;
        blockedUntil = now + Math.min(3600000, Math.max(told, 1800000));
        sendFails++;
      } else {
        sendErr = TEXT.busy;
        holdOff(now, 60000, 600000);
        if (told) blockedUntil = Math.max(blockedUntil, now + Math.min(told, 3600000));
      }
    }

    /* ---- the fast channel ----
       A second line over a configured WebSocket relay, made by live-link.js. Same key, its own topic, its own pace
       (moves of 10 m, at most every 3 s, a heartbeat every 30 s). News from it goes into the same list as the
       relay's, and the newest wins. Without live-link.js, or with it down, everything works as before. */
    function startLive() {
      var L = opts.live || G.SkiLiveLink;
      if (!opts.liveEndpoint || !L || live) return;
      var mine;
      try {
        mine = live = L.channel({
          code: opts.code, key: keys.key, crypto: cr, WebSocket: opts.WebSocket, endpoint: opts.liveEndpoint,
          now: clock, random: rand,
          onNews: function (p) { if (live !== mine || !running) return; takeNews(p); pushMembers(false); },
          onState: function () { if (live !== mine || !running) return; sendLive(clock()); pushState(); }
        });
        mine.start().catch(function () {
          if (live !== mine) return;
          mine.stop();
          live = null;
          pushState();
        });
      } catch (e) { live = null; }
    }
    function liveUp() { return !!(live && live.up()); }
    function sendLive(now) {
      if (!live || !running || !keys || !sharing || !cur) return;
      var snap = cur, epoch = shareEpoch;
      live.offer(snap, function () { return wire(snap, false); }).then(function (sent) {
        if (sent && sharing && epoch === shareEpoch) { liveAt = now; pushState(); }
      });
    }

    /* ---- state ---- */
    function state() {
      var now = clock();
      trimLog(now);
      return {
        connected: connected, sending: sharing,
        lastSentAt: lastSentAt === null && liveAt === null ? null : Math.max(lastSentAt || 0, liveAt || 0),
        live: liveUp(),
        error: (sharing && sendErr) || connErr || null,
        sentToday: sentLog.length, allowance: allowance(),
        retryAt: sharing && blockedUntil > now ? blockedUntil : null
      };
    }
    function pushState() {
      var s = state(), sig = JSON.stringify(s);
      if (sig === lastStateSig) return;
      lastStateSig = sig;
      emit('state', s);
    }

    /* Do whatever is due now. The module calls this itself every two seconds and on each update;
       the screen may also call it when the app comes back to the front. */
    function tick() {
      if (running && keys) {
        var now = clock();
        if (es && now - lastHeard > LIMITS.quietMs) { connFails = 0; lineDown(); reconnectAt = now; }
        if (!es && reconnectAt !== null && now >= reconnectAt) connect();
        if (live) live.tick();
        agePeople(now);
        maybeSend(now);
        pushState();
      }
      return Promise.all([sendWork, recvWork]).then(function () {});
    }

    function start() {
      if (running) return Promise.resolve(connected);
      running = true;
      var ready = new Promise(function (resolve) { startDone = resolve; });
      derive(opts.code, cr).then(function (k) {
        if (!running) return;
        keys = k;
        startLive();
        return loadRecent().then(function () {
          if (!running) return;
          connect();
          if (opts.timer !== false) timer = setInterval(tick, 2000);
          tick();
        });
      }).catch(function () {
        connErr = TEXT.noSignal;
        pushState();
      });
      return ready;
    }

    function sayOff() {
      var was = sharing && (sent || inFlight);
      var fast = live && sharing && keys ? live.off(wire(null, true)) : null;
      shareEpoch++;
      sharing = false; cur = null; sent = null; liveAt = null;
      var slow = !was || !keys || clock() < blockedUntil ? null : post(null, true);
      if (!fast) return slow || Promise.resolve();
      return Promise.all([slow, fast.then(null, function () {})]).then(function () {});
    }

    function stop() {
      if (!running) return Promise.resolve();
      return sayOff().then(function () {
        running = false;
        if (timer) { clearInterval(timer); timer = null; }
        if (es) { try { es.close(); } catch (e) { /* already gone */ } }
        if (live) { live.stop(); live = null; }
        es = null; connected = false; reconnectAt = null; connErr = null; sendErr = null;
        if (startDone) { startDone(false); startDone = null; }
        people = Object.create(null);
        pushMembers(false);
        pushState();
      });
    }

    /* The latest fix from the phone. Pass null to stop sharing but keep watching the others. */
    function update(p) {
      if (p === null) { sayOff().then(pushState); return; }
      if (!p || !goodPlace(p.lat, p.lon)) return;
      cur = {
        lat: num(p.lat, 5), lon: num(p.lon, 5), acc: num(p.acc, 0), heading: num(p.heading, 0), speed: num(p.speed, 1),
        status: STATUSES[p.status] ? p.status : 'idle', where: cut(p.where || '', 40), t: num(p.t, 0) || clock()
      };
      sharing = true;
      if (running && keys) { maybeSend(clock()); pushState(); }
    }

    function on(name, fn) {
      if (!listeners[name] || typeof fn !== 'function') return function () {};
      listeners[name].push(fn);
      return function () { listeners[name] = listeners[name].filter(function (f) { return f !== fn; }); };
    }

    return { start: start, stop: stop, update: update, on: on, members: members, state: state, tick: tick };
  }

  return {
    newCode: newCode, normalise: normalise, valid: valid, create: create,
    inviteLink: inviteLink, readInvite: readInvite,
    derive: derive, seal: seal, unseal: unseal, codeBits: codeBits,
    topicFrom: topicFrom, metres: metres,
    LIMITS: LIMITS, TEXT: TEXT, ROUNDS: ROUNDS, WORDS: WORDS
  };
});

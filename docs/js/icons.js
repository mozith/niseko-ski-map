/* Our own pictograms for the ski map. One 24 by 24 grid, 2 px rounded strokes, solid where that reads better.
   Global: SkiIcons (also loads in Node for tests).

   SkiIcons.svg(name, size, color)  -> SVG string for inline use (colour follows the text colour unless given)
   SkiIcons.names                   -> every icon name
   SkiIcons.has(name)               -> true if the name (or an alias) exists
   SkiIcons.pin(name, opts)         -> SVG string of a map badge: coloured rounded square or circle, white glyph
   SkiIcons.image(name, opts)       -> Promise of an ImageBitmap or HTMLImageElement of that badge (browser only)
   SkiIcons.dataUrl(svgString)      -> data: URL for an SVG string
   SkiIcons.pinColor(name)          -> the default badge colour for a facility

   pin and image opts: { size: 36, color: '#hex', glyph: '#fff', shape: 'square' | 'circle', ring: 2, ringColor: '#fff', ratio: 2 }
   All drawings are original to this project. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SkiIcons = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var F = ' fill="currentColor" stroke="none"';

  function p(d, extra) { return '<path d="' + d + '"' + (extra || '') + '/>'; }
  function c(cx, cy, r, solid) { return '<circle cx="' + cx + '" cy="' + cy + '" r="' + r + '"' + (solid ? F : '') + '/>'; }
  function rect(x, y, w, h, rx, solid) {
    return '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="' + rx + '"' + (solid ? F : '') + '/>';
  }
  function n(v) { return Math.round(v * 100) / 100; }

  /* A cog drawn by arithmetic so every tooth is the same. */
  function cog() {
    var d = '', i, a, pts, k, rad = Math.PI / 180, R = 9.6, r = 7.3;
    for (i = 0; i < 8; i++) {
      a = i * 45 - 90;
      pts = [[r, a - 14], [R, a - 9], [R, a + 9], [r, a + 14]];
      for (k = 0; k < 4; k++) {
        d += (d ? 'L' : 'M') + n(12 + pts[k][0] * Math.cos(pts[k][1] * rad)) + ' ' + n(12 + pts[k][0] * Math.sin(pts[k][1] * rad));
      }
    }
    return p(d + 'Z') + c(12, 12, 3);
  }

  /* Six arms of a snowflake, turned around the middle. */
  function flake() {
    var s = '', i;
    for (i = 0; i < 6; i++) s += '<g transform="rotate(' + (i * 60) + ' 12 12)">' + p('M12 12V2.8M9.7 4.9 12 7.2l2.3-2.3') + '</g>';
    return s;
  }

  /* Cloud shapes: a full one, and a smaller raised one that leaves room for rain or snow underneath. */
  var CLOUD = p('M7 18.5a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 18 10.6a4 4 0 0 1-.5 7.9H7Z');
  var CLOUD_UP = p('M7 14a4 4 0 0 1-.5-7.97A5.5 5.5 0 0 1 17.2 7.6 3.3 3.3 0 0 1 17 14H7Z');

  var EYE = p('M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z');
  var LOCK_BODY = rect(5, 10.5, 14, 10, 2.8) + c(12, 15.5, 1.4, true);

  var ICONS = {
    /* ---- tabs and navigation ---- */
    'map': p('M3 6.5 9 4l6 2.5L21 4v13.5L15 20l-6-2.5L3 20V6.5Z') + p('M9 4v13.5M15 6.5V20'),
    'go': p('M20.5 3.5 3.5 10.3l7.2 3 3 7.2 6.8-17Z'),
    'record': c(12, 12, 9) + c(12, 12, 4.6, true),
    'pause': rect(6, 5, 4.4, 14, 1.6, true) + rect(13.6, 5, 4.4, 14, 1.6, true),
    'stop': rect(5.5, 5.5, 13, 13, 3, true),
    'play': p('M7.5 5.3v13.4a1 1 0 0 0 1.5.9l11-6.7a1 1 0 0 0 0-1.8L9 4.4a1 1 0 0 0-1.5.9Z', F),
    'friends': c(9, 8, 3.6) + p('M2.5 20v-.5a6.5 6.5 0 0 1 13 0v.5') + p('M15.8 4.6a3.6 3.6 0 0 1 0 6.8M18.2 14.4a6.5 6.5 0 0 1 3.3 5.6'),
    'person': c(12, 8, 4) + p('M4.5 20.5a7.5 7.5 0 0 1 15 0'),
    'more': c(5, 12, 1.9, true) + c(12, 12, 1.9, true) + c(19, 12, 1.9, true),
    'search': c(10.5, 10.5, 6.5) + p('M15.5 15.5 21 21'),
    'layers': p('M12 3.5 3 8.5l9 5 9-5-9-5Z') + p('M3 13.2l9 5 9-5'),
    'compass': c(12, 12, 9) + p('M15.6 8.4l-2.1 5.1-5.1 2.1 2.1-5.1 5.1-2.1Z') + c(12, 12, 0.9, true),
    'locate': c(12, 12, 6.2) + c(12, 12, 2.2, true) + p('M12 2.5v3.3M12 18.2v3.3M2.5 12h3.3M18.2 12h3.3'),
    'settings': cog(),
    'close': p('M6 6l12 12M18 6 6 18'),
    'back': p('M15 5l-7 7 7 7'),
    'chevron-right': p('M9 5l7 7-7 7'),
    'chevron-down': p('M5 9l7 7 7-7'),
    'check': p('M4.5 12.5l5 5L19.5 7'),
    'plus': p('M12 5v14M5 12h14'),
    'arrow-up': p('M12 20V4.5M5.5 11 12 4.5l6.5 6.5'),
    'arrow-down': p('M12 4v15.5M5.5 13l6.5 6.5 6.5-6.5'),
    'arrow-left': p('M20 12H4.5M11 5.5 4.5 12l6.5 6.5'),
    'arrow-right': p('M4 12h15.5M13 5.5l6.5 6.5-6.5 6.5'),
    'turn-left': p('M17 20.5v-7.5a4 4 0 0 0-4-4H5') + p('M9 5 5 9l4 4'),
    'turn-right': p('M7 20.5v-7.5a4 4 0 0 1 4-4h8') + p('M15 5l4 4-4 4'),
    'refresh': p('M20 12a8 8 0 1 1-2.6-5.9') + p('M20 4v4.5h-4.5'),

    /* ---- signals ---- */
    'warning': p('M10.3 4.5 2.6 18a2 2 0 0 0 1.7 3h15.4a2 2 0 0 0 1.7-3L13.7 4.5a2 2 0 0 0-3.4 0Z') + p('M12 9.5v4.5') + c(12, 17.3, 1.15, true),
    'info': c(12, 12, 9) + p('M12 11v6') + c(12, 7.6, 1.2, true),
    'lock': LOCK_BODY + p('M8 10.5V8a4 4 0 0 1 8 0v2.5'),
    'unlock': LOCK_BODY + p('M8 10.5V8a4 4 0 0 1 7.7-1.5'),
    'share': p('M12 15V3.5M8 7.3l4-3.8 4 3.8') + p('M8 11H6.5a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-6a2 2 0 0 0-2-2H16'),
    'download': p('M12 3.5V15M7.5 10.8 12 15.3l4.5-4.5') + p('M4.5 16.5V19a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-2.5'),
    'trash': p('M4 6.5h16M9.5 6.5V4.6a1.1 1.1 0 0 1 1.1-1.1h2.8a1.1 1.1 0 0 1 1.1 1.1v1.9') + p('M6 6.5l.8 12.6a2 2 0 0 0 2 1.9h6.4a2 2 0 0 0 2-1.9L18 6.5') + p('M10 11v5.5M14 11v5.5'),
    'edit': p('M4 20l1.2-4.8L16.4 4a2.2 2.2 0 0 1 3.2 0l.4.4a2.2 2.2 0 0 1 0 3.2L8.8 18.8 4 20Z') + p('M14.3 6.2l3.5 3.5'),
    'eye': EYE + c(12, 12, 3),
    'eye-off': EYE + c(12, 12, 3) + p('M4.5 3.5l15 17'),
    'link': '<g transform="rotate(-45 12 12)">' + rect(1.8, 8.4, 11.2, 7.2, 3.6) + rect(11, 8.4, 11.2, 7.2, 3.6) + '</g>',
    'qr': rect(3.5, 3.5, 7, 7, 1.8) + rect(13.5, 3.5, 7, 7, 1.8) + rect(3.5, 13.5, 7, 7, 1.8) + c(7, 7, 1, true) + c(17, 7, 1, true) + c(7, 17, 1, true) +
      rect(13.2, 13.2, 3.3, 3.3, 0.9, true) + rect(17.4, 17.4, 3.3, 3.3, 0.9, true) + rect(17.9, 13.5, 2.3, 2.3, 0.7, true) + rect(13.5, 17.9, 2.3, 2.3, 0.7, true),
    'phone': rect(6.5, 2.5, 11, 19, 3) + p('M10.5 18h3'),
    'battery': rect(2.5, 7.5, 17, 9, 2.6) + p('M22 10.5v3') + rect(5, 10, 8.5, 4, 1, true),
    'signal': p('M4.5 20v-2.5M9.5 20v-6.5M14.5 20V9.5M19.5 20V4.5'),

    /* ---- the mountain ---- */
    'gondola': p('M3 5.6 21 2.6') + p('M12 4.1V8') + rect(5, 8, 14, 12, 3.4) + p('M5 13.5h14M12 8v5.5'),
    'chairlift': p('M3 5.6 21 2.6') + p('M12 4.1v4.4') + p('M6.5 13.5v-2a3 3 0 0 1 3-3h5a3 3 0 0 1 3 3v2') + rect(4.5, 13.5, 15, 3.6, 1.8) + p('M8.5 17.1v3.4M15.5 17.1v3.4M6.5 20.5h11'),
    'ski': p('M5.2 5.4c-.6-1 .1-2 1.1-1.9L17.5 20.5') + p('M18.8 5.4c.6-1-.1-2-1.1-1.9L6.5 20.5'),
    'snowboard': '<g transform="rotate(38 12 12)">' + rect(8.9, 1.4, 6.2, 21.2, 3.1) + p('M7 8.6h10M7 15.4h10') + '</g>',
    'run-down': p('M5 4c6.5 0 10.5 3 6.5 7.5S9.5 17.5 18 19.2') + p('M14.6 15.8 18 19.2l-3.8 2.3'),
    'flag': p('M6 21V3.5') + p('M6 4.5h11.5l-2.7 4 2.7 4H6'),
    'home': p('M3.5 11.5 12 4l8.5 7.5') + p('M6 10v9.5h12V10') + p('M10.2 19.5v-5h3.6v5'),
    'tree': p('M12 2.8 7.2 9.5h2.3l-4 6.5h13l-4-6.5h2.3L12 2.8Z') + p('M12 16v5'),
    'peak': p('M2.5 19.5 9.5 6l3.7 6.6 2.3-3.1 6 10H2.5Z') + p('M7.2 10.5l2.3 1.7 2.5-1.7'),

    /* ---- places ---- */
    'food': p('M5.5 3v5.5a3 3 0 0 0 6 0V3M8.5 3v18') + p('M18 21V3.5c-2.5 1.2-4 4.4-4 9h4'),
    'cafe': p('M4.5 9.5H17V14a5 5 0 0 1-5 5H9.5a5 5 0 0 1-5-5V9.5Z') + p('M17 11h1a2.5 2.5 0 0 1 0 5h-1.4') + p('M8.5 3c-.9 1.2.9 2.3 0 3.5M13 3c-.9 1.2.9 2.3 0 3.5'),
    'wc': c(7.3, 5.2, 2, true) + p('M7.3 10 4.8 18.5h5l-2.5-8.5Z', ' fill="currentColor"') + p('M12 3.5v17', ' stroke-width="1.6"') +
      c(16.7, 5.2, 2, true) + rect(14.5, 9, 4.4, 10.5, 1.6, true),
    'firstaid': rect(3.5, 3.5, 17, 17, 4.5) + p('M12 8v8M8 12h8', ' stroke-width="2.6"'),
    'ticket': p('M3.5 7.5A1.5 1.5 0 0 1 5 6h14a1.5 1.5 0 0 1 1.5 1.5v2.2a2.3 2.3 0 0 0 0 4.6v2.2A1.5 1.5 0 0 1 19 18H5a1.5 1.5 0 0 1-1.5-1.5v-2.2a2.3 2.3 0 0 0 0-4.6Z') + p('M15 6.5v2.2M15 10.9v2.2M15 15.3v2.2'),
    'stay': p('M3 5.5v14M3 16h18M21 19.5V13a3 3 0 0 0-3-3h-7.5v6') + c(6.8, 11.8, 2),
    'shop': p('M5 8h14l-.9 11.2a2 2 0 0 1-2 1.8H7.9a2 2 0 0 1-2-1.8L5 8Z') + p('M9 8V7a3 3 0 0 1 6 0v1'),
    'parking': rect(3.5, 3.5, 17, 17, 4.5) + p('M9.5 17V7.5h3.3a3 3 0 0 1 0 6H9.5'),
    'school': p('M2.5 9.5 12 5l9.5 4.5L12 14 2.5 9.5Z') + p('M6.5 11.8V16c0 1.3 2.5 2.5 5.5 2.5s5.5-1.2 5.5-2.5v-4.2') + p('M21.5 9.5V15'),

    /* ---- numbers ---- */
    'speed': p('M5 18a9 9 0 1 1 14 0') + p('M12 12.5l3.8-4.3') + c(12, 12.5, 1.5, true),
    'vertical': p('M5 3.5h14M5 20.5h14') + p('M12 7.2v9.6M8.5 10.4 12 7l3.5 3.4M8.5 13.6 12 17l3.5-3.4'),
    'distance': c(5, 18.5, 2.2) + c(19, 5.5, 2.2) + p('M7.2 18.5H14a3.2 3.2 0 0 0 0-6.4h-4a3.3 3.3 0 0 1 0-6.6h6.8'),
    'altitude': p('M2.5 20 8.5 9.5l6 10.5H2.5Z') + p('M18.5 20V4.5M15 8l3.5-3.5L22 8'),
    'clock': c(12, 12, 9) + p('M12 7v5l3.5 2'),
    'calendar': rect(3.5, 5, 17, 15.5, 3.2) + p('M3.5 10.5h17M8 3v4M16 3v4') + c(8, 15, 1.1, true) + c(12, 15, 1.1, true) + c(16, 15, 1.1, true),
    'logbook': p('M5 5.5a2 2 0 0 1 2-2h12v17H7a2 2 0 0 1-2-2v-13Z') + p('M5 18.5a2 2 0 0 1 2-2h12') + p('M9 8h6M9 11.5h3.5'),
    'trophy': p('M7.5 4h9v5.5a4.5 4.5 0 0 1-9 0V4Z') + p('M7.5 6H4.5v1a3.5 3.5 0 0 0 3.3 3.5M16.5 6h3v1a3.5 3.5 0 0 1-3.3 3.5') + p('M12 14v6.5M8.5 20.5h7'),
    'heart': p('M12 20.5s-8-4.6-8-10.4A4.6 4.6 0 0 1 12 7.3a4.6 4.6 0 0 1 8 2.8c0 5.8-8 10.4-8 10.4Z'),
    'temperature': p('M10 13.5V5.5a2 2 0 0 1 4 0v8a4.2 4.2 0 1 1-4 0Z') + p('M12 9.5v6') + c(12, 17.3, 1.7, true),

    /* ---- weather ---- */
    'snowflake': flake(),
    'snow': CLOUD_UP + c(8, 17.8, 1.25, true) + c(12, 20.3, 1.25, true) + c(16, 17.8, 1.25, true),
    'heavy-snow': CLOUD_UP + c(7.5, 17.4, 1.25, true) + c(12, 17.4, 1.25, true) + c(16.5, 17.4, 1.25, true) + c(9.8, 21, 1.25, true) + c(14.2, 21, 1.25, true),
    'sun': c(12, 12, 4) + p('M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4'),
    'cloud': CLOUD,
    'cloud-sun': p('M13.7 8.3a3.3 3.3 0 1 1 5.9 2.6') + p('M16.8 1.5v1.3M22.5 7.2h-1.3M20.9 3.1l-.9.9M12.7 3.1l.9.9') +
      p('M6.5 20.5a4 4 0 0 1-.4-7.98A5.5 5.5 0 0 1 16.6 14a3.3 3.3 0 0 1-.1 6.5h-10Z'),
    'fog': CLOUD_UP + p('M4.5 17.5h15M7.5 21h9'),
    'wind': p('M3 8.5h9.5a2.5 2.5 0 1 0-2.5-2.5') + p('M3 13h14.5a3 3 0 1 1-3 3') + p('M3 17.5h6.5'),
    'rain': CLOUD_UP + p('M8.5 17l-1.2 3.5M12.5 17l-1.2 3.5M16.5 17l-1.2 3.5'),
    'sleet': CLOUD_UP + p('M8.5 17l-1.2 3.5M16.5 17l-1.2 3.5') + c(12.3, 17.6, 1.2, true) + c(11.3, 21, 1.2, true),
    'drizzle': CLOUD_UP + p('M8 17v1.6M12 17v1.6M16 17v1.6M10 20.8v.9M14 20.8v.9'),
    'storm': CLOUD_UP + p('M12.8 16.3l-2.6 3.3h3.6l-2.3 3'),
    'moon': p('M20 14.5A8.5 8.5 0 0 1 9.5 4 7.5 7.5 0 1 0 20 14.5Z')
  };

  /* Other words people might reach for. */
  var ALIAS = {
    'toilets': 'wc', 'toilet': 'wc', 'rental': 'ski', 'lift': 'chairlift', 'restaurant': 'food', 'coffee': 'cafe', 'hotel': 'stay', 'lodge': 'home',
    'first-aid': 'firstaid', 'patrol': 'firstaid', 'tickets': 'ticket', 'pass': 'ticket', 'lesson': 'school', 'chevron-left': 'back', 'gear': 'settings', 'people': 'friends', 'user': 'person',
    'target': 'locate', 'navigate': 'go', 'x': 'close', 'tick': 'check', 'alert': 'warning', 'delete': 'trash', 'pencil': 'edit', 'add': 'plus',
    'mountain': 'peak', 'book': 'logbook', 'thermometer': 'temperature', 'clear': 'sun', 'cloudy': 'cloud', 'partly-cloudy': 'cloud-sun', 'night': 'moon'
  };

  /* Badge colours for places on the map. None of them is a run colour, except first aid, which stays red. */
  var PIN = {
    'food': '#d9620b', 'cafe': '#9a5b2e', 'wc': '#0e7f96', 'firstaid': '#d42a30', 'ticket': '#2f55b5', 'stay': '#7250c8', 'shop': '#b93d90', 'parking': '#2f55b5',
    'gondola': '#3a3f4b', 'chairlift': '#3a3f4b', 'home': '#1667e0', 'school': '#96690a', 'ski': '#0e7f96', 'snowboard': '#0e7f96', 'info': '#1667e0',
    'flag': '#1667e0', 'peak': '#56657a', 'tree': '#2f7d4f', 'person': '#1667e0', 'friends': '#1667e0', 'warning': '#b45f00'
  };
  var PIN_DEFAULT = '#3a3f4b';

  function resolve(name) {
    var k = String(name == null ? '' : name).toLowerCase();
    if (Object.prototype.hasOwnProperty.call(ICONS, k)) return k;
    if (Object.prototype.hasOwnProperty.call(ALIAS, k)) return ALIAS[k];
    return null;
  }
  function safeColor(v, fallback) {
    v = String(v == null ? '' : v);
    return /^[#a-zA-Z0-9(),.%\s-]{1,40}$/.test(v) ? v : fallback;
  }
  function safeSize(v, fallback) {
    v = Number(v);
    return v > 0 && v < 2000 ? v : fallback;
  }
  /* Shown when a name is not known, so a typo is easy to spot and nothing breaks. */
  var MISSING = '<circle cx="12" cy="12" r="8.5" stroke-dasharray="2.5 3.5"/>';

  function inner(name) {
    var k = resolve(name);
    return k ? ICONS[k] : MISSING;
  }

  function svg(name, size, color) {
    var s = safeSize(size, 24);
    var col = color ? safeColor(color, '') : '';
    return '<svg class="k-icon" xmlns="http://www.w3.org/2000/svg" width="' + s + '" height="' + s + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
      'stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"' +
      (col ? ' style="color:' + col + '"' : '') + '>' + inner(name) + '</svg>';
  }

  function pinColor(name) {
    var k = resolve(name);
    return (k && PIN[k]) || PIN_DEFAULT;
  }

  function pin(name, opts) {
    opts = opts || {};
    var size = safeSize(opts.size, 36);
    var ratio = safeSize(opts.ratio, 1);
    var bg = safeColor(opts.color, '') || pinColor(name);
    var glyph = safeColor(opts.glyph, '') || '#ffffff';
    var ringColor = safeColor(opts.ringColor, '') || '#ffffff';
    var ring = opts.ring == null ? 2 : Math.max(0, Number(opts.ring) || 0);
    var circle = opts.shape === 'circle';
    var box = size - ring * 2;
    var rx = circle ? box / 2 : n(box * 0.3);
    var g = n(box * 0.64);                 // the glyph's box
    var off = n((size - g) / 2);
    var px = n(size * ratio);
    return '<svg xmlns="http://www.w3.org/2000/svg" width="' + px + '" height="' + px + '" viewBox="0 0 ' + size + ' ' + size + '">' +
      (ring ? '<rect x="0" y="0" width="' + size + '" height="' + size + '" rx="' + n(circle ? size / 2 : rx + ring) + '" fill="' + ringColor + '"/>' : '') +
      '<rect x="' + ring + '" y="' + ring + '" width="' + box + '" height="' + box + '" rx="' + rx + '" fill="' + bg + '"/>' +
      '<g transform="translate(' + off + ' ' + off + ') scale(' + n(g / 24) + ')" style="color:' + glyph + '" fill="none" stroke="' + glyph + '" ' +
      'stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">' + inner(name) + '</g></svg>';
  }

  function dataUrl(svgString) {
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgString);
  }

  /* A badge as a picture the map can use: map.addImage('pin-food', img, { pixelRatio: 2 }).
     The picture is drawn at opts.ratio times the size (2 unless told otherwise) so it stays sharp. */
  function image(name, opts) {
    opts = opts || {};
    var o = {}, k;
    for (k in opts) if (Object.prototype.hasOwnProperty.call(opts, k)) o[k] = opts[k];
    o.ratio = safeSize(opts.ratio, 2);
    if (typeof Image === 'undefined') return Promise.reject(new Error('SkiIcons.image needs a browser'));
    return new Promise(function (resolveP, rejectP) {
      var img = new Image();
      var px = Math.round(safeSize(o.size, 36) * o.ratio);
      img.width = px; img.height = px;
      img.onload = function () {
        if (typeof createImageBitmap === 'function') {
          createImageBitmap(img).then(resolveP, function () { resolveP(img); });
        } else resolveP(img);
      };
      img.onerror = function () { rejectP(new Error('Could not draw the icon ' + name)); };
      img.src = dataUrl(pin(name, o));
    });
  }

  var names = Object.keys(ICONS);

  return {
    svg: svg,
    pin: pin,
    image: image,
    dataUrl: dataUrl,
    pinColor: pinColor,
    has: function (name) { return resolve(name) != null; },
    names: names,
    aliases: ALIAS
  };
});

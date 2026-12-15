/* Language: English (the default) or simplified Chinese.
   Every bit of text a person reads goes through SkiI18n.t('English text with {name} gaps', { name: value }).
   The English text itself is the key. If there is no Chinese for it, the English shows, so nothing ever goes blank.
   Chinese texts are added from the files in js/i18n/ with SkiI18n.add('zh', { 'English': '中文', ... }).
   Runs in the browser and in Node (tests get English). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SkiI18n = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var KEY = 'ski.lang';
  var dict = { zh: {} };
  var missing = {};
  var lang = 'en';

  function readLang() {
    try {
      var q = /[?&]lang=(en|zh)\b/.exec(location.search);
      if (q) return q[1];
    } catch (e) { /* no location in Node */ }
    try {
      var v = JSON.parse(localStorage.getItem(KEY));
      if (v === 'zh' || v === 'en') return v;
    } catch (e) { /* private mode or Node */ }
    return 'en';
  }
  lang = readLang();

  function fill(s, vars) {
    if (!vars) return s;
    return s.replace(/\{(\w+)\}/g, function (m, k) { return vars[k] === undefined || vars[k] === null ? m : String(vars[k]); });
  }
  /* The text in the current language, with {gaps} filled in. */
  function t(en, vars) {
    var s = en;
    if (lang !== 'en') {
      var hit = dict[lang] && dict[lang][en];
      if (typeof hit === 'string') s = hit;
      else missing[en] = 1;
    }
    return fill(s, vars);
  }
  /* The text in a given language, whatever the current one is. */
  function tIn(l, en, vars) {
    var hit = l !== 'en' && dict[l] && dict[l][en];
    return fill(typeof hit === 'string' ? hit : en, vars);
  }
  function add(l, map) {
    dict[l] = dict[l] || {};
    for (var k in map) if (Object.prototype.hasOwnProperty.call(map, k)) dict[l][k] = map[k];
  }
  function setLang(l) {
    if (l !== 'en' && l !== 'zh') return;
    lang = l;
    try { localStorage.setItem(KEY, JSON.stringify(l)); } catch (e) { /* kept for this visit only */ }
    mark();
  }
  /* Tell the browser which language the page is in, so iPhones pick the Chinese font (not the Japanese one). */
  function mark() {
    try {
      document.documentElement.lang = lang === 'zh' ? 'zh-Hans' : 'en';
      document.documentElement.classList.toggle('is-zh', lang === 'zh');
    } catch (e) { /* not a page */ }
  }
  /* Static text in index.html: elements with data-i18n get their English text swapped. */
  function translatePage(rootEl) {
    if (lang === 'en' || typeof document === 'undefined') return;
    var list = (rootEl || document).querySelectorAll('[data-i18n]');
    for (var i = 0; i < list.length; i++) {
      var el = list[i];
      var key = el.getAttribute('data-i18n') || el.textContent.trim();
      if (!el.getAttribute('data-i18n')) el.setAttribute('data-i18n', key);
      var html = el.hasAttribute('data-i18n-html');
      var out = t(key);
      if (html) el.innerHTML = out; else el.textContent = out;
    }
    var attrs = (rootEl || document).querySelectorAll('[data-i18n-label]');
    for (var j = 0; j < attrs.length; j++) attrs[j].setAttribute('aria-label', t(attrs[j].getAttribute('data-i18n-label')));
  }
  mark();

  return {
    t: t, tIn: tIn, add: add, setLang: setLang, translatePage: translatePage,
    lang: function () { return lang; },
    isZh: function () { return lang === 'zh'; },
    missing: function () { return Object.keys(missing); },
    dict: dict
  };
});

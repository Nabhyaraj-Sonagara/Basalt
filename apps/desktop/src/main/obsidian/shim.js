// Basalt's stand-in for Obsidian's plugin API (the "obsidian" module), so Obsidian community
// plugins can run in Basalt. It runs inside the plugin's sandboxed frame (basalt-plugin://<id>/),
// like every Basalt plugin: no internet, no Node.js, no access to Basalt's window or the disk.
// Everything a plugin asks of the app goes to Basalt by postMessage and is checked there.
//
// What it covers, roughly in order of how often plugins use it: the Plugin life cycle, commands
// (with editor commands), settings tabs and the Setting controls, Notice, Modal and suggest
// modals, menus, the status bar, ribbon icons (as commands), the vault (files, folders, reading
// and writing notes), the metadata cache (frontmatter, headings, links, tags, lists), the file
// manager, workspace events, an Editor for the open note, plugin views (shown in the right
// sidebar) and plugin data (data.json). Editor extensions (CodeMirror), Markdown post-processors
// and anything that needs Node.js, Electron or the internet don't run; the plugin is told nothing
// failed where that's safe, and Basalt shows the person what the plugin uses that Basalt lacks.
(() => {
  'use strict';
  if (window.__basaltObsidian) return;

  // ---------- talking to Basalt ----------
  let seq = 0;
  const pending = new Map();
  const on = {};
  const call = (method, params) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      parent.postMessage({ basalt: 1, id, method, params }, '*');
    });
  addEventListener('message', (e) => {
    if (e.source !== parent) return; // only Basalt itself
    const m = e.data;
    if (!m || m.basalt !== 1) return;
    if (m.re) {
      const p = pending.get(m.re);
      if (!p) return;
      pending.delete(m.re);
      if (m.error) p.reject(new Error(m.error));
      else p.resolve(m.result);
    } else if (m.event && Object.hasOwn(on, m.event)) {
      try {
        on[m.event](m.data, m);
      } catch (err) {
        console.error(err);
      }
    }
  });

  /** Things the plugin used that Basalt can't do; shown in Settings → Plugins. */
  const missing = new Set();
  let reportTimer = 0;
  function unsupported(what) {
    if (missing.has(what)) return;
    missing.add(what);
    clearTimeout(reportTimer);
    reportTimer = setTimeout(() => call('obsidian.report', { missing: [...missing] }).catch(() => {}), 400);
  }

  const toastError = (err) => call('ui.toast', { message: String((err && err.message) || err), tone: 'danger' }).catch(() => {});

  // ---------- small helpers ----------
  const isObj = (v) => v !== null && typeof v === 'object';
  const noop = () => {};
  const basename = (p) => p.slice(p.lastIndexOf('/') + 1);
  const dirname = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
  const extOf = (name) => (name.lastIndexOf('.') > 0 ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '');

  function normalizePath(path) {
    let p = String(path ?? '')
      .replace(/\\/g, '/')
      .replace(/[  ]/g, ' ')
      .replace(/\/+/g, '/')
      .replace(/^\/+|\/+$/g, '');
    p = p.normalize('NFC');
    return p === '' ? '/' : p;
  }

  // A universal stand-in: any property, call or `new` gives itself back, so a plugin that only
  // sets things up with a library Basalt doesn't have (CodeMirror, Electron…) still loads.
  function stub(label) {
    const fn = function () {};
    const proxy = new Proxy(fn, {
      get(t, k) {
        if (k === Symbol.toPrimitive) return () => '';
        if (k === 'toString' || k === 'valueOf') return () => '';
        if (k === Symbol.iterator) return function* () {};
        if (k === 'then') return undefined; // not a promise
        if (k === 'prototype') return t.prototype;
        if (k === '__basaltStub') return label;
        return proxy;
      },
      apply() {
        return proxy;
      },
      construct() {
        return proxy;
      },
    });
    return proxy;
  }

  // ---------- Obsidian's additions to the DOM ----------
  const SVG_NS = 'http://www.w3.org/2000/svg';
  function applyInfo(el, o, parentEl) {
    if (typeof o === 'string') o = { cls: o };
    o = o || {};
    if (o.cls) for (const c of Array.isArray(o.cls) ? o.cls : String(o.cls).split(/\s+/)) if (c) el.classList.add(c);
    if (o.text != null) {
      if (o.text instanceof Node) el.appendChild(o.text);
      else el.textContent = String(o.text);
    }
    if (o.attr) for (const [k, v] of Object.entries(o.attr)) if (v !== null && v !== undefined && v !== false) el.setAttribute(k, v === true ? '' : String(v));
    if (o.title != null) el.setAttribute('title', o.title);
    if (o.value !== undefined && 'value' in el) el.value = o.value;
    if (o.type) el.setAttribute('type', o.type);
    if (o.placeholder) el.setAttribute('placeholder', o.placeholder);
    if (o.href) el.setAttribute('href', o.href);
    const target = o.parent || parentEl;
    if (target) {
      if (o.prepend) target.insertBefore(el, target.firstChild);
      else target.appendChild(el);
    }
    return el;
  }
  function createElIn(parentEl, tag, o, cb) {
    const el = applyInfo(document.createElement(tag), o, parentEl);
    if (typeof cb === 'function') cb(el);
    return el;
  }
  function createSvgIn(parentEl, tag, o, cb) {
    const el = applyInfo(document.createElementNS(SVG_NS, tag), o, parentEl);
    if (typeof cb === 'function') cb(el);
    return el;
  }
  const def = (proto, name, value) => {
    if (!Object.hasOwn(proto, name)) Object.defineProperty(proto, name, { value, writable: true, configurable: true });
  };
  for (const proto of [Node.prototype]) {
    def(proto, 'createEl', function (tag, o, cb) {
      return createElIn(this, tag, o, cb);
    });
    def(proto, 'createDiv', function (o, cb) {
      return createElIn(this, 'div', o, cb);
    });
    def(proto, 'createSpan', function (o, cb) {
      return createElIn(this, 'span', o, cb);
    });
    def(proto, 'createSvg', function (tag, o, cb) {
      return createSvgIn(this, tag, o, cb);
    });
    def(proto, 'empty', function () {
      while (this.firstChild) this.removeChild(this.firstChild);
    });
    def(proto, 'detach', function () {
      this.parentNode?.removeChild(this);
    });
    def(proto, 'appendText', function (t) {
      this.appendChild(document.createTextNode(String(t)));
    });
    def(proto, 'setChildrenInPlace', function (children) {
      this.empty();
      for (const c of children) this.appendChild(c);
    });
    def(proto, 'indexOf', function (child) {
      return Array.prototype.indexOf.call(this.childNodes, child);
    });
    def(proto, 'instanceOf', function (type) {
      return this instanceof type;
    });
    Object.defineProperty(proto, 'doc', { get() { return this.ownerDocument || document; }, configurable: true });
    Object.defineProperty(proto, 'win', { get() { return window; }, configurable: true });
  }
  const E = Element.prototype;
  def(E, 'setText', function (t) {
    if (t instanceof Node) {
      this.empty();
      this.appendChild(t);
    } else this.textContent = t == null ? '' : String(t);
  });
  def(E, 'addClass', function (...c) {
    this.classList.add(...c.flat().flatMap((x) => String(x).split(/\s+/)).filter(Boolean));
  });
  def(E, 'addClasses', function (c) {
    this.addClass(...c);
  });
  def(E, 'removeClass', function (...c) {
    this.classList.remove(...c.flat().flatMap((x) => String(x).split(/\s+/)).filter(Boolean));
  });
  def(E, 'removeClasses', function (c) {
    this.removeClass(...c);
  });
  def(E, 'toggleClass', function (c, v) {
    for (const x of [c].flat()) this.classList.toggle(x, v);
  });
  def(E, 'hasClass', function (c) {
    return this.classList.contains(c);
  });
  def(E, 'setAttr', function (k, v) {
    if (v === null || v === undefined || v === false) this.removeAttribute(k);
    else this.setAttribute(k, v === true ? '' : String(v));
  });
  def(E, 'setAttrs', function (o) {
    for (const [k, v] of Object.entries(o)) this.setAttr(k, v);
  });
  def(E, 'getAttr', function (k) {
    return this.getAttribute(k);
  });
  def(E, 'matchParent', function (sel, last) {
    for (let el = this; el && el !== last; el = el.parentElement) if (el.matches(sel)) return el;
    return null;
  });
  def(E, 'getCssPropertyValue', function (prop, pseudo) {
    return getComputedStyle(this, pseudo).getPropertyValue(prop);
  });
  def(E, 'isActiveElement', function () {
    return document.activeElement === this;
  });
  def(E, 'find', function (sel) {
    return this.querySelector(sel);
  });
  def(E, 'findAll', function (sel) {
    return Array.from(this.querySelectorAll(sel));
  });
  def(E, 'findAllSelf', function (sel) {
    return [...(this.matches(sel) ? [this] : []), ...this.querySelectorAll(sel)];
  });
  def(E, 'show', function () {
    this.style.removeProperty('display');
  });
  def(E, 'hide', function () {
    this.style.display = 'none';
  });
  def(E, 'toggle', function (show) {
    if (show) this.show();
    else this.hide();
  });
  def(E, 'toggleVisibility', function (v) {
    this.style.visibility = v ? '' : 'hidden';
  });
  def(E, 'isShown', function () {
    return this.style.display !== 'none' && !!this.offsetParent;
  });
  def(E, 'setCssStyles', function (styles) {
    Object.assign(this.style, styles);
  });
  def(E, 'setCssProps', function (props) {
    for (const [k, v] of Object.entries(props)) this.style.setProperty(k, v);
  });
  def(E, 'on', function (type, selector, listener, options) {
    const wrapped = (ev) => {
      const t = ev.target instanceof Element ? ev.target.closest(selector) : null;
      if (t && this.contains(t)) listener.call(this, ev, t);
    };
    (this.__basaltDelegates ||= []).push({ type, selector, listener, options, wrapped });
    this.addEventListener(type, wrapped, options);
  });
  def(E, 'off', function (type, selector, listener, options) {
    const list = this.__basaltDelegates || [];
    for (const d of list.filter((d) => d.type === type && d.selector === selector && d.listener === listener)) {
      this.removeEventListener(type, d.wrapped, options);
      list.splice(list.indexOf(d), 1);
    }
  });
  def(E, 'onClickEvent', function (listener, options) {
    this.addEventListener('click', listener, options);
    this.addEventListener('auxclick', listener, options);
  });
  def(E, 'trigger', function (type) {
    this.dispatchEvent(new Event(type, { bubbles: true }));
  });
  def(E, 'onNodeInserted', function (listener, once) {
    let done = false;
    const run = () => {
      if (done) return;
      if (once) done = true;
      listener();
    };
    if (this.isConnected) queueMicrotask(run);
    const mo = new MutationObserver(() => this.isConnected && run());
    mo.observe(document.documentElement, { childList: true, subtree: true });
    return () => mo.disconnect();
  });
  def(E, 'onWindowMigrated', function () {
    return noop;
  });
  for (const [name, get] of [
    ['innerWidth', (el) => el.clientWidth],
    ['innerHeight', (el) => el.clientHeight],
  ])
    if (!(name in E)) Object.defineProperty(E, name, { get() { return get(this); }, configurable: true });
  def(Event.prototype, 'instanceOf', function (type) {
    return this instanceof type;
  });
  Object.defineProperty(UIEvent.prototype, 'targetNode', { get() { return this.target; }, configurable: true });
  Object.defineProperty(UIEvent.prototype, 'win', { get() { return window; }, configurable: true });
  Object.defineProperty(UIEvent.prototype, 'doc', { get() { return document; }, configurable: true });

  // Global helpers Obsidian puts on window.
  const G = window;
  G.createEl = (tag, o, cb) => createElIn(null, tag, o, cb);
  G.createDiv = (o, cb) => createElIn(null, 'div', o, cb);
  G.createSpan = (o, cb) => createElIn(null, 'span', o, cb);
  G.createSvg = (tag, o, cb) => createSvgIn(null, tag, o, cb);
  G.createFragment = (cb) => {
    const f = document.createDocumentFragment();
    if (typeof cb === 'function') cb(f);
    return f;
  };
  G.fish = (sel) => document.querySelector(sel);
  G.fishAll = (sel) => Array.from(document.querySelectorAll(sel));
  G.activeWindow = window;
  G.activeDocument = document;
  G.sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  G.nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));
  G.isBoolean = (v) => typeof v === 'boolean';
  G.ajax = () => unsupported('Internet access');
  G.ajaxPromise = () => {
    unsupported('Internet access');
    return Promise.reject(new Error('Basalt plugins have no internet access.'));
  };
  G.global = G;
  G.DOMPurify ||= { sanitize: (html) => sanitizeHTML(String(html)) };
  def(Array.prototype, 'first', function () {
    return this[0];
  });
  def(Array.prototype, 'last', function () {
    return this[this.length - 1];
  });
  def(Array.prototype, 'contains', function (x) {
    return this.includes(x);
  });
  def(Array.prototype, 'remove', function (x) {
    const i = this.indexOf(x);
    if (i >= 0) this.splice(i, 1);
  });
  def(Array.prototype, 'unique', function () {
    return [...new Set(this)];
  });
  def(Array.prototype, 'shuffle', function () {
    for (let i = this.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [this[i], this[j]] = [this[j], this[i]];
    }
    return this;
  });
  def(Array, 'combine', (arrays) => [].concat(...arrays));
  def(String.prototype, 'contains', function (s) {
    return this.includes(s);
  });
  def(String.prototype, 'format', function (...args) {
    return this.replace(/\{(\d+)\}/g, (m, i) => (args[i] !== undefined ? args[i] : m));
  });
  def(Math, 'clamp', (v, min, max) => Math.min(Math.max(v, min), max));
  def(Math, 'square', (v) => v * v);
  def(Number, 'isNumber', (v) => typeof v === 'number');
  def(Object, 'isEmpty', (o) => !o || Object.keys(o).length === 0);
  def(Object, 'each', (o, cb, ctx) => {
    for (const [k, v] of Object.entries(o)) if (cb.call(ctx, v, k) === false) return false;
    return true;
  });

  // ---------- Events and Component ----------
  const EV = Symbol('events');
  class Events {
    on(name, callback, ctx) {
      const map = (this[EV] ||= new Map());
      const ref = { e: this, name, fn: callback, ctx };
      if (!map.has(name)) map.set(name, []);
      map.get(name).push(ref);
      return ref;
    }
    off(name, callback) {
      const list = this[EV]?.get(name);
      if (list) this[EV].set(name, list.filter((r) => r.fn !== callback));
    }
    offref(ref) {
      const list = ref && this[EV]?.get(ref.name);
      if (list) this[EV].set(ref.name, list.filter((r) => r !== ref));
    }
    trigger(name, ...data) {
      for (const ref of [...(this[EV]?.get(name) ?? [])]) this.tryTrigger(ref, data);
    }
    tryTrigger(ref, args) {
      try {
        ref.fn.apply(ref.ctx, args);
      } catch (err) {
        console.error(err);
      }
    }
  }

  class Component {
    constructor() {
      this._loaded = false;
      this._children = [];
      this._cleanups = [];
    }
    load() {
      if (this._loaded) return;
      this._loaded = true;
      const r = this.onload();
      for (const c of this._children) c.load();
      return r;
    }
    onload() {}
    unload() {
      if (!this._loaded) return;
      this._loaded = false;
      for (const c of this._children.splice(0)) c.unload();
      for (const fn of this._cleanups.splice(0).reverse()) {
        try {
          fn();
        } catch (err) {
          console.error(err);
        }
      }
      this.onunload();
    }
    onunload() {}
    addChild(c) {
      this._children.push(c);
      if (this._loaded) c.load();
      return c;
    }
    removeChild(c) {
      const i = this._children.indexOf(c);
      if (i >= 0) {
        this._children.splice(i, 1);
        c.unload();
      }
      return c;
    }
    register(cb) {
      this._cleanups.push(cb);
    }
    registerEvent(ref) {
      this.register(() => ref.e.offref(ref));
    }
    registerDomEvent(el, type, callback, options) {
      el.addEventListener(type, callback, options);
      this.register(() => el.removeEventListener(type, callback, options));
    }
    registerScopeEvent(handler) {
      this.register(() => handler.scope?.unregister?.(handler));
    }
    registerInterval(id) {
      this.register(() => clearInterval(id));
      return id;
    }
  }

  // ---------- debounce, dates ----------
  function debounce(cb, timeout = 0, resetTimer = false) {
    let timer = 0;
    let args = null;
    let at = 0;
    const run = () => {
      timer = 0;
      const a = args;
      args = null;
      cb(...a);
    };
    const fn = function (...a) {
      args = a;
      if (timer && !resetTimer) return fn;
      clearTimeout(timer);
      at = Date.now();
      timer = setTimeout(run, timeout);
      return fn;
    };
    fn.cancel = () => {
      clearTimeout(timer);
      timer = 0;
      args = null;
      return fn;
    };
    fn.run = () => {
      if (timer) {
        clearTimeout(timer);
        run();
      }
    };
    void at;
    return fn;
  }

  // ---------- moment ----------
  // Obsidian gives plugins moment.js. This is a small, English-only copy of the parts plugins use:
  // parsing (ISO or with a format), format tokens, add/subtract, start/end of a unit, compare,
  // diff, getters and setters, weeks, durations and the locale lists.
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const MONTHS_SHORT = MONTHS.map((m) => m.slice(0, 3));
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const DAYS_SHORT = DAYS.map((d) => d.slice(0, 3));
  const DAYS_MIN = DAYS.map((d) => d.slice(0, 2));
  const LONG = { LT: 'h:mm A', LTS: 'h:mm:ss A', L: 'MM/DD/YYYY', LL: 'MMMM D, YYYY', LLL: 'MMMM D, YYYY h:mm A', LLLL: 'dddd, MMMM D, YYYY h:mm A', l: 'M/D/YYYY', ll: 'MMM D, YYYY', lll: 'MMM D, YYYY h:mm A', llll: 'ddd, MMM D, YYYY h:mm A' };
  const UNIT = {
    y: 'year', year: 'year', years: 'year', Q: 'quarter', quarter: 'quarter', quarters: 'quarter', M: 'month', month: 'month', months: 'month',
    w: 'week', week: 'week', weeks: 'week', isoWeek: 'isoWeek', isoWeeks: 'isoWeek', W: 'isoWeek', d: 'day', day: 'day', days: 'day', date: 'day', D: 'day',
    h: 'hour', hour: 'hour', hours: 'hour', m: 'minute', minute: 'minute', minutes: 'minute', s: 'second', second: 'second', seconds: 'second',
    ms: 'millisecond', millisecond: 'millisecond', milliseconds: 'millisecond',
  };
  const pad = (n, w = 2) => String(Math.abs(Math.trunc(n))).padStart(w, '0');
  const ordinal = (n) => {
    const b = n % 100;
    return n + (b >= 11 && b <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');
  };
  const isoWeekInfo = (d) => {
    const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
    const day = t.getUTCDay() || 7;
    t.setUTCDate(t.getUTCDate() + 4 - day);
    const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
    return { week: Math.ceil(((t - yearStart) / 86400000 + 1) / 7), year: t.getUTCFullYear() };
  };
  const localWeekInfo = (d, dow = 0, doy = 6) => {
    // moment's locale week: the week with Jan (7 + dow - doy) in it is week 1. English: dow 0, doy 6.
    const firstDay = (dt) => {
      const jan = new Date(dt, 0, 7 + dow - doy);
      const shift = (7 + jan.getDay() - dow) % 7;
      return new Date(dt, 0, jan.getDate() - shift);
    };
    let y = d.getFullYear();
    const day = new Date(y, d.getMonth(), d.getDate());
    let start = firstDay(y);
    if (day < start) start = firstDay(--y);
    else if (day >= firstDay(y + 1)) start = firstDay(++y);
    return { week: Math.floor(Math.round((day - start) / 86400000) / 7) + 1, year: y };
  };
  const TOKENS = /\[([^\]]*)]|Mo|MM?M?M?|Do|DDDo|DD?D?D?|ddd?d?|do|d|E|e|w[o|w]?|W[o|W]?|Qo?|gggg|GGGG|YYYYYY|YYYYY|YYYY|YY|y+|a|A|hh?|HH?|kk?|mm?|ss?|S{1,9}|x|X|zz?|ZZ?|LTS|LT|LL?L?L?|l{1,4}/g;

  class Moment {
    constructor(d, valid = true) {
      this._d = d;
      this._isValid = valid && !Number.isNaN(d.getTime());
      this._isAMomentObject = true;
    }
    isValid() {
      return this._isValid;
    }
    clone() {
      return new Moment(new Date(this._d.getTime()), this._isValid);
    }
    toDate() {
      return new Date(this._d.getTime());
    }
    valueOf() {
      return this._d.getTime();
    }
    unix() {
      return Math.floor(this._d.getTime() / 1000);
    }
    toISOString() {
      return this._isValid ? this._d.toISOString() : null;
    }
    toJSON() {
      return this.toISOString();
    }
    toString() {
      return this._isValid ? this._d.toString() : 'Invalid date';
    }
    locale() {
      return 'en';
    }
    localeData() {
      return moment.localeData();
    }
    format(fmt) {
      if (!this._isValid) return 'Invalid date';
      if (fmt == null) fmt = 'YYYY-MM-DDTHH:mm:ssZ';
      fmt = String(fmt).replace(/LTS|LT|LL?L?L?|l{1,4}/g, (t) => LONG[t] ?? t);
      const d = this._d;
      const Y = d.getFullYear();
      const M = d.getMonth();
      const D = d.getDate();
      const day = d.getDay();
      const H = d.getHours();
      const off = -d.getTimezoneOffset();
      const doy = Math.round((new Date(Y, M, D) - new Date(Y, 0, 1)) / 86400000) + 1;
      return fmt.replace(TOKENS, (t, lit) => {
        if (lit !== undefined) return lit;
        switch (t) {
          case 'YYYYYY': return (Y < 0 ? '-' : '+') + pad(Y, 6);
          case 'YYYYY': return pad(Y, 5);
          case 'YYYY': return pad(Y, 4);
          case 'YY': return pad(Y % 100);
          case 'Q': return String(Math.floor(M / 3) + 1);
          case 'Qo': return ordinal(Math.floor(M / 3) + 1);
          case 'M': return String(M + 1);
          case 'Mo': return ordinal(M + 1);
          case 'MM': return pad(M + 1);
          case 'MMM': return MONTHS_SHORT[M];
          case 'MMMM': return MONTHS[M];
          case 'D': return String(D);
          case 'Do': return ordinal(D);
          case 'DD': return pad(D);
          case 'DDD': return String(doy);
          case 'DDDo': return ordinal(doy);
          case 'DDDD': return pad(doy, 3);
          case 'd': return String(day);
          case 'do': return ordinal(day);
          case 'dd': return DAYS_MIN[day];
          case 'ddd': return DAYS_SHORT[day];
          case 'dddd': return DAYS[day];
          case 'e': return String(day);
          case 'E': return String(day || 7);
          case 'w': return String(localWeekInfo(d).week);
          case 'wo': return ordinal(localWeekInfo(d).week);
          case 'ww': return pad(localWeekInfo(d).week);
          case 'W': return String(isoWeekInfo(d).week);
          case 'Wo': return ordinal(isoWeekInfo(d).week);
          case 'WW': return pad(isoWeekInfo(d).week);
          case 'gggg': return pad(localWeekInfo(d).year, 4);
          case 'GGGG': return pad(isoWeekInfo(d).year, 4);
          case 'H': return String(H);
          case 'HH': return pad(H);
          case 'h': return String(H % 12 || 12);
          case 'hh': return pad(H % 12 || 12);
          case 'k': return String(H || 24);
          case 'kk': return pad(H || 24);
          case 'a': return H < 12 ? 'am' : 'pm';
          case 'A': return H < 12 ? 'AM' : 'PM';
          case 'm': return String(d.getMinutes());
          case 'mm': return pad(d.getMinutes());
          case 's': return String(d.getSeconds());
          case 'ss': return pad(d.getSeconds());
          case 'X': return String(Math.floor(d.getTime() / 1000));
          case 'x': return String(d.getTime());
          case 'Z': return (off >= 0 ? '+' : '-') + pad(off / 60) + ':' + pad(off % 60);
          case 'ZZ': return (off >= 0 ? '+' : '-') + pad(off / 60) + pad(off % 60);
          case 'z':
          case 'zz': return '';
          default:
            if (/^S+$/.test(t)) return pad(d.getMilliseconds(), 3).padEnd(t.length, '0').slice(0, t.length);
            if (/^y+$/.test(t)) return String(Y);
            return t;
        }
      });
    }
    _set(fn) {
      fn(this._d);
      return this;
    }
    add(n, unit) {
      if (isObj(n) && !(n instanceof Duration)) {
        for (const [u, v] of Object.entries(n)) this.add(v, u);
        return this;
      }
      if (n instanceof Duration) return this.add(n.asMilliseconds(), 'ms');
      if (typeof n === 'string' && typeof unit === 'number') [n, unit] = [unit, n];
      const v = Number(n) || 0;
      const u = UNIT[unit] ?? UNIT[String(unit).toLowerCase()] ?? 'millisecond';
      const d = this._d;
      switch (u) {
        case 'year': return this._addMonths(v * 12);
        case 'quarter': return this._addMonths(v * 3);
        case 'month': return this._addMonths(v);
        case 'week':
        case 'isoWeek': d.setDate(d.getDate() + v * 7); return this;
        case 'day': d.setDate(d.getDate() + v); return this;
        case 'hour': d.setTime(d.getTime() + v * 3600000); return this;
        case 'minute': d.setTime(d.getTime() + v * 60000); return this;
        case 'second': d.setTime(d.getTime() + v * 1000); return this;
        default: d.setTime(d.getTime() + v); return this;
      }
    }
    _addMonths(v) {
      const d = this._d;
      const day = d.getDate();
      d.setDate(1);
      d.setMonth(d.getMonth() + v);
      d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
      return this;
    }
    subtract(n, unit) {
      if (isObj(n) && !(n instanceof Duration)) {
        for (const [u, v] of Object.entries(n)) this.add(-v, u);
        return this;
      }
      if (n instanceof Duration) return this.add(-n.asMilliseconds(), 'ms');
      if (typeof n === 'string' && typeof unit === 'number') [n, unit] = [unit, n];
      return this.add(-(Number(n) || 0), unit);
    }
    startOf(unit) {
      const u = UNIT[unit] ?? unit;
      const d = this._d;
      switch (u) {
        case 'year': d.setMonth(0, 1); d.setHours(0, 0, 0, 0); break;
        case 'quarter': d.setMonth(Math.floor(d.getMonth() / 3) * 3, 1); d.setHours(0, 0, 0, 0); break;
        case 'month': d.setDate(1); d.setHours(0, 0, 0, 0); break;
        case 'week': d.setDate(d.getDate() - ((d.getDay() - moment.localeData().firstDayOfWeek() + 7) % 7)); d.setHours(0, 0, 0, 0); break;
        case 'isoWeek': d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); d.setHours(0, 0, 0, 0); break;
        case 'day': d.setHours(0, 0, 0, 0); break;
        case 'hour': d.setMinutes(0, 0, 0); break;
        case 'minute': d.setSeconds(0, 0); break;
        case 'second': d.setMilliseconds(0); break;
      }
      return this;
    }
    endOf(unit) {
      const u = UNIT[unit] ?? unit;
      return this.startOf(u).add(1, u === 'isoWeek' ? 'week' : u).subtract(1, 'ms');
    }
    _cmp(other, unit) {
      const o = moment(other);
      if (!unit) return this.valueOf() - o.valueOf();
      const a = this.clone().startOf(unit).valueOf();
      const b = o.clone().startOf(unit).valueOf();
      return a - b;
    }
    isBefore(o, unit) {
      return this._cmp(o, unit) < 0;
    }
    isAfter(o, unit) {
      return this._cmp(o, unit) > 0;
    }
    isSame(o, unit) {
      return this._cmp(o, unit) === 0;
    }
    isSameOrBefore(o, unit) {
      return this._cmp(o, unit) <= 0;
    }
    isSameOrAfter(o, unit) {
      return this._cmp(o, unit) >= 0;
    }
    isBetween(a, b, unit, incl = '()') {
      const x = incl[0] === '[' ? this.isSameOrAfter(a, unit) : this.isAfter(a, unit);
      const y = incl[1] === ']' ? this.isSameOrBefore(b, unit) : this.isBefore(b, unit);
      return x && y;
    }
    isLeapYear() {
      const y = this.year();
      return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
    }
    daysInMonth() {
      return new Date(this.year(), this.month() + 1, 0).getDate();
    }
    diff(other, unit, float) {
      const o = moment(other);
      const u = UNIT[unit] ?? 'millisecond';
      const ms = this.valueOf() - o.valueOf();
      let r;
      if (u === 'year' || u === 'month' || u === 'quarter') {
        const months = (this.year() - o.year()) * 12 + (this.month() - o.month());
        const anchor = o.clone().add(months, 'month');
        let m = months + (this.valueOf() - anchor.valueOf()) / Math.abs(anchor.clone().add(Math.sign(ms) || 1, 'month').valueOf() - anchor.valueOf());
        r = u === 'year' ? m / 12 : u === 'quarter' ? m / 3 : m;
      } else {
        const div = { week: 6048e5, isoWeek: 6048e5, day: 864e5, hour: 36e5, minute: 6e4, second: 1e3, millisecond: 1 }[u];
        // Days and weeks ignore daylight-saving shifts, as in moment.
        const adj = u === 'day' || u === 'week' || u === 'isoWeek' ? (o._d.getTimezoneOffset() - this._d.getTimezoneOffset()) * 6e4 : 0;
        r = (ms - adj) / div;
      }
      return float ? r : r < 0 ? Math.ceil(r) : Math.floor(r);
    }
    from(o) {
      return humanize(this.valueOf() - moment(o).valueOf(), true);
    }
    fromNow() {
      return this.from(Date.now());
    }
    to(o) {
      return humanize(moment(o).valueOf() - this.valueOf(), true);
    }
    toNow() {
      return this.to(Date.now());
    }
    calendar() {
      const days = this.clone().startOf('day').diff(moment().startOf('day'), 'day');
      const time = this.format('h:mm A');
      if (days === 0) return `Today at ${time}`;
      if (days === 1) return `Tomorrow at ${time}`;
      if (days === -1) return `Yesterday at ${time}`;
      if (days > 1 && days < 7) return `${this.format('dddd')} at ${time}`;
      if (days < -1 && days > -7) return `Last ${this.format('dddd')} at ${time}`;
      return this.format('L');
    }
    week(v) {
      if (v === undefined) return localWeekInfo(this._d).week;
      return this.add((v - this.week()) * 7, 'day');
    }
    weeks(v) {
      return this.week(v);
    }
    isoWeek(v) {
      if (v === undefined) return isoWeekInfo(this._d).week;
      return this.add((v - this.isoWeek()) * 7, 'day');
    }
    isoWeeks(v) {
      return this.isoWeek(v);
    }
    weekYear() {
      return localWeekInfo(this._d).year;
    }
    isoWeekYear() {
      return isoWeekInfo(this._d).year;
    }
    weekday(v) {
      const cur = (this._d.getDay() - moment.localeData().firstDayOfWeek() + 7) % 7;
      if (v === undefined) return cur;
      return this.add(v - cur, 'day');
    }
    isoWeekday(v) {
      const cur = this._d.getDay() || 7;
      if (v === undefined) return cur;
      const want = typeof v === 'string' ? DAYS.findIndex((x) => x.toLowerCase().startsWith(v.toLowerCase().slice(0, 3))) || 7 : v;
      return this.add(want - cur, 'day');
    }
    dayOfYear(v) {
      const cur = Math.round((this.clone().startOf('day') - new Date(this.year(), 0, 1)) / 864e5) + 1;
      if (v === undefined) return cur;
      return this.add(v - cur, 'day');
    }
    quarter(v) {
      const cur = Math.floor(this.month() / 3) + 1;
      if (v === undefined) return cur;
      return this.month((v - 1) * 3 + (this.month() % 3));
    }
    get(unit) {
      const u = UNIT[unit] ?? unit;
      return { year: this.year(), month: this.month(), day: this.date(), hour: this.hour(), minute: this.minute(), second: this.second(), millisecond: this.millisecond() }[u];
    }
    set(unit, v) {
      if (isObj(unit)) {
        for (const [k, x] of Object.entries(unit)) this.set(k, x);
        return this;
      }
      const u = UNIT[unit] ?? unit;
      const m = { year: 'year', month: 'month', day: 'date', hour: 'hour', minute: 'minute', second: 'second', millisecond: 'millisecond' }[u];
      return m ? this[m](v) : this;
    }
    utc() {
      return this;
    }
    local() {
      return this;
    }
    utcOffset() {
      return -this._d.getTimezoneOffset();
    }
    isUTC() {
      return false;
    }
    toObject() {
      return { years: this.year(), months: this.month(), date: this.date(), hours: this.hour(), minutes: this.minute(), seconds: this.second(), milliseconds: this.millisecond() };
    }
    toArray() {
      return [this.year(), this.month(), this.date(), this.hour(), this.minute(), this.second(), this.millisecond()];
    }
  }
  for (const [name, get, set] of [
    ['year', (d) => d.getFullYear(), (d, v) => d.setFullYear(v)],
    ['month', (d) => d.getMonth(), (d, v) => d.setMonth(typeof v === 'string' ? Math.max(0, MONTHS.findIndex((x) => x.toLowerCase().startsWith(v.toLowerCase().slice(0, 3)))) : v)],
    ['date', (d) => d.getDate(), (d, v) => d.setDate(v)],
    ['hour', (d) => d.getHours(), (d, v) => d.setHours(v)],
    ['minute', (d) => d.getMinutes(), (d, v) => d.setMinutes(v)],
    ['second', (d) => d.getSeconds(), (d, v) => d.setSeconds(v)],
    ['millisecond', (d) => d.getMilliseconds(), (d, v) => d.setMilliseconds(v)],
  ]) {
    Moment.prototype[name] = function (v) {
      if (v === undefined) return get(this._d);
      set(this._d, v);
      return this;
    };
    Moment.prototype[name + 's'] = Moment.prototype[name];
  }
  Moment.prototype.day = function (v) {
    if (v === undefined) return this._d.getDay();
    const want = typeof v === 'string' ? DAYS.findIndex((x) => x.toLowerCase().startsWith(v.toLowerCase().slice(0, 3))) : v;
    return this.add(want - this._d.getDay(), 'day');
  };
  Moment.prototype.days = Moment.prototype.day;
  Moment.prototype.dates = Moment.prototype.date;

  class Duration {
    constructor(ms) {
      this._ms = ms;
    }
    asMilliseconds() {
      return this._ms;
    }
    asSeconds() {
      return this._ms / 1e3;
    }
    asMinutes() {
      return this._ms / 6e4;
    }
    asHours() {
      return this._ms / 36e5;
    }
    asDays() {
      return this._ms / 864e5;
    }
    asWeeks() {
      return this._ms / 6048e5;
    }
    as(unit) {
      const u = UNIT[unit] ?? unit;
      return { millisecond: 1, second: 1e3, minute: 6e4, hour: 36e5, day: 864e5, week: 6048e5, month: 2592e6, year: 31536e6 }[u] ? this._ms / { millisecond: 1, second: 1e3, minute: 6e4, hour: 36e5, day: 864e5, week: 6048e5, month: 2592e6, year: 31536e6 }[u] : NaN;
    }
    milliseconds() {
      return Math.trunc(this._ms % 1e3);
    }
    seconds() {
      return Math.trunc((this._ms / 1e3) % 60);
    }
    minutes() {
      return Math.trunc((this._ms / 6e4) % 60);
    }
    hours() {
      return Math.trunc((this._ms / 36e5) % 24);
    }
    days() {
      return Math.trunc(this._ms / 864e5) % 30;
    }
    months() {
      return Math.trunc(this._ms / 2592e6) % 12;
    }
    years() {
      return Math.trunc(this._ms / 31536e6);
    }
    add(n, unit) {
      this._ms += toMs(n, unit);
      return this;
    }
    subtract(n, unit) {
      this._ms -= toMs(n, unit);
      return this;
    }
    humanize(suffix) {
      return humanize(this._ms, !!suffix);
    }
    isValid() {
      return Number.isFinite(this._ms);
    }
    toISOString() {
      return `PT${this._ms / 1000}S`;
    }
  }
  function toMs(n, unit) {
    if (n instanceof Duration) return n._ms;
    if (isObj(n)) return Object.entries(n).reduce((a, [u, v]) => a + toMs(v, u), 0);
    const u = UNIT[unit] ?? unit ?? 'millisecond';
    return (Number(n) || 0) * ({ millisecond: 1, second: 1e3, minute: 6e4, hour: 36e5, day: 864e5, week: 6048e5, isoWeek: 6048e5, month: 2592e6, quarter: 7776e6, year: 31536e6 }[u] ?? 1);
  }
  function humanize(ms, suffix) {
    const a = Math.abs(ms) / 1000;
    const out =
      a < 45 ? 'a few seconds' : a < 90 ? 'a minute' : a < 2700 ? `${Math.round(a / 60)} minutes` : a < 5400 ? 'an hour' : a < 79200 ? `${Math.round(a / 3600)} hours` : a < 129600 ? 'a day' : a < 2246400 ? `${Math.round(a / 86400)} days` : a < 3974400 ? 'a month' : a < 29808000 ? `${Math.round(a / 2592000)} months` : a < 47260800 ? 'a year' : `${Math.round(a / 31536000)} years`;
    return suffix ? (ms >= 0 ? `in ${out}` : `${out} ago`) : out;
  }

  // Parsing with a format: each token becomes a capture group.
  const PARSE = {
    YYYY: ['(\\d{4})', (v, o) => (o.y = +v)], YY: ['(\\d{2})', (v, o) => (o.y = +v + (+v > 68 ? 1900 : 2000))], Y: ['([+-]?\\d+)', (v, o) => (o.y = +v)],
    M: ['(\\d{1,2})', (v, o) => (o.M = +v - 1)], MM: ['(\\d{2})', (v, o) => (o.M = +v - 1)],
    MMM: ['([A-Za-z]{3})', (v, o) => (o.M = MONTHS_SHORT.findIndex((m) => m.toLowerCase() === v.toLowerCase()))],
    MMMM: ['([A-Za-z]+)', (v, o) => (o.M = MONTHS.findIndex((m) => m.toLowerCase() === v.toLowerCase()))],
    D: ['(\\d{1,2})', (v, o) => (o.D = +v)], DD: ['(\\d{2})', (v, o) => (o.D = +v)], Do: ['(\\d{1,2})(?:st|nd|rd|th)', (v, o) => (o.D = +v)],
    DDD: ['(\\d{1,3})', (v, o) => (o.doy = +v)], DDDD: ['(\\d{3})', (v, o) => (o.doy = +v)],
    ddd: ['(?:[A-Za-z]{3})', null], dddd: ['(?:[A-Za-z]+)', null], dd: ['(?:[A-Za-z]{2})', null], d: ['(?:\\d)', null], E: ['(?:\\d)', null], e: ['(?:\\d)', null],
    H: ['(\\d{1,2})', (v, o) => (o.h = +v)], HH: ['(\\d{2})', (v, o) => (o.h = +v)], h: ['(\\d{1,2})', (v, o) => (o.h = +v)], hh: ['(\\d{2})', (v, o) => (o.h = +v)],
    k: ['(\\d{1,2})', (v, o) => (o.h = +v % 24)], kk: ['(\\d{2})', (v, o) => (o.h = +v % 24)],
    a: ['(am|pm|AM|PM)', (v, o) => (o.pm = /pm/i.test(v))], A: ['(am|pm|AM|PM)', (v, o) => (o.pm = /pm/i.test(v))],
    m: ['(\\d{1,2})', (v, o) => (o.m = +v)], mm: ['(\\d{2})', (v, o) => (o.m = +v)], s: ['(\\d{1,2})', (v, o) => (o.s = +v)], ss: ['(\\d{2})', (v, o) => (o.s = +v)],
    S: ['(\\d)', (v, o) => (o.ms = +v * 100)], SS: ['(\\d{2})', (v, o) => (o.ms = +v * 10)], SSS: ['(\\d{3})', (v, o) => (o.ms = +v)],
    X: ['(\\d+)', (v, o) => (o.ts = +v * 1000)], x: ['(\\d+)', (v, o) => (o.ts = +v)],
    W: ['(\\d{1,2})', (v, o) => (o.W = +v)], WW: ['(\\d{2})', (v, o) => (o.W = +v)], w: ['(\\d{1,2})', (v, o) => (o.w = +v)], ww: ['(\\d{2})', (v, o) => (o.w = +v)],
    GGGG: ['(\\d{4})', (v, o) => (o.GY = +v)], gggg: ['(\\d{4})', (v, o) => (o.gY = +v)], Q: ['([1-4])', (v, o) => (o.M = (+v - 1) * 3)],
    Z: ['([+-]\\d{2}:?\\d{2}|Z)', (v, o) => (o.tz = v)], ZZ: ['([+-]\\d{2}:?\\d{2}|Z)', (v, o) => (o.tz = v)],
  };
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  function parseWith(input, fmt, strict) {
    fmt = String(fmt).replace(/LTS|LT|LL?L?L?|l{1,4}/g, (t) => LONG[t] ?? t);
    const sets = [];
    let re = '';
    let last = 0;
    fmt.replace(TOKENS, (t, lit, idx) => {
      re += escapeRe(fmt.slice(last, idx)).replace(/\s+/g, '\\s*');
      last = idx + t.length;
      if (lit !== undefined) re += escapeRe(lit);
      else if (PARSE[t]) {
        re += PARSE[t][0];
        if (PARSE[t][1]) sets.push(PARSE[t][1]);
        else if (/\(/.test(PARSE[t][0]) && !/\(\?:/.test(PARSE[t][0])) sets.push(noop);
      } else re += escapeRe(t);
      return t;
    });
    re += escapeRe(fmt.slice(last)).replace(/\s+/g, '\\s*');
    const m = new RegExp(strict ? `^${re}$` : `^\\s*${re}`, strict ? '' : 'i').exec(String(input));
    if (!m) return null;
    const o = {};
    sets.forEach((set, i) => set(m[i + 1], o));
    if (o.M === -1) return null;
    if (o.ts !== undefined) return new Date(o.ts);
    const now = new Date();
    let h = o.h ?? 0;
    if (o.pm !== undefined) h = (h % 12) + (o.pm ? 12 : 0);
    let d;
    if (o.W !== undefined) {
      const y = o.GY ?? o.y ?? now.getFullYear();
      const jan4 = new Date(y, 0, 4);
      d = new Date(y, 0, 4 - ((jan4.getDay() + 6) % 7) + (o.W - 1) * 7, h, o.m ?? 0, o.s ?? 0, o.ms ?? 0);
    } else if (o.w !== undefined) {
      const y = o.gY ?? o.y ?? now.getFullYear();
      const jan1 = new Date(y, 0, 1);
      d = new Date(y, 0, 1 - jan1.getDay() + (o.w - 1) * 7, h, o.m ?? 0, o.s ?? 0, o.ms ?? 0);
    } else {
      const y = o.y ?? now.getFullYear();
      if (o.doy !== undefined) d = new Date(y, 0, o.doy, h, o.m ?? 0, o.s ?? 0, o.ms ?? 0);
      else {
        const M = o.M ?? (o.y !== undefined && o.D === undefined ? 0 : now.getMonth());
        const D = o.D ?? (o.y !== undefined || o.M !== undefined ? 1 : now.getDate());
        d = new Date(y, M, D, h, o.m ?? 0, o.s ?? 0, o.ms ?? 0);
        if (strict && (d.getMonth() !== M || d.getDate() !== D)) return new Date(NaN);
      }
    }
    if (o.tz) {
      const mm = /([+-])(\d{2}):?(\d{2})/.exec(o.tz);
      const off = o.tz === 'Z' ? 0 : (mm[1] === '-' ? -1 : 1) * (+mm[2] * 60 + +mm[3]);
      d = new Date(d.getTime() - (off + d.getTimezoneOffset()) * 6e4);
    }
    return d;
  }

  function moment(input, fmt, strictOrLocale, strict) {
    if (typeof strictOrLocale === 'boolean') strict = strictOrLocale;
    if (input instanceof Moment) return input.clone();
    if (input === undefined || input === null && fmt === undefined) return new Moment(new Date());
    if (input === null) return new Moment(new Date(NaN), false);
    if (input instanceof Date) return new Moment(new Date(input.getTime()));
    if (typeof input === 'number') return new Moment(new Date(input));
    if (Array.isArray(input)) return new Moment(new Date(input[0] ?? 0, input[1] ?? 0, input[2] ?? 1, input[3] ?? 0, input[4] ?? 0, input[5] ?? 0, input[6] ?? 0));
    if (isObj(input)) {
      const n = new Date();
      return new Moment(new Date(input.year ?? input.y ?? n.getFullYear(), input.month ?? input.M ?? 0, input.day ?? input.date ?? input.D ?? 1, input.hour ?? input.h ?? 0, input.minute ?? input.m ?? 0, input.second ?? input.s ?? 0, input.millisecond ?? input.ms ?? 0));
    }
    const s = String(input);
    if (fmt !== undefined && fmt !== null) {
      for (const f of Array.isArray(fmt) ? fmt : [fmt]) {
        if (f === moment.ISO_8601) {
          const d = parseIso(s);
          if (d) return new Moment(d);
          continue;
        }
        const d = parseWith(s, f, strict);
        if (d && !Number.isNaN(d.getTime())) return new Moment(d);
      }
      return new Moment(new Date(NaN), false);
    }
    return new Moment(parseIso(s) ?? new Date(s));
  }
  function parseIso(s) {
    const m = /^(\d{4})-?(\d{2})?-?(\d{2})?(?:[T ](\d{2}):?(\d{2})?:?(\d{2})?(?:[.,](\d+))?\s*(Z|[+-]\d{2}:?\d{2})?)?$/.exec(s.trim());
    if (!m) return null;
    const d = new Date(+m[1], (m[2] ? +m[2] : 1) - 1, m[3] ? +m[3] : 1, m[4] ? +m[4] : 0, m[5] ? +m[5] : 0, m[6] ? +m[6] : 0, m[7] ? Math.round(+`0.${m[7]}` * 1000) : 0);
    if (m[8]) {
      const z = /([+-])(\d{2}):?(\d{2})/.exec(m[8]);
      const off = m[8] === 'Z' ? 0 : (z[1] === '-' ? -1 : 1) * (+z[2] * 60 + +z[3]);
      return new Date(d.getTime() - (off + d.getTimezoneOffset()) * 6e4);
    }
    return d;
  }
  moment.ISO_8601 = function ISO_8601() {};
  moment.isMoment = (m) => m instanceof Moment;
  moment.isDate = (d) => d instanceof Date;
  moment.isDuration = (d) => d instanceof Duration;
  moment.unix = (s) => new Moment(new Date(s * 1000));
  moment.utc = (...a) => moment(...a);
  moment.parseZone = (...a) => moment(...a);
  moment.invalid = () => new Moment(new Date(NaN), false);
  moment.duration = (n, unit) => new Duration(typeof n === 'string' && /^\d\d:\d\d/.test(n) ? n.split(':').reduce((a, v, i) => a + (+v || 0) * [36e5, 6e4, 1e3][i], 0) : toMs(n, unit));
  moment.locale = () => 'en';
  moment.locales = () => ['en'];
  moment.defineLocale = () => 'en';
  moment.updateLocale = () => 'en';
  moment.months = () => [...MONTHS];
  moment.monthsShort = () => [...MONTHS_SHORT];
  moment.weekdays = () => [...DAYS];
  moment.weekdaysShort = () => [...DAYS_SHORT];
  moment.weekdaysMin = () => [...DAYS_MIN];
  moment.max = (...a) => a.flat().reduce((x, y) => (moment(y).isAfter(x) ? moment(y) : moment(x)));
  moment.min = (...a) => a.flat().reduce((x, y) => (moment(y).isBefore(x) ? moment(y) : moment(x)));
  moment.normalizeUnits = (u) => UNIT[u] ?? u;
  moment.fn = Moment.prototype;
  const localeData = {
    firstDayOfWeek: () => 0,
    firstDayOfYear: () => 6,
    months: (m) => (m ? MONTHS[moment(m).month()] : [...MONTHS]),
    monthsShort: (m) => (m ? MONTHS_SHORT[moment(m).month()] : [...MONTHS_SHORT]),
    weekdays: (m) => (m ? DAYS[moment(m).day()] : [...DAYS]),
    weekdaysShort: (m) => (m ? DAYS_SHORT[moment(m).day()] : [...DAYS_SHORT]),
    weekdaysMin: (m) => (m ? DAYS_MIN[moment(m).day()] : [...DAYS_MIN]),
    longDateFormat: (k) => LONG[k],
    ordinal: (n) => ordinal(n),
    _week: { dow: 0, doy: 6 },
    _config: { week: { dow: 0, doy: 6 } },
  };
  moment.localeData = () => localeData;
  moment.version = '2.30.1';

  // ---------- YAML (the subset frontmatter uses) ----------
  function yamlScalar(raw) {
    const s = raw.trim();
    if (s === '' || s === '~' || s === 'null') return null;
    if (s === 'true') return true;
    if (s === 'false') return false;
    if (/^-?\d+(\.\d+)?$/.test(s) && !/^-?0\d/.test(s)) return Number(s);
    if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
      if (s[0] === "'") return s.slice(1, -1).replace(/''/g, "'");
      try {
        return JSON.parse(s);
      } catch {
        return s.slice(1, -1);
      }
    }
    if (s.startsWith('[') && s.endsWith(']')) return splitFlow(s.slice(1, -1)).map(yamlScalar);
    if (s.startsWith('{') && s.endsWith('}')) {
      const o = {};
      for (const part of splitFlow(s.slice(1, -1))) {
        const i = part.indexOf(':');
        if (i > 0) o[part.slice(0, i).trim()] = yamlScalar(part.slice(i + 1));
      }
      return o;
    }
    return s.replace(/\s+#.*$/, '');
  }
  function splitFlow(s) {
    const out = [];
    let cur = '';
    let depth = 0;
    let q = '';
    for (const ch of s) {
      if (q) {
        cur += ch;
        if (ch === q) q = '';
      } else if (ch === '"' || ch === "'") {
        q = ch;
        cur += ch;
      } else if (ch === '[' || ch === '{') {
        depth++;
        cur += ch;
      } else if (ch === ']' || ch === '}') {
        depth--;
        cur += ch;
      } else if (ch === ',' && depth === 0) {
        out.push(cur);
        cur = '';
      } else cur += ch;
    }
    if (cur.trim()) out.push(cur);
    return out;
  }
  /** Parses frontmatter YAML: maps, lists, block scalars, flow lists and plain values. */
  function parseYaml(text) {
    const lines = text.split(/\r?\n/);
    let i = 0;
    const indentOf = (l) => l.match(/^ */)[0].length;
    const skip = () => {
      while (i < lines.length && (/^\s*(#.*)?$/.test(lines[i]))) i++;
    };
    function block(indent) {
      skip();
      if (i >= lines.length) return null;
      const first = lines[i];
      if (indentOf(first) < indent) return null;
      if (/^\s*- /.test(first) || /^\s*-$/.test(first)) return list(indentOf(first));
      return map(indentOf(first));
    }
    function list(indent) {
      const out = [];
      for (;;) {
        skip();
        if (i >= lines.length) break;
        const l = lines[i];
        if (indentOf(l) !== indent || !/^\s*-(\s|$)/.test(l)) break;
        const rest = l.slice(indent + 1).replace(/^\s/, '');
        i++;
        if (!rest.trim()) out.push(block(indent + 1));
        else if (/^[^"'[{][^:]*:(\s|$)/.test(rest)) {
          // "- key: value" starts a map inside the list.
          lines[--i] = ' '.repeat(indent + 2) + rest;
          out.push(map(indent + 2));
        } else out.push(yamlScalar(rest));
      }
      return out;
    }
    function map(indent) {
      const out = {};
      for (;;) {
        skip();
        if (i >= lines.length) break;
        const l = lines[i];
        if (indentOf(l) !== indent) break;
        const m = /^\s*("[^"]*"|'[^']*'|[^:]+?)\s*:(?:\s+(.*)|\s*)$/.exec(l);
        if (!m) {
          i++;
          continue;
        }
        const key = yamlScalar(m[1]);
        const rest = m[2] ?? '';
        i++;
        if (/^[|>][+-]?\s*$/.test(rest.trim())) {
          const folded = rest.trim()[0] === '>';
          const body = [];
          let bi = -1;
          while (i < lines.length && (lines[i].trim() === '' || indentOf(lines[i]) > indent)) {
            if (bi < 0 && lines[i].trim()) bi = indentOf(lines[i]);
            body.push(lines[i].slice(Math.max(0, bi)));
            i++;
          }
          out[key] = folded ? body.join(' ').replace(/\s+/g, ' ').trim() : body.join('\n').replace(/\n+$/, '') + '\n';
        } else if (rest.trim() === '') {
          skip();
          const next = lines[i];
          if (next !== undefined && (indentOf(next) > indent || (indentOf(next) === indent && /^\s*-(\s|$)/.test(next)))) out[key] = block(indentOf(next));
          else out[key] = null;
        } else out[key] = yamlScalar(rest);
      }
      return out;
    }
    const v = block(0);
    return isObj(v) && !Array.isArray(v) ? v : {};
  }
  function yamlString(v) {
    if (typeof v !== 'string') return JSON.stringify(v);
    if (v === '' || /^[\s]|[\s]$|^[-?:,[\]{}#&*!|>'"%@`]|: |\s#|^(true|false|null|~|-?\d+(\.\d+)?)$/i.test(v) || v.includes('\n')) return JSON.stringify(v);
    return v;
  }
  /** Writes frontmatter YAML back, in the style Obsidian uses (block lists). */
  function stringifyYaml(obj, indent = 0) {
    const sp = ' '.repeat(indent);
    let out = '';
    for (const [k, v] of Object.entries(obj ?? {})) {
      if (v === undefined) continue;
      const key = yamlString(String(k));
      if (Array.isArray(v)) {
        if (!v.length) out += `${sp}${key}: []\n`;
        else {
          out += `${sp}${key}:\n`;
          for (const x of v) out += isObj(x) && !Array.isArray(x) ? `${sp}  - ${stringifyYaml(x, indent + 4).trimStart()}` : `${sp}  - ${x === null ? '' : yamlString(x)}\n`;
        }
      } else if (isObj(v)) out += `${sp}${key}:\n${stringifyYaml(v, indent + 2)}`;
      else out += `${sp}${key}: ${v === null ? '' : yamlString(v)}\n`;
    }
    return out;
  }

  // ---------- metadata (what Obsidian's metadata cache holds for a note) ----------
  function frontMatterInfo(text) {
    const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/.exec(text);
    if (!m) {
      const empty = /^---\r?\n---[ \t]*(\r?\n|$)/.exec(text);
      if (empty) return { exists: true, frontmatter: '', from: 4, to: 4, contentStart: empty[0].length };
      return { exists: false, frontmatter: '', from: 0, to: 0, contentStart: 0 };
    }
    return { exists: true, frontmatter: m[1], from: 4, to: 4 + m[1].length, contentStart: m[0].length };
  }

  function lineStarts(text) {
    const starts = [0];
    for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
    return starts;
  }
  function makeLoc(starts) {
    return (offset) => {
      let lo = 0;
      let hi = starts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (starts[mid] <= offset) lo = mid;
        else hi = mid - 1;
      }
      return { line: lo, col: offset - starts[lo], offset };
    };
  }

  /** Builds the CachedMetadata Obsidian keeps for a Markdown file. */
  function computeMetadata(text) {
    const cache = {};
    const starts = lineStarts(text);
    const loc = makeLoc(starts);
    const pos = (a, b) => ({ start: loc(a), end: loc(b) });
    const fm = frontMatterInfo(text);
    if (fm.exists) {
      try {
        cache.frontmatter = parseYaml(fm.frontmatter);
      } catch {
        cache.frontmatter = {};
      }
      cache.frontmatterPosition = pos(0, fm.contentStart - (text[fm.contentStart - 1] === '\n' ? 1 : 0));
      cache.frontmatterLinks = [];
      for (const [key, value] of Object.entries(cache.frontmatter)) {
        for (const v of [value].flat()) {
          const lm = typeof v === 'string' && /^\[\[([^\]|#]+)(#[^\]|]*)?(\|([^\]]*))?\]\]$/.exec(v.trim());
          if (lm) cache.frontmatterLinks.push({ key, link: lm[1] + (lm[2] ?? ''), original: v, displayText: lm[4] ?? lm[1] });
        }
      }
      if (!cache.frontmatterLinks.length) delete cache.frontmatterLinks;
    }
    const headings = [];
    const links = [];
    const embeds = [];
    const tags = [];
    const listItems = [];
    const sections = [];
    const blocks = {};
    const lines = text.split('\n');
    let inCode = null;
    let codeStart = 0;
    let para = null;
    const parentAt = []; // [indent, line]
    const endPara = (endLine) => {
      if (para !== null) {
        sections.push({ type: para.type, position: pos(starts[para.start], starts[endLine] + lines[endLine].length) });
        para = null;
      }
    };
    const startLine = fm.exists ? loc(fm.contentStart).line : 0;
    if (fm.exists) sections.push({ type: 'yaml', position: cache.frontmatterPosition });
    for (let ln = startLine; ln < lines.length; ln++) {
      const line = lines[ln].replace(/\r$/, '');
      const off = starts[ln];
      const fence = /^\s*(```+|~~~+)/.exec(line);
      if (inCode) {
        if (fence && fence[1][0] === inCode[0] && fence[1].length >= inCode.length) {
          sections.push({ type: 'code', position: pos(starts[codeStart], off + line.length) });
          inCode = null;
        }
        continue;
      }
      if (fence) {
        endPara(ln - 1);
        inCode = fence[1];
        codeStart = ln;
        continue;
      }
      if (!line.trim()) {
        endPara(ln - 1);
        parentAt.length = 0;
        continue;
      }
      const h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
      if (h) {
        endPara(ln - 1);
        headings.push({ heading: h[2], level: h[1].length, position: pos(off, off + line.length) });
        sections.push({ type: 'heading', position: pos(off, off + line.length) });
      } else {
        const li = /^(\s*)([-*+]|\d+[.)])\s+(\[(.)\]\s+)?/.exec(line);
        const type = li ? 'list' : /^\s*>/.test(line) ? 'blockquote' : /^\s*\|/.test(line) ? 'table' : /^\s*(\*\s*){3,}$|^\s*(-\s*){3,}$/.test(line) ? 'thematicBreak' : 'paragraph';
        if (!para || para.type !== type) {
          endPara(ln - 1);
          para = { type, start: ln };
        }
        if (li) {
          const indent = li[1].replace(/\t/g, '    ').length;
          while (parentAt.length && parentAt[parentAt.length - 1][0] >= indent) parentAt.pop();
          const parentLine = parentAt.length ? parentAt[parentAt.length - 1][1] : -(para.start);
          const item = { parent: parentLine, position: pos(off + li[1].length, off + line.length) };
          if (li[4] !== undefined) item.task = li[4];
          listItems.push(item);
          parentAt.push([indent, ln]);
        }
      }
      const bid = /\s\^([A-Za-z0-9-]+)\s*$/.exec(line);
      if (bid) blocks[bid[1].toLowerCase()] = { id: bid[1], position: pos(off, off + line.length) };
      // Links, embeds and tags, outside inline code.
      const plain = line.replace(/`[^`]*`/g, (m) => ' '.repeat(m.length));
      for (const m of plain.matchAll(/(!?)\[\[([^\]]+?)\]\]/g)) {
        const inner = m[2];
        const bar = inner.indexOf('|');
        const link = (bar >= 0 ? inner.slice(0, bar) : inner).trim();
        const entry = { link, original: m[0], displayText: bar >= 0 ? inner.slice(bar + 1) : link, position: pos(off + m.index, off + m.index + m[0].length) };
        (m[1] ? embeds : links).push(entry);
      }
      for (const m of plain.matchAll(/(!?)\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
        const target = m[3];
        if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue; // web links aren't note links
        let link = target;
        try {
          link = decodeURIComponent(target);
        } catch {
          /* keep it */
        }
        const entry = { link, original: m[0], displayText: m[2], position: pos(off + m.index, off + m.index + m[0].length) };
        (m[1] ? embeds : links).push(entry);
      }
      if (!h || true) {
        for (const m of plain.matchAll(/(^|[\s(,;])#([^\s#!@$%^&*()+=,.;:'"`?<>{}[\]|\\/~]*[^\s#!@$%^&*()+=,.;:'"`?<>{}[\]|\\/~\d][^\s#!@$%^&*()+=,.;:'"`?<>{}[\]|\\~]*)/g)) {
          if (h && m.index === 0 && m[1] === '') continue;
          const start = off + m.index + m[1].length;
          tags.push({ tag: `#${m[2]}`, position: pos(start, start + m[2].length + 1) });
        }
      }
    }
    if (inCode) sections.push({ type: 'code', position: pos(starts[codeStart], text.length) });
    endPara(lines.length - 1);
    if (headings.length) cache.headings = headings;
    if (links.length) cache.links = links;
    if (embeds.length) cache.embeds = embeds;
    if (tags.length) cache.tags = tags;
    if (listItems.length) cache.listItems = listItems;
    if (sections.length) cache.sections = sections;
    if (Object.keys(blocks).length) cache.blocks = blocks;
    return cache;
  }

  function parseLinktext(linktext) {
    const i = linktext.search(/[#^]/);
    const hash = linktext.indexOf('#');
    if (hash < 0) return { path: linktext, subpath: '' };
    void i;
    return { path: linktext.slice(0, hash), subpath: linktext.slice(hash) };
  }
  const getLinkpath = (linktext) => parseLinktext(linktext).path;
  const stripHeading = (h) => String(h).replace(/[!"#$%&()*+,.:;<=>?@^`{|}~\/\[\]\\]/g, ' ').replace(/\s+/g, ' ').trim();
  const stripHeadingForLink = (h) => String(h).replace(/[#|^\[\]:]/g, ' ').replace(/\s+/g, ' ').trim();

  function parseFrontMatterEntry(fm, key) {
    if (!fm) return null;
    if (key instanceof RegExp) {
      for (const k of Object.keys(fm)) if (key.test(k)) return fm[k];
      return null;
    }
    return Object.hasOwn(fm, key) ? fm[key] : null;
  }
  function parseFrontMatterStringArray(fm, key, nospaces) {
    const v = parseFrontMatterEntry(fm, key);
    if (v == null) return null;
    const list = Array.isArray(v) ? v : String(v).split(nospaces ? /[,\s]+/ : /,/);
    const out = list.map((x) => String(x ?? '').trim()).filter(Boolean);
    return out.length ? out : null;
  }
  const parseFrontMatterAliases = (fm) => parseFrontMatterStringArray(fm, /^alias(es)?$/i);
  function parseFrontMatterTags(fm) {
    const t = parseFrontMatterStringArray(fm, /^tags?$/i, true);
    return t ? t.map((x) => (x.startsWith('#') ? x : `#${x}`)) : null;
  }
  function getAllTags(cache) {
    if (!cache) return null;
    const out = [...(parseFrontMatterTags(cache.frontmatter) ?? []), ...(cache.tags ?? []).map((t) => t.tag)];
    return out;
  }
  function resolveSubpath(cache, subpath) {
    if (!cache || !subpath) return null;
    const sp = subpath.replace(/^#/, '');
    if (sp.startsWith('^')) {
      const b = cache.blocks?.[sp.slice(1).toLowerCase()];
      return b ? { type: 'block', block: b, start: b.position.start, end: b.position.end, list: undefined } : null;
    }
    const parts = sp.split('#').map((s) => stripHeading(s).toLowerCase());
    const hs = cache.headings ?? [];
    let idx = -1;
    let from = 0;
    for (const want of parts) {
      idx = hs.findIndex((h, j) => j >= from && stripHeading(h.heading).toLowerCase() === want);
      if (idx < 0) return null;
      from = idx + 1;
    }
    const cur = hs[idx];
    const next = hs.slice(idx + 1).find((h) => h.level <= cur.level);
    return { type: 'heading', current: cur, next, start: cur.position.start, end: next ? next.position.start : null };
  }
  function iterateCacheRefs(cache, cb) {
    for (const r of [...(cache?.links ?? []), ...(cache?.embeds ?? []), ...(cache?.frontmatterLinks ?? [])]) if (cb(r)) return true;
    return false;
  }

  // ---------- a small Markdown renderer (for MarkdownRenderer.render) ----------
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  function inlineMd(s) {
    const codes = [];
    s = s.replace(/`([^`]+)`/g, (_, c) => `\u0000${codes.push(c) - 1}\u0000`);
    s = esc(s);
    s = s
      .replace(/!\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g, (_, t, a) => `<span class="internal-embed" src="${esc(t)}">${esc(a || t)}</span>`)
      .replace(/\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g, (_, t, a) => `<a class="internal-link" data-href="${t}" href="${t}">${a || t}</a>`)
      .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_, a) => `<span class="image-embed">${a}</span>`)
      .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, a, h) => (/^[a-z][a-z0-9+.-]*:/i.test(h) ? `<a class="external-link" href="${h}" target="_blank" rel="noopener">${a}</a>` : `<a class="internal-link" data-href="${h}" href="${h}">${a}</a>`))
      .replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, (_, a, b) => `<strong>${a ?? b}</strong>`)
      .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
      .replace(/(^|\W)_([^_\s][^_]*)_(?=\W|$)/g, '$1<em>$2</em>')
      .replace(/~~([^~]+)~~/g, '<del>$1</del>')
      .replace(/==([^=]+)==/g, '<mark>$1</mark>')
      .replace(/(^|\s)#([\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*)/gu, '$1<a class="tag" href="#$2">#$2</a>');
    return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${esc(codes[+i])}</code>`);
  }
  function renderMarkdown(md) {
    const body = md.slice(frontMatterInfo(md).contentStart);
    const lines = body.split(/\r?\n/);
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      const fence = /^\s*(```+|~~~+)\s*([\w-]*)/.exec(line);
      if (fence) {
        const code = [];
        i++;
        while (i < lines.length && !lines[i].trim().startsWith(fence[1])) code.push(lines[i++]);
        i++;
        out.push(`<pre><code${fence[2] ? ` class="language-${esc(fence[2])}"` : ''}>${esc(code.join('\n'))}</code></pre>`);
        continue;
      }
      const h = /^(#{1,6})\s+(.*)$/.exec(line);
      if (h) {
        out.push(`<h${h[1].length}>${inlineMd(h[2])}</h${h[1].length}>`);
        i++;
        continue;
      }
      if (/^\s*([-*_]\s*){3,}$/.test(line)) {
        out.push('<hr>');
        i++;
        continue;
      }
      if (/^\s*>/.test(line)) {
        const q = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) q.push(lines[i++].replace(/^\s*>\s?/, ''));
        const callout = /^\[!(\w+)\][+-]?\s*(.*)$/.exec(q[0] ?? '');
        if (callout) out.push(`<div class="callout" data-callout="${esc(callout[1].toLowerCase())}"><div class="callout-title">${inlineMd(callout[2] || callout[1])}</div><div class="callout-content">${renderMarkdown(q.slice(1).join('\n'))}</div></div>`);
        else out.push(`<blockquote>${renderMarkdown(q.join('\n'))}</blockquote>`);
        continue;
      }
      if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
        const ordered = /^\s*\d/.test(line);
        const items = [];
        while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
          const m = /^\s*(?:[-*+]|\d+[.)])\s+(\[(.)\]\s+)?(.*)$/.exec(lines[i++]);
          items.push(m[1] ? `<li class="task-list-item${m[2] !== ' ' ? ' is-checked' : ''}" data-task="${esc(m[2])}"><input type="checkbox" class="task-list-item-checkbox"${m[2] !== ' ' ? ' checked' : ''} disabled> ${inlineMd(m[3])}</li>` : `<li>${inlineMd(m[3])}</li>`);
        }
        out.push(`<${ordered ? 'ol' : 'ul'}>${items.join('')}</${ordered ? 'ol' : 'ul'}>`);
        continue;
      }
      if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|?\s*:?-+/.test(lines[i + 1] ?? '')) {
        const row = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
        const head = row(line);
        i += 2;
        const rows = [];
        while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(row(lines[i++]));
        out.push(`<table><thead><tr>${head.map((c) => `<th>${inlineMd(c)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${inlineMd(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
        continue;
      }
      if (!line.trim()) {
        i++;
        continue;
      }
      const p = [];
      while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|\s*```|\s*~~~|\s*>|\s*([-*+]|\d+[.)])\s)/.test(lines[i])) p.push(lines[i++]);
      if (!p.length) p.push(lines[i++]);
      out.push(`<p>${p.map(inlineMd).join('<br>')}</p>`);
    }
    return out.join('\n');
  }

  const SAFE_TAGS = new Set('a abbr b blockquote br code del details div em h1 h2 h3 h4 h5 h6 hr i img input kbd li mark ol p pre s small span strong sub summary sup table tbody td th thead tr u ul svg path g circle rect line polyline polygon'.split(' '));
  function sanitizeHTML(html) {
    const tpl = document.createElement('template');
    tpl.innerHTML = html;
    const walk = (node) => {
      for (const el of [...node.children]) {
        if (!SAFE_TAGS.has(el.localName)) {
          el.remove();
          continue;
        }
        for (const a of [...el.attributes]) if (/^on/i.test(a.name) || (/^(href|src|xlink:href)$/i.test(a.name) && /^\s*javascript:/i.test(a.value))) el.removeAttribute(a.name);
        walk(el);
      }
    };
    walk(tpl.content);
    return tpl.innerHTML;
  }
  function sanitizeHTMLToDom(html) {
    const tpl = document.createElement('template');
    tpl.innerHTML = sanitizeHTML(html);
    return tpl.content;
  }
  function htmlToMarkdown(html) {
    const root = typeof html === 'string' ? sanitizeHTMLToDom(html) : html;
    const md = (node) => {
      if (node.nodeType === 3) return node.textContent.replace(/\s+/g, ' ');
      if (node.nodeType !== 1 && node.nodeType !== 11) return '';
      const inner = () => [...node.childNodes].map(md).join('');
      switch (node.localName) {
        case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6': return `\n\n${'#'.repeat(+node.localName[1])} ${inner().trim()}\n\n`;
        case 'p': case 'div': return `\n\n${inner().trim()}\n\n`;
        case 'br': return '\n';
        case 'strong': case 'b': return `**${inner()}**`;
        case 'em': case 'i': return `*${inner()}*`;
        case 'del': case 's': return `~~${inner()}~~`;
        case 'mark': return `==${inner()}==`;
        case 'code': return node.parentElement?.localName === 'pre' ? node.textContent : `\`${node.textContent}\``;
        case 'pre': return `\n\n\`\`\`\n${node.textContent.replace(/\n$/, '')}\n\`\`\`\n\n`;
        case 'a': return node.getAttribute('href') ? `[${inner()}](${node.getAttribute('href')})` : inner();
        case 'img': return `![${node.getAttribute('alt') ?? ''}](${node.getAttribute('src') ?? ''})`;
        case 'blockquote': return `\n\n${inner().trim().split('\n').map((l) => `> ${l}`).join('\n')}\n\n`;
        case 'hr': return '\n\n---\n\n';
        case 'ul': case 'ol': {
          let n = 0;
          return `\n\n${[...node.children].map((li) => `${node.localName === 'ol' ? `${++n}.` : '-'} ${md(li).trim()}`).join('\n')}\n\n`;
        }
        default: return inner();
      }
    };
    return md(root).replace(/\n{3,}/g, '\n\n').trim();
  }

  // ---------- search helpers ----------
  function prepareFuzzySearch(query) {
    const q = String(query).toLowerCase().replace(/\s+/g, '');
    return (text) => {
      if (!q) return { score: 0, matches: [] };
      const t = String(text).toLowerCase();
      const matches = [];
      let ti = 0;
      let score = 0;
      let lastIdx = -2;
      for (const ch of q) {
        const idx = t.indexOf(ch, ti);
        if (idx < 0) return null;
        if (idx === lastIdx + 1 && matches.length) matches[matches.length - 1][1] = idx + 1;
        else matches.push([idx, idx + 1]);
        score -= idx - ti;
        if (idx === 0 || /[\s/_.-]/.test(t[idx - 1])) score += 2;
        lastIdx = idx;
        ti = idx + 1;
      }
      return { score: score - matches.length, matches };
    };
  }
  function prepareSimpleSearch(query) {
    const words = String(query).toLowerCase().split(/\s+/).filter(Boolean);
    return (text) => {
      const t = String(text).toLowerCase();
      const matches = [];
      for (const w of words) {
        const i = t.indexOf(w);
        if (i < 0) return null;
        matches.push([i, i + w.length]);
      }
      return { score: -matches.reduce((a, m) => a + m[0], 0), matches: matches.sort((a, b) => a[0] - b[0]) };
    };
  }
  function renderMatches(el, text, matches, offset = 0) {
    let last = 0;
    for (const [a0, b0] of matches ?? []) {
      const a = a0 - offset;
      const b = b0 - offset;
      if (b <= 0 || a >= text.length) continue;
      if (a > last) el.appendText(text.slice(last, a));
      el.createSpan({ cls: 'suggestion-highlight', text: text.slice(Math.max(a, last), b) });
      last = b;
    }
    if (last < text.length) el.appendText(text.slice(last));
  }
  function renderResults(el, text, result, offset) {
    renderMatches(el, text, result?.matches, offset);
  }
  const sortSearchResults = (results) => results.sort((a, b) => (b.match?.score ?? 0) - (a.match?.score ?? 0));

  // ---------- files and folders ----------
  let info = {}; // what Basalt sends at start (obsidian.init)
  let vault = null; // set below
  let app = null; // set in part 07

  class TAbstractFile {
    constructor(path) {
      this.vault = vault;
      this.parent = null;
      this._setPath(path);
    }
    _setPath(path) {
      this.path = path;
      this.name = path === '/' ? '' : basename(path);
    }
  }
  class TFile extends TAbstractFile {
    constructor(path, stat) {
      super(path);
      this.stat = { ctime: stat?.ctime ?? stat?.mtime ?? Date.now(), mtime: stat?.mtime ?? Date.now(), size: stat?.size ?? 0 };
    }
    _setPath(path) {
      super._setPath(path);
      this.extension = extOf(this.name);
      this.basename = this.extension ? this.name.slice(0, -(this.extension.length + 1)) : this.name;
    }
  }
  class TFolder extends TAbstractFile {
    constructor(path) {
      super(path);
      this.children = [];
    }
    isRoot() {
      return this.path === '/';
    }
  }

  // ---------- reading the hive ----------
  const byPath = new Map(); // path → TAbstractFile
  const contents = new Map(); // Markdown path → text (Obsidian's cachedRead keeps the same)
  let root = null;

  function attach(file) {
    const parentPath = dirname(file.path) || '/';
    let parentFolder = byPath.get(parentPath);
    if (!parentFolder) parentFolder = addFolder(parentPath);
    file.parent = parentFolder;
    if (!parentFolder.children.includes(file)) parentFolder.children.push(file);
  }
  function detachFile(file) {
    if (file.parent) file.parent.children.remove(file);
    file.parent = null;
  }
  function addFolder(path) {
    if (byPath.has(path)) return byPath.get(path);
    const f = new TFolder(path);
    byPath.set(path, f);
    if (path !== '/') attach(f);
    return f;
  }
  function addFile(entry) {
    const existing = byPath.get(entry.path);
    if (existing instanceof TFile) {
      existing.stat.mtime = entry.mtime ?? existing.stat.mtime;
      existing.stat.size = entry.size ?? existing.stat.size;
      return existing;
    }
    const f = new TFile(entry.path, entry);
    byPath.set(entry.path, f);
    attach(f);
    return f;
  }
  function loadTree(entries) {
    byPath.clear();
    root = new TFolder('/');
    byPath.set('/', root);
    for (const e of entries) {
      if (e.path.split('/').some((s) => s.startsWith('.'))) continue;
      if (e.kind === 'folder') addFolder(e.path);
      else addFile(e);
    }
  }
  const isMd = (f) => f instanceof TFile && f.extension === 'md';
  function checkPath(path) {
    const p = normalizePath(path);
    if (p === '/' || p.split('/').some((s) => s.startsWith('.') || s === '..')) throw new Error(`Basalt plugins can't use the path "${path}".`);
    return p;
  }

  class Vault extends Events {
    constructor() {
      super();
      this.configDir = '.obsidian';
      this.adapter = null; // set below
    }
    getName() {
      return info.hiveName || 'Hive';
    }
    getRoot() {
      return root;
    }
    getAbstractFileByPath(path) {
      return byPath.get(normalizePath(path)) ?? null;
    }
    getFileByPath(path) {
      const f = this.getAbstractFileByPath(path);
      return f instanceof TFile ? f : null;
    }
    getFolderByPath(path) {
      const f = this.getAbstractFileByPath(path);
      return f instanceof TFolder ? f : null;
    }
    getAllLoadedFiles() {
      return [...byPath.values()];
    }
    getAllFolders(includeRoot) {
      return [...byPath.values()].filter((f) => f instanceof TFolder && (includeRoot || !f.isRoot()));
    }
    getFiles() {
      return [...byPath.values()].filter((f) => f instanceof TFile);
    }
    getMarkdownFiles() {
      return [...byPath.values()].filter(isMd);
    }
    getResourcePath(file) {
      return `basalt-plugin://hive/${encodeURI(file.path)}`;
    }
    async read(file) {
      const text = await call('notes.read', { path: file.path });
      if (isMd(file)) contents.set(file.path, text);
      return text;
    }
    async cachedRead(file) {
      return contents.get(file.path) ?? this.read(file);
    }
    async readBinary() {
      unsupported('Reading images and other non-text files');
      throw new Error("Basalt plugins can't read non-text files yet.");
    }
    async create(path, data = '') {
      const p = checkPath(path);
      if (byPath.has(p)) throw new Error('File already exists.');
      const entry = await call('obsidian.create', { path: p, text: String(data) });
      const f = addFile(entry ?? { path: p, mtime: Date.now(), size: data.length });
      contents.set(p, String(data));
      if (isMd(f)) reindex(f, String(data));
      this.trigger('create', f);
      return f;
    }
    async createBinary() {
      unsupported('Writing images and other non-text files');
      throw new Error("Basalt plugins can't write non-text files yet.");
    }
    async createFolder(path) {
      const p = checkPath(path);
      if (byPath.has(p)) throw new Error('Folder already exists.');
      await call('obsidian.mkdir', { path: p });
      const f = addFolder(p);
      this.trigger('create', f);
      return f;
    }
    async modify(file, data) {
      const text = String(data);
      await call('obsidian.write', { path: file.path, text });
      noteWritten(file, text);
    }
    async modifyBinary() {
      return this.createBinary();
    }
    async append(file, data) {
      const before = await this.read(file);
      return this.modify(file, before + data);
    }
    async process(file, fn) {
      const before = await this.read(file);
      const after = fn(before);
      if (after !== before) await this.modify(file, after);
      return after;
    }
    async delete(file) {
      return this.trash(file, true);
    }
    async trash(file) {
      await call('obsidian.trash', { path: file.path });
      fileGone(file);
    }
    async rename(file, newPath) {
      const p = checkPath(newPath);
      if (p === file.path) return;
      await call('obsidian.rename', { from: file.path, to: p });
      fileMoved(file, p);
    }
    async copy(file, newPath) {
      if (file instanceof TFolder) throw new Error("Basalt plugins can't copy folders.");
      return this.create(newPath, await this.read(file));
    }
    getConfig(key) {
      const s = info.settings ?? {};
      switch (key) {
        case 'useMarkdownLinks':
          return s.links ? !s.links.useWikilinks : false;
        case 'newLinkFormat':
          return 'shortest';
        case 'attachmentFolderPath':
          return s.attachments?.folder ? s.attachments.folder : '/';
        case 'newFileLocation':
          return s.newNotes?.folder ? 'folder' : 'root';
        case 'newFileFolderPath':
          return s.newNotes?.folder ?? '';
        case 'alwaysUpdateLinks':
          return s.links?.updateOnRename ?? true;
        case 'tabSize':
          return 4;
        case 'useTab':
          return true;
        case 'showLineNumber':
        case 'livePreview':
          return true;
        case 'theme':
          return info.theme === 'light' ? 'moonstone' : 'obsidian';
        default:
          return undefined;
      }
    }
    setConfig() {}
    static recurseChildren(folder, cb) {
      for (const c of folder.children) {
        cb(c);
        if (c instanceof TFolder) Vault.recurseChildren(c, cb);
      }
    }
  }
  vault = new Vault();

  // Updates after a change, whoever made it.
  function noteWritten(file, text) {
    file.stat.mtime = Date.now();
    file.stat.size = text.length;
    const changed = contents.get(file.path) !== text;
    if (isMd(file)) contents.set(file.path, text);
    if (!changed) return;
    if (isMd(file)) reindex(file, text);
    vault.trigger('modify', file);
  }
  function fileGone(file) {
    if (!byPath.has(file.path)) return;
    const all = [file];
    if (file instanceof TFolder) Vault.recurseChildren(file, (c) => all.push(c));
    for (const f of all) {
      byPath.delete(f.path);
      contents.delete(f.path);
      if (isMd(f)) dropIndex(f);
    }
    detachFile(file);
    vault.trigger('delete', file);
  }
  function fileMoved(file, newPath) {
    if (byPath.get(newPath) === file) return;
    const oldPath = file.path;
    const all = [file];
    if (file instanceof TFolder) Vault.recurseChildren(file, (c) => all.push(c));
    detachFile(file);
    for (const f of all) {
      const from = f.path;
      const to = newPath + from.slice(oldPath.length);
      byPath.delete(from);
      f._setPath(to);
      byPath.set(to, f);
      if (contents.has(from)) {
        contents.set(to, contents.get(from));
        contents.delete(from);
      }
      if (isMd(f)) moveIndex(from, to);
    }
    attach(file);
    vault.trigger('rename', file, oldPath);
    for (const f of all) if (f !== file) vault.trigger('rename', f, oldPath + f.path.slice(newPath.length));
  }

  // DataAdapter: plain path access. Only the plugin's own folder (.obsidian/plugins/<id>/) and the
  // hive's notes are reachable, like the vault.
  class DataAdapter {
    getName() {
      return vault.getName();
    }
    _own(path) {
      const p = normalizePath(path);
      const dir = pluginDir();
      return p === dir || p.startsWith(dir + '/') ? p.slice(dir.length + 1) : null;
    }
    async exists(path) {
      const own = this._own(path);
      if (own !== null) return own === '' || (await call('obsidian.pluginFile', { op: 'exists', name: own }));
      return byPath.has(normalizePath(path));
    }
    async stat(path) {
      const f = vault.getAbstractFileByPath(path);
      if (!f) return null;
      return f instanceof TFile ? { type: 'file', ...f.stat } : { type: 'folder', ctime: 0, mtime: 0, size: 0 };
    }
    async read(path) {
      const own = this._own(path);
      if (own !== null) return call('obsidian.pluginFile', { op: 'read', name: own });
      const f = vault.getFileByPath(path);
      if (!f) throw new Error(`No such file: ${path}`);
      return vault.read(f);
    }
    async write(path, data) {
      const own = this._own(path);
      if (own !== null) return call('obsidian.pluginFile', { op: 'write', name: own, text: String(data) });
      const f = vault.getFileByPath(path);
      if (f) return vault.modify(f, data);
      await vault.create(path, data);
    }
    async append(path, data) {
      const before = (await this.exists(path)) ? await this.read(path) : '';
      return this.write(path, before + data);
    }
    async process(path, fn) {
      const after = fn(await this.read(path));
      await this.write(path, after);
      return after;
    }
    async list(path) {
      const own = this._own(path);
      if (own !== null) return { files: (await call('obsidian.pluginFile', { op: 'list', name: own })).map((n) => `${pluginDir()}/${n}`), folders: [] };
      const f = path === '' || path === '/' ? root : vault.getFolderByPath(path);
      if (!f) return { files: [], folders: [] };
      return { files: f.children.filter((c) => c instanceof TFile).map((c) => c.path), folders: f.children.filter((c) => c instanceof TFolder).map((c) => c.path) };
    }
    async mkdir(path) {
      if (this._own(path) !== null) return;
      if (!byPath.has(normalizePath(path))) await vault.createFolder(path);
    }
    async remove(path) {
      const own = this._own(path);
      if (own !== null) return call('obsidian.pluginFile', { op: 'remove', name: own });
      const f = vault.getAbstractFileByPath(path);
      if (f) await vault.trash(f);
    }
    async trashSystem(path) {
      await this.remove(path);
      return true;
    }
    async trashLocal(path) {
      return this.remove(path);
    }
    async rmdir(path) {
      return this.remove(path);
    }
    async rename(from, to) {
      const f = vault.getAbstractFileByPath(from);
      if (f) await vault.rename(f, to);
    }
    async copy(from, to) {
      await this.write(to, await this.read(from));
    }
    async readBinary() {
      return vault.readBinary();
    }
    async writeBinary() {
      return vault.createBinary();
    }
    getResourcePath(path) {
      return `basalt-plugin://hive/${encodeURI(normalizePath(path))}`;
    }
    getBasePath() {
      unsupported("The hive's location on disk");
      return '';
    }
    getFullPath(path) {
      unsupported("The hive's location on disk");
      return normalizePath(path);
    }
  }
  vault.adapter = new DataAdapter();
  class FileSystemAdapter extends DataAdapter {}
  class CapacitorAdapter extends DataAdapter {}

  // ---------- the metadata cache ----------
  const metaByPath = new Map(); // path → CachedMetadata
  const linksFrom = new Map(); // path → [linktext]
  const fileCacheInfo = new Map(); // path → { mtime, size, hash }

  class MetadataCache extends Events {
    constructor() {
      super();
      this.resolvedLinks = {};
      this.unresolvedLinks = {};
      this.initialized = false;
    }
    getFileCache(file) {
      return file ? (metaByPath.get(file.path) ?? null) : null;
    }
    getCache(path) {
      return metaByPath.get(normalizePath(path)) ?? null;
    }
    getFirstLinkpathDest(linkpath, sourcePath) {
      return resolveLink(linkpath, sourcePath);
    }
    fileToLinktext(file, sourcePath, omitMdExtension = true) {
      const name = omitMdExtension && file.extension === 'md' ? file.basename : file.name;
      const dest = resolveLink(name, sourcePath);
      if (dest === file) return name;
      return omitMdExtension && file.extension === 'md' ? file.path.slice(0, -3) : file.path;
    }
    getBacklinksForFile(file) {
      const data = new Map();
      for (const [src, links] of Object.entries(this.resolvedLinks)) {
        if (!links[file.path]) continue;
        const cache = metaByPath.get(src);
        const refs = [];
        iterateCacheRefs(cache, (r) => {
          if (resolveLink(getLinkpath(r.link), src) === file) refs.push(r);
        });
        data.set(src, refs);
      }
      return { data, keys: () => [...data.keys()], get: (k) => data.get(k) ?? null, count: () => data.size };
    }
    getTags() {
      const out = {};
      for (const cache of metaByPath.values()) for (const t of getAllTags(cache) ?? []) out[t] = (out[t] ?? 0) + 1;
      return out;
    }
    getLinkSuggestions() {
      return vault.getFiles().map((file) => ({ file, path: file.path }));
    }
    isUserIgnored() {
      return false;
    }
    getFrontmatterPropertyValuesForKey(key) {
      const out = new Set();
      for (const c of metaByPath.values()) for (const v of [c.frontmatter?.[key]].flat()) if (v != null) out.add(String(v));
      return [...out];
    }
    getAllPropertyInfos() {
      const out = {};
      for (const c of metaByPath.values())
        for (const [k, v] of Object.entries(c.frontmatter ?? {})) {
          const info2 = (out[k.toLowerCase()] ||= { name: k, type: Array.isArray(v) ? 'multitext' : typeof v === 'number' ? 'number' : typeof v === 'boolean' ? 'checkbox' : 'text', count: 0 });
          info2.count++;
        }
      return out;
    }
  }
  const metadataCache = new MetadataCache();

  function resolveLink(linkpath, sourcePath = '') {
    let lp = normalizePath(String(linkpath).split('#')[0]);
    if (!lp || lp === '/') return sourcePath ? vault.getFileByPath(sourcePath) : null;
    if (lp.startsWith('./') || lp.startsWith('../')) {
      const parts = (dirname(sourcePath) ? dirname(sourcePath).split('/') : []);
      for (const seg of lp.split('/')) {
        if (seg === '..') parts.pop();
        else if (seg !== '.') parts.push(seg);
      }
      lp = parts.join('/');
    }
    const direct = byPath.get(lp) ?? byPath.get(`${lp}.md`);
    if (direct instanceof TFile) return direct;
    const relative = dirname(sourcePath) ? byPath.get(`${dirname(sourcePath)}/${lp}`) ?? byPath.get(`${dirname(sourcePath)}/${lp}.md`) : null;
    if (relative instanceof TFile) return relative;
    const want = lp.toLowerCase();
    const wantMd = want.endsWith('.md') ? want : `${want}.md`;
    let best = null;
    for (const f of byPath.values()) {
      if (!(f instanceof TFile)) continue;
      const p = f.path.toLowerCase();
      if (p === want || p === wantMd || p.endsWith(`/${want}`) || p.endsWith(`/${wantMd}`)) {
        if (!best || f.path.length < best.path.length) best = f;
      }
    }
    return best;
  }

  function linkTexts(cache) {
    const out = [];
    iterateCacheRefs(cache, (r) => {
      out.push(getLinkpath(r.link));
    });
    return out;
  }
  function recomputeLinks(path) {
    const resolved = {};
    const unresolved = {};
    for (const lp of linksFrom.get(path) ?? []) {
      const dest = resolveLink(lp, path);
      if (dest) resolved[dest.path] = (resolved[dest.path] ?? 0) + 1;
      else if (lp) unresolved[lp] = (unresolved[lp] ?? 0) + 1;
    }
    metadataCache.resolvedLinks[path] = resolved;
    metadataCache.unresolvedLinks[path] = unresolved;
  }
  function hashText(text) {
    let h = 5381;
    for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
    return (h >>> 0).toString(16);
  }
  function reindex(file, text, quiet) {
    const cache = computeMetadata(text);
    metaByPath.set(file.path, cache);
    fileCacheInfo.set(file.path, { mtime: file.stat.mtime, size: file.stat.size, hash: hashText(text) });
    linksFrom.set(file.path, linkTexts(cache));
    recomputeLinks(file.path);
    if (!quiet) {
      metadataCache.trigger('changed', file, text, cache);
      metadataCache.trigger('resolve', file);
      metadataCache.trigger('resolved');
    }
  }
  function dropIndex(file) {
    const cache = metaByPath.get(file.path);
    metaByPath.delete(file.path);
    linksFrom.delete(file.path);
    fileCacheInfo.delete(file.path);
    delete metadataCache.resolvedLinks[file.path];
    delete metadataCache.unresolvedLinks[file.path];
    metadataCache.trigger('deleted', file, cache);
    relinkAll();
  }
  function moveIndex(from, to) {
    for (const m of [metaByPath, linksFrom, fileCacheInfo]) {
      if (m.has(from)) {
        m.set(to, m.get(from));
        m.delete(from);
      }
    }
    delete metadataCache.resolvedLinks[from];
    delete metadataCache.unresolvedLinks[from];
    relinkAll();
  }
  const relinkAll = debounce(() => {
    for (const p of linksFrom.keys()) recomputeLinks(p);
    metadataCache.trigger('resolved');
  }, 50, true);

  /** Reads every note once, like Obsidian does when a vault opens, to fill the metadata cache. */
  async function indexAll() {
    const files = vault.getMarkdownFiles();
    for (let i = 0; i < files.length; i += 100) {
      const batch = files.slice(i, i + 100);
      const texts = await call('obsidian.readMany', { paths: batch.map((f) => f.path) });
      for (const f of batch) {
        const text = texts?.[f.path];
        if (typeof text !== 'string') continue;
        contents.set(f.path, text);
        reindex(f, text, true);
      }
    }
    for (const p of linksFrom.keys()) recomputeLinks(p);
    metadataCache.initialized = true;
    metadataCache.trigger('resolved');
  }

  /** Changes Basalt saw on disk (made by the person, another plugin or another app). */
  async function applyHiveChanges(changes) {
    for (const c of changes) {
      if (c.path.split('/').some((s) => s.startsWith('.'))) continue;
      if (c.type === 'rename') {
        const f = byPath.get(c.oldPath);
        if (f) fileMoved(f, c.path);
        continue;
      }
      if (c.type === 'delete') {
        const f = byPath.get(c.path);
        if (f) fileGone(f);
        continue;
      }
      if (c.kind === 'folder') {
        if (!byPath.has(c.path)) vault.trigger('create', addFolder(c.path));
        continue;
      }
      const known = byPath.get(c.path);
      const f = addFile(c);
      if (!known) {
        if (isMd(f)) {
          const text = await call('notes.read', { path: f.path }).catch(() => null);
          if (typeof text === 'string') {
            contents.set(f.path, text);
            reindex(f, text);
          }
        }
        vault.trigger('create', f);
      } else if (isMd(f)) {
        const text = await call('notes.read', { path: f.path }).catch(() => null);
        if (typeof text === 'string') noteWritten(f, text);
      } else vault.trigger('modify', f);
    }
  }

  // ---------- the file manager ----------
  class FileManager {
    getNewFileParent(sourcePath) {
      const s = info.settings ?? {};
      if (s.newNotes?.folder) return vault.getFolderByPath(s.newNotes.folder) ?? root;
      if (sourcePath) return vault.getFileByPath(sourcePath)?.parent ?? root;
      return root;
    }
    async renameFile(file, newPath) {
      await vault.rename(file, newPath);
    }
    async trashFile(file) {
      await vault.trash(file);
    }
    generateMarkdownLink(file, sourcePath, subpath = '', alias = '') {
      const md = vault.getConfig('useMarkdownLinks');
      const text = metadataCache.fileToLinktext(file, sourcePath, !md);
      if (md) {
        const target = encodeURI(file.path) + (subpath ? `#${encodeURI(subpath.replace(/^#/, ''))}` : '');
        return `${file.extension === 'md' ? '' : '!'}[${alias || file.basename}](${target})`.replace(/^!/, file.extension === 'md' ? '' : '!');
      }
      return `[[${text}${subpath}${alias ? `|${alias}` : ''}]]`;
    }
    async processFrontMatter(file, fn) {
      await vault.process(file, (text) => {
        const fm = frontMatterInfo(text);
        const data = fm.exists ? parseYaml(fm.frontmatter) : {};
        fn(data);
        const yaml = stringifyYaml(data);
        const body = fm.exists ? text.slice(fm.contentStart) : text;
        if (!yaml.trim() && !fm.exists) return text;
        return `---\n${yaml}---\n${body}`;
      });
    }
    async getAvailablePathForAttachment(name) {
      const folder = info.settings?.attachments?.folder || '';
      return availablePath(folder ? `${folder}/${name}` : name);
    }
    promptForDeletion(file) {
      return vault.trash(file);
    }
    promptForFileRename() {
      unsupported('Asking to rename a file');
    }
    async createNewMarkdownFile(folder, name = 'Untitled', text = '') {
      const base = folder && !folder.isRoot() ? `${folder.path}/` : '';
      return vault.create(availablePath(`${base}${name}.md`), text);
    }
  }
  function availablePath(path) {
    if (!byPath.has(path)) return path;
    const ext = extOf(path);
    const stem = ext ? path.slice(0, -(ext.length + 1)) : path;
    for (let i = 1; ; i++) {
      const p = `${stem} ${i}${ext ? `.${ext}` : ''}`;
      if (!byPath.has(p)) return p;
    }
  }
  vault.getAvailablePath = (stem, ext) => availablePath(ext ? `${stem}.${ext}` : stem);

  // ---------- the editor (a copy of the open note that Basalt keeps up to date) ----------
  const posCmp = (a, b) => a.line - b.line || a.ch - b.ch;
  class Editor {
    constructor(doc) {
      this._doc = doc; // { path, text, sel: [{ anchor, head }] } (offsets)
      this.cm = stub('CodeMirror');
    }
    get _text() {
      return this._doc.text;
    }
    _lines() {
      return this._doc.text.split('\n');
    }
    _clampOff(o) {
      return Math.max(0, Math.min(this._doc.text.length, o | 0));
    }
    posToOffset(pos) {
      const lines = this._lines();
      const line = Math.max(0, Math.min(lines.length - 1, pos.line | 0));
      let off = 0;
      for (let i = 0; i < line; i++) off += lines[i].length + 1;
      return off + Math.max(0, Math.min(lines[line].length, pos.ch | 0));
    }
    offsetToPos(offset) {
      const o = this._clampOff(offset);
      const before = this._doc.text.slice(0, o);
      const line = before.split('\n').length - 1;
      return { line, ch: o - (before.lastIndexOf('\n') + 1) };
    }
    getDoc() {
      return this;
    }
    refresh() {}
    getValue() {
      return this._doc.text;
    }
    setValue(text) {
      this._change(0, this._doc.text.length, String(text));
    }
    lineCount() {
      return this._lines().length;
    }
    lastLine() {
      return this.lineCount() - 1;
    }
    getLine(n) {
      return this._lines()[n] ?? '';
    }
    setLine(n, text) {
      this.replaceRange(text, { line: n, ch: 0 }, { line: n, ch: this.getLine(n).length });
    }
    getRange(from, to) {
      const a = this.posToOffset(from);
      const b = this.posToOffset(to);
      return this._doc.text.slice(Math.min(a, b), Math.max(a, b));
    }
    replaceRange(text, from, to, origin) {
      const a = this.posToOffset(from);
      const b = to ? this.posToOffset(to) : a;
      this._change(Math.min(a, b), Math.max(a, b), String(text));
      void origin;
    }
    _change(from, to, insert, keepSel) {
      const doc = this._doc;
      doc.text = doc.text.slice(0, from) + insert + doc.text.slice(to);
      if (!keepSel) {
        const delta = insert.length - (to - from);
        const map = (o) => (o <= from ? o : o >= to ? o + delta : from + insert.length);
        doc.sel = doc.sel.map((r) => ({ anchor: map(r.anchor), head: map(r.head) }));
      }
      queueEditorSync(this);
    }
    listSelections() {
      return this._doc.sel.map((r) => ({ anchor: this.offsetToPos(r.anchor), head: this.offsetToPos(r.head) }));
    }
    getCursor(which = 'head') {
      const r = this._doc.sel[0] ?? { anchor: 0, head: 0 };
      const off = which === 'from' ? Math.min(r.anchor, r.head) : which === 'to' ? Math.max(r.anchor, r.head) : which === 'anchor' ? r.anchor : r.head;
      return this.offsetToPos(off);
    }
    somethingSelected() {
      return this._doc.sel.some((r) => r.anchor !== r.head);
    }
    getSelection() {
      const r = this._doc.sel[0];
      return r ? this._doc.text.slice(Math.min(r.anchor, r.head), Math.max(r.anchor, r.head)) : '';
    }
    replaceSelection(text) {
      const r = this._doc.sel[0] ?? { anchor: 0, head: 0 };
      const from = Math.min(r.anchor, r.head);
      const to = Math.max(r.anchor, r.head);
      this._change(from, to, String(text), true);
      const end = from + String(text).length;
      this._doc.sel = [{ anchor: end, head: end }];
      queueEditorSync(this);
    }
    setCursor(pos, ch) {
      const p = typeof pos === 'number' ? { line: pos, ch: ch ?? 0 } : pos;
      const o = this.posToOffset(p);
      this._doc.sel = [{ anchor: o, head: o }];
      queueEditorSync(this);
    }
    setSelection(anchor, head) {
      this._doc.sel = [{ anchor: this.posToOffset(anchor), head: this.posToOffset(head ?? anchor) }];
      queueEditorSync(this);
    }
    setSelections(ranges, main) {
      const list = ranges.map((r) => ({ anchor: this.posToOffset(r.anchor), head: this.posToOffset(r.head ?? r.anchor) }));
      if (typeof main === 'number' && list[main]) list.unshift(...list.splice(main, 1));
      if (list.length) this._doc.sel = list;
      queueEditorSync(this);
    }
    transaction(tx) {
      const changes = [...(tx.changes ?? [])].map((c) => ({ from: this.posToOffset(c.from), to: this.posToOffset(c.to ?? c.from), text: c.text ?? '' }));
      // Apply from the end, so earlier offsets stay right (all changes refer to the old text).
      changes.sort((a, b) => b.from - a.from);
      for (const c of changes) this._change(c.from, c.to, c.text);
      if (tx.selection) this.setSelection(tx.selection.from, tx.selection.to ?? tx.selection.from);
      if (tx.selections) this.setSelections(tx.selections.map((s) => ({ anchor: s.from, head: s.to ?? s.from })));
    }
    processLines(read, write, ignoreEmpty) {
      const lines = this._lines();
      const results = lines.map((l, i) => read(i, l));
      for (let i = lines.length - 1; i >= 0; i--) {
        if (ignoreEmpty && !lines[i]) continue;
        const ch = write(i, lines[i], results[i]);
        if (ch) this.replaceRange(ch.text, ch.from, ch.to ?? ch.from);
      }
    }
    wordAt(pos) {
      const line = this.getLine(pos.line);
      let a = pos.ch;
      let b = pos.ch;
      while (a > 0 && /[\p{L}\p{N}_]/u.test(line[a - 1])) a--;
      while (b < line.length && /[\p{L}\p{N}_]/u.test(line[b])) b++;
      return a === b ? null : { from: { line: pos.line, ch: a }, to: { line: pos.line, ch: b } };
    }
    focus() {}
    blur() {}
    hasFocus() {
      return false;
    }
    scrollIntoView() {}
    scrollTo() {}
    getScrollInfo() {
      return { top: 0, left: 0 };
    }
    cursorCoords() {
      return null;
    }
    coordsAtPos() {
      return null;
    }
    posAtCoords() {
      return null;
    }
    undo() {
      call('obsidian.editor.exec', { command: 'undo' }).catch(noop);
    }
    redo() {
      call('obsidian.editor.exec', { command: 'redo' }).catch(noop);
    }
    exec(command) {
      if (command === 'undo' || command === 'redo') return this[command]();
      unsupported('Some editor actions');
    }
    fold() {
      unsupported('Folding in the editor');
    }
    unfold() {}
    getAllFoldedLines() {
      return [];
    }
  }

  // Edits go back to Basalt as one change against the text Basalt last sent.
  let syncTimer = 0;
  let syncing = null;
  function queueEditorSync(editor) {
    syncing = editor;
    if (!syncTimer) syncTimer = setTimeout(flushEditorSync, 0);
  }
  function flushEditorSync() {
    syncTimer = 0;
    const editor = syncing;
    syncing = null;
    if (!editor) return Promise.resolve();
    const doc = editor._doc;
    const base = doc.base;
    const text = doc.text;
    let from = 0;
    while (from < base.length && from < text.length && base[from] === text[from]) from++;
    let endBase = base.length;
    let endText = text.length;
    while (endBase > from && endText > from && base[endBase - 1] === text[endText - 1]) {
      endBase--;
      endText--;
    }
    const change = base === text ? null : { from, to: endBase, insert: text.slice(from, endText) };
    doc.base = text;
    const p = call('obsidian.editor.apply', { path: doc.path, baseHash: hashText(base), change, selection: doc.sel }).catch((err) => {
      // The note changed under us: take Basalt's copy again.
      toastError(err);
    });
    const file = vault.getFileByPath(doc.path);
    if (file && change) noteWritten(file, text);
    return p;
  }

  // ---------- views and leaves ----------
  const viewFactories = new Map(); // type → factory
  const viewRoot = document.createElement('div');
  viewRoot.className = 'basalt-obsidian-views workspace-split mod-right-split';

  class View extends Component {
    constructor(leaf) {
      super();
      this.app = app;
      this.leaf = leaf;
      this.icon = '';
      this.navigation = false;
      this.containerEl = createDiv({ cls: 'workspace-leaf-content' });
      this.headerEl = this.containerEl.createDiv({ cls: 'view-header' });
      this.titleEl = this.headerEl.createDiv({ cls: 'view-header-title' });
      this.actionsEl = this.headerEl.createDiv({ cls: 'view-actions' });
      this.contentEl = this.containerEl.createDiv({ cls: 'view-content' });
      this.scope = null;
    }
    getViewType() {
      return '';
    }
    getDisplayText() {
      return '';
    }
    getIcon() {
      return this.icon;
    }
    getState() {
      return {};
    }
    async setState() {}
    getEphemeralState() {
      return {};
    }
    setEphemeralState() {}
    async onOpen() {}
    async onClose() {}
    onResize() {}
    onPaneMenu() {}
    onHeaderMenu() {}
    addAction(icon, title, callback) {
      const el = this.actionsEl.createEl('a', { cls: 'view-action clickable-icon', attr: { 'aria-label': title } });
      setIcon(el, icon);
      el.addEventListener('click', callback);
      return el;
    }
  }
  class ItemView extends View {}
  class EmptyView extends View {
    getViewType() {
      return 'empty';
    }
  }
  class FileView extends ItemView {
    constructor(leaf) {
      super(leaf);
      this.file = null;
      this.allowNoFile = false;
    }
    getDisplayText() {
      return this.file?.basename ?? '';
    }
    canAcceptExtension() {
      return false;
    }
    async onLoadFile() {}
    async onUnloadFile() {}
    async onRename() {}
  }
  class EditableFileView extends FileView {}
  class TextFileView extends EditableFileView {
    constructor(leaf) {
      super(leaf);
      this.data = '';
      this.requestSave = debounce(() => this.save(), 2000, true);
    }
    async save() {
      if (this.file) await vault.modify(this.file, this.getViewData());
    }
    getViewData() {
      return this.data;
    }
    setViewData() {}
    clear() {}
  }
  class MarkdownView extends TextFileView {
    constructor(leaf, doc) {
      super(leaf);
      this.editor = new Editor(doc);
      this.currentMode = { type: 'source', get: () => this.editor.getValue(), set: (t) => this.editor.setValue(t) };
      this.previewMode = stub('Reading view');
      this.sourceMode = { cmEditor: this.editor.cm };
      this.hoverPopover = null;
      this.file = vault.getFileByPath(doc.path);
    }
    get data() {
      return this.editor?.getValue() ?? '';
    }
    set data(_v) {}
    getViewType() {
      return 'markdown';
    }
    getMode() {
      return 'source';
    }
    getViewData() {
      return this.editor.getValue();
    }
    setViewData(text) {
      this.editor.setValue(text);
    }
    showSearch() {}
    getState() {
      return { file: this.file?.path, mode: 'source', source: false };
    }
  }

  class WorkspaceItem extends Events {}
  class WorkspaceSplit extends WorkspaceItem {
    constructor() {
      super();
      this.children = [];
      this.containerEl = createDiv();
      this.collapsed = false;
    }
    expand() {}
    collapse() {}
    toggle() {}
  }
  class WorkspaceRoot extends WorkspaceSplit {}
  class WorkspaceSidedock extends WorkspaceSplit {}
  class WorkspaceTabs extends WorkspaceSplit {}
  const rootSplit = new WorkspaceRoot();
  const rightSplit = new WorkspaceSidedock();
  const leftSplit = new WorkspaceSidedock();

  class WorkspaceLeaf extends WorkspaceItem {
    constructor(parent, kind) {
      super();
      this.app = app;
      this.parent = parent;
      this.kind = kind; // 'main' (Basalt's editor) or 'side' (a plugin view)
      this.view = new EmptyView(this);
      this.containerEl = this.view.containerEl;
      this.tabHeaderEl = createDiv();
      this.tabHeaderInnerIconEl = createDiv();
      this.tabHeaderInnerTitleEl = createDiv();
      this.pinned = false;
      this.working = false;
      this.width = 300;
      this.height = 400;
    }
    getRoot() {
      return this.kind === 'main' ? rootSplit : this.parent;
    }
    getContainer() {
      return this.getRoot();
    }
    getDisplayText() {
      return this.view?.getDisplayText?.() ?? '';
    }
    getIcon() {
      return this.view?.getIcon?.() ?? '';
    }
    getViewState() {
      return { type: this.view.getViewType(), state: this.view.getState(), active: workspace.activeLeaf === this, pinned: this.pinned };
    }
    getEphemeralState() {
      return {};
    }
    setEphemeralState(state) {
      if (this.kind === 'main' && state && typeof state.line === 'number' && workspace._main?.view?.editor) workspace._main.view.editor.setCursor(state.line, 0);
    }
    isDeferred() {
      return false;
    }
    async loadIfDeferred() {}
    setPinned(p) {
      this.pinned = !!p;
    }
    togglePinned() {
      this.pinned = !this.pinned;
    }
    setGroup() {}
    setGroupMember() {}
    onResize() {}
    async openFile(file, openState) {
      await call('obsidian.open', { path: file.path, newLeaf: this._newLeaf ?? false, line: openState?.eState?.line });
    }
    async open(view) {
      return this._show(view);
    }
    async setViewState(state, eState) {
      const type = state?.type;
      if (type === 'markdown' || (!viewFactories.has(type) && state?.state?.file)) {
        if (state.state?.file) await call('obsidian.open', { path: state.state.file, newLeaf: this._newLeaf ?? false, line: eState?.line });
        return;
      }
      if (type === 'empty' || !type) return;
      const factory = viewFactories.get(type);
      if (!factory) {
        unsupported(`Views of other plugins (${type})`);
        return;
      }
      const view = factory(this);
      await this._show(view);
      if (state.state) await view.setState(state.state, { history: false });
      if (state.active) workspace.setActiveLeaf(this);
    }
    async _show(view) {
      if (this.view && this.view !== view) {
        try {
          await this.view.onClose();
        } catch (err) {
          console.error(err);
        }
        this.view.unload();
        this.view.containerEl.remove();
      }
      if (this.kind === 'main') this.kind = 'side';
      this.view = view;
      this.containerEl = view.containerEl;
      view.titleEl.setText(view.getDisplayText());
      sideLeaves.add(this);
      viewRoot.appendChild(view.containerEl);
      view.load();
      await view.onOpen();
      shownLeaf = this;
      layoutViews();
      workspace.trigger('layout-change');
    }
    detach() {
      if (!sideLeaves.has(this)) return;
      sideLeaves.delete(this);
      Promise.resolve(this.view.onClose())
        .catch(console.error)
        .finally(() => {
          this.view.unload();
          this.view.containerEl.remove();
        });
      if (shownLeaf === this) shownLeaf = [...sideLeaves].pop() ?? null;
      layoutViews();
      workspace.trigger('layout-change');
    }
  }

  const sideLeaves = new Set();
  let shownLeaf = null;
  /** Shows one plugin view at a time; Basalt puts it in the right sidebar. */
  function layoutViews() {
    for (const leaf of sideLeaves) leaf.view.containerEl.toggle(leaf === shownLeaf);
    display.view = shownLeaf ? { title: shownLeaf.getDisplayText() || manifest().name, icon: shownLeaf.getIcon() } : null;
    updateDisplay();
  }

  // Where this frame is shown: hidden, over a slot in Basalt's window, or full window for a modal.
  const display = { view: null, modal: 0, mode: 'hidden' };
  const settingsRoot = document.createElement('div');
  settingsRoot.className = 'basalt-obsidian-settings vertical-tab-content';
  const modalRoot = document.createElement('div');
  modalRoot.className = 'basalt-obsidian-modals';
  let lastSent = '';
  function updateDisplay() {
    const want = { modal: display.modal > 0, view: display.view };
    const key = JSON.stringify(want);
    if (key === lastSent) return;
    lastSent = key;
    call('obsidian.display', want).catch(noop);
  }
  function setMode(mode) {
    const before = display.mode;
    display.mode = mode;
    document.body.dataset.mode = mode;
    if (before !== 'settings' && mode === 'settings') openSettings();
    if (before === 'settings' && mode !== 'settings' && mode !== 'modal') closeSettings();
    if (mode === 'view') for (const leaf of sideLeaves) leaf.view.onResize?.();
  }

  // ---------- the workspace ----------
  class Workspace extends Events {
    constructor() {
      super();
      this.layoutReady = false;
      this._main = null; // the leaf for the open note
      this.activeLeaf = null;
      this.rootSplit = rootSplit;
      this.rightSplit = rightSplit;
      this.leftSplit = leftSplit;
      this.leftRibbon = stub('Ribbon');
      this.rightRibbon = stub('Ribbon');
      this.floatingSplit = new WorkspaceSplit();
      this.containerEl = createDiv();
      this.requestSaveLayout = debounce(noop, 100);
      this.editorSuggest = { suggests: [] };
    }
    on(name, callback, ctx) {
      if (name === 'file-menu' || name === 'editor-menu' || name === 'files-menu' || name === 'url-menu') unsupported('Items in file and editor menus');
      if (name === 'editor-paste' || name === 'editor-drop') unsupported('Handling paste and drop in the editor');
      return super.on(name, callback, ctx);
    }
    onLayoutReady(cb) {
      if (this.layoutReady) setTimeout(cb, 0);
      else this.on('basalt:layout-ready', cb);
    }
    get activeEditor() {
      const v = this._main?.view;
      return v instanceof MarkdownView ? { editor: v.editor, file: v.file, app } : null;
    }
    getActiveFile() {
      if (this.activeLeaf && this.activeLeaf !== this._main && this.activeLeaf.view?.file) return this.activeLeaf.view.file;
      const v = this._main?.view;
      return v?.file ?? activeOther ?? null;
    }
    getActiveViewOfType(type) {
      const v = this.activeLeaf?.view ?? this._main?.view;
      if (v instanceof type) return v;
      if (this._main?.view instanceof type) return this._main.view;
      return null;
    }
    getMostRecentLeaf() {
      return this._main ?? this.getLeaf();
    }
    getLeaf(newLeaf) {
      if (!newLeaf && this._main) return this._main;
      const leaf = new WorkspaceLeaf(rootSplit, 'main');
      leaf._newLeaf = !!newLeaf;
      return leaf;
    }
    getUnpinnedLeaf() {
      return this.getLeaf(false);
    }
    createLeafBySplit() {
      return this.getLeaf('split');
    }
    splitActiveLeaf() {
      return this.getLeaf('split');
    }
    duplicateLeaf(leaf) {
      return Promise.resolve(leaf);
    }
    getRightLeaf() {
      return new WorkspaceLeaf(rightSplit, 'side');
    }
    getLeftLeaf() {
      return new WorkspaceLeaf(leftSplit, 'side');
    }
    ensureSideLeaf(type, side, options) {
      const found = this.getLeavesOfType(type)[0];
      if (found) {
        if (options?.reveal) this.revealLeaf(found);
        return Promise.resolve(found);
      }
      const leaf = side === 'left' ? this.getLeftLeaf() : this.getRightLeaf();
      return leaf.setViewState({ type, active: options?.active, state: options?.state }).then(() => leaf);
    }
    createLeafInParent(parent) {
      return new WorkspaceLeaf(parent, 'side');
    }
    getLeavesOfType(type) {
      const out = [...sideLeaves].filter((l) => l.view.getViewType() === type);
      if (type === 'markdown' && this._main?.view instanceof MarkdownView) out.unshift(this._main);
      return out;
    }
    detachLeavesOfType(type) {
      for (const l of this.getLeavesOfType(type)) if (l !== this._main) l.detach();
    }
    iterateAllLeaves(cb) {
      if (this._main) cb(this._main);
      for (const l of [...sideLeaves]) cb(l);
    }
    iterateRootLeaves(cb) {
      if (this._main) cb(this._main);
    }
    iterateLeaves(split, cb) {
      this.iterateAllLeaves(typeof split === 'function' ? split : cb);
    }
    getGroupLeaves() {
      return [];
    }
    setActiveLeaf(leaf, opts) {
      if (!leaf) return;
      const before = this.activeLeaf;
      this.activeLeaf = leaf;
      if (sideLeaves.has(leaf)) {
        shownLeaf = leaf;
        layoutViews();
      }
      if (before !== leaf) this.trigger('active-leaf-change', leaf);
      void opts;
    }
    revealLeaf(leaf) {
      if (sideLeaves.has(leaf)) {
        shownLeaf = leaf;
        layoutViews();
        call('obsidian.reveal', {}).catch(noop);
      }
      return Promise.resolve();
    }
    async openLinkText(linktext, sourcePath = '', newLeaf, openState) {
      const { path, subpath } = parseLinktext(linktext);
      await call('obsidian.open', { link: path, subpath, sourcePath, newLeaf: !!newLeaf, line: openState?.eState?.line });
    }
    async openPopoutLeaf() {
      return this.getLeaf('window');
    }
    moveLeafToPopout(leaf) {
      return leaf;
    }
    getLayout() {
      return {};
    }
    async changeLayout() {}
    registerHoverLinkSource() {}
    unregisterHoverLinkSource() {}
    registerEditorExtension() {
      unsupported('Editor extensions');
    }
    updateOptions() {}
    getLastOpenFiles() {
      return recentFiles.slice(0, 10);
    }
    setActiveLeafPath() {}
    getActiveLeafOfViewType(type) {
      return this.getLeavesOfType(type)[0] ?? null;
    }
  }
  const workspace = new Workspace();
  let activeOther = null; // an open file that isn't a Markdown note
  const recentFiles = [];

  /** Basalt opened another file, or none. */
  function fileOpened(data) {
    const file = data?.path ? vault.getFileByPath(data.path) : null;
    if (file) {
      recentFiles.remove(file.path);
      recentFiles.unshift(file.path);
    }
    if (file && isMd(file) && typeof data.text === 'string') {
      const doc = { path: file.path, text: data.text, base: data.text, sel: data.selection?.length ? data.selection : [{ anchor: 0, head: 0 }] };
      const leaf = workspace._main ?? new WorkspaceLeaf(rootSplit, 'main');
      leaf.kind = 'main';
      leaf.view = new MarkdownView(leaf, doc);
      leaf.containerEl = leaf.view.containerEl;
      workspace._main = leaf;
      activeOther = null;
    } else {
      activeOther = file;
      if (workspace._main) workspace._main.view = new EmptyView(workspace._main);
    }
    if (!workspace._main) workspace._main = new WorkspaceLeaf(rootSplit, 'main');
    const before = workspace.activeLeaf;
    workspace.activeLeaf = workspace._main;
    if (workspace.layoutReady) {
      if (before !== workspace._main) workspace.trigger('active-leaf-change', workspace._main);
      workspace.trigger('file-open', file);
      workspace.trigger('active-leaf-change', workspace._main);
      workspace.trigger('layout-change');
    }
  }
  /** The person typed in the open note, or moved the cursor. */
  function editorChanged(data) {
    const view = workspace._main?.view;
    if (!(view instanceof MarkdownView) || view.editor._doc.path !== data.path) return;
    const doc = view.editor._doc;
    if (syncTimer) return; // our own edit is on its way; Basalt sends the result next
    const textChanged = typeof data.text === 'string' && data.text !== doc.text;
    if (typeof data.text === 'string') {
      doc.text = data.text;
      doc.base = data.text;
    }
    if (data.selection?.length) doc.sel = data.selection;
    if (textChanged) {
      const file = view.file;
      if (file) noteWritten(file, data.text);
      workspace.trigger('editor-change', view.editor, view);
    }
  }

  // ---------- icons (Lucide, the set Obsidian uses; ISC license, see shim.css) ----------
  const LUCIDE = __LUCIDE_ICONS__;
  const ICON_ALIAS = __LUCIDE_ALIASES__;
  const customIcons = new Map();
  function iconSvg(id) {
    const name = String(id ?? '').replace(/^lucide-/, '');
    if (customIcons.has(id)) return { body: customIcons.get(id), box: '0 0 100 100', custom: true };
    const key = LUCIDE[name] ? name : ICON_ALIAS[name];
    if (key && LUCIDE[key]) return { body: LUCIDE[key], box: '0 0 24 24' };
    return null;
  }
  function getIcon(id) {
    const found = iconSvg(id);
    if (!found) return null;
    const tpl = document.createElement('template');
    tpl.innerHTML = found.custom
      ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${found.box}" width="100%" height="100%" fill="currentColor" class="svg-icon ${esc(id)}">${found.body}</svg>`
      : `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${found.box}" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="svg-icon lucide-${esc(String(id).replace(/^lucide-/, ''))}">${found.body}</svg>`;
    return tpl.content.firstChild;
  }
  function setIcon(el, id) {
    if (!el) return;
    el.empty();
    const svg = getIcon(id);
    if (svg) el.appendChild(svg);
  }
  const addIcon = (id, svg) => customIcons.set(id, String(svg));
  const removeIcon = (id) => customIcons.delete(id);
  const getIconIds = () => [...Object.keys(LUCIDE).map((n) => `lucide-${n}`), ...customIcons.keys()];
  function setTooltip(el, text) {
    if (!el) return;
    if (text) el.setAttribute('aria-label', text);
    else el.removeAttribute('aria-label');
    el.setAttribute('title', text ?? '');
  }
  def(Element.prototype, 'setTooltip', function (text) {
    setTooltip(this, text);
  });

  // ---------- keys ----------
  const isMac = () => info.platform === 'darwin';
  class Scope {
    constructor(parent) {
      this.parent = parent;
      this.keys = [];
    }
    register(modifiers, key, func) {
      const h = { scope: this, modifiers: modifiers ?? [], key: key == null ? null : String(key), func };
      this.keys.push(h);
      return h;
    }
    unregister(h) {
      this.keys.remove(h);
    }
    handle(evt) {
      for (const h of [...this.keys].reverse()) {
        if (h.key !== null && h.key.toLowerCase() !== evt.key.toLowerCase()) continue;
        if (h.modifiers !== null && !Keymap.matchModifiers(evt, h.modifiers)) continue;
        const r = h.func(evt, { modifiers: Keymap.compileModifiers(evt), key: evt.key, vkey: evt.key });
        if (r === false) {
          evt.preventDefault();
          return true;
        }
      }
      return this.parent ? this.parent.handle(evt) : false;
    }
  }
  const scopes = [];
  const Keymap = {
    isModEvent(evt) {
      if (!evt) return false;
      if ((isMac() ? evt.metaKey : evt.ctrlKey) && evt.altKey) return 'split';
      if (isMac() ? evt.metaKey : evt.ctrlKey) return 'tab';
      if (evt.button === 1) return 'tab';
      return false;
    },
    isModifier(evt, m) {
      if (!evt) return false;
      if (m === 'Mod') return isMac() ? evt.metaKey : evt.ctrlKey;
      return { Ctrl: evt.ctrlKey, Meta: evt.metaKey, Shift: evt.shiftKey, Alt: evt.altKey }[m] ?? false;
    },
    compileModifiers(evt) {
      return ['Mod', 'Ctrl', 'Meta', 'Shift', 'Alt'].filter((m) => (m === 'Ctrl' || m === 'Meta' ? evt[`${m.toLowerCase()}Key`] && !Keymap.isModifier(evt, 'Mod') : Keymap.isModifier(evt, m))).join(',');
    },
    matchModifiers(evt, mods) {
      const want = new Set(mods);
      const mod = isMac() ? 'metaKey' : 'ctrlKey';
      const has = { Mod: evt[mod], Shift: evt.shiftKey, Alt: evt.altKey, Ctrl: isMac() ? evt.ctrlKey : false, Meta: isMac() ? false : evt.metaKey };
      return Object.entries(has).every(([k, v]) => !!v === want.has(k));
    },
    pushScope(s) {
      scopes.push(s);
    },
    popScope(s) {
      scopes.remove(s);
    },
  };
  document.addEventListener('keydown', (evt) => {
    const top = scopes[scopes.length - 1];
    if (top && top.handle(evt)) return;
    if (evt.key === 'Escape' && openModals.length) {
      evt.preventDefault();
      openModals[openModals.length - 1].close();
    }
  });

  // ---------- notices ----------
  class Notice {
    constructor(message, duration) {
      this.noticeEl = createDiv({ cls: 'notice' });
      this.containerEl = this.noticeEl;
      this.messageEl = this.noticeEl;
      this.setMessage(message);
      void duration;
    }
    setMessage(message) {
      const text = message instanceof Node ? message.textContent : String(message ?? '');
      this.noticeEl.setText(text);
      if (text.trim()) call('ui.toast', { message: text.trim().slice(0, 300) }).catch(noop);
      return this;
    }
    hide() {}
  }

  // ---------- modals ----------
  const openModals = [];
  class Modal {
    constructor(appArg) {
      this.app = appArg ?? app;
      this.scope = new Scope();
      this.containerEl = createDiv({ cls: 'modal-container mod-dim' });
      this.bgEl = this.containerEl.createDiv({ cls: 'modal-bg' });
      this.modalEl = this.containerEl.createDiv({ cls: 'modal' });
      this.closeButtonEl = this.modalEl.createDiv({ cls: 'modal-close-button' });
      this.headerEl = this.modalEl.createDiv({ cls: 'modal-header' });
      this.titleEl = this.headerEl.createDiv({ cls: 'modal-title' });
      this.contentEl = this.modalEl.createDiv({ cls: 'modal-content' });
      this.shouldRestoreSelection = true;
      this._open = false;
      this.closeButtonEl.addEventListener('click', () => this.close());
      this.bgEl.addEventListener('click', () => this.close());
    }
    open() {
      if (this._open) return;
      this._open = true;
      modalRoot.appendChild(this.containerEl);
      openModals.push(this);
      Keymap.pushScope(this.scope);
      display.modal++;
      updateDisplay();
      try {
        const r = this.onOpen();
        if (r?.catch) r.catch(toastError);
      } catch (err) {
        toastError(err);
      }
      setTimeout(() => (this.modalEl.querySelector('input,textarea,select,button') ?? this.modalEl).focus?.(), 30);
    }
    close() {
      if (!this._open) return;
      this._open = false;
      openModals.remove(this);
      Keymap.popScope(this.scope);
      try {
        this.onClose();
      } catch (err) {
        console.error(err);
      }
      this.containerEl.remove();
      display.modal = Math.max(0, display.modal - 1);
      updateDisplay();
    }
    onOpen() {}
    onClose() {}
    setTitle(title) {
      this.titleEl.setText(title);
      return this;
    }
    setContent(content) {
      this.contentEl.setText(content);
      return this;
    }
    setCloseCallback(cb) {
      const before = this.onClose;
      this.onClose = () => {
        before.call(this);
        cb();
      };
      return this;
    }
  }

  // A chooser list used by suggest modals and input suggestions.
  class Chooser {
    constructor(owner, containerEl) {
      this.owner = owner;
      this.containerEl = containerEl;
      this.values = [];
      this.els = [];
      this.selected = 0;
    }
    setSuggestions(values) {
      this.containerEl.empty();
      this.values = values ?? [];
      this.els = this.values.map((v, i) => {
        const el = this.containerEl.createDiv({ cls: 'suggestion-item' });
        try {
          this.owner.renderSuggestion(v, el);
        } catch (err) {
          console.error(err);
        }
        el.addEventListener('mousemove', () => this.setSelected(i));
        el.addEventListener('mousedown', (e) => e.preventDefault());
        el.addEventListener('click', (e) => this.choose(i, e));
        return el;
      });
      this.setSelected(0);
    }
    setSelected(i, scroll) {
      if (!this.els.length) return;
      this.selected = (i + this.els.length) % this.els.length;
      this.els.forEach((el, j) => el.toggleClass('is-selected', j === this.selected));
      if (scroll) this.els[this.selected].scrollIntoView?.({ block: 'nearest' });
    }
    move(d) {
      this.setSelected(this.selected + d, true);
    }
    choose(i, evt) {
      const v = this.values[i ?? this.selected];
      if (v !== undefined) this.owner.selectSuggestion(v, evt);
    }
  }

  class SuggestModal extends Modal {
    constructor(appArg) {
      super(appArg);
      this.limit = 100;
      this.emptyStateText = 'No results found.';
      this.modalEl.addClass('prompt');
      this.headerEl.remove();
      this.closeButtonEl.remove();
      this.inputContainerEl = this.modalEl.createDiv({ cls: 'prompt-input-container' });
      this.modalEl.insertBefore(this.inputContainerEl, this.contentEl);
      this.inputEl = this.inputContainerEl.createEl('input', { cls: 'prompt-input', attr: { type: 'text', enterkeyhint: 'done' } });
      this.resultContainerEl = this.contentEl;
      this.resultContainerEl.className = 'prompt-results';
      this.instructionsEl = this.modalEl.createDiv({ cls: 'prompt-instructions' });
      this.chooser = new Chooser(this, this.resultContainerEl);
      this.inputEl.addEventListener('input', () => this.updateSuggestions());
      this.scope.register([], 'ArrowDown', () => (this.chooser.move(1), false));
      this.scope.register([], 'ArrowUp', () => (this.chooser.move(-1), false));
      this.scope.register([], 'Enter', (e) => (this.chooser.choose(undefined, e), false));
      this.scope.register(['Mod'], 'Enter', (e) => (this.chooser.choose(undefined, e), false));
      this.scope.register(['Shift'], 'Enter', (e) => (this.chooser.choose(undefined, e), false));
    }
    setPlaceholder(t) {
      this.inputEl.setAttribute('placeholder', t);
    }
    setInstructions(list) {
      this.instructionsEl.empty();
      for (const i of list ?? []) {
        const el = this.instructionsEl.createDiv({ cls: 'prompt-instruction' });
        el.createSpan({ cls: 'prompt-instruction-command', text: i.command });
        el.createSpan({ text: ` ${i.purpose}` });
      }
    }
    onOpen() {
      this.updateSuggestions();
      this.inputEl.focus();
    }
    onNoSuggestion() {
      this.resultContainerEl.empty();
      this.resultContainerEl.createDiv({ cls: 'suggestion-empty', text: this.emptyStateText });
    }
    async updateSuggestions() {
      const q = this.inputEl.value;
      let list = this.getSuggestions(q);
      if (list && typeof list.then === 'function') list = await list;
      if (q !== this.inputEl.value) return;
      list = (list ?? []).slice(0, this.limit);
      if (!list.length) this.onNoSuggestion();
      else this.chooser.setSuggestions(list);
    }
    selectSuggestion(value, evt) {
      this.close();
      this.onChooseSuggestion(value, evt);
    }
    selectActiveSuggestion(evt) {
      this.chooser.choose(undefined, evt);
    }
    getSuggestions() {
      return [];
    }
    renderSuggestion(v, el) {
      el.setText(String(v));
    }
    onChooseSuggestion() {}
  }
  class FuzzySuggestModal extends SuggestModal {
    getSuggestions(query) {
      const fuzzy = prepareFuzzySearch(query.trim());
      const out = [];
      for (const item of this.getItems()) {
        const match = query.trim() ? fuzzy(this.getItemText(item)) : { score: 0, matches: [] };
        if (match) out.push({ item, match });
      }
      if (query.trim()) sortSearchResults(out);
      return out;
    }
    renderSuggestion(result, el) {
      renderResults(el, this.getItemText(result.item), result.match);
    }
    onChooseSuggestion(result, evt) {
      this.onChooseItem(result.item, evt);
    }
    getItems() {
      return [];
    }
    getItemText(item) {
      return String(item);
    }
    onChooseItem() {}
  }

  class PopoverSuggest {
    constructor(appArg, scope) {
      this.app = appArg ?? app;
      this.scope = scope ?? new Scope();
      this.suggestEl = createDiv({ cls: 'suggestion-container' });
      this.suggestions = new Chooser(this, this.suggestEl.createDiv({ cls: 'suggestion' }));
      this.isOpen = false;
      this.scope.register([], 'ArrowDown', () => (this.suggestions.move(1), false));
      this.scope.register([], 'ArrowUp', () => (this.suggestions.move(-1), false));
      this.scope.register([], 'Enter', (e) => (this.suggestions.choose(undefined, e), false));
      this.scope.register([], 'Escape', () => (this.close(), false));
    }
    open() {
      if (this.isOpen) return;
      this.isOpen = true;
      document.body.appendChild(this.suggestEl);
      Keymap.pushScope(this.scope);
    }
    close() {
      if (!this.isOpen) return;
      this.isOpen = false;
      this.suggestEl.remove();
      Keymap.popScope(this.scope);
    }
    renderSuggestion(v, el) {
      el.setText(String(v));
    }
    selectSuggestion() {}
  }
  class AbstractInputSuggest extends PopoverSuggest {
    constructor(appArg, textInputEl) {
      super(appArg);
      this.textInputEl = textInputEl;
      this.limit = 100;
      this._onSelect = null;
      const update = async () => {
        let list = this.getSuggestions(this.getValue());
        if (list && typeof list.then === 'function') list = await list;
        list = (list ?? []).slice(0, this.limit);
        if (!list.length) return this.close();
        this.suggestions.setSuggestions(list);
        this.open();
        const r = textInputEl.getBoundingClientRect();
        Object.assign(this.suggestEl.style, { position: 'fixed', left: `${r.left}px`, top: `${r.bottom + 2}px`, minWidth: `${r.width}px` });
      };
      textInputEl.addEventListener('input', update);
      textInputEl.addEventListener('focus', update);
      textInputEl.addEventListener('blur', () => setTimeout(() => this.close(), 150));
    }
    getValue() {
      return this.textInputEl.value ?? this.textInputEl.textContent ?? '';
    }
    setValue(v) {
      if ('value' in this.textInputEl) this.textInputEl.value = v;
      else this.textInputEl.textContent = v;
    }
    onSelect(cb) {
      this._onSelect = cb;
      return this;
    }
    selectSuggestion(value, evt) {
      this._onSelect?.(value, evt);
      this.close();
    }
  }
  class EditorSuggest extends PopoverSuggest {
    constructor(appArg) {
      super(appArg);
      this.limit = 100;
      this.context = null;
    }
    setInstructions() {}
  }

  // ---------- settings ----------
  class BaseComponent {
    constructor() {
      this.disabled = false;
    }
    then(cb) {
      cb(this);
      return this;
    }
    setDisabled(d) {
      this.disabled = !!d;
      return this;
    }
  }
  class ValueComponent extends BaseComponent {
    registerOptionListener(listeners, key) {
      listeners[key] = (v) => {
        if (v !== undefined) this.setValue(v);
        return this.getValue();
      };
      return this;
    }
  }
  class ButtonComponent extends BaseComponent {
    constructor(containerEl) {
      super();
      this.buttonEl = containerEl.createEl('button');
      this.buttonEl.addEventListener('click', (e) => this._click?.(e));
    }
    setDisabled(d) {
      super.setDisabled(d);
      this.buttonEl.disabled = !!d;
      this.buttonEl.toggleClass('is-disabled', !!d);
      return this;
    }
    setCta() {
      this.buttonEl.addClass('mod-cta');
      return this;
    }
    removeCta() {
      this.buttonEl.removeClass('mod-cta');
      return this;
    }
    setWarning() {
      this.buttonEl.addClass('mod-warning');
      return this;
    }
    setTooltip(t) {
      setTooltip(this.buttonEl, t);
      return this;
    }
    setButtonText(t) {
      this.buttonEl.setText(t);
      return this;
    }
    setIcon(icon) {
      setIcon(this.buttonEl, icon);
      return this;
    }
    setClass(c) {
      this.buttonEl.addClass(c);
      return this;
    }
    onClick(cb) {
      this._click = cb;
      return this;
    }
  }
  class ExtraButtonComponent extends BaseComponent {
    constructor(containerEl) {
      super();
      this.extraSettingsEl = containerEl.createDiv({ cls: 'clickable-icon extra-setting-button' });
      this.extraSettingsEl.addEventListener('click', (e) => !this.disabled && this._click?.(e));
      setIcon(this.extraSettingsEl, 'settings');
    }
    setDisabled(d) {
      super.setDisabled(d);
      this.extraSettingsEl.toggleClass('is-disabled', !!d);
      return this;
    }
    setTooltip(t) {
      setTooltip(this.extraSettingsEl, t);
      return this;
    }
    setIcon(icon) {
      setIcon(this.extraSettingsEl, icon);
      return this;
    }
    onClick(cb) {
      this._click = cb;
      return this;
    }
  }
  class ToggleComponent extends ValueComponent {
    constructor(containerEl) {
      super();
      this.toggleEl = containerEl.createDiv({ cls: 'checkbox-container', attr: { role: 'switch', tabindex: '0', 'aria-checked': 'false' } });
      this.toggleEl.createEl('input', { attr: { type: 'checkbox', tabindex: '-1' } });
      this.value = false;
      const flip = () => {
        if (this.disabled) return;
        this.setValue(!this.value);
        this._click?.();
      };
      this.toggleEl.addEventListener('click', flip);
      this.toggleEl.addEventListener('keydown', (e) => {
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault();
          flip();
        }
      });
    }
    setDisabled(d) {
      super.setDisabled(d);
      this.toggleEl.toggleClass('is-disabled', !!d);
      return this;
    }
    getValue() {
      return this.value;
    }
    setValue(v) {
      const changed = this.value !== !!v;
      this.value = !!v;
      this.toggleEl.toggleClass('is-enabled', this.value);
      this.toggleEl.setAttribute('aria-checked', String(this.value));
      if (changed) this._change?.(this.value);
      return this;
    }
    setTooltip(t) {
      setTooltip(this.toggleEl, t);
      return this;
    }
    onClick(cb) {
      this._click = cb;
      return this;
    }
    onChange(cb) {
      this._change = cb;
      return this;
    }
  }
  class AbstractTextComponent extends ValueComponent {
    constructor(inputEl) {
      super();
      this.inputEl = inputEl;
      inputEl.addEventListener('input', () => this.onChanged());
    }
    setDisabled(d) {
      super.setDisabled(d);
      this.inputEl.disabled = !!d;
      return this;
    }
    getValue() {
      return this.inputEl.value;
    }
    setValue(v) {
      this.inputEl.value = v ?? '';
      return this;
    }
    setPlaceholder(p) {
      this.inputEl.setAttribute('placeholder', p ?? '');
      return this;
    }
    onChanged() {
      this._change?.(this.getValue());
    }
    onChange(cb) {
      this._change = cb;
      return this;
    }
  }
  class TextComponent extends AbstractTextComponent {
    constructor(containerEl) {
      super(containerEl.createEl('input', { attr: { type: 'text', spellcheck: 'false' } }));
    }
  }
  class TextAreaComponent extends AbstractTextComponent {
    constructor(containerEl) {
      super(containerEl.createEl('textarea', { attr: { spellcheck: 'false' } }));
    }
  }
  class SearchComponent extends AbstractTextComponent {
    constructor(containerEl) {
      const wrap = containerEl.createDiv({ cls: 'search-input-container' });
      super(wrap.createEl('input', { attr: { type: 'search', enterkeyhint: 'search', spellcheck: 'false' } }));
      this.containerEl = wrap;
      this.clearButtonEl = wrap.createDiv({ cls: 'search-input-clear-button' });
      this.clearButtonEl.addEventListener('click', () => {
        this.setValue('');
        this.onChanged();
      });
    }
    setClass(c) {
      this.containerEl.addClass(c);
      return this;
    }
  }
  class MomentFormatComponent extends TextComponent {
    constructor(containerEl) {
      super(containerEl);
      this.defaultFormat = '';
      this.sampleEl = null;
    }
    setDefaultFormat(f) {
      this.defaultFormat = f;
      this.setPlaceholder(f);
      this.updateSample();
      return this;
    }
    setSampleEl(el) {
      this.sampleEl = el;
      this.updateSample();
      return this;
    }
    setValue(v) {
      super.setValue(v);
      this.updateSample();
      return this;
    }
    onChanged() {
      this.updateSample();
      super.onChanged();
    }
    updateSample() {
      if (this.sampleEl) this.sampleEl.setText(moment().format(this.getValue() || this.defaultFormat));
    }
  }
  class DropdownComponent extends ValueComponent {
    constructor(containerEl) {
      super();
      this.selectEl = containerEl.createEl('select', { cls: 'dropdown' });
      this.selectEl.addEventListener('change', () => this._change?.(this.getValue()));
    }
    setDisabled(d) {
      super.setDisabled(d);
      this.selectEl.disabled = !!d;
      return this;
    }
    addOption(value, display) {
      this.selectEl.createEl('option', { text: display, value, attr: { value } });
      return this;
    }
    addOptions(o) {
      for (const [k, v] of Object.entries(o ?? {})) this.addOption(k, v);
      return this;
    }
    getValue() {
      return this.selectEl.value;
    }
    setValue(v) {
      this.selectEl.value = v;
      return this;
    }
    onChange(cb) {
      this._change = cb;
      return this;
    }
  }
  class SliderComponent extends ValueComponent {
    constructor(containerEl) {
      super();
      this.sliderEl = containerEl.createEl('input', { cls: 'slider', attr: { type: 'range' } });
      this.instant = false;
      this.sliderEl.addEventListener('input', () => {
        if (this.instant) this._change?.(this.getValue());
        if (this._dyn) setTooltip(this.sliderEl, String(this.getValue()));
      });
      this.sliderEl.addEventListener('change', () => !this.instant && this._change?.(this.getValue()));
    }
    setDisabled(d) {
      super.setDisabled(d);
      this.sliderEl.disabled = !!d;
      return this;
    }
    setInstant(i) {
      this.instant = !!i;
      return this;
    }
    setLimits(min, max, step) {
      if (min != null) this.sliderEl.min = String(min);
      if (max != null) this.sliderEl.max = String(max);
      this.sliderEl.step = step === 'any' || step == null ? 'any' : String(step);
      return this;
    }
    getValuePretty() {
      return String(this.getValue());
    }
    setDynamicTooltip() {
      this._dyn = true;
      return this;
    }
    showTooltip() {}
    getValue() {
      return Number(this.sliderEl.value);
    }
    setValue(v) {
      this.sliderEl.value = String(v);
      return this;
    }
    onChange(cb) {
      this._change = cb;
      return this;
    }
  }
  class ColorComponent extends ValueComponent {
    constructor(containerEl) {
      super();
      this.colorPickerEl = containerEl.createEl('input', { attr: { type: 'color' } });
      this.colorPickerEl.addEventListener('input', () => this._change?.(this.getValue()));
    }
    getValue() {
      return this.colorPickerEl.value;
    }
    setValue(v) {
      this.colorPickerEl.value = v;
      return this;
    }
    getValueRgb() {
      const n = parseInt(this.getValue().slice(1), 16);
      return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
    }
    setValueRgb({ r, g, b }) {
      return this.setValue(`#${[r, g, b].map((x) => x.toString(16).padStart(2, '0')).join('')}`);
    }
    getValueHsl() {
      let { r, g, b } = this.getValueRgb();
      r /= 255;
      g /= 255;
      b /= 255;
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const l = (max + min) / 2;
      if (max === min) return { h: 0, s: 0, l };
      const d = max - min;
      const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
      return { h: h * 60, s, l };
    }
    setValueHsl() {
      return this;
    }
    onChange(cb) {
      this._change = cb;
      return this;
    }
  }
  class ProgressBarComponent extends ValueComponent {
    constructor(containerEl) {
      super();
      this.progressBar = containerEl.createDiv({ cls: 'setting-progress-bar' });
      this.lineEl = this.progressBar.createDiv({ cls: 'setting-progress-bar-inner' });
      this.value = 0;
    }
    getValue() {
      return this.value;
    }
    setValue(v) {
      this.value = Math.max(0, Math.min(100, Number(v) || 0));
      this.lineEl.style.width = `${this.value}%`;
      return this;
    }
  }

  class Setting {
    constructor(containerEl) {
      this.settingEl = containerEl.createDiv({ cls: 'setting-item' });
      this.infoEl = this.settingEl.createDiv({ cls: 'setting-item-info' });
      this.nameEl = this.infoEl.createDiv({ cls: 'setting-item-name' });
      this.descEl = this.infoEl.createDiv({ cls: 'setting-item-description' });
      this.controlEl = this.settingEl.createDiv({ cls: 'setting-item-control' });
      this.components = [];
    }
    setName(name) {
      this.nameEl.setText(name);
      return this;
    }
    setDesc(desc) {
      this.descEl.setText(desc);
      return this;
    }
    setClass(c) {
      this.settingEl.addClass(c);
      return this;
    }
    setTooltip(t) {
      setTooltip(this.nameEl, t);
      return this;
    }
    setHeading() {
      this.settingEl.addClass('setting-item-heading');
      return this;
    }
    setDisabled(d) {
      this.settingEl.toggleClass('is-disabled', !!d);
      for (const c of this.components) c.setDisabled(d);
      return this;
    }
    _add(Component, cb) {
      const c = new Component(this.controlEl);
      this.components.push(c);
      cb?.(c);
      return this;
    }
    addButton(cb) {
      return this._add(ButtonComponent, cb);
    }
    addExtraButton(cb) {
      return this._add(ExtraButtonComponent, cb);
    }
    addToggle(cb) {
      return this._add(ToggleComponent, cb);
    }
    addText(cb) {
      return this._add(TextComponent, cb);
    }
    addSearch(cb) {
      return this._add(SearchComponent, cb);
    }
    addTextArea(cb) {
      return this._add(TextAreaComponent, cb);
    }
    addMomentFormat(cb) {
      return this._add(MomentFormatComponent, cb);
    }
    addDropdown(cb) {
      return this._add(DropdownComponent, cb);
    }
    addColorPicker(cb) {
      return this._add(ColorComponent, cb);
    }
    addProgressBar(cb) {
      return this._add(ProgressBarComponent, cb);
    }
    addSlider(cb) {
      return this._add(SliderComponent, cb);
    }
    addComponent(cb) {
      const c = cb(this.controlEl);
      if (c) this.components.push(c);
      return this;
    }
    then(cb) {
      cb(this);
      return this;
    }
    clear() {
      this.controlEl.empty();
      this.components = [];
      return this;
    }
  }
  class SettingGroup {
    constructor(containerEl) {
      this.groupEl = containerEl.createDiv({ cls: 'setting-group' });
      this.headerEl = this.groupEl.createDiv({ cls: 'setting-item setting-item-heading' });
      this.listEl = this.groupEl.createDiv({ cls: 'setting-items' });
    }
    setHeading(t) {
      this.headerEl.setText(t);
      return this;
    }
    addSetting(cb) {
      cb(new Setting(this.listEl));
      return this;
    }
    addClass(c) {
      this.groupEl.addClass(c);
      return this;
    }
  }
  class SettingTab {
    constructor() {
      this.containerEl = createDiv({ cls: 'vertical-tab-content' });
    }
    display() {}
    hide() {
      this.containerEl.empty();
    }
  }
  class PluginSettingTab extends SettingTab {
    constructor(appArg, plugin) {
      super();
      this.app = appArg ?? app;
      this.plugin = plugin;
    }
  }
  let settingTab = null;
  function openSettings() {
    if (!settingTab) return;
    settingsRoot.empty();
    settingsRoot.appendChild(settingTab.containerEl);
    try {
      settingTab.containerEl.empty();
      const r = settingTab.display();
      if (r?.catch) r.catch(toastError);
    } catch (err) {
      toastError(err);
    }
  }
  function closeSettings() {
    if (!settingTab) return;
    try {
      settingTab.hide();
    } catch (err) {
      console.error(err);
    }
    settingsRoot.empty();
  }

  // ---------- menus ----------
  class MenuItem {
    constructor(menu) {
      this.menu = menu;
      this.dom = createDiv({ cls: 'menu-item' });
      this.iconEl = this.dom.createDiv({ cls: 'menu-item-icon' });
      this.titleEl = this.dom.createDiv({ cls: 'menu-item-title' });
      this.section = '';
      this.dom.addEventListener('click', (e) => {
        if (this.disabled || this.isLabel) return;
        if (this.submenu) return this.submenu.showAtPosition({ x: this.dom.getBoundingClientRect().right, y: this.dom.getBoundingClientRect().top });
        this.menu.hide();
        this.callback?.(e);
      });
    }
    setTitle(t) {
      this.titleEl.setText(t instanceof Node ? t.textContent : t);
      return this;
    }
    setIcon(icon) {
      setIcon(this.iconEl, icon);
      return this;
    }
    setChecked(c) {
      this.dom.toggleClass('mod-checked', !!c);
      return this;
    }
    setDisabled(d) {
      this.disabled = !!d;
      this.dom.toggleClass('is-disabled', !!d);
      return this;
    }
    setWarning(w) {
      this.dom.toggleClass('is-warning', !!w);
      return this;
    }
    setIsLabel(l) {
      this.isLabel = !!l;
      this.dom.toggleClass('is-label', !!l);
      return this;
    }
    setSection(s) {
      this.section = s;
      return this;
    }
    setSubmenu() {
      this.submenu = new Menu();
      return this.submenu;
    }
    onClick(cb) {
      this.callback = cb;
      return this;
    }
  }
  class Menu extends Component {
    constructor() {
      super();
      this.dom = createDiv({ cls: 'menu' });
      this.items = [];
      this.scope = new Scope();
      this._hide = [];
      this.scope.register([], 'Escape', () => (this.hide(), false));
    }
    setNoIcon() {
      this.dom.addClass('mod-no-icon');
      return this;
    }
    setUseNativeMenu() {
      return this;
    }
    addItem(cb) {
      const item = new MenuItem(this);
      this.items.push(item);
      cb(item);
      return this;
    }
    addSeparator() {
      this.items.push('separator');
      return this;
    }
    showAtMouseEvent(evt) {
      return this.showAtPosition({ x: evt.clientX, y: evt.clientY });
    }
    showAtPosition(pos) {
      this.dom.empty();
      for (const item of this.items) this.dom.appendChild(item === 'separator' ? createDiv({ cls: 'menu-separator' }) : item.dom);
      document.body.appendChild(this.dom);
      const w = this.dom.offsetWidth;
      const h = this.dom.offsetHeight;
      Object.assign(this.dom.style, { position: 'fixed', left: `${Math.max(0, Math.min(pos.x, innerWidth - w - 4))}px`, top: `${Math.max(0, Math.min(pos.y, innerHeight - h - 4))}px` });
      Keymap.pushScope(this.scope);
      const away = (e) => {
        if (!this.dom.contains(e.target)) this.hide();
      };
      setTimeout(() => document.addEventListener('mousedown', away, true), 0);
      this._away = away;
      this.load();
      return this;
    }
    hide() {
      if (!this.dom.isConnected) return this;
      this.dom.remove();
      Keymap.popScope(this.scope);
      document.removeEventListener('mousedown', this._away, true);
      this.unload();
      for (const cb of this._hide) cb();
      return this;
    }
    close() {
      return this.hide();
    }
    onHide(cb) {
      this._hide.push(cb);
    }
    static forEvent(evt) {
      const m = new Menu();
      setTimeout(() => m.showAtMouseEvent(evt), 0);
      return m;
    }
  }
  class HoverPopover extends Component {
    constructor(parent, targetEl) {
      super();
      this.hoverEl = createDiv({ cls: 'popover hover-popover' });
      this.targetEl = targetEl;
      this.state = 0;
    }
  }

  // ---------- Markdown rendering ----------
  class MarkdownRenderChild extends Component {
    constructor(containerEl) {
      super();
      this.containerEl = containerEl;
    }
  }
  class MarkdownRenderer extends MarkdownRenderChild {
    static async render(appArg, markdown, el, sourcePath, component) {
      el.innerHTML = sanitizeHTML(renderMarkdown(String(markdown ?? '')));
      for (const a of el.querySelectorAll('a.internal-link')) {
        a.addEventListener('click', (e) => {
          e.preventDefault();
          workspace.openLinkText(a.getAttribute('data-href'), sourcePath ?? '', Keymap.isModEvent(e));
        });
      }
      for (const a of el.querySelectorAll('a.external-link')) {
        a.addEventListener('click', (e) => {
          e.preventDefault();
          call('obsidian.openUrl', { url: a.getAttribute('href') }).catch(toastError);
        });
      }
      void component;
    }
    static renderMarkdown(markdown, el, sourcePath, component) {
      return MarkdownRenderer.render(app, markdown, el, sourcePath, component);
    }
  }
  const MarkdownPreviewRenderer = {
    registerPostProcessor() {
      unsupported('Changing how notes look in reading view');
    },
    unregisterPostProcessor() {},
    createCodeBlockPostProcessor() {
      return noop;
    },
  };
  const Platform = {
    get isDesktop() {
      return true;
    },
    isMobile: false,
    // Obsidian's own desktop app has Node.js and Electron; Basalt's plugin frames don't, so plugins
    // that check this skip their desktop-only code.
    isDesktopApp: false,
    isMobileApp: false,
    isIosApp: false,
    isAndroidApp: false,
    isPhone: false,
    isTablet: false,
    get isMacOS() {
      return info.platform === 'darwin';
    },
    get isWin() {
      return info.platform === 'win32';
    },
    get isLinux() {
      return info.platform === 'linux';
    },
    isSafari: false,
    resourcePathPrefix: 'basalt-plugin://hive/',
  };

  // ---------- the internet (not available) ----------
  function requestUrl() {
    unsupported('Internet access');
    const p = Promise.reject(new Error('Basalt plugins have no internet access.'));
    p.catch(noop);
    return Object.assign(p, { arrayBuffer: p, json: p, text: p });
  }
  function request() {
    unsupported('Internet access');
    return Promise.reject(new Error('Basalt plugins have no internet access.'));
  }

  // ---------- the plugin ----------
  const manifest = () => info.manifest ?? { id: 'plugin', name: 'Plugin' };
  const pluginDir = () => `.obsidian/plugins/${manifest().id}`;
  const commands = new Map(); // local id → Obsidian command
  let plugin = null;

  function hotkeyText(hk) {
    return hk ? [...(hk.modifiers ?? []), String(hk.key ?? '').length === 1 ? hk.key.toUpperCase() : hk.key].join('+') : undefined;
  }
  class Plugin extends Component {
    constructor(appArg, manifestArg) {
      super();
      this.app = appArg ?? app;
      this.manifest = manifestArg ?? manifest();
    }
    async load() {
      if (this._loaded) return;
      this._loaded = true;
      await this.onload();
      for (const c of this._children) c.load();
    }
    addCommand(cmd) {
      const local = String(cmd.id);
      const full = `${this.manifest.id}:${local}`;
      const editor = !!(cmd.editorCallback || cmd.editorCheckCallback);
      commands.set(local, cmd);
      app.commands.commands[full] = cmd;
      call('commands.add', { id: local, name: String(cmd.name ?? local), editor, hotkey: hotkeyText(cmd.hotkeys?.[0]) }).catch(toastError);
      cmd.id = full;
      return cmd;
    }
    removeCommand(id) {
      const local = String(id).replace(`${this.manifest.id}:`, '');
      commands.delete(local);
      delete app.commands.commands[`${this.manifest.id}:${local}`];
      call('commands.remove', { id: local }).catch(noop);
    }
    addRibbonIcon(icon, title, callback) {
      const el = createDiv({ cls: 'side-dock-ribbon-action clickable-icon', attr: { 'aria-label': title } });
      setIcon(el, icon);
      const local = `ribbon-${(ribbonSeq += 1)}`;
      commands.set(local, { name: title, callback: () => callback(new MouseEvent('click', { clientX: innerWidth / 2, clientY: innerHeight / 3 })) });
      call('commands.add', { id: local, name: String(title) }).catch(toastError);
      this.register(() => call('commands.remove', { id: local }).catch(noop));
      return el;
    }
    addStatusBarItem() {
      const el = statusRoot.createDiv({ cls: 'status-bar-item' });
      this.register(() => el.remove());
      return el;
    }
    addSettingTab(tab) {
      settingTab = tab;
      call('obsidian.settingsTab', { has: true }).catch(noop);
      this.register(() => {
        if (settingTab === tab) settingTab = null;
      });
    }
    registerView(type, factory) {
      viewFactories.set(type, factory);
      this.register(() => {
        workspace.detachLeavesOfType(type);
        viewFactories.delete(type);
      });
    }
    registerExtensions() {
      unsupported('Opening other kinds of files');
    }
    registerMarkdownPostProcessor() {
      unsupported('Changing how notes look in reading view');
      return noop;
    }
    registerMarkdownCodeBlockProcessor() {
      unsupported('Changing how notes look in reading view');
      return noop;
    }
    registerEditorExtension() {
      unsupported('Editor extensions');
    }
    registerEditorSuggest() {
      unsupported('Suggestions while typing');
    }
    registerObsidianProtocolHandler() {
      unsupported('obsidian:// links');
    }
    registerHoverLinkSource() {}
    registerCliHandler() {}
    async loadData() {
      const text = await call('obsidian.data.load', {});
      if (text == null || text === '') return null;
      try {
        return JSON.parse(text);
      } catch {
        return null;
      }
    }
    async saveData(data) {
      await call('obsidian.data.save', { text: JSON.stringify(data ?? null, null, 2) });
    }
    onExternalSettingsChange() {}
    onUserEnable() {}
  }
  let ribbonSeq = 0;
  const statusRoot = document.createElement('div');
  statusRoot.className = 'status-bar basalt-obsidian-status';
  let statusText = '';
  const sendStatus = debounce(() => {
    const t = [...statusRoot.children]
      .filter((el) => el.style.display !== 'none' && !el.hasClass('is-hidden'))
      .map((el) => el.textContent.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .join(' · ')
      .slice(0, 80);
    if (t === statusText) return;
    statusText = t;
    call('ui.status', { text: t }).catch(noop);
  }, 150, false);
  new MutationObserver(sendStatus).observe(statusRoot, { subtree: true, childList: true, characterData: true, attributes: true });

  async function runCommand(local, data) {
    const cmd = commands.get(local);
    if (!cmd) return;
    if (data?.editor) syncFromHost(data.editor);
    try {
      if (cmd.editorCheckCallback || cmd.editorCallback) {
        const view = workspace._main?.view;
        if (!(view instanceof MarkdownView)) {
          call('ui.toast', { message: 'Open a note first.' }).catch(noop);
          return;
        }
        if (cmd.editorCheckCallback) {
          if (cmd.editorCheckCallback(true, view.editor, view) === false) return call('ui.toast', { message: "This command can't run here." }).catch(noop);
          await cmd.editorCheckCallback(false, view.editor, view);
        } else await cmd.editorCallback(view.editor, view);
      } else if (cmd.checkCallback) {
        if (cmd.checkCallback(true) === false) return call('ui.toast', { message: "This command can't run here." }).catch(noop);
        await cmd.checkCallback(false);
      } else await cmd.callback?.();
    } catch (err) {
      console.error(err);
      toastError(err);
    } finally {
      clearTimeout(syncTimer);
      await flushEditorSync();
    }
  }
  function syncFromHost(ed) {
    const view = workspace._main?.view;
    if (view instanceof MarkdownView && view.editor._doc.path === ed.path) {
      const doc = view.editor._doc;
      doc.text = ed.text;
      doc.base = ed.text;
      if (ed.selection?.length) doc.sel = ed.selection;
    } else fileOpened({ path: ed.path, text: ed.text, selection: ed.selection });
  }

  // ---------- app ----------
  const memStore = new Map();
  app = {
    vault,
    workspace,
    metadataCache,
    fileManager: new FileManager(),
    keymap: { pushScope: Keymap.pushScope, popScope: Keymap.popScope, getModifiers: () => '' },
    scope: new Scope(),
    lastEvent: null,
    isMobile: false,
    appId: 'basalt',
    dom: { appContainerEl: document.body },
    plugins: {
      plugins: {},
      manifests: {},
      enabledPlugins: new Set(),
      getPlugin(id) {
        return this.plugins[id] ?? null;
      },
      enablePlugin() {
        unsupported('Turning other plugins on or off');
        return Promise.resolve(false);
      },
      disablePlugin() {
        unsupported('Turning other plugins on or off');
        return Promise.resolve(false);
      },
      enablePluginAndSave() {
        return this.enablePlugin();
      },
      disablePluginAndSave() {
        return this.disablePlugin();
      },
    },
    internalPlugins: {
      get plugins() {
        const s = info.settings ?? {};
        const plug = (options) => ({ enabled: true, instance: { options }, _loaded: true });
        return {
          'daily-notes': plug({ folder: s.dailyNotes?.folder ?? '', format: s.dailyNotes?.format ?? 'YYYY-MM-DD', template: s.dailyNotes?.template ?? '', autorun: false }),
          templates: plug({ folder: s.templates?.folder ?? '', dateFormat: s.templates?.dateFormat ?? 'YYYY-MM-DD', timeFormat: s.templates?.timeFormat ?? 'HH:mm' }),
        };
      },
      getPluginById(id) {
        return this.plugins[id] ?? null;
      },
      getEnabledPluginById(id) {
        return this.plugins[id]?.instance ?? null;
      },
    },
    commands: {
      commands: {},
      editorCommands: {},
      listCommands() {
        return Object.values(this.commands);
      },
      findCommand(id) {
        return this.commands[id] ?? null;
      },
      executeCommandById(id) {
        const own = `${manifest().id}:`;
        if (String(id).startsWith(own)) {
          runCommand(String(id).slice(own.length));
          return true;
        }
        call('obsidian.runCommand', { id: String(id) }).catch(() => unsupported('Running Obsidian’s own commands'));
        return true;
      },
      executeCommand(cmd) {
        return this.executeCommandById(cmd?.id);
      },
    },
    setting: {
      open() {
        call('obsidian.openSettings', {}).catch(noop);
      },
      openTabById() {
        call('obsidian.openSettings', {}).catch(noop);
      },
      close() {},
    },
    customCss: { snippets: [], enabledSnippets: new Set(), theme: '' },
    loadLocalStorage(key) {
      return memStore.has(key) ? memStore.get(key) : null;
    },
    saveLocalStorage(key, value) {
      if (value == null) memStore.delete(key);
      else memStore.set(key, value);
    },
    emulateMobile() {},
    getTheme() {
      return info.theme === 'light' ? 'moonstone' : 'obsidian';
    },
    openWithDefaultApp() {
      unsupported('Opening files in other apps');
    },
    showInFolder() {
      unsupported('Showing files in the file manager');
    },
  };
  G.app = app;
  G.moment = moment;
  for (const o of [vault, workspace, metadataCache]) o.app = app;
  // Plugin frames have no storage of their own; give them one that lasts until Basalt closes.
  try {
    const store = {
      get length() {
        return memStore.size;
      },
      key: (i) => [...memStore.keys()][i] ?? null,
      getItem: (k) => (memStore.has(`ls:${k}`) ? memStore.get(`ls:${k}`) : null),
      setItem: (k, v) => memStore.set(`ls:${k}`, String(v)),
      removeItem: (k) => memStore.delete(`ls:${k}`),
      clear: () => memStore.clear(),
    };
    Object.defineProperty(window, 'localStorage', { value: store, configurable: true });
    Object.defineProperty(window, 'sessionStorage', { value: store, configurable: true });
  } catch {
    /* leave it */
  }

  // ---------- the "obsidian" module ----------
  const pathModule = {
    sep: '/',
    delimiter: ':',
    basename: (p, ext) => {
      const b = basename(String(p).replace(/\/+$/, ''));
      return ext && b.endsWith(ext) ? b.slice(0, -ext.length) : b;
    },
    dirname: (p) => dirname(String(p).replace(/\/+$/, '')) || (String(p).startsWith('/') ? '/' : '.'),
    extname: (p) => {
      const b = basename(String(p));
      const i = b.lastIndexOf('.');
      return i > 0 ? b.slice(i) : '';
    },
    join: (...parts) => pathModule.normalize(parts.filter((x) => x !== '').join('/')),
    resolve: (...parts) => pathModule.normalize(parts.join('/')),
    normalize: (p) => {
      const abs = String(p).startsWith('/');
      const out = [];
      for (const seg of String(p).split('/')) {
        if (!seg || seg === '.') continue;
        if (seg === '..' && out.length && out[out.length - 1] !== '..') out.pop();
        else if (seg !== '..' || !abs) out.push(seg);
      }
      return (abs ? '/' : '') + out.join('/') || (abs ? '/' : '.');
    },
    isAbsolute: (p) => String(p).startsWith('/'),
    relative: (from, to) => {
      const a = pathModule.normalize(from).split('/').filter(Boolean);
      const b = pathModule.normalize(to).split('/').filter(Boolean);
      while (a.length && b.length && a[0] === b[0]) {
        a.shift();
        b.shift();
      }
      return [...a.map(() => '..'), ...b].join('/');
    },
    parse: (p) => {
      const base = basename(String(p));
      const ext = pathModule.extname(p);
      return { root: String(p).startsWith('/') ? '/' : '', dir: dirname(String(p)), base, ext, name: ext ? base.slice(0, -ext.length) : base };
    },
    format: (o) => `${o.dir ? `${o.dir}/` : ''}${o.base ?? `${o.name ?? ''}${o.ext ?? ''}`}`,
  };
  pathModule.posix = pathModule;
  class EventEmitter {
    constructor() {
      this._ev = new Map();
    }
    on(n, f) {
      if (!this._ev.has(n)) this._ev.set(n, []);
      this._ev.get(n).push(f);
      return this;
    }
    addListener(n, f) {
      return this.on(n, f);
    }
    once(n, f) {
      const w = (...a) => {
        this.off(n, w);
        f(...a);
      };
      return this.on(n, w);
    }
    off(n, f) {
      this._ev.set(n, (this._ev.get(n) ?? []).filter((x) => x !== f));
      return this;
    }
    removeListener(n, f) {
      return this.off(n, f);
    }
    removeAllListeners(n) {
      if (n === undefined) this._ev.clear();
      else this._ev.delete(n);
      return this;
    }
    emit(n, ...a) {
      const l = this._ev.get(n) ?? [];
      for (const f of [...l]) f(...a);
      return l.length > 0;
    }
    setMaxListeners() {
      return this;
    }
  }
  const NODE_ONLY = new Set(['electron', 'fs', 'fs/promises', 'original-fs', 'child_process', 'os', 'crypto', 'http', 'https', 'net', 'tls', 'stream', 'zlib', 'buffer', 'worker_threads', 'readline', 'process', 'assert', 'dns', 'dgram', 'cluster', 'vm', 'v8', 'perf_hooks', 'constants']);

  const obsidian = {
    App: function App() {},
    AbstractInputSuggest,
    BaseComponent,
    ButtonComponent,
    CapacitorAdapter,
    ColorComponent,
    Component,
    DataAdapter,
    DropdownComponent,
    EditableFileView,
    Editor,
    EditorSuggest,
    Events,
    ExtraButtonComponent,
    FileManager,
    FileSystemAdapter,
    FileView,
    FuzzySuggestModal,
    HoverPopover,
    ItemView,
    Keymap,
    MarkdownEditView: function MarkdownEditView() {},
    MarkdownPreviewRenderer,
    MarkdownPreviewView: function MarkdownPreviewView() {},
    MarkdownRenderChild,
    MarkdownRenderer,
    MarkdownView,
    Menu,
    MenuItem,
    MetadataCache,
    Modal,
    MomentFormatComponent,
    Notice,
    Platform,
    Plugin,
    Plugin_2: Plugin,
    PluginSettingTab,
    PopoverSuggest,
    ProgressBarComponent,
    Scope,
    SearchComponent,
    Setting,
    SettingGroup,
    SettingTab,
    SliderComponent,
    SuggestModal,
    TAbstractFile,
    TextAreaComponent,
    TextComponent,
    TextFileView,
    TFile,
    TFolder,
    ToggleComponent,
    ValueComponent,
    Vault,
    View,
    Workspace,
    WorkspaceItem,
    WorkspaceLeaf,
    WorkspaceRibbon: function WorkspaceRibbon() {},
    WorkspaceRoot,
    WorkspaceSidedock,
    WorkspaceSplit,
    WorkspaceTabs,
    WorkspaceContainer: WorkspaceSplit,
    WorkspaceFloating: WorkspaceSplit,
    WorkspaceMobileDrawer: WorkspaceSplit,
    addIcon,
    apiVersion: '1.8.10',
    arrayBufferToBase64: (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))),
    arrayBufferToHex: (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join(''),
    base64ToArrayBuffer: (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)).buffer,
    hexToArrayBuffer: (s) => new Uint8Array(String(s).match(/../g)?.map((h) => parseInt(h, 16)) ?? []).buffer,
    debounce,
    finishRenderMath: () => Promise.resolve(),
    loadMathJax: () => Promise.resolve(),
    loadMermaid: () => Promise.reject(new Error('Not available in Basalt plugins.')),
    loadPdfJs: () => Promise.reject(new Error('Not available in Basalt plugins.')),
    loadPrism: () => Promise.reject(new Error('Not available in Basalt plugins.')),
    renderMath: (src) => createSpan({ text: src }),
    fuzzySearch: (q, text) => q(text),
    getAllTags,
    getBlobArrayBuffer: (blob) => blob.arrayBuffer(),
    getFrontMatterInfo: frontMatterInfo,
    getIcon,
    getIconIds,
    getLanguage: () => 'en',
    getLinkpath,
    htmlToMarkdown,
    iterateCacheRefs,
    iterateRefs: (refs, cb) => refs.some(cb),
    moment,
    normalizePath,
    parseFrontMatterAliases,
    parseFrontMatterEntry,
    parseFrontMatterStringArray,
    parseFrontMatterTags,
    parseLinktext,
    parseYaml,
    prepareFuzzySearch,
    prepareQuery: (q) => ({ query: q, tokens: q.split(/\s+/), fuzzy: q.split('') }),
    prepareSimpleSearch,
    removeIcon,
    renderMatches,
    renderResults,
    request,
    requestUrl,
    resolveSubpath,
    sanitizeHTMLToDom,
    setIcon,
    setTooltip,
    sortSearchResults,
    stringifyYaml,
    stripHeading,
    stripHeadingForLink,
    displayTooltip: noop,
    editorInfoField: stub('editorInfoField'),
    editorEditorField: stub('editorEditorField'),
    editorLivePreviewField: stub('editorLivePreviewField'),
    editorViewField: stub('editorViewField'),
    livePreviewState: stub('livePreviewState'),
    getFrontMatterPosition: (cache) => cache?.frontmatterPosition ?? null,
    // True when Basalt's copy of the API is at least this version.
    requireApiVersion: (v) => {
      const a = '1.8.10'.split('.').map(Number);
      const b = String(v).split('.').map((x) => Number(x) || 0);
      for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
      return true;
    },
  };
  const missingNames = new Set(['__esModule', 'default', 'then', 'toJSON', '$$typeof', 'constructor']);
  const obsidianModule = new Proxy(obsidian, {
    get(t, k) {
      if (typeof k === 'symbol' || Object.hasOwn(t, k)) return t[k];
      if (missingNames.has(k)) return undefined;
      unsupported(`Obsidian feature: ${k}`);
      return (t[k] = stub(k));
    },
  });

  function requireModule(name) {
    if (name === 'obsidian') return obsidianModule;
    if (name === 'moment') return moment;
    if (name === 'path' || name === 'path-browserify' || name === 'node:path') return pathModule;
    if (name === 'events' || name === 'node:events') return { EventEmitter, default: EventEmitter };
    if (name === 'url' || name === 'node:url') return { URL, URLSearchParams };
    if (name === 'util' || name === 'node:util')
      return {
        TextEncoder,
        TextDecoder,
        promisify: (fn) => (...a) => new Promise((res, rej) => fn(...a, (err, v) => (err ? rej(err) : res(v)))),
        inspect: (v) => {
          try {
            return JSON.stringify(v);
          } catch {
            return String(v);
          }
        },
        format: (f, ...a) => String(f).replace(/%[sdjo]/g, () => String(a.shift())),
        inherits: (c, p) => Object.setPrototypeOf(c.prototype, p.prototype),
        deprecate: (fn) => fn,
        isDeepStrictEqual: (a, b) => JSON.stringify(a) === JSON.stringify(b),
      };
    if (/^@codemirror\/|^@lezer\//.test(name)) return stub(name);
    const bare = name.replace(/^node:/, '');
    if (NODE_ONLY.has(bare)) {
      unsupported('Desktop-only parts (Node.js and Electron)');
      throw new Error(`This plugin needs "${bare}", which only Obsidian's desktop app has.`);
    }
    unsupported(`The module "${name}"`);
    throw new Error(`Cannot find module '${name}'`);
  }

  // ---------- start-up ----------
  let defineMain;
  const mainReady = new Promise((r) => (defineMain = r));
  window.__basaltObsidianDefine = (fn) => defineMain(fn);

  function applyTheme(t) {
    if (!t) return;
    info.theme = t.theme ?? info.theme;
    document.body.toggleClass('theme-dark', info.theme !== 'light');
    document.body.toggleClass('theme-light', info.theme === 'light');
    // Match the frame's colour scheme to Basalt's, so the page behind a dialog shows through.
    document.documentElement.style.colorScheme = info.theme === 'light' ? 'light' : 'dark';
    for (const [k, v] of Object.entries(t.vars ?? {})) if (/^--[a-z0-9-]+$/.test(k)) document.documentElement.style.setProperty(k, String(v));
  }

  async function boot() {
    document.body.append(settingsRoot, viewRoot, statusRoot, modalRoot);
    document.body.addClass('basalt-obsidian', 'obsidian-app', 'mod-macos-like');
    try {
      info = (await call('obsidian.init', {})) ?? {};
    } catch (err) {
      console.error(err);
      return;
    }
    applyTheme(info);
    loadTree(info.files ?? []);
    fileOpened(info.active);
    const indexed = indexAll().catch((err) => console.error(err));
    const fn = await mainReady;
    const m = { exports: {} };
    let PluginClass;
    try {
      fn.call(m.exports, m, m.exports, requireModule);
      PluginClass = m.exports?.default ?? m.exports;
      if (typeof PluginClass !== 'function') throw new Error("This plugin's main.js doesn't give Basalt a plugin.");
      const mf = { ...manifest(), dir: pluginDir() };
      plugin = new PluginClass(app, mf);
      app.plugins.plugins[mf.id] = plugin;
      app.plugins.manifests[mf.id] = mf;
      app.plugins.enabledPlugins.add(mf.id);
      await plugin.load();
    } catch (err) {
      console.error(err);
      call('obsidian.report', { error: String(err?.message ?? err), missing: [...missing] }).catch(noop);
      return;
    }
    await indexed;
    workspace.layoutReady = true;
    workspace.trigger('basalt:layout-ready');
    workspace.trigger('layout-change');
    if (workspace._main) workspace.trigger('active-leaf-change', workspace._main);
    call('obsidian.report', { ready: true, missing: [...missing] }).catch(noop);
  }

  on['obsidian:file-open'] = (d) => fileOpened(d);
  on['obsidian:editor'] = (d) => editorChanged(d);
  on['obsidian:vault'] = (d) => applyHiveChanges(d?.changes ?? []).catch(console.error);
  on['obsidian:surface'] = (d) => setMode(d?.mode ?? 'hidden');
  on['obsidian:settings'] = (d) => {
    info.settings = d ?? info.settings;
  };
  on['obsidian:theme'] = (d) => {
    applyTheme(d);
    workspace.trigger('css-change');
  };
  on.command = (_d, m) => runCommand(m.command, m.data);
  on['obsidian:unload'] = () => {
    try {
      plugin?.unload();
    } catch (err) {
      console.error(err);
    }
  };

  window.__basaltObsidian = { obsidian: obsidianModule, app };
  boot();
})();

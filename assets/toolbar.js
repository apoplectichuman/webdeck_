// WebDeck injected script: privacy protections, popup/dialog blocking,
// bottom toolbar, shortcuts, ad cleanup and blocked counter.
// Rust replaces __AD_HOSTS__ and __TRACK_PARAMS__ with JSON arrays before injecting.
(() => {
  'use strict';
  if (window.__webdeck) return;
  try { Object.defineProperty(window, '__webdeck', { value: true }); } catch (_) {}

  let blocked = 0;
  let onBlock = () => {};
  function bump(n) { blocked += n || 1; try { onBlock(); } catch (_) {} }

  const define = (obj, name, value) => {
    try { Object.defineProperty(obj, name, { value, writable: true, configurable: true }); } catch (_) {}
  };
  const nativeAdd = EventTarget.prototype.addEventListener;

  const AD_HOSTS = __AD_HOSTS__;
  const TRACK_PARAMS = __TRACK_PARAMS__;
  const hostBlocked = (h) => {
    h = String(h).toLowerCase().replace(/\.$/, '');
    return AD_HOSTS.some((b) => h === b || h.endsWith('.' + b));
  };
  const urlBlocked = (u) => {
    try { return hostBlocked(new URL(String(u), location.href).hostname); } catch (_) { return false; }
  };
  const isTrackParam = (k) => {
    const key = String(k).toLowerCase();
    if (key.startsWith('utm_') || key.startsWith('mtm_')) return true;
    return TRACK_PARAMS.indexOf(key) !== -1;
  };

  // ---- 1. Popups, dialogs, referrer and tracking hooks (every frame) ----
  define(window, 'open', () => null);
  define(window, 'alert', () => undefined);
  define(window, 'confirm', () => false);
  define(window, 'prompt', () => null);
  try {
    Object.defineProperty(window, 'onbeforeunload', { get: () => null, set: () => {}, configurable: true });
  } catch (_) {}
  EventTarget.prototype.addEventListener = function (type, ...rest) {
    if (type === 'beforeunload') return; // ignore leave-page prompts
    return nativeAdd.call(this, type, ...rest);
  };

  // Do Not Track / Global Privacy Control signals for sites that read them.
  define(Navigator.prototype, 'doNotTrack', '1');
  define(Navigator.prototype, 'msDoNotTrack', '1');
  define(Navigator.prototype, 'globalPrivacyControl', true);
  define(Navigator.prototype, 'webdriver', false);

  // Never send analytics beacons.
  define(Navigator.prototype, 'sendBeacon', () => { bump(1); return false; });

  // Deny location, media capture and clipboard reads in script as well as in Rust.
  const denyError = (err) => {
    try { if (typeof err === 'function') setTimeout(() => err({ code: 1, message: 'Permission denied by WebDeck' }), 0); } catch (_) {}
  };
  define(Navigator.prototype, 'geolocation', {
    getCurrentPosition: (_ok, err) => denyError(err),
    watchPosition: () => 0,
    clearWatch: () => {},
  });
  const notAllowed = () => Promise.reject(new DOMException('Permission denied by WebDeck', 'NotAllowedError'));
  try {
    if (navigator.mediaDevices) {
      define(navigator.mediaDevices, 'getUserMedia', notAllowed);
      define(navigator.mediaDevices, 'getDisplayMedia', notAllowed);
    }
  } catch (_) {}
  try {
    if (navigator.clipboard) {
      define(navigator.clipboard, 'readText', notAllowed);
      define(navigator.clipboard, 'read', notAllowed);
    }
  } catch (_) {}
  try {
    if (window.Notification) {
      define(window.Notification, 'requestPermission', (cb) => {
        if (typeof cb === 'function') try { cb('denied'); } catch (_) {}
        return Promise.resolve('denied');
      });
    }
  } catch (_) {}

  // Stop WebRTC from leaking the local IP address.
  define(window, 'RTCPeerConnection', undefined);
  define(window, 'webkitRTCPeerConnection', undefined);
  define(window, 'mozRTCPeerConnection', undefined);

  // Stop JavaScript fetch and XHR from calling known tracker hosts.
  const nativeFetch = window.fetch;
  if (nativeFetch) {
    define(window, 'fetch', function (input, init) {
      const u = typeof input === 'string' ? input : (input && input.url) || '';
      if (urlBlocked(u)) { bump(1); return Promise.reject(new TypeError('Blocked by WebDeck')); }
      return nativeFetch.call(this, input, init);
    });
  }
  const XP = XMLHttpRequest.prototype;
  const nativeOpen = XP.open;
  const nativeSend = XP.send;
  XP.open = function (method, url, ...rest) {
    if (urlBlocked(url)) { this.__wdBlocked = true; bump(1); return; }
    this.__wdBlocked = false;
    return nativeOpen.call(this, method, url, ...rest);
  };
  const nativeSetHeader = XP.setRequestHeader;
  XP.setRequestHeader = function (...args) {
    if (this.__wdBlocked) return;
    return nativeSetHeader.apply(this, args);
  };
  XP.send = function (...args) {
    if (this.__wdBlocked) return;
    return nativeSend.apply(this, args);
  };

  // No referrer in outgoing links and requests.
  const forceNoReferrer = () => {
    try {
      const metas = document.querySelectorAll('meta[name="referrer" i]');
      for (const m of metas) m.setAttribute('content', 'no-referrer');
      if (!metas.length) {
        const meta = document.createElement('meta');
        meta.name = 'referrer';
        meta.content = 'no-referrer';
        (document.head || document.documentElement).appendChild(meta);
      }
    } catch (_) {}
  };
  if (document.documentElement) forceNoReferrer();
  else {
    const ro = new MutationObserver(() => {
      if (document.documentElement) { ro.disconnect(); forceNoReferrer(); }
    });
    ro.observe(document, { childList: true });
  }

  // Everything below runs only in the top page, not in iframes.
  if (window.top !== window.self) return;

  const send = (msg) => { try { window.ipc.postMessage(msg); } catch (_) {} };
  const whenRoot = (fn) => {
    if (document.documentElement) return fn();
    const o = new MutationObserver(() => {
      if (document.documentElement) { o.disconnect(); fn(); }
    });
    o.observe(document, { childList: true });
  };

  // ---- 2. Links: same window, no ping, tracking parameters removed ----
  const cleanLink = (el) => {
    if (!el || !el.getAttribute) return;
    if (el.hasAttribute('ping')) el.removeAttribute('ping');
    const href = el.getAttribute('href');
    if (!href || href.charAt(0) === '#' || /^\s*javascript:/i.test(href)) return;
    try {
      const u = new URL(href, location.href);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return;
      let changed = false;
      for (const k of [...u.searchParams.keys()]) {
        if (isTrackParam(k)) { u.searchParams.delete(k); changed = true; }
      }
      if (changed) el.setAttribute('href', u.toString());
    } catch (_) {}
  };
  const handleLink = (e) => {
    const el = e.target && e.target.closest ? e.target.closest('a[target],form[target],a[href],a[ping]') : null;
    if (!el) return;
    const target = el.getAttribute('target');
    if (target && /^_blank$/i.test(target)) el.setAttribute('target', '_self');
    if (el.tagName === 'A' || el.tagName === 'AREA') cleanLink(el);
  };
  nativeAdd.call(document, 'click', handleLink, true);
  nativeAdd.call(document, 'auxclick', handleLink, true);
  nativeAdd.call(document, 'submit', handleLink, true);

  // ---- 3. Ad cleanup ----
  const SLOTS = [
    'ins.adsbygoogle', '.adsbygoogle', '[id^="google_ads_iframe"]', '[id^="div-gpt-ad"]',
    '[data-ad-slot]', '[data-ad-client]', '[data-google-query-id]',
    '[class*="ad-slot"]', '[class*="ad-banner"]', '[id*="ad-slot"]', '[aria-label="Advertisement"]',
  ];
  const SELECTOR = SLOTS.join(',');
  const clean = (root) => {
    if (!root || root.nodeType !== 1) return;
    const list = [root, ...root.querySelectorAll('iframe[src],script[src],img[src],' + SELECTOR)];
    let removed = 0;
    for (const el of list) {
      if (!el.isConnected && el !== root) continue;
      const tag = el.tagName;
      if ((tag === 'IFRAME' || tag === 'SCRIPT' || tag === 'IMG') && el.src && urlBlocked(el.src)) {
        el.remove(); removed++;
      } else if (el !== root && el.matches && el.matches(SELECTOR)) {
        el.remove(); removed++;
      }
    }
    return removed;
  };

  // ---- 4. Toolbar (Shadow DOM) ----
  const host = document.createElement('div');
  const shadow = host.attachShadow({ mode: 'closed' });
  shadow.innerHTML = `
    <style>
      :host { all: initial; position: fixed; left: 0; right: 0; bottom: 0; z-index: 2147483647; display: block; }
      * { box-sizing: border-box; font: 13px system-ui, -apple-system, "Segoe UI", sans-serif; }
      [hidden] { display: none !important; }
      .bar { display: flex; gap: 6px; align-items: center; padding: 7px 9px; background: #15171d; border-top: 1px solid #2d323d; box-shadow: 0 -4px 16px rgba(0,0,0,.35); }
      button { background: #242832; color: #e6e8ee; border: 1px solid #383e4b; border-radius: 7px; padding: 5px 10px; cursor: pointer; line-height: 1.2; }
      button:hover { background: #2f3542; border-color: #4a5263; }
      button:focus-visible, .shield:focus-visible { outline: 2px solid #4c8dff; outline-offset: 1px; }
      .addr { flex: 1; min-width: 0; display: flex; align-items: center; gap: 6px; background: #0c0e12; border: 1px solid #383e4b; border-radius: 8px; padding: 0 10px; }
      .addr:focus-within { border-color: #4c8dff; }
      .sec { display: inline-flex; align-items: center; flex: none; }
      .sec svg { width: 14px; height: 14px; display: block; }
      .sec.ok { color: #4ade80; }
      .sec.warn { color: #fbbf24; }
      input { flex: 1; min-width: 0; background: transparent; color: #e6e8ee; border: 0; outline: 0; padding: 7px 0; font-size: 13px; }
      input::placeholder { color: #6b7385; }
      .shield { display: inline-flex; align-items: center; gap: 4px; flex: none; padding: 5px 9px; border-radius: 7px; border: 1px solid #2d323d; color: #8b93a7; background: #1b1e26; cursor: default; font-variant-numeric: tabular-nums; }
      .shield svg { width: 14px; height: 14px; display: block; }
      .shield.on { color: #4ade80; border-color: #26533a; background: #14231b; }
      .tab { position: fixed; right: 8px; bottom: 8px; opacity: .85; box-shadow: 0 2px 10px rgba(0,0,0,.4); }
    </style>
    <div class="bar" id="bar">
      <button data-cmd="back" title="Back (Alt+Left)" aria-label="Back">&#9664;</button>
      <button data-cmd="forward" title="Forward (Alt+Right)" aria-label="Forward">&#9654;</button>
      <button data-cmd="reload" title="Reload (F5)" aria-label="Reload">&#8635;</button>
      <button data-cmd="home" title="Start page (Alt+Home)" aria-label="Home">Home</button>
      <div class="addr">
        <span class="sec" id="sec" hidden></span>
        <input id="q" type="text" spellcheck="false" autocomplete="off" autocapitalize="off" autocorrect="off" placeholder="Search or enter a web address">
      </div>
      <button id="go">Go</button>
      <span class="shield" id="shield" tabindex="0" title="Privacy: 0 blocked on this page" aria-label="Blocked items on this page">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M12 2l8 3v7c0 5-3.5 8.5-8 10-4.5-1.5-8-5-8-10V5z"/><path d="M8.5 12l2.5 2.5 4.5-5" stroke-linecap="round"/></svg>
        <span id="count">0</span>
      </span>
      <button id="hide" title="Hide toolbar (Ctrl+Shift+B)">Hide</button>
    </div>
    <button class="tab" id="show" hidden title="Show toolbar (Ctrl+Shift+B)">&#9650; Toolbar</button>`;
  const bar = shadow.getElementById('bar');
  const input = shadow.getElementById('q');
  const showBtn = shadow.getElementById('show');
  const secEl = shadow.getElementById('sec');
  const shieldEl = shadow.getElementById('shield');
  const countEl = shadow.getElementById('count');

  const LOCK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';
  const WARN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l9.5 17h-19z"/><path d="M12 10v4" stroke-linecap="round"/><circle cx="12" cy="17.2" r=".6" fill="currentColor"/></svg>';

  const updateSecurity = () => {
    const href = location.href || '';
    if (/^https:/i.test(href)) {
      secEl.className = 'sec ok'; secEl.innerHTML = LOCK; secEl.title = 'Encrypted (HTTPS)';
    } else if (/^http:/i.test(href)) {
      secEl.className = 'sec warn'; secEl.innerHTML = WARN; secEl.title = 'Not encrypted (HTTP). Avoid entering passwords here.';
    } else {
      secEl.className = 'sec'; secEl.innerHTML = ''; secEl.title = ''; secEl.hidden = true;
      return;
    }
    secEl.hidden = false;
  };
  const updateBadge = () => {
    countEl.textContent = String(blocked);
    shieldEl.classList.toggle('on', blocked > 0);
    shieldEl.title = 'Private session: cookies and history clear on exit. Blocked on this page: ' + blocked +
      ' (ads, trackers and tracking links).';
  };
  onBlock = updateBadge;

  const go = () => { const v = input.value.trim(); if (v) send('navigate:' + v); };
  const setHidden = (hidden) => { bar.hidden = hidden; showBtn.hidden = !hidden; };
  const focusAddress = () => { setHidden(false); input.focus(); input.select(); };
  const syncAddress = () => {
    if (shadow.activeElement !== input) input.value = /^https?:/i.test(location.href) ? location.href : '';
    updateSecurity();
  };

  shadow.querySelectorAll('[data-cmd]').forEach((b) =>
    b.addEventListener('click', () => send(b.dataset.cmd)));
  shadow.getElementById('go').addEventListener('click', go);
  shadow.getElementById('hide').addEventListener('click', () => setHidden(true));
  showBtn.addEventListener('click', () => setHidden(false));
  input.addEventListener('keydown', (e) => {
    e.stopPropagation(); // keep page hotkeys from seeing what is typed here
    if (e.key === 'Enter' && !e.isComposing) go();
  });
  input.addEventListener('keyup', (e) => e.stopPropagation());
  input.addEventListener('keypress', (e) => e.stopPropagation());

  // ---- 5. Keyboard shortcuts ----
  nativeAdd.call(window, 'keydown', (e) => {
    let cmd = null;
    if (e.altKey && e.key === 'ArrowLeft') cmd = 'back';
    else if (e.altKey && e.key === 'ArrowRight') cmd = 'forward';
    else if (e.altKey && e.key === 'Home') cmd = 'home';
    else if (e.key === 'F5' || (e.ctrlKey && !e.altKey && (e.key === 'r' || e.key === 'R'))) cmd = 'reload';
    else if (e.ctrlKey && !e.altKey && (e.key === 'l' || e.key === 'L')) {
      e.preventDefault();
      focusAddress();
      return;
    } else if (e.ctrlKey && e.shiftKey && !e.altKey && (e.key === 'b' || e.key === 'B')) {
      e.preventDefault();
      setHidden(!bar.hidden);
      return;
    }
    if (cmd) { e.preventDefault(); send(cmd); }
  }, true);

  // Keep the address field in step with single-page-app navigation.
  for (const name of ['pushState', 'replaceState']) {
    const original = history[name];
    history[name] = function (...args) {
      const result = original.apply(this, args);
      syncAddress();
      return result;
    };
  }
  nativeAdd.call(window, 'popstate', syncAddress);
  nativeAdd.call(window, 'hashchange', syncAddress);

  // ---- 6. Start everything once the document exists ----
  const ensureBar = () => {
    if (!host.isConnected && document.documentElement) document.documentElement.appendChild(host);
  };
  whenRoot(() => {
    const style = document.createElement('style');
    style.textContent = SELECTOR + '{display:none !important}';
    document.documentElement.appendChild(style);
    ensureBar();
    syncAddress();
    updateBadge();
    bump(clean(document.documentElement) || 0);
    new MutationObserver((mutations) => {
      let removed = 0;
      for (const m of mutations) m.addedNodes.forEach((n) => { removed += clean(n) || 0; });
      if (removed) bump(removed);
      ensureBar();
    }).observe(document.documentElement, { childList: true, subtree: true });
  });
})();
// WebDeck injected script: privacy protections, popup/dialog blocking,
// bottom toolbar, shortcuts, ad cleanup and blocked counter.
// Rust replaces __AD_HOSTS__ and __TRACK_PARAMS__ with JSON arrays before injecting.
(() => {
  'use strict';
  if (window.__webdeck) return;
  try { Object.defineProperty(window, '__webdeck', { value: true }); } catch (_) {}

  let blocked = 0;
  let onBlock = () => {};
  function bump(n) { blocked += n || 1; try { onBlock(); } catch (_) {} }

  const define = (obj, name, value) => {
    try { Object.defineProperty(obj, name, { value, writable: true, configurable: true }); } catch (_) {}
  };
  const nativeAdd = EventTarget.prototype.addEventListener;

  const AD_HOSTS = __AD_HOSTS__;
  const TRACK_PARAMS = __TRACK_PARAMS__;
  const hostBlocked = (h) => {
    h = String(h).toLowerCase().replace(/\.$/, '');
    return AD_HOSTS.some((b) => h === b || h.endsWith('.' + b));
  };
  const urlBlocked = (u) => {
    try { return hostBlocked(new URL(String(u), location.href).hostname); } catch (_) { return false; }
  };
  const isTrackParam = (k) => {
    const key = String(k).toLowerCase();
    if (key.startsWith('utm_') || key.startsWith('mtm_')) return true;
    return TRACK_PARAMS.indexOf(key) !== -1;
  };

  // ---- 1. Popups, dialogs, referrer and tracking hooks (every frame) ----
  define(window, 'open', () => null);
  define(window, 'alert', () => undefined);
  define(window, 'confirm', () => false);
  define(window, 'prompt', () => null);
  try {
    Object.defineProperty(window, 'onbeforeunload', { get: () => null, set: () => {}, configurable: true });
  } catch (_) {}
  EventTarget.prototype.addEventListener = function (type, ...rest) {
    if (type === 'beforeunload') return; // ignore leave-page prompts
    return nativeAdd.call(this, type, ...rest);
  };

  // Do Not Track / Global Privacy Control signals for sites that read them.
  define(Navigator.prototype, 'doNotTrack', '1');
  define(Navigator.prototype, 'msDoNotTrack', '1');
  define(Navigator.prototype, 'globalPrivacyControl', true);
  define(Navigator.prototype, 'webdriver', false);

  // Never send analytics beacons.
  define(Navigator.prototype, 'sendBeacon', () => { bump(1); return false; });

  // Deny location, media capture and clipboard reads in script as well as in Rust.
  const denyError = (err) => {
    try { if (typeof err === 'function') setTimeout(() => err({ code: 1, message: 'Permission denied by WebDeck' }), 0); } catch (_) {}
  };
  define(Navigator.prototype, 'geolocation', {
    getCurrentPosition: (_ok, err) => denyError(err),
    watchPosition: () => 0,
    clearWatch: () => {},
  });
  const notAllowed = () => Promise.reject(new DOMException('Permission denied by WebDeck', 'NotAllowedError'));
  try {
    if (navigator.mediaDevices) {
      define(navigator.mediaDevices, 'getUserMedia', notAllowed);
      define(navigator.mediaDevices, 'getDisplayMedia', notAllowed);
    }
  } catch (_) {}
  try {
    if (navigator.clipboard) {
      define(navigator.clipboard, 'readText', notAllowed);
      define(navigator.clipboard, 'read', notAllowed);
    }
  } catch (_) {}
  try {
    if (window.Notification) {
      define(window.Notification, 'requestPermission', (cb) => {
        if (typeof cb === 'function') try { cb('denied'); } catch (_) {}
        return Promise.resolve('denied');
      });
    }
  } catch (_) {}

  // Stop WebRTC from leaking the local IP address.
  define(window, 'RTCPeerConnection', undefined);
  define(window, 'webkitRTCPeerConnection', undefined);
  define(window, 'mozRTCPeerConnection', undefined);

  // Stop JavaScript fetch and XHR from calling known tracker hosts.
  const nativeFetch = window.fetch;
  if (nativeFetch) {
    define(window, 'fetch', function (input, init) {
      const u = typeof input === 'string' ? input : (input && input.url) || '';
      if (urlBlocked(u)) { bump(1); return Promise.reject(new TypeError('Blocked by WebDeck')); }
      return nativeFetch.call(this, input, init);
    });
  }
  const XP = XMLHttpRequest.prototype;
  const nativeOpen = XP.open;
  const nativeSend = XP.send;
  XP.open = function (method, url, ...rest) {
    if (urlBlocked(url)) { this.__wdBlocked = true; bump(1); return; }
    this.__wdBlocked = false;
    return nativeOpen.call(this, method, url, ...rest);
  };
  const nativeSetHeader = XP.setRequestHeader;
  XP.setRequestHeader = function (...args) {
    if (this.__wdBlocked) return;
    return nativeSetHeader.apply(this, args);
  };
  XP.send = function (...args) {
    if (this.__wdBlocked) return;
    return nativeSend.apply(this, args);
  };

  // No referrer in outgoing links and requests.
  const forceNoReferrer = () => {
    try {
      const metas = document.querySelectorAll('meta[name="referrer" i]');
      for (const m of metas) m.setAttribute('content', 'no-referrer');
      if (!metas.length) {
        const meta = document.createElement('meta');
        meta.name = 'referrer';
        meta.content = 'no-referrer';
        (document.head || document.documentElement).appendChild(meta);
      }
    } catch (_) {}
  };
  if (document.documentElement) forceNoReferrer();
  else {
    const ro = new MutationObserver(() => {
      if (document.documentElement) { ro.disconnect(); forceNoReferrer(); }
    });
    ro.observe(document, { childList: true });
  }

  // Everything below runs only in the top page, not in iframes.
  if (window.top !== window.self) return;

  const send = (msg) => { try { window.ipc.postMessage(msg); } catch (_) {} };
  const whenRoot = (fn) => {
    if (document.documentElement) return fn();
    const o = new MutationObserver(() => {
      if (document.documentElement) { o.disconnect(); fn(); }
    });
    o.observe(document, { childList: true });
  };

  // ---- 2. Links: same window, no ping, tracking parameters removed ----
  const cleanLink = (el) => {
    if (!el || !el.getAttribute) return;
    if (el.hasAttribute('ping')) el.removeAttribute('ping');
    const href = el.getAttribute('href');
    if (!href || href.charAt(0) === '#' || /^\s*javascript:/i.test(href)) return;
    try {
      const u = new URL(href, location.href);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return;
      let changed = false;
      for (const k of [...u.searchParams.keys()]) {
        if (isTrackParam(k)) { u.searchParams.delete(k); changed = true; }
      }
      if (changed) el.setAttribute('href', u.toString());
    } catch (_) {}
  };
  const handleLink = (e) => {
    const el = e.target && e.target.closest ? e.target.closest('a[target],form[target],a[href],a[ping]') : null;
    if (!el) return;
    const target = el.getAttribute('target');
    if (target && /^_blank$/i.test(target)) el.setAttribute('target', '_self');
    if (el.tagName === 'A' || el.tagName === 'AREA') cleanLink(el);
  };
  nativeAdd.call(document, 'click', handleLink, true);
  nativeAdd.call(document, 'auxclick', handleLink, true);
  nativeAdd.call(document, 'submit', handleLink, true);

  // ---- 3. Ad cleanup ----
  const SLOTS = [
    'ins.adsbygoogle', '.adsbygoogle', '[id^="google_ads_iframe"]', '[id^="div-gpt-ad"]',
    '[data-ad-slot]', '[data-ad-client]', '[data-google-query-id]',
    '[class*="ad-slot"]', '[class*="ad-banner"]', '[id*="ad-slot"]', '[aria-label="Advertisement"]',
  ];
  const SELECTOR = SLOTS.join(',');
  const clean = (root) => {
    if (!root || root.nodeType !== 1) return;
    const list = [root, ...root.querySelectorAll('iframe[src],script[src],img[src],' + SELECTOR)];
    let removed = 0;
    for (const el of list) {
      if (!el.isConnected && el !== root) continue;
      const tag = el.tagName;
      if ((tag === 'IFRAME' || tag === 'SCRIPT' || tag === 'IMG') && el.src && urlBlocked(el.src)) {
        el.remove(); removed++;
      } else if (el !== root && el.matches && el.matches(SELECTOR)) {
        el.remove(); removed++;
      }
    }
    return removed;
  };

  // ---- 4. Toolbar (Shadow DOM) ----
  const host = document.createElement('div');
  const shadow = host.attachShadow({ mode: 'closed' });
  shadow.innerHTML = `
    <style>
      :host { all: initial; position: fixed; left: 0; right: 0; bottom: 0; z-index: 2147483647; display: block; }
      * { box-sizing: border-box; font: 13px system-ui, -apple-system, "Segoe UI", sans-serif; }
      [hidden] { display: none !important; }
      .bar { display: flex; gap: 6px; align-items: center; padding: 7px 9px; background: #15171d; border-top: 1px solid #2d323d; box-shadow: 0 -4px 16px rgba(0,0,0,.35); }
      button { background: #242832; color: #e6e8ee; border: 1px solid #383e4b; border-radius: 7px; padding: 5px 10px; cursor: pointer; line-height: 1.2; }
      button:hover { background: #2f3542; border-color: #4a5263; }
      button:focus-visible, .shield:focus-visible { outline: 2px solid #4c8dff; outline-offset: 1px; }
      .addr { flex: 1; min-width: 0; display: flex; align-items: center; gap: 6px; background: #0c0e12; border: 1px solid #383e4b; border-radius: 8px; padding: 0 10px; }
      .addr:focus-within { border-color: #4c8dff; }
      .sec { display: inline-flex; align-items: center; flex: none; }
      .sec svg { width: 14px; height: 14px; display: block; }
      .sec.ok { color: #4ade80; }
      .sec.warn { color: #fbbf24; }
      input { flex: 1; min-width: 0; background: transparent; color: #e6e8ee; border: 0; outline: 0; padding: 7px 0; font-size: 13px; }
      input::placeholder { color: #6b7385; }
      .shield { display: inline-flex; align-items: center; gap: 4px; flex: none; padding: 5px 9px; border-radius: 7px; border: 1px solid #2d323d; color: #8b93a7; background: #1b1e26; cursor: default; font-variant-numeric: tabular-nums; }
      .shield svg { width: 14px; height: 14px; display: block; }
      .shield.on { color: #4ade80; border-color: #26533a; background: #14231b; }
      .tab { position: fixed; right: 8px; bottom: 8px; opacity: .85; box-shadow: 0 2px 10px rgba(0,0,0,.4); }
    </style>
    <div class="bar" id="bar">
      <button data-cmd="back" title="Back (Alt+Left)" aria-label="Back">&#9664;</button>
      <button data-cmd="forward" title="Forward (Alt+Right)" aria-label="Forward">&#9654;</button>
      <button data-cmd="reload" title="Reload (F5)" aria-label="Reload">&#8635;</button>
      <button data-cmd="home" title="Start page (Alt+Home)" aria-label="Home">Home</button>
      <div class="addr">
        <span class="sec" id="sec" hidden></span>
        <input id="q" type="text" spellcheck="false" autocomplete="off" autocapitalize="off" autocorrect="off" placeholder="Search or enter a web address">
      </div>
      <button id="go">Go</button>
      <span class="shield" id="shield" tabindex="0" title="Privacy: 0 blocked on this page" aria-label="Blocked items on this page">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M12 2l8 3v7c0 5-3.5 8.5-8 10-4.5-1.5-8-5-8-10V5z"/><path d="M8.5 12l2.5 2.5 4.5-5" stroke-linecap="round"/></svg>
        <span id="count">0</span>
      </span>
      <button id="hide" title="Hide toolbar (Ctrl+Shift+B)">Hide</button>
    </div>
    <button class="tab" id="show" hidden title="Show toolbar (Ctrl+Shift+B)">&#9650; Toolbar</button>`;
  const bar = shadow.getElementById('bar');
  const input = shadow.getElementById('q');
  const showBtn = shadow.getElementById('show');
  const secEl = shadow.getElementById('sec');
  const shieldEl = shadow.getElementById('shield');
  const countEl = shadow.getElementById('count');

  const LOCK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';
  const WARN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l9.5 17h-19z"/><path d="M12 10v4" stroke-linecap="round"/><circle cx="12" cy="17.2" r=".6" fill="currentColor"/></svg>';

  const updateSecurity = () => {
    const href = location.href || '';
    if (/^https:/i.test(href)) {
      secEl.className = 'sec ok'; secEl.innerHTML = LOCK; secEl.title = 'Encrypted (HTTPS)';
    } else if (/^http:/i.test(href)) {
      secEl.className = 'sec warn'; secEl.innerHTML = WARN; secEl.title = 'Not encrypted (HTTP). Avoid entering passwords here.';
    } else {
      secEl.className = 'sec'; secEl.innerHTML = ''; secEl.title = ''; secEl.hidden = true;
      return;
    }
    secEl.hidden = false;
  };
  const updateBadge = () => {
    countEl.textContent = String(blocked);
    shieldEl.classList.toggle('on', blocked > 0);
    shieldEl.title = 'Private session: cookies and history clear on exit. Blocked on this page: ' + blocked +
      ' (ads, trackers and tracking links).';
  };
  onBlock = updateBadge;

  const go = () => { const v = input.value.trim(); if (v) send('navigate:' + v); };
  const setHidden = (hidden) => { bar.hidden = hidden; showBtn.hidden = !hidden; };
  const focusAddress = () => { setHidden(false); input.focus(); input.select(); };
  const syncAddress = () => {
    if (shadow.activeElement !== input) input.value = /^https?:/i.test(location.href) ? location.href : '';
    updateSecurity();
  };

  shadow.querySelectorAll('[data-cmd]').forEach((b) =>
    b.addEventListener('click', () => send(b.dataset.cmd)));
  shadow.getElementById('go').addEventListener('click', go);
  shadow.getElementById('hide').addEventListener('click', () => setHidden(true));
  showBtn.addEventListener('click', () => setHidden(false));
  input.addEventListener('keydown', (e) => {
    e.stopPropagation(); // keep page hotkeys from seeing what is typed here
    if (e.key === 'Enter' && !e.isComposing) go();
  });
  input.addEventListener('keyup', (e) => e.stopPropagation());
  input.addEventListener('keypress', (e) => e.stopPropagation());

  // ---- 5. Keyboard shortcuts ----
  nativeAdd.call(window, 'keydown', (e) => {
    let cmd = null;
    if (e.altKey && e.key === 'ArrowLeft') cmd = 'back';
    else if (e.altKey && e.key === 'ArrowRight') cmd = 'forward';
    else if (e.altKey && e.key === 'Home') cmd = 'home';
    else if (e.key === 'F5' || (e.ctrlKey && !e.altKey && (e.key === 'r' || e.key === 'R'))) cmd = 'reload';
    else if (e.ctrlKey && !e.altKey && (e.key === 'l' || e.key === 'L')) {
      e.preventDefault();
      focusAddress();
      return;
    } else if (e.ctrlKey && e.shiftKey && !e.altKey && (e.key === 'b' || e.key === 'B')) {
      e.preventDefault();
      setHidden(!bar.hidden);
      return;
    }
    if (cmd) { e.preventDefault(); send(cmd); }
  }, true);

  // Keep the address field in step with single-page-app navigation.
  for (const name of ['pushState', 'replaceState']) {
    const original = history[name];
    history[name] = function (...args) {
      const result = original.apply(this, args);
      syncAddress();
      return result;
    };
  }
  nativeAdd.call(window, 'popstate', syncAddress);
  nativeAdd.call(window, 'hashchange', syncAddress);

  // ---- 6. Start everything once the document exists ----
  const ensureBar = () => {
    if (!host.isConnected && document.documentElement) document.documentElement.appendChild(host);
  };
  whenRoot(() => {
    const style = document.createElement('style');
    style.textContent = SELECTOR + '{display:none !important}';
    document.documentElement.appendChild(style);
    ensureBar();
    syncAddress();
    updateBadge();
    bump(clean(document.documentElement) || 0);
    new MutationObserver((mutations) => {
      let removed = 0;
      for (const m of mutations) m.addedNodes.forEach((n) => { removed += clean(n) || 0; });
      if (removed) bump(removed);
      ensureBar();
    }).observe(document.documentElement, { childList: true, subtree: true });
  });
})();

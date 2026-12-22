
// WebDeck script. The same file serves two roles, filled in by Rust:
//   'ui'   - the tab strip and address bar (its own web view at the top)
//   'page' - privacy protections and shortcuts inside every web page
(() => {
  'use strict';
  if (window.__webdeck) return;
  try { Object.defineProperty(window, '__webdeck', { value: true }); } catch (_) {}

  const ROLE = '__ROLE__';
  const TOKEN = '__TOKEN__'; // stays inside this closure, so pages cannot forge commands
  const AD_HOSTS = __AD_HOSTS__;

  // Keep private references before any page script can replace them.
  const wv = window.chrome && window.chrome.webview;
  const post = wv ? wv.postMessage.bind(wv) : window.ipc ? window.ipc.postMessage.bind(window.ipc) : () => {}; // frames may lack ipc
  const nativeAdd = EventTarget.prototype.addEventListener;
  const send = (msg) => { try { post(TOKEN + '|' + msg); } catch (_) {} };
  const on = (target, type, fn) => nativeAdd.call(target, type, fn, true);

  // ---- Shortcuts (both roles) ----
  const shortcut = (e) => {
    const k = e.key.toLowerCase();
    if (e.altKey && !e.ctrlKey) {
      if (k === 'arrowleft') return 'back';
      if (k === 'arrowright') return 'forward';
      if (k === 'home') return 'home';
      return null;
    }
    if (k === 'f5') return 'reload';
    if (!e.ctrlKey || e.altKey) return null;
    if (k === 't') return e.shiftKey ? 'reopen' : 'newtab';
    if (k === 'w') return 'close';
    if (k === 'tab') return e.shiftKey ? 'prevtab' : 'nexttab';
    if (k === 'r') return 'reload';
    if (k === 'l') return 'address';
    return null;
  };
  on(window, 'keydown', (e) => {
    if (!e.isTrusted || typeof e.key !== 'string') return;
    const cmd = shortcut(e);
    if (cmd) { e.preventDefault(); e.stopPropagation(); send(cmd); }
  });

  // ---- Toolbar web view ----
  function startUi() {
    document.head.innerHTML = `<style>
      * { box-sizing: border-box; font: 13px system-ui, "Segoe UI", sans-serif; }
      body { margin: 0; overflow: hidden; background: #1c1b22; color: #fbfbfe; user-select: none; }
      .row { display: flex; gap: 4px; align-items: center; padding: 0 8px; }
      #tabs { height: 34px; padding-top: 4px; }
      .tab { display: flex; align-items: center; flex: 0 1 200px; min-width: 36px; height: 30px; border-radius: 6px; background: transparent; color: #cfcfd8; }
      .tab.active { box-shadow: 0 0 4px #0008; background: #42414d; color: #fff; }
      .tab span { flex: 1; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; padding: 0 8px; cursor: default; }
      button { background: transparent; color: inherit; border: 0; border-radius: 6px; padding: 5px 9px; cursor: pointer; }
      button:hover { background: #363b47; }
      #bar { height: 42px; background: #2b2a33; }
      input { flex: 1; min-width: 0; background: #0f1115; color: #e6e8ee; border: 1px solid transparent; border-radius: 8px; padding: 6px 10px; }
      input:focus { outline: 2px solid #00ddff; border-color: transparent; }
    </style>`;
    document.body.innerHTML = `
      <div class="row" id="tabs"></div>
      <div class="row" id="bar">
        <button data-cmd="back" title="Back (Alt+Left)">&#9664;</button>
        <button data-cmd="forward" title="Forward (Alt+Right)">&#9654;</button>
        <button data-cmd="reload" title="Reload (F5)">&#8635;</button>
        <button data-cmd="home" title="Start page (Alt+Home)">Home</button>
        <input id="q" spellcheck="false" autocomplete="off" placeholder="Search or enter a web address">
        <span id="st" style="max-width:220px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis"></span>
        <button data-cmd="media" title="Download media on this page">&#11015; Media</button>
      </div>`;
    const tabs = document.getElementById('tabs');
    const input = document.getElementById('q');
    let shown = null;
    const button = (text, title, cmd) => {
      const b = document.createElement('button');
      b.textContent = text;
      b.title = title;
      b.addEventListener('click', () => send(cmd));
      return b;
    };
    document.querySelectorAll('[data-cmd]').forEach((b) =>
      b.addEventListener('click', () => send(b.dataset.cmd)));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing && input.value.trim()) send('navigate:' + input.value);
    });

    window.render = (state) => {
      tabs.textContent = '';
      document.getElementById('st').textContent = document.getElementById('st').title = state.status;
      for (const t of state.tabs) {
        const tab = document.createElement('div');
        tab.className = 'tab' + (t.id === state.active ? ' active' : '');
        const label = document.createElement('span');
        label.textContent = t.title || 'New tab'; // textContent: titles are never run as HTML
        label.title = t.title;
        tab.append(label, button('\u00d7', 'Close tab (Ctrl+W)', 'close:' + t.id));
        tab.addEventListener('mousedown', (e) => {
          if (e.target.tagName !== 'BUTTON') send((e.button === 1 ? 'close:' : 'select:') + t.id);
        });
        tabs.append(tab);
      }
      tabs.append(button('+', 'New tab (Ctrl+T)', 'newtab'));
      // Do not overwrite what the user is typing unless the tab changed.
      if (shown !== state.active || document.activeElement !== input) input.value = state.url;
      shown = state.active;
    };
    window.focusAddress = () => { input.focus(); input.select(); };
    send('ready');
  }

  if (ROLE === 'ui') {
    on(document, 'DOMContentLoaded', startUi);
    return;
  }

  // ---- Page role: popups and privacy (every frame) ----
  const define = (obj, name, value) => {
    try { Object.defineProperty(obj, name, { value, writable: true, configurable: true }); } catch (_) {}
  };
  define(window, 'open', () => null);
  define(Navigator.prototype, 'doNotTrack', '1');
  define(Navigator.prototype, 'globalPrivacyControl', true);
  define(Navigator.prototype, 'sendBeacon', () => false);
  define(window, 'RTCPeerConnection', undefined); // no local IP leaks (also disables web calls)
  define(window, 'webkitRTCPeerConnection', undefined);

  const denied = () => Promise.reject(new DOMException('Blocked by WebDeck', 'NotAllowedError'));
  const noLocation = (_ok, err) => {
    if (typeof err === 'function') setTimeout(() => err({ code: 1, message: 'Blocked by WebDeck' }), 0);
  };
  define(Navigator.prototype, 'geolocation', {
    getCurrentPosition: noLocation,
    watchPosition: (ok, err) => { noLocation(ok, err); return 0; },
    clearWatch: () => {},
  });
  if (navigator.mediaDevices) {
    define(navigator.mediaDevices, 'getUserMedia', denied);
    define(navigator.mediaDevices, 'getDisplayMedia', denied);
  }
  if (navigator.clipboard) {
    define(navigator.clipboard, 'read', denied);
    define(navigator.clipboard, 'readText', denied);
  }
  if (window.Notification) define(window.Notification, 'requestPermission', () => Promise.resolve('denied'));

  const hostBlocked = (h) => {
    h = h.toLowerCase().replace(/\.$/, '');
    return AD_HOSTS.some((b) => h === b || h.endsWith('.' + b));
  };
  const isAdUrl = (u) => {
    try { return hostBlocked(new URL(String(u), location.href).hostname); } catch (_) { return false; }
  };

  // Blocked requests fail with an error, so pages do not hang waiting.
  const nativeFetch = window.fetch;
  if (nativeFetch) {
    define(window, 'fetch', function (input, init) {
      if (isAdUrl((input && input.url) || input)) return Promise.reject(new TypeError('Blocked by WebDeck'));
      return nativeFetch.call(this, input, init);
    });
  }
  const xhr = XMLHttpRequest.prototype;
  const blockedXhr = new WeakSet();
  const open = xhr.open;
  const sendXhr = xhr.send;
  xhr.open = function (method, url, ...rest) {
    if (isAdUrl(url)) blockedXhr.add(this); else blockedXhr.delete(this);
    return open.call(this, method, url, ...rest);
  };
  xhr.send = function (...args) {
    if (!blockedXhr.has(this)) return sendXhr.apply(this, args);
    setTimeout(() => {
      this.abort();
      this.dispatchEvent(new ProgressEvent('error'));
      this.dispatchEvent(new ProgressEvent('loadend'));
    }, 0);
  };

  // Upgrade form targets up front, so a POST is not turned into a GET.
  on(document, 'submit', (e) => {
    const u = new URL(e.target.action || location.href, location.href);
    if (u.protocol === 'http:' && u.hostname.includes('.') && !/^[\d.]+$/.test(u.hostname)) { u.protocol = 'https:'; e.target.action = u.href; }
  });

  // Tell Rust not to unload a tab that holds typed text or has played media.
  let kept = false;
  const keep = (e) => { if (!kept && e.isTrusted) { kept = true; send('keep'); } };
  on(document, 'input', keep);
  on(document, 'play', keep);

  // Everything below runs only in the top page.
  if (window.top !== window.self) return;

  // Single-page apps change the address without loading a new page.
  for (const name of ['pushState', 'replaceState']) {
    const original = history[name];
    history[name] = function (...args) {
      const result = original.apply(this, args);
      send('sync');
      return result;
    };
  }
  on(window, 'popstate', () => send('sync'));
  on(window, 'hashchange', () => send('sync'));

  // ---- Ad cleanup ----
  const SELECTOR = [
    'ins.adsbygoogle', '.adsbygoogle', '[id^="google_ads_iframe"]', '[id^="div-gpt-ad"]',
    '[data-ad-slot]', '[data-ad-client]', '[data-google-query-id]',
    '[class*="ad-slot"]', '[class*="ad-banner"]', '[id*="ad-slot"]', '[aria-label="Advertisement"]',
  ].join(',');
  const clean = (root) => {
    if (!root || root.nodeType !== 1) return;
    for (const el of [root, ...root.querySelectorAll('iframe[src],script[src],img[src],' + SELECTOR)]) {
      if (['IFRAME', 'SCRIPT', 'IMG'].includes(el.tagName) && el.src && isAdUrl(el.src)) el.remove();
      else if (el !== document.documentElement && el.matches(SELECTOR)) el.remove();
    }
  };
  const start = () => {
    const style = document.createElement('style');
    style.textContent = SELECTOR + '{display:none !important}';
    document.documentElement.appendChild(style);
    clean(document.documentElement);
    new MutationObserver((mutations) => {
      for (const m of mutations) m.addedNodes.forEach(clean);
    }).observe(document.documentElement, { childList: true, subtree: true });
  };
  if (document.documentElement) start();
  else on(document, 'DOMContentLoaded', start);
})();

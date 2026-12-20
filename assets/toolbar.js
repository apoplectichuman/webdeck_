// WebDeck injected script: popup/dialog blocking, bottom toolbar, shortcuts, ad cleanup.
// Rust replaces __AD_HOSTS__ with a JSON array of host names before injecting.
(() => {
  'use strict';
  if (window.__webdeck) return;
  try { Object.defineProperty(window, '__webdeck', { value: true }); } catch (_) {}

  // ---- 1. Popups and dialogs (every frame) ----
  const define = (obj, name, value) => {
    try { Object.defineProperty(obj, name, { value, writable: true, configurable: true }); } catch (_) {}
  };
  define(window, 'open', () => null);
  define(window, 'alert', () => undefined);
  define(window, 'confirm', () => false);
  define(window, 'prompt', () => null);
  try {
    Object.defineProperty(window, 'onbeforeunload', { get: () => null, set: () => {}, configurable: true });
  } catch (_) {}
  const nativeAdd = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function (type, ...rest) {
    if (type === 'beforeunload') return; // ignore leave-page prompts
    return nativeAdd.call(this, type, ...rest);
  };

  // Everything below runs only in the top page, not in iframes.
  if (window.top !== window.self) return;

  const AD_HOSTS = __AD_HOSTS__;
  const send = (msg) => { try { window.ipc.postMessage(msg); } catch (_) {} };
  const whenRoot = (fn) => {
    if (document.documentElement) return fn();
    const o = new MutationObserver(() => {
      if (document.documentElement) { o.disconnect(); fn(); }
    });
    o.observe(document, { childList: true });
  };

  // ---- 2. target="_blank" links and forms open in the same window ----
  const sameWindow = (e) => {
    const el = e.target && e.target.closest ? e.target.closest('a[target],form[target]') : null;
    if (el && /^_blank$/i.test(el.getAttribute('target'))) el.setAttribute('target', '_self');
  };
  nativeAdd.call(document, 'click', sameWindow, true);
  nativeAdd.call(document, 'auxclick', sameWindow, true);
  nativeAdd.call(document, 'submit', sameWindow, true);

  // ---- 3. Ad cleanup ----
  const SLOTS = [
    'ins.adsbygoogle', '.adsbygoogle', '[id^="google_ads_iframe"]', '[id^="div-gpt-ad"]',
    '[data-ad-slot]', '[data-ad-client]', '[data-google-query-id]',
    '[class*="ad-slot"]', '[class*="ad-banner"]', '[id*="ad-slot"]', '[aria-label="Advertisement"]',
  ];
  const SELECTOR = SLOTS.join(',');
  const hostBlocked = (h) => {
    h = h.toLowerCase();
    return AD_HOSTS.some((b) => h === b || h.endsWith('.' + b));
  };
  const isAdUrl = (u) => {
    try { return hostBlocked(new URL(u, location.href).hostname); } catch (_) { return false; }
  };
  const clean = (root) => {
    if (!root || root.nodeType !== 1) return;
    const list = [root, ...root.querySelectorAll('iframe[src],script[src],' + SELECTOR)];
    for (const el of list) {
      const tag = el.tagName;
      if ((tag === 'IFRAME' || tag === 'SCRIPT') && el.src && isAdUrl(el.src)) el.remove();
      else if (el.matches(SELECTOR)) el.remove();
    }
  };

  // ---- 4. Toolbar (Shadow DOM) ----
  const host = document.createElement('div');
  const shadow = host.attachShadow({ mode: 'closed' });
  shadow.innerHTML = `
    <style>
      :host { all: initial; position: fixed; left: 0; right: 0; bottom: 0; z-index: 2147483647; display: block; }
      * { box-sizing: border-box; font: 13px system-ui, -apple-system, "Segoe UI", sans-serif; }
      [hidden] { display: none !important; }
      .bar { display: flex; gap: 6px; align-items: center; padding: 6px 8px; background: #1b1d23; border-top: 1px solid #343842; }
      button { background: #2a2e37; color: #e6e8ee; border: 1px solid #3b404c; border-radius: 6px; padding: 5px 10px; cursor: pointer; }
      button:hover { background: #363b47; }
      input { flex: 1; min-width: 0; background: #0f1115; color: #e6e8ee; border: 1px solid #3b404c; border-radius: 6px; padding: 6px 10px; }
      input:focus { outline: 2px solid #4c8dff; border-color: transparent; }
      .tab { position: fixed; right: 8px; bottom: 8px; opacity: .85; }
    </style>
    <div class="bar" id="bar">
      <button data-cmd="back" title="Back (Alt+Left)" aria-label="Back">&#9664;</button>
      <button data-cmd="forward" title="Forward (Alt+Right)" aria-label="Forward">&#9654;</button>
      <button data-cmd="reload" title="Reload (F5)" aria-label="Reload">&#8635;</button>
      <button data-cmd="home" title="Start page (Alt+Home)" aria-label="Home">Home</button>
      <input id="q" type="text" spellcheck="false" autocomplete="off" placeholder="Search or enter a web address">
      <button id="go">Go</button>
      <button id="hide" title="Hide toolbar">Hide</button>
    </div>
    <button class="tab" id="show" hidden title="Show toolbar">&#9650; Toolbar</button>`;
  const bar = shadow.getElementById('bar');
  const input = shadow.getElementById('q');
  const showBtn = shadow.getElementById('show');

  const go = () => { const v = input.value.trim(); if (v) send('navigate:' + v); };
  const setHidden = (hidden) => { bar.hidden = hidden; showBtn.hidden = !hidden; };
  const focusAddress = () => { setHidden(false); input.focus(); input.select(); };
  const syncAddress = () => {
    if (shadow.activeElement !== input) input.value = /^https?:/i.test(location.href) ? location.href : '';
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
    clean(document.documentElement);
    new MutationObserver((mutations) => {
      for (const m of mutations) m.addedNodes.forEach(clean);
      ensureBar();
    }).observe(document.documentElement, { childList: true, subtree: true });
  });
})();

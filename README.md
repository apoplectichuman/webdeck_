# WebDeck

A small, low-memory, privacy-first desktop web viewer written in Rust. It opens any web address you type, in one window, with a toolbar at the bottom. It uses the web engine already installed on your computer (WebView2 on Windows, WebKit on macOS and Linux), so it does not bundle a browser engine.

It is a generic viewer. It is not made for any particular website.

## What it does

- One window, no tabs. The window title follows the page title.
- Bottom toolbar on every page: Back, Forward, Reload, Home, address/search field with a security mark, Go, a privacy shield with the blocked count, and Hide (folds the bar away; a small "Toolbar" button or Ctrl+Shift+B brings it back). The bar is drawn inside a Shadow DOM so page styles cannot break it. It floats over the bottom edge of the page.
- Address field: text with a scheme or a dot is opened as an address (`https://` is added if missing). Anything else is searched on DuckDuckGo.
- Blocks popups: new-window requests are denied, `window.open`, `alert`, `confirm`, `prompt` and the leave-page prompt are disabled, and `target="_blank"` links open in the same window.
- Blocks ads and trackers (see below).
- Shortcuts: Alt+Left back, Alt+Right forward, F5 or Ctrl+R reload, Alt+Home start page, Ctrl+L focus the address field, Ctrl+Shift+B hide/show the toolbar.
- Start page with quick links and a short list of the active privacy protections.

## Privacy protections

- **Private session.** The web view runs in incognito mode: cookies, local storage and cache live only in memory and are gone when the window closes.
- **All site permissions denied.** Camera, microphone, location, notifications, clipboard read, sensors, MIDI, display capture, autoplay and other permission requests are refused by the Rust side (`with_permission_handler`). The injected script also makes the matching browser APIs fail at once (geolocation, `getUserMedia`, `getDisplayMedia`, clipboard read, notifications).
- **No referrer.** A `no-referrer` meta tag is forced into every page and frame, so sites do not get the address of the page you came from.
- **No autofill.** Browser form autofill is off.
- **No WebRTC IP leak.** `RTCPeerConnection` and its vendor aliases are removed, so pages cannot probe your local IP address.
- **No analytics beacons.** `navigator.sendBeacon` is disabled.
- **Tracking parameters removed.** Parameters such as `utm_*`, `fbclid`, `gclid`, `msclkid` and `mc_cid` are removed from typed addresses in Rust (`strip_tracking_params`) and from links before they open, and `ping` attributes are removed.
- **Privacy signals.** `navigator.doNotTrack` is `"1"` and `navigator.globalPrivacyControl` is `true` for sites that respect them.
- **No background tracker calls from scripts.** `fetch` and `XMLHttpRequest` calls to blocked hosts fail in the page.
- **Safe navigation only.** Top-level navigation is limited to `http`, `https` and internal pages. Other schemes (`file:`, `javascript:`, custom app schemes) are refused.

## Ad blocking: what it is and is not

The block list is built in (`src/adblock.rs`) and covers common ad exchanges, analytics, data brokers, social pixels and tag managers. It is **not** a full filter-list engine like uBlock Origin. It does these things:

1. Blocks top-level navigation to listed ad/tracker hosts and their subdomains.
2. Removes iframes, scripts and images whose address matches the list, fails matching `fetch`/XHR calls, and removes elements with common ad-slot markers. This runs on every page and keeps watching for new elements. Scripts that already ran before they were removed are not undone.
3. Hides common ad-slot elements with CSS.
4. Shows how many items were blocked on the page in the toolbar shield.

Expect some ads to get through. Requests made directly by the browser engine (for example CSS background images, fonts or preload hints) are not filtered, and first-party analytics on the same host as the page are not blocked.

The incognito mode needs WebView2 Runtime 101.0.1210.39 or newer on Windows (it is already installed on current Windows 10/11 PCs). Incognito does not hide your IP address from the sites you open, and it does not stop the network operator from seeing your traffic. Use a trusted VPN or the Tor Browser if you need that.

## Run

You need [Rust](https://rustup.rs) (recent stable).

```
cargo run --release
```

The finished program is `target/release/webdeck` (`webdeck.exe` on Windows).

## Checks

```
cargo test
```

The tests cover the host list, tracking-parameter stripping, URL safety and address normalization.

## System requirements

- **Windows 10/11**: the Microsoft Edge WebView2 Runtime. It is already installed on most Windows 10/11 PCs. If not, get it from Microsoft ("WebView2 Runtime", Evergreen).
- **macOS**: a recent macOS. WebKit is built in.
- **Linux**: GTK 3 and WebKitGTK 4.1. To build, install the development packages, for example on Debian/Ubuntu:
  `sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev build-essential pkg-config`

## Use it on Windows like an app

1. Put `webdeck.exe` in a folder you like, for example `C:\Apps\WebDeck`.
2. Right-click it, choose **Show more options** > **Send to** > **Desktop (create shortcut)**, or choose **Pin to Start** / **Pin to taskbar**.
3. Double-click to start. There is no installer and no console window.

## Get a Windows .exe without installing Rust

Push this project to GitHub. The workflow in `.github/workflows/windows-build.yml` builds it on a Windows runner. Open the **Actions** tab, run **Build Windows app**, and download the `webdeck-windows` artifact.

## Project layout

```
Cargo.toml, Cargo.lock      project and locked dependency versions
src/main.rs                 window, web view, private session settings, IPC commands, title updates
src/adblock.rs              host list, tracking parameters, URL cleaning, address normalization
assets/toolbar.js           injected toolbar, privacy hooks, popup blocking, ad cleanup
assets/home.html            start page
.github/workflows/windows-build.yml   Windows build on GitHub Actions
```

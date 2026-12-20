# WebDeck

A small, low-memory desktop web viewer written in Rust. It opens any web address you type, in one window, with a toolbar at the bottom. It uses the web engine already installed on your computer (WebView2 on Windows, WebKit on macOS and Linux), so it does not bundle a browser engine.

It is a generic viewer. It is not made for any particular website.

## What it does

- One window, no tabs. The window title follows the page title.
- Bottom toolbar on every page: Back, Forward, Reload, Home, address/search field, Go, and Hide (folds the bar away; a small "Toolbar" button brings it back). The bar is drawn inside a Shadow DOM so page styles cannot break it. It floats over the bottom edge of the page.
- Address field: text with a scheme or a dot is opened as an address (`https://` is added if missing). Anything else is searched on DuckDuckGo.
- Blocks popups: new-window requests are denied, `window.open`, `alert`, `confirm`, `prompt` and the leave-page prompt are disabled, and `target="_blank"` links open in the same window.
- Basic ad blocking (see below).
- Shortcuts: Alt+Left back, Alt+Right forward, F5 or Ctrl+R reload, Alt+Home start page, Ctrl+L focus the address field.
- Start page with quick links to Wikipedia, OpenStreetMap, Project Gutenberg and MDN Web Docs.

## Ad blocking: what it is and is not

The block list is small and built in (`src/adblock.rs`). It is **not** a full filter-list engine like uBlock Origin. It does three things:

1. Blocks top-level navigation to listed ad/tracker hosts and their subdomains.
2. Removes iframes and scripts whose address matches the list, and removes elements with common ad-slot markers. This runs on every page and keeps watching for new elements. Scripts that already ran before they were removed are not undone.
3. Hides common ad-slot elements with CSS.

Expect many ads to get through. Requests that pages make in the background (images, fetch calls) are not filtered.

## Run

You need [Rust](https://rustup.rs) (recent stable).

```
cargo run --release
```

The finished program is `target/release/webdeck` (`webdeck.exe` on Windows).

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
src/main.rs                 window, web view, IPC commands, title updates
src/adblock.rs              host list, URL checks, address normalization
assets/toolbar.js           injected toolbar, shortcuts, popup blocking, ad cleanup
assets/home.html            start page
.github/workflows/windows-build.yml   Windows build on GitHub Actions
```

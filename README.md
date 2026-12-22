[README.md](https://github.com/user-attachments/files/36720012/README.md)
[README.md](https://github.com/user-attachments/files/36697385/README.md)

# WebDeck

A small, low-memory desktop web browser written in Rust, with tabs and a toolbar at the top. It uses the web engine already installed on your computer (WebView2 on Windows, WebKit on macOS and Linux), so it does not bundle a browser engine.

It is a generic viewer. It is not made for any particular website.

## What it does

- Tabs, with the tab strip and address bar at the top in their own web view, so pages cannot cover or restyle them.
- Shortcuts: Ctrl+T new tab, Ctrl+W close, Ctrl+Shift+T reopen, Ctrl+Tab / Ctrl+Shift+Tab switch, Ctrl+L address bar, F5 or Ctrl+R reload, Alt+Left / Alt+Right back and forward, Alt+Home start page. Middle-click closes a tab.
- New-window links open in a new tab. `window.open` is disabled. `alert`, `confirm` and leave-page prompts work normally.
- Private session (incognito web views). Tracking parameters are removed and `http` is upgraded to `https` for public host names (page-load rewriting is Windows only). An `http`-only site may fail to load.
- Location, camera, microphone, clipboard reading, notification requests, beacons and WebRTC are blocked in script. Web calls will not work.
- Background tabs use low memory mode on Windows and are unloaded after 15 minutes. They reload when selected. Tabs where you typed or played media in the top page are kept.
- Closing a tab does not ask about unsaved changes.

## Ad blocking: what it is and is not

The block list is small and built in (`src/adblock.rs`). It is **not** a full filter-list engine like uBlock Origin. It blocks navigation to listed hosts, fails `fetch`/XHR calls to them, and removes matching frames, scripts, images and common ad slots. It works from inside the page, so some requests still go out and many ads get through.

## Run

You need [Rust](https://rustup.rs) (recent stable).

```
cargo run --release
```

The finished program is `target/release/webdeck` (`webdeck.exe` on Windows).

## System requirements

- **Windows 10/11**: the Microsoft Edge WebView2 Runtime. It is already installed on most Windows 10/11 PCs. If not, get it from Microsoft ("WebView2 Runtime", Evergreen).
- **macOS**: a recent macOS. WebKit is built in.
- **Linux**: X11 only for now (not native Wayland), untested. GTK 3 and WebKitGTK 4.1. To build, install the development packages, for example on Debian/Ubuntu:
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
src/main.rs                 window, tabs, web views, IPC commands
src/adblock.rs              host list, URL checks, address normalization
assets/toolbar.js           toolbar UI, shortcuts, privacy protections, ad cleanup
assets/home.html            start page
.github/workflows/windows-build.yml   Windows build on GitHub Actions
```

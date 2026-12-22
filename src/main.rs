#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod adblock;
mod download;

use std::{
    collections::hash_map::RandomState,
    error::Error,
    hash::{BuildHasher, Hasher},
    sync::Mutex,
    time::{Duration, Instant},
};

use tao::{
    dpi::{LogicalPosition, LogicalSize},
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoop, EventLoopBuilder, EventLoopProxy},
    window::{Window, WindowBuilder},
};
use wry::{NewWindowResponse, PageLoadEvent, Rect, WebView, WebViewBuilder};

#[cfg(target_os = "windows")]
use wry::{MemoryUsageLevel, WebViewBuilderExtWindows, WebViewExtWindows};

const APP_NAME: &str = "WebDeck";
const HOME_HTML: &str = include_str!("../assets/home.html");
const TOOLBAR_JS: &str = include_str!("../assets/toolbar.js");
const UI_HTML: &str = "<!doctype html><html><head><meta charset=\"utf-8\"></head><body></body></html>";
const TOOLBAR_HEIGHT: f64 = 76.0;
/// A background tab unused for this long is unloaded to free memory.
const UNLOAD_AFTER: Duration = Duration::from_secs(15 * 60);
const MAX_CLOSED: usize = 10;

/// Messages sent from web view callbacks to the event loop.
/// A `u32` is the id of the tab the message came from.
#[derive(Debug)]
enum UserEvent {
    /// Text sent over IPC: `None` is the toolbar, `Some` is a tab.
    Ipc(Option<u32>, String),
    Title(u32, String),
    Loading(u32),
    Sync,
    Redirect(u32, String),
    Open(String),
    Download(String),
    Status(String),
}

struct Tab {
    id: u32,
    /// `None` while the tab is unloaded.
    view: Option<WebView>,
    /// Empty for the start page.
    url: String,
    title: String,
    /// The user typed here or played media, so unloading would lose something.
    keep: bool,
    last_used: Instant,
}

struct Browser {
    window: Window,
    toolbar: WebView,
    proxy: EventLoopProxy<UserEvent>,
    token: String,
    tabs: Vec<Tab>,
    active: usize,
    next_id: u32,
    closed: Vec<String>,
    status: String,
}

/// A random value that web pages cannot guess.
fn make_token() -> String {
    let random = || RandomState::new().build_hasher().finish();
    format!("{:016x}{:016x}", random(), random())
}

fn script(role: &str, token: &str) -> String {
    let hosts: Vec<String> = adblock::ad_hosts().iter().map(|h| js_string(h)).collect();
    TOOLBAR_JS
        .replace("__ROLE__", role)
        .replace("__TOKEN__", token)
        .replace("__AD_HOSTS__", &format!("[{}]", hosts.join(",")))
}

/// Quote text as a JavaScript string literal.
fn js_string(text: &str) -> String {
    let mut out = String::from("\"");
    for c in text.chars() {
        match c {
            '"' | '\\' => {
                out.push('\\');
                out.push(c);
            }
            c if c.is_control() || c == '\u{2028}' || c == '\u{2029}' => {
                out.push_str(&format!("\\u{:04x}", c as u32));
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// Only web addresses are shown or remembered; anything else is the start page.
fn web_url(url: String) -> String {
    if url.starts_with("https://") || url.starts_with("http://") {
        url
    } else {
        String::new()
    }
}

/// Space below the toolbar, and the toolbar itself.
fn layout(window: &Window) -> (Rect, Rect) {
    let size: LogicalSize<f64> = window.inner_size().to_logical(window.scale_factor());
    let rect = |y: f64, height: f64| Rect {
        position: LogicalPosition::new(0.0, y).into(),
        size: LogicalSize::new(size.width, height).into(),
    };
    (
        rect(TOOLBAR_HEIGHT, (size.height - TOOLBAR_HEIGHT).max(0.0)),
        rect(0.0, TOOLBAR_HEIGHT),
    )
}

/// Replaces wry's default flags, which switch SmartScreen off.
fn harden(builder: WebViewBuilder<'_>) -> WebViewBuilder<'_> {
    #[cfg(target_os = "windows")]
    let builder = builder.with_additional_browser_args("--disable-features=msWebOOUI,msPdfOOUI");
    builder
}

fn build_tab_view(
    window: &Window,
    proxy: &EventLoopProxy<UserEvent>,
    token: &str,
    id: u32,
    url: &str,
) -> wry::Result<WebView> {
    let ipc = proxy.clone();
    let title = proxy.clone();
    let load = proxy.clone();
    let nav = proxy.clone();
    let download = Mutex::new(proxy.clone());
    let popup = Mutex::new(proxy.clone());
    let last_redirect: Mutex<Option<(String, Instant)>> = Mutex::new(None);

    let builder = harden(WebViewBuilder::new())
        .with_download_started_handler(move |url, _path| {
            // blob: and data: stay with the web view; web files use our downloader.
            if !url.starts_with("http") {
                return true;
            }
            if let Ok(p) = download.lock() {
                let _ = p.send_event(UserEvent::Download(url));
            }
            false
        })
        .with_bounds(layout(window).0)
        .with_incognito(true)
        .with_initialization_script_for_main_only(script("page", token), false)
        .with_navigation_handler(move |url| {
            if !adblock::is_allowed_url(&url) {
                return false;
            }
            // Only Windows reports top-level navigations alone, so rewrite only there.
            if cfg!(target_os = "windows") {
                if let Some(better) = adblock::private_url(&url) {
                    if let Ok(mut last) = last_redirect.lock() {
                        // A site that bounces back to the same address is let through,
                        // so it cannot loop forever.
                        let looping = last.as_ref().map_or(false, |(u, at)| {
                            *u == url && at.elapsed() < Duration::from_secs(10)
                        });
                        if !looping {
                            *last = Some((url, Instant::now()));
                            let _ = nav.send_event(UserEvent::Redirect(id, better));
                            return false;
                        }
                    }
                }
            }
            true
        })
        .with_new_window_req_handler(move |url, _features| {
            if let Ok(proxy) = popup.lock() {
                let _ = proxy.send_event(UserEvent::Open(url));
            }
            NewWindowResponse::Deny
        })
        .with_document_title_changed_handler(move |text| {
            let _ = title.send_event(UserEvent::Title(id, text));
        })
        .with_on_page_load_handler(move |event, _url| {
            let _ = load.send_event(match event {
                PageLoadEvent::Started => UserEvent::Loading(id),
                PageLoadEvent::Finished => UserEvent::Sync,
            });
        })
        .with_ipc_handler(move |request| {
            let _ = ipc.send_event(UserEvent::Ipc(Some(id), request.body().to_string()));
        });

    let builder = if url.is_empty() {
        builder.with_html(HOME_HTML)
    } else {
        builder.with_url(url)
    };
    builder.build_as_child(window)
}

impl Browser {
    fn new(event_loop: &EventLoop<UserEvent>) -> Result<Self, Box<dyn Error>> {
        let window = WindowBuilder::new()
            .with_title(APP_NAME)
            .with_window_icon(tao::window::Icon::from_rgba(include_bytes!("../assets/icon.rgba").to_vec(), 64, 64).ok())
            .with_inner_size(LogicalSize::new(1280.0, 820.0))
            .with_min_inner_size(LogicalSize::new(640.0, 420.0))
            .build(event_loop)?;
        let proxy = event_loop.create_proxy();
        let token = make_token();

        let ipc = proxy.clone();
        let toolbar = harden(WebViewBuilder::new())
            .with_bounds(layout(&window).1)
            .with_incognito(true)
            .with_html(UI_HTML)
            .with_initialization_script(script("ui", &token))
            .with_ipc_handler(move |request| {
                let _ = ipc.send_event(UserEvent::Ipc(None, request.body().to_string()));
            })
            .build_as_child(&window)?;

        let mut browser = Browser {
            window,
            toolbar,
            proxy,
            token,
            tabs: Vec::new(),
            active: 0,
            next_id: 0,
            closed: Vec::new(),
            status: String::new(),
        };
        browser.open_tab(String::new());
        Ok(browser)
    }

    fn open_tab(&mut self, url: String) {
        self.next_id += 1;
        self.tabs.push(Tab {
            id: self.next_id,
            view: None,
            url,
            title: String::new(),
            keep: false,
            last_used: Instant::now(),
        });
        self.select(self.tabs.len() - 1);
    }

    /// Show one tab, loading it again if it was unloaded, and hide the others.
    fn select(&mut self, index: usize) {
        if let Some(old) = self.tabs.get_mut(self.active) {
            old.last_used = Instant::now();
        }
        self.active = index;
        for (i, tab) in self.tabs.iter_mut().enumerate() {
            if i == index {
                continue;
            }
            if let Some(view) = &tab.view {
                let _ = view.set_visible(false);
                #[cfg(target_os = "windows")]
                let _ = view.set_memory_usage_level(MemoryUsageLevel::Low);
            }
        }
        let tab = &mut self.tabs[index];
        if tab.view.is_none() {
            match build_tab_view(&self.window, &self.proxy, &self.token, tab.id, &tab.url) {
                Ok(view) => tab.view = Some(view),
                Err(e) => self.status = format!("Tab failed: {e}"),
            }
        }
        if let Some(view) = &tab.view {
            #[cfg(target_os = "windows")]
            let _ = view.set_memory_usage_level(MemoryUsageLevel::Normal);
            let _ = view.set_bounds(layout(&self.window).0);
            let _ = view.set_visible(true);
            let _ = view.focus();
        }
        self.refresh();
    }

    /// Close a tab. Returns false when it was the last one.
    fn close_tab(&mut self, index: usize) -> bool {
        let tab = self.tabs.remove(index);
        if !tab.url.is_empty() {
            self.closed.push(tab.url);
            if self.closed.len() > MAX_CLOSED {
                self.closed.remove(0);
            }
        }
        if self.tabs.is_empty() {
            return false;
        }
        let next = if index < self.active {
            self.active - 1
        } else {
            self.active.min(self.tabs.len() - 1)
        };
        self.active = next;
        self.select(next);
        true
    }

    /// Update the window title and redraw the toolbar.
    fn refresh(&self) {
        let Some(active) = self.tabs.get(self.active) else {
            return;
        };
        if active.title.is_empty() || active.title == APP_NAME {
            self.window.set_title(APP_NAME);
        } else {
            self.window
                .set_title(&format!("{} - {APP_NAME}", active.title));
        }
        let tabs: Vec<String> = self
            .tabs
            .iter()
            .map(|t| format!("{{id:{},title:{}}}", t.id, js_string(&t.title)))
            .collect();
        let _ = self.toolbar.evaluate_script(&format!(
            "window.render&&window.render({{active:{},url:{},tabs:[{}],status:{}}})",
            active.id,
            js_string(&active.url),
            tabs.join(","),
            js_string(&self.status)
        ));
    }

    /// Read addresses from the web views themselves, not from page messages.
    fn sync_urls(&mut self) {
        for tab in &mut self.tabs {
            if let Some(url) = tab.view.as_ref().and_then(|v| v.url().ok()) {
                tab.url = web_url(url);
            }
        }
        self.refresh();
    }

    fn load(&self, index: usize, url: &str) {
        if let Some(view) = &self.tabs[index].view {
            if adblock::is_allowed_url(url) {
                let _ = view.load_url(url);
            }
        }
    }

    fn evaluate(&self, js: &str) {
        if let Some(view) = self.tabs.get(self.active).and_then(|t| t.view.as_ref()) {
            let _ = view.evaluate_script(js);
        }
    }

    fn index_of(&self, id: u32) -> Option<usize> {
        self.tabs.iter().position(|t| t.id == id)
    }

    /// Run a command from the toolbar or a tab. Returns false to quit.
    fn command(&mut self, source: Option<u32>, command: &str) -> bool {
        match command {
            "newtab" => {
                self.open_tab(String::new());
                let _ = self.toolbar.focus();
                let _ = self.toolbar.evaluate_script("window.focusAddress()");
            }
            "close" => return self.close_tab(self.active),
            "reopen" => {
                if let Some(url) = self.closed.pop() {
                    self.open_tab(url);
                }
            }
            "nexttab" => self.select((self.active + 1) % self.tabs.len()),
            "prevtab" => self.select((self.active + self.tabs.len() - 1) % self.tabs.len()),
            "back" => self.evaluate("history.back()"),
            "forward" => self.evaluate("history.forward()"),
            "reload" => self.evaluate("location.reload()"),
            "home" => {
                if let Some(tab) = self.tabs.get_mut(self.active) {
                    tab.url.clear();
                    if let Some(view) = &tab.view {
                        let _ = view.load_html(HOME_HTML);
                    }
                }
                self.refresh();
            }
            "address" => {
                let _ = self.toolbar.focus();
                let _ = self.toolbar.evaluate_script("window.focusAddress()");
            }
            "ready" => self.refresh(),
            "sync" => self.sync_urls(),
            "keep" => {
                if let Some(i) = source.and_then(|id| self.index_of(id)) {
                    self.tabs[i].keep = true;
                }
            }
            // The rest is for the toolbar only.
            _ if source.is_none() => {
                if command == "media" {
                    self.grab_media();
                } else
                if let Some(text) = command.strip_prefix("navigate:") {
                    if let Some(url) = adblock::normalize_url(text) {
                        let url = adblock::private_url(&url).unwrap_or(url);
                        self.load(self.active, &url);
                        self.evaluate("window.focus()");
                        if let Some(view) = &self.tabs[self.active].view {
                            let _ = view.focus();
                        }
                    }
                } else if let Some((name, id)) = command.split_once(':') {
                    if let Some(i) = id.parse().ok().and_then(|id| self.index_of(id)) {
                        match name {
                            "select" => self.select(i),
                            "close" => return self.close_tab(i),
                            _ => {}
                        }
                    }
                }
            }
            _ => {}
        }
        true
    }

    /// Download the direct image, video and audio files on the active page.
    fn grab_media(&self) {
        let Some(view) = self.tabs.get(self.active).and_then(|t| t.view.as_ref()) else {
            return;
        };
        let proxy = Mutex::new(self.proxy.clone());
        let js = r"[...new Set([...document.querySelectorAll('img,video,audio,source')].map(e => e.currentSrc || e.src).filter(u => /^https?:/.test(u)))].slice(0, 30).join(' ')";
        let _ = view.evaluate_script_with_callback(js, move |json| {
            if let Ok(p) = proxy.lock() {
                let urls = json.trim_matches('"').replace("\\u0026", "&");
                if urls.is_empty() {
                    let _ = p.send_event(UserEvent::Status("No direct media found".into()));
                }
                for url in urls.split_whitespace().filter(|u| adblock::is_allowed_url(u)) {
                    let _ = p.send_event(UserEvent::Download(url.to_string()));
                }
            }
        });
    }

    /// Returns false to quit.
    fn handle(&mut self, event: UserEvent) -> bool {
        match event {
            UserEvent::Ipc(source, body) => {
                if let Some((token, command)) = body.split_once('|') {
                    if token == self.token {
                        return self.command(source, command);
                    }
                }
            }
            UserEvent::Title(id, title) => {
                if let Some(i) = self.index_of(id) {
                    self.tabs[i].title = title.trim().to_string();
                    self.refresh();
                }
            }
            UserEvent::Loading(id) => {
                if let Some(i) = self.index_of(id) {
                    self.tabs[i].keep = false;
                }
                self.sync_urls();
            }
            UserEvent::Sync => self.sync_urls(),
            UserEvent::Redirect(id, url) => {
                if let Some(i) = self.index_of(id) {
                    self.load(i, &url);
                }
            }
            UserEvent::Download(url) => {
                let proxy = self.proxy.clone();
                std::thread::spawn(move || {
                    download::run(&url, |s| {
                        let _ = proxy.send_event(UserEvent::Status(s));
                    })
                });
            }
            UserEvent::Status(s) => {
                self.status = s;
                self.refresh();
            }
            UserEvent::Open(url) => {
                let url = web_url(url);
                if !url.is_empty() && adblock::is_allowed_url(&url) {
                    self.open_tab(url);
                }
            }
        }
        true
    }

    fn resize(&self) {
        let (page, bar) = layout(&self.window);
        let _ = self.toolbar.set_bounds(bar);
        if let Some(view) = self.tabs.get(self.active).and_then(|t| t.view.as_ref()) {
            let _ = view.set_bounds(page);
        }
    }

    fn unload_idle_tabs(&mut self) {
        for (i, tab) in self.tabs.iter_mut().enumerate() {
            if i != self.active && !tab.keep && tab.last_used.elapsed() >= UNLOAD_AFTER {
                tab.view = None;
            }
        }
    }
}

fn main() -> Result<(), Box<dyn Error>> {
    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    let mut browser = Browser::new(&event_loop)?;

    event_loop.run(move |event, _, control_flow| {
        // Wake now and then to unload idle tabs.
        *control_flow = ControlFlow::WaitUntil(Instant::now() + Duration::from_secs(60));
        match event {
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => *control_flow = ControlFlow::Exit,
            Event::WindowEvent {
                event: WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. },
                ..
            } => browser.resize(),
            Event::UserEvent(user_event) => {
                if !browser.handle(user_event) {
                    *control_flow = ControlFlow::Exit;
                }
            }
            Event::MainEventsCleared => browser.unload_idle_tabs(),
            _ => {}
        }
    })
}

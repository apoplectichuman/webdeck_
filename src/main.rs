#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod adblock;

use std::error::Error;

use tao::{
    dpi::LogicalSize,
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder},
    window::{Window, WindowBuilder},
};
use wry::{NewWindowResponse, PermissionResponse, WebView, WebViewBuilder};

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
use tao::platform::unix::WindowExtUnix;
#[cfg(not(any(target_os = "windows", target_os = "macos")))]
use wry::WebViewBuilderExtUnix;

const APP_NAME: &str = "WebDeck";
const HOME_HTML: &str = include_str!("../assets/home.html");
const TOOLBAR_JS: &str = include_str!("../assets/toolbar.js");
/// Dark page background, so a new page does not flash white.
const BACKGROUND_COLOR: (u8, u8, u8, u8) = (16, 18, 24, 255);

/// Messages sent from web view callbacks to the event loop.
#[derive(Debug)]
enum UserEvent {
    Navigate(String),
    Back,
    Forward,
    Reload,
    Home,
    Title(String),
}

/// Toolbar script with the privacy lists filled in.
fn toolbar_script() -> String {
    let hosts: Vec<String> = adblock::ad_hosts()
        .iter()
        .map(|h| format!("\"{h}\""))
        .collect();
    let params: Vec<String> = adblock::tracking_params()
        .iter()
        .map(|p| format!("\"{p}\""))
        .collect();
    TOOLBAR_JS
        .replace("__AD_HOSTS__", &format!("[{}]", hosts.join(",")))
        .replace("__TRACK_PARAMS__", &format!("[{}]", params.join(",")))
}

/// Parse a text command sent by the toolbar over IPC.
fn parse_command(body: &str) -> Option<UserEvent> {
    match body {
        "back" => Some(UserEvent::Back),
        "forward" => Some(UserEvent::Forward),
        "reload" => Some(UserEvent::Reload),
        "home" => Some(UserEvent::Home),
        _ => body
            .strip_prefix("navigate:")
            .map(|text| UserEvent::Navigate(text.to_string())),
    }
}

fn handle_event(webview: &WebView, window: &Window, event: UserEvent) {
    match event {
        UserEvent::Navigate(text) => {
            if let Some(url) = adblock::normalize_url(&text) {
                if adblock::is_allowed_url(&url) {
                    let _ = webview.load_url(&url);
                }
            }
        }
        UserEvent::Back => {
            let _ = webview.evaluate_script("history.back()");
        }
        UserEvent::Forward => {
            let _ = webview.evaluate_script("history.forward()");
        }
        UserEvent::Reload => {
            let _ = webview.evaluate_script("location.reload()");
        }
        UserEvent::Home => {
            let _ = webview.load_html(HOME_HTML);
        }
        UserEvent::Title(title) => {
            let title = title.trim();
            if title.is_empty() || title == APP_NAME {
                window.set_title(APP_NAME);
            } else {
                window.set_title(&format!("{title} - {APP_NAME}"));
            }
        }
    }
}

fn main() -> Result<(), Box<dyn Error>> {
    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    let window = WindowBuilder::new()
        .with_title(APP_NAME)
        .with_inner_size(LogicalSize::new(1280.0, 820.0))
        .with_min_inner_size(LogicalSize::new(640.0, 420.0))
        .build(&event_loop)?;

    let ipc_proxy = event_loop.create_proxy();
    let title_proxy = event_loop.create_proxy();

    let builder = WebViewBuilder::new()
        .with_html(HOME_HTML)
        .with_initialization_script(toolbar_script())
        .with_background_color(BACKGROUND_COLOR)
        // Private session: cookies, storage and cache stay in memory and are
        // dropped when the window closes.
        .with_incognito(true)
        // Deny every web permission request: camera, microphone, location,
        // notifications, clipboard read, sensors and so on.
        .with_permission_handler(|_kind| PermissionResponse::Deny)
        // No browser address/contact autofill.
        .with_general_autofill_enabled(false)
        .with_navigation_handler(|url| adblock::is_allowed_url(&url))
        .with_new_window_req_handler(|_url, _features| NewWindowResponse::Deny)
        .with_document_title_changed_handler(move |title| {
            let _ = title_proxy.send_event(UserEvent::Title(title));
        })
        .with_ipc_handler(move |request| {
            if let Some(event) = parse_command(request.body()) {
                let _ = ipc_proxy.send_event(event);
            }
        });

    #[cfg(any(target_os = "windows", target_os = "macos"))]
    let webview = builder.build(&window)?;

    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let webview = {
        let vbox = window
            .default_vbox()
            .ok_or("the window has no default GTK container")?;
        builder.build_gtk(vbox)?
    };

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        match event {
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => *control_flow = ControlFlow::Exit,
            Event::UserEvent(user_event) => handle_event(&webview, &window, user_event),
            _ => {}
        }
    })
}

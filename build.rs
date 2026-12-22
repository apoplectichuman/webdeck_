fn main() {
    // Embed the .exe icon (needs the Windows resource compiler).
    #[cfg(windows)]
    winresource::WindowsResource::new().set_icon("assets/icon.ico").compile().expect("icon");
}

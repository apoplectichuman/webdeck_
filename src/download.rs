//! Downloader: up to 8 parallel range requests, else one stream.
use std::{fs, io::{self, Read, Seek, SeekFrom}, path::{Path, PathBuf}, thread};

const PARTS: u64 = 8;

/// HTTPS through the operating system's TLS and certificate store.
fn agent() -> ureq::Agent {
    use ureq::tls::{RootCerts, TlsConfig, TlsProvider};
    let tls = TlsConfig::builder().provider(TlsProvider::NativeTls).root_certs(RootCerts::PlatformVerifier).build();
    ureq::Agent::config_builder().tls_config(tls).build().into()
}

fn file_name(url: &str) -> String {
    let path = url.split(['?', '#']).next().unwrap_or("");
    let last = path.rsplit('/').next().unwrap_or("");
    let clean: String = last.chars().filter(|c| c.is_ascii_alphanumeric() || "._- %".contains(*c)).take(120).collect();
    let clean = clean.trim_matches(['.', ' ']);
    // The prefix avoids reserved Windows names such as CON.
    format!("webdeck-{}", if clean.is_empty() { "download" } else { clean })
}

/// Create a new file without overwriting an old one.
fn create(dir: &Path, name: &str) -> io::Result<(PathBuf, fs::File)> {
    for n in 0..1000 {
        let path = dir.join(if n == 0 { name.to_string() } else { format!("{n}-{name}") });
        match fs::OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(f) => return Ok((path, f)),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e),
        }
    }
    Err(io::Error::other("too many copies"))
}

fn part(url: &str, path: &Path, start: u64, end: u64) -> io::Result<()> {
    let res = agent().get(url).header("Range", &format!("bytes={start}-{end}")).call().map_err(io::Error::other)?;
    if res.status().as_u16() != 206 {
        return Err(io::Error::other("range refused"));
    }
    let mut file = fs::OpenOptions::new().write(true).open(path)?;
    file.seek(SeekFrom::Start(start))?;
    let n = io::copy(&mut res.into_body().into_reader().take(end - start + 1), &mut file)?;
    if n == end - start + 1 { Ok(()) } else { Err(io::Error::other("incomplete")) }
}

fn fetch(url: &str, path: &Path, file: &mut fs::File) -> io::Result<()> {
    // Ask for one byte to learn the size and whether ranges work.
    let size = agent().get(url).header("Range", "bytes=0-0").call().ok()
        .filter(|r| r.status().as_u16() == 206)
        .and_then(|r| r.headers().get("content-range")?.to_str().ok()?.rsplit('/').next()?.parse::<u64>().ok());
    if let Some(size) = size.filter(|s| *s > 1_000_000) {
        file.set_len(size)?;
        let chunk = size.div_ceil(PARTS);
        let ok = thread::scope(|s| {
            let jobs: Vec<_> = (0..PARTS)
                .map(|i| s.spawn(move || part(url, path, i * chunk, ((i + 1) * chunk).min(size) - 1)))
                .collect();
            jobs.into_iter().all(|j| matches!(j.join(), Ok(Ok(()))))
        });
        if ok {
            return Ok(());
        }
    }
    file.set_len(0)?;
    let res = agent().get(url).call().map_err(io::Error::other)?;
    io::copy(&mut res.into_body().into_reader(), file)?;
    Ok(())
}

pub fn run(url: &str, status: impl Fn(String)) {
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"));
    let Some(dir) = home.map(|h| PathBuf::from(h).join("Downloads")) else {
        return status("No Downloads folder".into());
    };
    let name = file_name(url);
    let (path, mut file) = match fs::create_dir_all(&dir).and_then(|_| create(&dir, &name)) {
        Ok(v) => v,
        Err(e) => return status(format!("Download failed: {e}")),
    };
    status(format!("Downloading {name}"));
    match fetch(url, &path, &mut file) {
        Ok(()) => {
            // Mark as from the internet so Windows still warns before running it.
            #[cfg(target_os = "windows")]
            let _ = fs::write(format!("{}:Zone.Identifier", path.display()), "[ZoneTransfer]\r\nZoneId=3\r\n");
            status(format!("Saved {name}"));
        }
        Err(e) => {
            let _ = fs::remove_file(&path);
            status(format!("Download failed: {e}"));
        }
    }
}

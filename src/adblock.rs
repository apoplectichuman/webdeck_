//! Small built-in ad/tracker host list, URL checks and address normalization.
//! This is a short fixed list, not a full filter-list engine.

use url::Url;

/// Common ad and tracker host names. A host is blocked if it equals an entry
/// or is a subdomain of one.
const AD_HOSTS: &[&str] = &[
    "doubleclick.net",
    "googlesyndication.com",
    "googleadservices.com",
    "adservice.google.com",
    "google-analytics.com",
    "googletagmanager.com",
    "googletagservices.com",
    "2mdn.net",
    "adnxs.com",
    "adsrvr.org",
    "adform.net",
    "advertising.com",
    "amazon-adsystem.com",
    "casalemedia.com",
    "criteo.com",
    "criteo.net",
    "exoclick.com",
    "juicyads.com",
    "media.net",
    "moatads.com",
    "openx.net",
    "outbrain.com",
    "popads.net",
    "popcash.net",
    "propellerads.com",
    "pubmatic.com",
    "quantserve.com",
    "rubiconproject.com",
    "scorecardresearch.com",
    "serving-sys.com",
    "smartadserver.com",
    "taboola.com",
    "trafficjunky.com",
    "yieldmo.com",
    "zedo.com",
];

/// The host list, for passing into the injected script.
pub fn ad_hosts() -> &'static [&'static str] {
    AD_HOSTS
}

/// True if `host` is on the list or is a subdomain of a listed host.
pub fn host_is_blocked(host: &str) -> bool {
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    AD_HOSTS
        .iter()
        .any(|bad| host == *bad || host.ends_with(&format!(".{bad}")))
}

/// True if the web view may navigate to `url`.
/// http(s) pages are allowed unless the host is blocked. `about:`, `data:`
/// and `blob:` are allowed (the start page uses them). Everything else is not.
pub fn is_allowed_url(url: &str) -> bool {
    match Url::parse(url) {
        Ok(u) => match u.scheme() {
            "http" | "https" => u.host_str().map_or(false, |h| !host_is_blocked(h)),
            "about" | "data" | "blob" => true,
            _ => false,
        },
        Err(_) => false,
    }
}

/// Query parameters that only exist to track the visitor.
const TRACK_PARAMS: &[&str] = &[
    "fbclid", "gclid", "dclid", "gbraid", "wbraid", "msclkid", "yclid", "twclid", "igshid",
    "mc_cid", "mc_eid", "_hsenc", "_hsmi", "vero_id", "oly_enc_id",
];

/// A more private version of `url`: tracking parameters removed and, for public
/// host names, `http` upgraded to `https`. `None` if nothing needs to change.
pub fn private_url(url: &str) -> Option<String> {
    let mut u = Url::parse(url).ok()?;
    if !matches!(u.scheme(), "http" | "https") {
        return None;
    }
    let mut changed = false;

    // Local devices and servers usually have no certificate, so leave them alone.
    let public = u.domain().map_or(false, |d| {
        d.contains('.') && !d.ends_with(".local") && !d.ends_with(".localhost")
    });
    if u.scheme() == "http" && public && u.set_scheme("https").is_ok() {
        changed = true;
    }

    // Edit the raw query so the other parameters keep their exact encoding.
    if let Some(query) = u.query().map(str::to_string) {
        let kept: Vec<&str> = query
            .split('&')
            .filter(|pair| {
                let key = pair.split('=').next().unwrap_or("").to_ascii_lowercase();
                !(key.starts_with("utm_") || TRACK_PARAMS.contains(&key.as_str()))
            })
            .collect();
        let new_query = kept.join("&");
        if new_query != query {
            u.set_query(if new_query.is_empty() { None } else { Some(new_query.as_str()) });
            changed = true;
        }
    }
    changed.then(|| u.into())
}

/// Turn what the user typed into a URL to load.
/// - has a scheme (`https://...`) or looks like an address (has a dot, no spaces): open it,
///   adding `https://` when no scheme is given
/// - anything else: search DuckDuckGo
/// Returns `None` for empty input.
pub fn normalize_url(input: &str) -> Option<String> {
    let text = input.trim();
    if text.is_empty() {
        return None;
    }
    if !text.contains(char::is_whitespace) {
        if !text.contains("://") {
            if let Ok(u) = Url::parse(&format!("http://{text}")) {
                let local = match u.host() {
                    Some(url::Host::Ipv4(ip)) => (ip.is_private() || ip.is_loopback()) && text.contains('.'),
                    Some(url::Host::Domain(d)) => d == "localhost",
                    _ => false,
                };
                if local {
                    return Some(u.into());
                }
            }
        }
        let candidate = if text.contains("://") {
            Some(text.to_string())
        } else if text.contains('.') {
            Some(format!("https://{text}"))
        } else {
            None
        };
        if let Some(candidate) = candidate {
            if let Ok(u) = Url::parse(&candidate) {
                if matches!(u.scheme(), "http" | "https") && u.host_str().is_some() {
                    return Some(u.into());
                }
            }
        }
    }
    Url::parse_with_params("https://duckduckgo.com/", [("q", text)])
        .ok()
        .map(String::from)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_listed_hosts_and_subdomains() {
        assert!(host_is_blocked("doubleclick.net"));
        assert!(host_is_blocked("ads.g.doubleclick.net"));
        assert!(!host_is_blocked("notdoubleclick.net"));
        assert!(!host_is_blocked("example.com"));
    }

    #[test]
    fn allows_only_safe_schemes() {
        assert!(is_allowed_url("https://example.com/"));
        assert!(!is_allowed_url("https://x.doubleclick.net/a"));
        assert!(is_allowed_url("about:blank"));
        assert!(!is_allowed_url("file:///etc/passwd"));
    }

    #[test]
    fn normalizes_addresses_and_searches() {
        assert_eq!(normalize_url("  example.com "), Some("https://example.com/".into()));
        assert_eq!(
            normalize_url("http://example.com/a"),
            Some("http://example.com/a".into())
        );
        assert_eq!(
            normalize_url("rust lang"),
            Some("https://duckduckgo.com/?q=rust+lang".into())
        );
        assert_eq!(normalize_url("   "), None);
    }

    #[test]
    fn makes_urls_private() {
        assert_eq!(
            private_url("http://example.com/a?utm_source=x&q=a%20b&fbclid=1"),
            Some("https://example.com/a?q=a%20b".into())
        );
        assert_eq!(private_url("https://example.com/?q=1"), None);
        assert_eq!(private_url("http://192.168.1.1/"), None);
    }
}

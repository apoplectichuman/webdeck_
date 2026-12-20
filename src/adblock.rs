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
}

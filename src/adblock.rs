//! Built-in privacy list: ad/tracker hosts, tracking query parameters,
//! URL checks and address normalization.
//! The host list is a fixed list, not a full filter-list engine.

use url::Url;

/// Common ad, analytics, tracking and fingerprinting host names. A host is
/// blocked if it equals an entry or is a subdomain of one.
const AD_HOSTS: &[&str] = &[
    // Ads and ad exchanges
    "doubleclick.net",
    "googlesyndication.com",
    "googleadservices.com",
    "adservice.google.com",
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
    "rubiconproject.com",
    "serving-sys.com",
    "smartadserver.com",
    "taboola.com",
    "trafficjunky.com",
    "yieldmo.com",
    "zedo.com",
    "mgid.com",
    "revcontent.com",
    "adskeeper.com",
    "bidvertiser.com",
    "clickadu.com",
    "adcash.com",
    "adsterra.com",
    "hilltopads.net",
    "trafficstars.com",
    "ezoic.net",
    "adroll.com",
    "gumgum.com",
    "sharethrough.com",
    "teads.tv",
    "spotxchange.com",
    "spotx.tv",
    "springserve.com",
    "tremorhub.com",
    "1rx.io",
    "3lift.com",
    "indexww.com",
    "yieldmanager.com",
    "yieldoptimizer.com",
    "contextweb.com",
    // Verification and ad quality
    "adsafeprotected.com",
    "doubleverify.com",
    "iasds01.com",
    "confiant-integrations.net",
    // Google analytics and tag managers
    "google-analytics.com",
    "analytics.google.com",
    "googletagmanager.com",
    "googletagservices.com",
    // Analytics and experience tracking
    "scorecardresearch.com",
    "quantserve.com",
    "quantcount.com",
    "comscore.com",
    "hotjar.com",
    "mouseflow.com",
    "fullstory.com",
    "clarity.ms",
    "luckyorange.com",
    "inspectlet.com",
    "crazyegg.com",
    "histats.com",
    "statcounter.com",
    "chartbeat.com",
    "parsely.com",
    "mixpanel.com",
    "amplitude.com",
    "segment.io",
    "segment.com",
    "heap.io",
    "heapanalytics.com",
    "posthog.com",
    "matomo.cloud",
    "clicky.com",
    "nr-data.net",
    // Data brokers, identity sync and audience segments
    "demdex.net",
    "everesttech.net",
    "2o7.net",
    "omtrdc.net",
    "krxd.net",
    "bluekai.com",
    "exelator.com",
    "mathtag.com",
    "turn.com",
    "tapad.com",
    "agkn.com",
    "rlcdn.com",
    "liveintent.com",
    "liadm.com",
    "zeotap.com",
    "id5-sync.com",
    "w55c.net",
    "crwdcntrl.net",
    // Social pixels and ad trackers
    "connect.facebook.net",
    "pixel.facebook.com",
    "an.facebook.com",
    "ads-twitter.com",
    "static.ads-twitter.com",
    "analytics.twitter.com",
    "ads.linkedin.com",
    "px.ads.linkedin.com",
    "snap.licdn.com",
    "analytics.tiktok.com",
    "ads.tiktok.com",
    "business-api.tiktok.com",
    "ads.pinterest.com",
    "log.pinterest.com",
    "tr.snapchat.com",
    "analytics.yahoo.com",
    "ads.yahoo.com",
    "advertising.yahoo.com",
    // Tag managers and marketing automation
    "marketo.net",
    "mktoresp.com",
    "pardot.com",
    "hs-analytics.net",
    "hs-scripts.com",
    "addthis.com",
    "sharethis.com",
];

/// Query parameters that track the click or campaign. Removed from typed
/// addresses and from links before the page opens them.
/// Keys that start with `utm_` or `mtm_` are always removed too.
const TRACKING_PARAMS: &[&str] = &[
    "fbclid",
    "gclid",
    "gbraid",
    "wbraid",
    "dclid",
    "msclkid",
    "twclid",
    "ttclid",
    "yclid",
    "igshid",
    "mc_cid",
    "mc_eid",
    "_hsenc",
    "_hsmi",
    "hsctatracking",
    "mkt_tok",
    "vero_id",
    "vero_conv",
    "oly_enc_id",
    "oly_anon_id",
    "rb_click_id",
    "wickedid",
    "epik",
    "pk_campaign",
    "pk_kwd",
    "pk_source",
    "pk_medium",
    "epik_campaign",
];

/// The host list, for passing into the injected script.
pub fn ad_hosts() -> &'static [&'static str] {
    AD_HOSTS
}

/// The tracking query parameter list, for passing into the injected script.
pub fn tracking_params() -> &'static [&'static str] {
    TRACKING_PARAMS
}

/// True if `host` is on the list or is a subdomain of a listed host.
pub fn host_is_blocked(host: &str) -> bool {
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    AD_HOSTS
        .iter()
        .any(|bad| host == *bad || host.ends_with(&format!(".{bad}")))
}

/// True if a query parameter only tracks the user or the campaign.
pub fn is_tracking_param(key: &str) -> bool {
    let key = key.to_ascii_lowercase();
    key.starts_with("utm_") || key.starts_with("mtm_") || TRACKING_PARAMS.contains(&key.as_str())
}

/// Remove tracking query parameters from a URL. Other parts stay the same.
pub fn strip_tracking_params(mut url: Url) -> Url {
    if url.query().is_none() {
        return url;
    }
    let pairs: Vec<(String, String)> = url
        .query_pairs()
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    let kept: Vec<(String, String)> = pairs
        .iter()
        .filter(|(k, _)| !is_tracking_param(k))
        .cloned()
        .collect();
    if kept.len() == pairs.len() {
        return url;
    }
    if kept.is_empty() {
        url.set_query(None);
    } else {
        url.query_pairs_mut().clear().extend_pairs(kept);
    }
    url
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
///   adding `https://` when no scheme is given. Tracking parameters are removed.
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
                    return Some(strip_tracking_params(u).into());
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
        assert!(host_is_blocked("stats.g.doubleclick.net"));
        assert!(host_is_blocked("connect.facebook.net"));
        assert!(!host_is_blocked("notdoubleclick.net"));
        assert!(!host_is_blocked("example.com"));
    }

    #[test]
    fn allows_only_safe_schemes() {
        assert!(is_allowed_url("https://example.com/"));
        assert!(!is_allowed_url("https://x.doubleclick.net/a"));
        assert!(is_allowed_url("about:blank"));
        assert!(!is_allowed_url("file:///etc/passwd"));
        assert!(!is_allowed_url("javascript:alert(1)"));
    }

    #[test]
    fn strips_tracking_parameters() {
        let u = strip_tracking_params(Url::parse("https://example.com/a?utm_source=x&id=7&fbclid=abc&utm_medium=y").unwrap());
        assert_eq!(u.as_str(), "https://example.com/a?id=7");

        let u = strip_tracking_params(Url::parse("https://example.com/a?utm_source=x&gclid=1").unwrap());
        assert_eq!(u.as_str(), "https://example.com/a");

        let u = strip_tracking_params(Url::parse("https://example.com/a?id=7#top").unwrap());
        assert_eq!(u.as_str(), "https://example.com/a?id=7#top");

        assert!(is_tracking_param("UTM_Campaign"));
        assert!(is_tracking_param("mtm_source"));
        assert!(!is_tracking_param("q"));
    }

    #[test]
    fn normalizes_addresses_and_searches() {
        assert_eq!(normalize_url("  example.com "), Some("https://example.com/".into()));
        assert_eq!(
            normalize_url("http://example.com/a"),
            Some("http://example.com/a".into())
        );
        assert_eq!(
            normalize_url("example.com/x?utm_source=mail&fbclid=z&page=2"),
            Some("https://example.com/x?page=2".into())
        );
        assert_eq!(
            normalize_url("rust lang"),
            Some("https://duckduckgo.com/?q=rust+lang".into())
        );
        assert_eq!(normalize_url("   "), None);
    }
}

//! The Mini App's files (HTML, CSS, ES modules, fonts) compiled into the binary, with a strict policy: everything same-origin, no inline script or
//! style, and only Telegram may frame it.

use axum::{
    extract::Path,
    http::{header, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
};
use include_dir::{include_dir, Dir};

static ASSETS: Dir<'static> = include_dir!("$CARGO_MANIFEST_DIR/static");

/// A short id of THIS build of the Mini App's files (a hash of every file's path and bytes). `/health` carries it, so an open page can see that the bot was updated
/// after it loaded and offer a reload (Telegram keeps a Mini App's page alive for a long time: a deploy would otherwise not show until it is closed by hand).
pub fn build_id() -> &'static str {
    static ID: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    ID.get_or_init(|| {
        fn walk<'a>(d: &'a Dir<'a>, out: &mut Vec<(&'a str, &'a [u8])>) {
            for f in d.files() {
                out.push((f.path().to_str().unwrap_or(""), f.contents()));
            }
            for s in d.dirs() {
                walk(s, out);
            }
        }
        let mut files = Vec::new();
        walk(&ASSETS, &mut files);
        files.sort_by_key(|f| f.0);
        let mut h: u64 = 0xcbf2_9ce4_8422_2325;
        for (path, bytes) in files {
            for b in path.bytes().chain(bytes.iter().copied()) {
                h ^= u64::from(b);
                h = h.wrapping_mul(0x0100_0000_01b3);
            }
        }
        format!("{h:016x}")
    })
}

const POLICY: &str = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors https://web.telegram.org https://*.telegram.org";

fn secure(mut r: Response) -> Response {
    let h = r.headers_mut();
    h.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static(POLICY));
    h.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    h.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    r
}

fn mime(path: &str) -> &'static str {
    match path.rsplit('.').next().unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" => "text/javascript; charset=utf-8",
        "woff2" => "font/woff2",
        "svg" => "image/svg+xml",
        _ => "application/octet-stream",
    }
}

fn asset(path: &str) -> Response {
    // a path inside static/ only: no `..`, no empty parts
    if path.split('/').any(|p| p == ".." || p.is_empty()) {
        return StatusCode::NOT_FOUND.into_response();
    }
    match ASSETS.get_file(path) {
        Some(f) => {
            let cache = if path.ends_with(".woff2") { "public, max-age=31536000, immutable" } else { "no-cache" };
            secure(([(header::CONTENT_TYPE, mime(path)), (header::CACHE_CONTROL, cache)], f.contents()).into_response())
        }
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

pub async fn app_page() -> Response {
    asset("index.html")
}

pub async fn static_file(Path(path): Path<String>) -> Response {
    asset(&path)
}

//! The HTTP side: a router over the shared state. Auth, rate limiting and error mapping live here once, not in every handler.

pub mod api;
pub mod assets;
pub mod link;
pub mod webhook;

use crate::access::{Access, Feat};
use crate::auth::{init_user, InitUser};
use crate::error::AppError;
use crate::state::{now, Shared};
use axum::{
    extract::{FromRequestParts, State},
    http::{request::Parts, StatusCode},
    routing::{get, post},
    Json, Router,
};
use std::sync::Arc;

pub type Sh = State<Arc<Shared>>;

/// Every refused or failed API call is one line in the host's log (path and status, never a body or a header): without it a «server not responding» report cannot be traced.
async fn log_api_failures(req: axum::extract::Request, next: axum::middleware::Next) -> axum::response::Response {
    let path = req.uri().path().to_string();
    let started = std::time::Instant::now();
    let res = next.run(req).await;
    if path.starts_with("/api/") && !res.status().is_success() {
        eprintln!("[api] {} {} ({} ms)", res.status().as_u16(), path, started.elapsed().as_millis());
    }
    res
}

/// A person who sent Telegram's signed launch data (`x-init-data`) and may use the bot. Taking this as an argument IS the authentication: a handler
/// that does not take it is public. One call also spends one unit of the person's per-minute budget. `need` says whether this person may use a function.
pub struct AuthUser {
    pub id: i64,
    pub access: Access,
}

impl AuthUser {
    /// the function must be open to this person (the admin has all of them)
    pub fn need(&self, f: Feat) -> Result<(), AppError> {
        if self.access.can(f) {
            Ok(())
        } else {
            let label = crate::access::FEATS.iter().find(|x| x.feat == f).map(|x| x.label).unwrap_or("Bu boʻlim");
            Err(AppError::Denied(format!("«{label}» sizga ochilmagan. Admin ruxsat bersa ishlaydi.")))
        }
    }

    /// at least one of these
    pub fn need_any(&self, fs: &[Feat]) -> Result<(), AppError> {
        match fs.iter().find(|f| self.access.can(**f)) {
            Some(_) => Ok(()),
            None => self.need(fs[0]),
        }
    }
}

/// The signed launch data and who it is for; any person Telegram vouches for, member or not (so a stranger can see «Ruxsat yoʻq» and ask).
pub struct Identity {
    pub user: InitUser,
    pub access: Access,
}

async fn identify(parts: &Parts, sh: &Arc<Shared>) -> Result<Identity, AppError> {
    let init = parts.headers.get("x-init-data").and_then(|v| v.to_str().ok()).unwrap_or("");
    let user = init_user(init, &sh.cfg.token, now(), 24 * 3600).ok_or(AppError::Unauthorized)?;
    let access = sh.access(user.id).await;
    if !sh.limiter.allow(user.id) {
        return Err(AppError::RateLimited);
    }
    Ok(Identity { user, access })
}

impl FromRequestParts<Arc<Shared>> for Identity {
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, sh: &Arc<Shared>) -> Result<Self, AppError> {
        identify(parts, sh).await
    }
}

impl FromRequestParts<Arc<Shared>> for AuthUser {
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, sh: &Arc<Shared>) -> Result<Self, AppError> {
        let i = identify(parts, sh).await?;
        if !i.access.member() {
            return Err(AppError::Forbidden);
        }
        Ok(AuthUser { id: i.user.id, access: i.access })
    }
}

/// The admin: a member who is the admin. Everyone else is refused.
pub struct AdminUser(#[allow(dead_code)] pub i64);

impl FromRequestParts<Arc<Shared>> for AdminUser {
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, sh: &Arc<Shared>) -> Result<Self, AppError> {
        let i = identify(parts, sh).await?;
        if !i.access.is_admin() {
            return Err(AppError::Forbidden);
        }
        Ok(AdminUser(i.user.id))
    }
}

async fn health(State(sh): Sh) -> Json<serde_json::Value> {
    let mut v = serde_json::to_value(sh.info().await).unwrap_or_default();
    if let Some(o) = v.as_object_mut() {
        o.insert("build".into(), serde_json::Value::String(assets::build_id().to_string()));
    }
    Json(v)
}

pub fn router(sh: Arc<Shared>) -> Router {
    Router::new()
        .route("/health", get(health))
        .route("/app", get(assets::app_page))
        .route("/static/{*path}", get(assets::static_file))
        .route("/tg/{secret}", post(webhook::receive))
        .route("/link/synced", post(link::synced))
        .route("/link/pull", post(link::pull))
        .route("/api/companies", get(api::companies))
        .route("/api/overview", get(api::overview))
        .route("/api/watch", post(api::watch))
        .route("/api/notices", get(api::notices))
        .route("/api/notices/read", post(api::notices_read))
        .route("/api/party-companies", get(api::party_companies))
        .route("/api/hearings", get(api::hearings))
        .route("/api/search", get(api::search))
        .route("/api/case", get(api::case))
        .route("/api/bill", get(api::bill))
        .route("/api/company", get(api::company))
        .route("/api/company/cases", get(api::company_cases))
        .route("/api/company/bills", get(api::company_bills))
        .route("/api/orders", get(api::orders))
        .route("/api/orders/profile", get(api::order_profile))
        .route("/api/orders/opponent", get(api::order_opponent))
        .route("/api/orders/export", post(api::orders_export))
        .route("/api/orders/send", post(api::orders_send))
        .route("/api/orders/download", post(api::orders_download))
        .route("/api/me", get(api::me))
        .route("/api/access/request", post(api::access_request))
        .route("/api/prefs", get(api::prefs).post(api::prefs_press))
        .route("/api/admin/users", get(api::admin_users))
        .route("/api/admin/user", post(api::admin_user))
        .route("/api/admin/requests", get(api::admin_requests))
        .route("/api/admin/request", post(api::admin_request))
        .route("/api/admin/watch-requests", get(api::admin_watch_requests))
        .route("/api/admin/watch-request", post(api::admin_watch_request))
        .route("/api/admin/remote", get(api::admin_remote))
        .route("/api/admin/remote/enroll", post(api::admin_remote_enroll))
        .route("/api/admin/remote/command", post(api::admin_remote_command))
        .fallback(|| async { StatusCode::NOT_FOUND })
        .layer(axum::middleware::from_fn(log_api_failures))
        .with_state(sh)
}

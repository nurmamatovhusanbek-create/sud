//! The Mini App's JSON API. Every handler takes `AuthUser` and answers `{ ok: true, … }` or an `AppError`.

use super::{AdminUser, AuthUser, Identity, Sh};
use crate::access::Feat;
use crate::error::{AppError, AppResult};
use axum::{extract::Query, Json};
use serde_json::{json, Value};
use std::collections::HashMap;

type Q = Query<HashMap<String, String>>;

fn get<'a>(q: &'a HashMap<String, String>, k: &str) -> &'a str {
    q.get(k).map(|s| s.as_str()).unwrap_or("")
}

/// a number from the query, defaulted and capped (a page of a hundred rows at most)
fn num(q: &HashMap<String, String>, k: &str, default: usize, max: usize) -> usize {
    q.get(k).and_then(|v| v.parse::<usize>().ok()).unwrap_or(default).min(max)
}

fn tin(q: &HashMap<String, String>) -> AppResult<String> {
    let t = get(q, "tin");
    if t.len() == 9 && t.chars().all(|c| c.is_ascii_digit()) {
        Ok(t.to_string())
    } else {
        Err(AppError::BadRequest("STIR 9 ta raqamdan iborat boʻlishi kerak".into()))
    }
}

pub async fn companies(u: AuthUser, sh: Sh) -> AppResult<Json<Value>> {
    u.need_any(&[Feat::Companies, Feat::Cases, Feat::Bills, Feat::Hearings, Feat::Orders])?;
    let (watched, heard) = sh.watched_tins();
    // `companies` is every company the bot can open (the app's scraped ones, and the Telegram-listed ones the app has not read yet); `watched` is the ones on the Telegram list: the
    // «Kuzatuvda» section is exactly those, the rest is «Bazadagilar». `watchHeard` false = the app has not said its list since the bot started (it is off).
    Ok(Json(json!({ "ok": true, "companies": sh.watched_companies().await, "watched": watched, "watchHeard": heard, "info": sh.info().await })))
}

/// «Kuzatuvga olish» / «Kuzatuvdan olish» `{ tin, on }`. ON: an ordinary person's request goes to the ADMIN (nothing happens until he approves; his own request is approved at once);
/// approving asks the app to put the company on its «Telegram orqali kuzatilayotgan» list: the app scrapes nothing by itself. OFF: the person who asked, or the admin, asks the app to take it off.
pub async fn watch(u: AuthUser, sh: Sh, Json(body): Json<Value>) -> AppResult<Json<Value>> {
    u.need(Feat::Ask)?;
    let tin = body["tin"].as_str().unwrap_or("");
    if tin.len() != 9 || !tin.bytes().all(|b| b.is_ascii_digit()) {
        return Err(AppError::BadRequest("STIR aynan 9 ta raqamdan iborat boʻlishi kerak".into()));
    }
    let on = body["on"].as_bool().ok_or_else(|| AppError::BadRequest("on (true yoki false) kerak".into()))?;
    let out = crate::admin::watch_toggle(&sh, tin, on, u.id, u.access.is_admin()).await?;
    Ok(Json(json!({ "ok": true, "status": out.status, "message": out.message })))
}

/// the companies the published orders name as a party and the backup does not scrape (the «Kompaniyalar» tab's second list): `?q=&offset=&limit=`
pub async fn party_companies(u: AuthUser, sh: Sh, Query(q): Q) -> AppResult<Json<Value>> {
    u.need_any(&[Feat::Companies, Feat::Orders])?;
    let (total, rows) = sh.party_companies_page(get(&q, "q"), num(&q, "offset", 0, 1_000_000), num(&q, "limit", 30, 100)).await;
    Ok(Json(json!({ "ok": true, "total": total, "rows": rows })))
}

pub async fn overview(u: AuthUser, sh: Sh, Query(q): Q) -> AppResult<Json<Value>> {
    u.need(Feat::Companies)?;
    let t = tin(&q)?;
    let overview = sh.overview(&t).await?;
    // where the company stands for THIS person (the «Kuzatuvga olish» button): on the app's Telegram list, waiting for the admin, or neither
    let (state, can_remove) = sh.watch_info(&t, u.id, u.access.is_admin());
    Ok(Json(json!({ "ok": true, "overview": overview, "watch": { "state": state, "canRemove": can_remove } })))
}

pub async fn search(u: AuthUser, sh: Sh, Query(q): Q) -> AppResult<Json<Value>> {
    u.need_any(&[Feat::Companies, Feat::Cases, Feat::Bills])?;
    // only the kinds of result the person may see
    let hits: Vec<Value> = sh.search(get(&q, "q"), 30).await.into_iter().filter(|h| u.access.sees_hit(h["kind"].as_str().unwrap_or(""))).collect();
    Ok(Json(json!({ "ok": true, "hits": hits, "info": sh.info().await })))
}

pub async fn case(u: AuthUser, sh: Sh, Query(q): Q) -> AppResult<Json<Value>> {
    u.need(Feat::Cases)?;
    Ok(Json(json!({ "ok": true, "case": sh.case_view(get(&q, "num")).await? })))
}

pub async fn bill(u: AuthUser, sh: Sh, Query(q): Q) -> AppResult<Json<Value>> {
    u.need(Feat::Bills)?;
    Ok(Json(json!({ "ok": true, "bill": sh.bill_view(get(&q, "num")).await? })))
}

pub async fn company(u: AuthUser, sh: Sh, Query(q): Q) -> AppResult<Json<Value>> {
    u.need(Feat::Companies)?;
    let c = sh.company(&tin(&q)?).await.ok_or_else(|| AppError::NotFound("Bunday kompaniya zaxirada yoʻq".into()))?;
    Ok(Json(json!({ "ok": true, "company": c })))
}

pub async fn company_cases(u: AuthUser, sh: Sh, Query(q): Q) -> AppResult<Json<Value>> {
    u.need(Feat::Cases)?;
    let page = sh.company_cases(&tin(&q)?, get(&q, "q"), get(&q, "court"), num(&q, "offset", 0, 1_000_000), num(&q, "limit", 30, 100)).await;
    Ok(Json(json!({ "ok": true, "cases": page })))
}

pub async fn company_bills(u: AuthUser, sh: Sh, Query(q): Q) -> AppResult<Json<Value>> {
    u.need(Feat::Bills)?;
    let page = sh.company_bills(&tin(&q)?, num(&q, "year", 0, 3000) as u32, get(&q, "q"), num(&q, "offset", 0, 1_000_000), num(&q, "limit", 30, 100)).await?;
    Ok(Json(json!({ "ok": true, "bills": page })))
}

/// A page of the hearings of the next `days` days (default 14, at most 90; today included): `tin` narrows to one company, `q` to a case or a party,
/// `offset`/`limit` page the rows (30 by default, at most 100). The answer also carries the company cards and the counts behind the range chips.
pub async fn hearings(u: AuthUser, sh: Sh, Query(q): Q) -> AppResult<Json<Value>> {
    u.need(Feat::Hearings)?;
    let days = num(&q, "days", 14, crate::service::MAX_HEARING_DAYS as usize) as u32;
    let tin = get(&q, "tin");
    if !tin.is_empty() && !(tin.len() == 9 && tin.chars().all(|c| c.is_ascii_digit())) {
        return Err(AppError::BadRequest("STIR 9 ta raqamdan iborat boʻlishi kerak".into()));
    }
    let today = crate::date::today(crate::state::now());
    let page = sh.hearing_page(today, days, tin, get(&q, "q"), num(&q, "offset", 0, 100_000), num(&q, "limit", 30, 100)).await?;
    Ok(Json(json!({ "ok": true, "page": page })))
}

fn order_query(q: &HashMap<String, String>) -> crate::orders::Query {
    crate::orders::Query {
        q: get(q, "q").to_string(),
        court: get(q, "court").to_lowercase(),
        result: get(q, "result").to_string(),
        saved: match get(q, "saved") {
            "1" => Some(true),
            "0" => Some(false),
            _ => None,
        },
        year: q.get("year").and_then(|y| y.parse::<u32>().ok()).filter(|y| *y < 100),
        instance: get(q, "instance").to_lowercase(),
        cases: None,
        court_name: get(q, "courtName").chars().take(200).collect(),
        category: get(q, "category").chars().take(200).collect(),
        judge: get(q, "judge").chars().take(200).collect(),
        party: get(q, "party").chars().take(200).collect(),
    }
}

/// The court orders (the app's backup): `case=<number>` one case with all its instances and, when it has none, when the app checked it; `tin=<STIR>` a company's
/// orders; otherwise the filtered, paged list for the Qarorlar tab (`q`, `court`, `result`, `saved=1|0`, `year=26`, `instance`, `courtName`, `category`, `judge`, `offset`, `limit`, 30 by default, at most 100).
pub async fn orders(u: AuthUser, sh: Sh, Query(q): Q) -> AppResult<Json<Value>> {
    u.need(Feat::Orders)?;
    let case = get(&q, "case");
    if !case.is_empty() {
        let n = crate::orders::norm(case);
        let rows = sh.orders_of_case(&n).await?;
        let check = if rows.is_empty() { sh.order_check_of(&n).await } else { None };
        return Ok(Json(json!({ "ok": true, "orders": { "total": rows.len(), "rows": rows.iter().map(crate::orders::to_json).collect::<Vec<_>>(), "check": check } })));
    }
    // `tin=<STIR>` narrows the filtered page to that company's cases (every other filter, the counts and the company cards still apply)
    let t = if get(&q, "tin").is_empty() { String::new() } else { tin(&q)? };
    let page = sh.orders_page(&order_query(&q), &t, num(&q, "offset", 0, 100_000), num(&q, "limit", 30, 100)).await?;
    Ok(Json(json!({ "ok": true, "orders": page })))
}

/// The profile of a judge or of a court: `kind=judge|court&value=<name>`. How the claims were decided, per kind of claim and year, what the higher courts did with the decisions.
pub async fn order_profile(u: AuthUser, sh: Sh, Query(q): Q) -> AppResult<Json<Value>> {
    u.need(Feat::Orders)?;
    let by = crate::profile::By::parse(get(&q, "kind")).ok_or_else(|| AppError::BadRequest("kind: judge yoki court".into()))?;
    let value = get(&q, "value");
    if value.trim().is_empty() || value.len() > 200 {
        return Err(AppError::BadRequest("Ism yoki sud nomi kerak".into()));
    }
    let p = sh.order_profile(by, value).await?.ok_or_else(|| AppError::NotFound("Bu nom boʻyicha qaror topilmadi".into()))?;
    Ok(Json(json!({ "ok": true, "profile": p })))
}

/// One company's file across the published orders: `tin=<STIR>`. How it fared as plaintiff and as defendant, whom it sued, who sued it.
pub async fn order_opponent(u: AuthUser, sh: Sh, Query(q): Q) -> AppResult<Json<Value>> {
    u.need(Feat::Orders)?;
    let t = tin(&q)?;
    let file = sh.order_opponent(&t).await?;
    // a company no order names has an empty file, not an error (the company screen simply shows nothing)
    Ok(Json(json!({ "ok": true, "opponent": file })))
}

/// «CSV yuborish»: the orders the Qarorlar filters match (the same fields as the list, in a JSON body) go to the person's chat as a CSV file Excel opens.
pub async fn orders_export(u: AuthUser, sh: Sh, Json(body): Json<Value>) -> AppResult<Json<Value>> {
    u.need(Feat::Orders)?;
    u.need(Feat::Files)?;
    // the body carries the list's own parameters (strings or numbers), read as the query string is
    let q: HashMap<String, String> = body.as_object().map(|o| o.iter().filter_map(|(k, v)| match v { Value::String(s) => Some((k.clone(), s.clone())), Value::Number(n) => Some((k.clone(), n.to_string())), _ => None }).collect()).unwrap_or_default();
    let t = if get(&q, "tin").is_empty() { String::new() } else { tin(&q)? };
    let (bytes, rows, total) = sh.export_orders(&order_query(&q), &t).await?;
    if rows == 0 {
        return Err(AppError::BadRequest("Bu filtr boʻyicha qaror yoʻq: yuboriladigan narsa yoʻq".into()));
    }
    let name = format!("qarorlar-{}.csv", crate::date::today(crate::state::now()));
    let caption = if total > rows { format!("{rows} ta qaror (jami {total}: birinchi {rows} tasi)") } else { format!("{rows} ta qaror") };
    if !sh.outbox.send_document(u.id, &name, &bytes, &caption).await {
        return Err(AppError::Upstream("Faylni yuborib boʻlmadi: Telegram qabul qilmadi. Birozdan soʻng qayta urining.".into()));
    }
    Ok(Json(json!({ "ok": true, "rows": rows, "total": total })))
}

fn pdf_id_of(body: &Value) -> AppResult<String> {
    let id = body["pdfId"].as_str().unwrap_or("");
    if crate::orders::is_pdf_id(id) {
        Ok(id.to_string())
    } else {
        Err(AppError::BadRequest("Qaror identifikatori notoʻgʻri".into()))
    }
}

/// «Botga yuborish»: the bot sends that order's PDF to the person's own chat (the Mini App cannot open a PDF reliably inside Telegram's web view)
pub async fn orders_send(u: AuthUser, sh: Sh, Json(body): Json<Value>) -> AppResult<Json<Value>> {
    u.need(Feat::Files)?;
    let id = pdf_id_of(&body)?;
    crate::chat::deliver_order(&sh, u.id, &id).await.map_err(|m| AppError::Upstream(if m.is_empty() { "Qaror yuborilmadi".into() } else { m }))?;
    Ok(Json(json!({ "ok": true })))
}

/// «Yuklash»: ask the app to download an order that was found but never downloaded (the same queue as the chat button). The answer says what became of the request
pub async fn orders_download(u: AuthUser, sh: Sh, Json(body): Json<Value>) -> AppResult<Json<Value>> {
    u.need(Feat::Ask)?;
    use crate::link::Queued;
    let id = pdf_id_of(&body)?;
    let (asked, o) = sh.request_order_download(&id, u.id).await?;
    if o.saved {
        return Ok(Json(json!({ "ok": true, "status": "saved", "message": "Qaror allaqachon yuklangan: «Botga yuborish» ni bosing." })));
    }
    let status = match &asked {
        Queued::New => "queued",
        Queued::Joined => "joined",
        Queued::NotLinked => "not_linked",
        Queued::Full => "full",
        Queued::TooMany => "too_many",
        Queued::Recent(_) => "recent",
    };
    let message = crate::format::plain(&crate::chat::queued_text(asked, &format!("Qaror {} · {}", o.case, crate::orders::instance_word(&o.instance)), "yuklangan"));
    Ok(Json(json!({ "ok": true, "status": status, "message": message })))
}


// ---- who am I, and asking for access ---------------------------------------------------------------------------------------------

/// Who the page is talking to and what is open to them (the page hides the rest). Works for a person who is not in, so the page can say so and offer the request.
pub async fn me(i: Identity, sh: Sh) -> Json<Value> {
    let waiting = sh.acl.lock().unwrap().requests.iter().any(|r| r.id == i.user.id);
    Json(json!({ "ok": true, "me": {
        "id": i.user.id.to_string(),
        "name": i.user.name,
        "role": i.access.role,
        "admin": i.access.is_admin(),
        "member": i.access.member(),
        "feats": crate::admin::feats_json(i.access.feats),
        "features": crate::admin::features_json(),
        "requested": waiting,
        "unread": sh.notices.lock().unwrap().unread(i.user.id),
    } }))
}

/// «Ruxsat soʻrash»: the admin gets the request with buttons; a blocked person is refused without saying why
pub async fn access_request(i: Identity, sh: Sh) -> AppResult<Json<Value>> {
    use crate::access::{Request, Role};
    use crate::admin::Asked;
    if i.access.role == Role::Blocked || i.access.is_admin() {
        return Err(AppError::Forbidden);
    }
    let req = Request { id: i.user.id, name: i.user.name.clone(), username: i.user.username.clone(), at: crate::state::now() };
    let status = match crate::admin::ask_access(&sh, &req, &i.access).await {
        Asked::Sent => "sent",
        Asked::Waiting => "waiting",
        Asked::Full => "full",
    };
    Ok(Json(json!({ "ok": true, "status": status })))
}

// ---- reminder settings (the same ones /settings has) -----------------------------------------------------------------------------------

async fn prefs_view(sh: &Sh, user: i64) -> Value {
    let p = sh.prefs_of(user).await;
    p.to_json(&crate::chat::company_names(sh).await)
}

pub async fn prefs(u: AuthUser, sh: Sh) -> AppResult<Json<Value>> {
    u.need(Feat::Remind)?;
    Ok(Json(json!({ "ok": true, "prefs": prefs_view(&sh, u.id).await })))
}

/// one change, written like a button of the chat screen: `{ "data": "m:0900" | "e:off" | "d:14" | "c:<STIR>" | "c:all" }`
pub async fn prefs_press(u: AuthUser, sh: Sh, Json(body): Json<Value>) -> AppResult<Json<Value>> {
    u.need(Feat::Remind)?;
    let mut p = sh.prefs_of(u.id).await;
    let all: Vec<String> = crate::chat::company_names(&sh).await.into_iter().map(|(t, _)| t).collect();
    if p.apply(body["data"].as_str().unwrap_or(""), &all).is_none() {
        return Err(AppError::BadRequest("Notoʻgʻri tanlov".into()));
    }
    if !sh.prefs_loaded(u.id) {
        return Err(AppError::Upstream("Sozlamalar Telegramdan oʻqilmadi: birozdan soʻng qayta urining".into()));
    }
    crate::chat::persist_prefs(&sh, u.id, p).await;
    Ok(Json(json!({ "ok": true, "prefs": prefs_view(&sh, u.id).await })))
}

// ---- the admin's panel ------------------------------------------------------------------------------------------------------------

pub async fn admin_users(_a: AdminUser, sh: Sh) -> Json<Value> {
    let (_, loaded) = sh.acl_snapshot().await;
    Json(json!({ "ok": true, "loaded": loaded, "error": sh.acl_error(), "admin": sh.cfg.admin.to_string(), "users": crate::admin::people_json(&sh).await, "requests": crate::admin::requests_json(&sh), "features": crate::admin::features_json() }))
}

fn id_of(body: &Value) -> AppResult<i64> {
    let id = match &body["id"] {
        Value::String(s) => s.trim().parse::<i64>().ok(),
        Value::Number(n) => n.as_i64(),
        _ => None,
    };
    id.filter(|i| *i > 0).ok_or_else(|| AppError::BadRequest("Telegram ID raqam boʻlishi kerak".into()))
}

/// `{ id, action, arg?, name? }` on one person: `preset` v|f|n, `toggle` <feature key>, `block`, `unblock`, `remove`; `add` is `preset` for someone new
pub async fn admin_user(_a: AdminUser, sh: Sh, Json(body): Json<Value>) -> AppResult<Json<Value>> {
    let id = id_of(&body)?;
    let action = body["action"].as_str().unwrap_or("");
    crate::admin::act(&sh, id, if action == "add" { "preset" } else { action }, body["arg"].as_str().unwrap_or(""), body["name"].as_str().unwrap_or("")).await.map_err(AppError::BadRequest)?;
    Ok(Json(json!({ "ok": true, "user": crate::admin::person(&sh, id).await, "requests": crate::admin::requests_json(&sh) })))
}

pub async fn admin_requests(_a: AdminUser, sh: Sh) -> Json<Value> {
    Json(json!({ "ok": true, "requests": crate::admin::requests_json(&sh) }))
}

/// `{ id, action: "grant_view" | "grant_full" | "reject" | "block" }` on a request
pub async fn admin_request(_a: AdminUser, sh: Sh, Json(body): Json<Value>) -> AppResult<Json<Value>> {
    let id = id_of(&body)?;
    let (action, arg) = match body["action"].as_str().unwrap_or("") {
        "grant_view" => ("grant", "v"),
        "grant_full" => ("grant", "f"),
        "reject" => ("reject", ""),
        "block" => ("block", ""),
        _ => return Err(AppError::BadRequest("Nomaʼlum amal".into())),
    };
    crate::admin::act(&sh, id, action, arg, "").await.map_err(AppError::BadRequest)?;
    Ok(Json(json!({ "ok": true, "requests": crate::admin::requests_json(&sh) })))
}

/// the watch requests waiting for the admin (the Mini App's inbox)
pub async fn admin_watch_requests(_a: AdminUser, sh: Sh) -> Json<Value> {
    Json(json!({ "ok": true, "requests": crate::admin::watch_requests_json(&sh) }))
}

/// `{ action: "approve" | "reject", tin }` on one request, or `{ action: "approve_all" }` on every one waiting; answers `{ requests, done, left }` (what was carried out, and what still waits: the app may be off)
pub async fn admin_watch_request(_a: AdminUser, sh: Sh, Json(body): Json<Value>) -> AppResult<Json<Value>> {
    use crate::admin::WatchDecision;
    let action = body["action"].as_str().unwrap_or("");
    let tins: Vec<String> = match action {
        "approve" | "reject" => {
            let t = body["tin"].as_str().unwrap_or("");
            if t.len() != 9 || !t.bytes().all(|b| b.is_ascii_digit()) {
                return Err(AppError::BadRequest("STIR aynan 9 ta raqamdan iborat boʻlishi kerak".into()));
            }
            vec![t.to_string()]
        }
        "approve_all" => sh.link.lock().unwrap().pending.iter().map(|r| r.tin.clone()).collect(),
        _ => return Err(AppError::BadRequest("Nomaʼlum amal".into())),
    };
    let (mut done, mut stayed) = (0usize, Vec::<String>::new());
    for t in &tins {
        match crate::admin::decide_watch(&sh, t, action != "reject").await {
            WatchDecision::Approved { .. } | WatchDecision::Rejected { .. } => done += 1,
            WatchDecision::AppOff { why, .. } => stayed.push(crate::format::plain(&why)),
            WatchDecision::Gone => {}
        }
    }
    Ok(Json(json!({ "ok": true, "done": done, "left": stayed.len(), "note": stayed.first(), "requests": crate::admin::watch_requests_json(&sh) })))
}

// ---- remote control (`remote.rs`) --------------------------------------------------------------------------------------------------

/// the admin's launch data must be this fresh for a command (an old page or a copied link does nothing)
fn fresh_admin(headers: &axum::http::HeaderMap, sh: &Sh, secs: i64) -> AppResult<()> {
    let init = headers.get("x-init-data").and_then(|v| v.to_str().ok()).unwrap_or("");
    match crate::auth::init_user(init, &sh.cfg.token, crate::state::now(), secs) {
        Some(u) if u.id == sh.cfg.admin => Ok(()),
        _ => Err(AppError::BadRequest("Sahifa eskirgan: Mini Appni yopib, qayta oching".into())),
    }
}

/// a wrong proof's message (and, when it just locked the door, a warning to the admin's chat)
async fn refused(sh: &Sh, why: crate::remote::Refused, what: &str, how: &str) -> AppError {
    use crate::remote::Refused;
    let now = crate::state::now();
    sh.remote.lock().unwrap().note(now, what, how, false);
    match why {
        Refused::Locked(secs) => AppError::Denied(format!("Juda koʻp xato urinish: eshik {} daqiqaga yopildi", (secs + 59) / 60)),
        Refused::Wrong(left) => AppError::Denied(format!("Notoʻgʻri tasdiq. Yana {left} ta urinish qoldi")),
        Refused::NotSetUp => AppError::Denied("Parol oʻrnatilmagan: Render › Environment › ADMIN_PASSWORD (kamida 8 belgi)".into()),
    }
}

/// the remote-control screen's state: whether a password is set, whether the app is linked and has the switch on, what its long jobs do, the lock, the last attempts. Nothing secret.
pub async fn admin_remote(_a: AdminUser, sh: Sh) -> Json<Value> {
    let now = crate::state::now();
    let (alive, jobs, heard, waiting) = {
        let l = sh.link.lock().unwrap();
        (l.alive(now), l.app_jobs.clone(), l.app_jobs_heard, l.jobs.iter().filter(|j| matches!(j.what, crate::link::What::Command { .. }) && j.result.is_none()).count())
    };
    let r = sh.remote.lock().unwrap();
    Json(json!({
        "ok": true,
        "password": sh.cfg.admin_password.is_some(),
        "linked": alive,
        "app": jobs,
        "appAgo": if heard > 0 { now - heard } else { -1 },
        "waiting": waiting,
        "lockedFor": r.locked_for(now),
        "audit": r.recent(15),
        "commands": crate::remote::COMMANDS.iter().map(|c| json!({ "key": c, "label": crate::remote::command_word(c) })).collect::<Vec<_>>(),
    }))
}

/// `{ password | grant, … }` → this phone's secret, to keep behind its fingerprint / face. Only with the PASSWORD (or a still valid grant that came from it) and a very fresh page:
/// otherwise anyone holding the admin's Telegram session could enrol their own phone.
pub async fn admin_remote_enroll(_a: AdminUser, sh: Sh, headers: axum::http::HeaderMap, Json(body): Json<Value>) -> AppResult<Json<Value>> {
    fresh_admin(&headers, &sh, crate::remote::FRESH_ENROLL_SECS)?;
    let now = crate::state::now();
    let proof = crate::remote::Proof::parse(&body["proof"]).filter(|p| !matches!(p, crate::remote::Proof::Biometric(_))).ok_or_else(|| AppError::BadRequest("Parol kerak".into()))?;
    let checked = sh.remote.lock().unwrap().check(&sh.cfg, &proof, now);
    match checked {
        Ok(how) => {
            sh.remote.lock().unwrap().note(now, "Telefon ulandi", how, true);
            Ok(Json(json!({ "ok": true, "token": crate::remote::bio_token(&sh.cfg) })))
        }
        Err(why) => Err(refused(&sh, why, "Telefonni ulash", "parol").await),
    }
}

/// `{ command, scope?, proof: { kind, value } }`: checks who (fresh admin launch data), the proof, then queues the command for the app. Answers `{ how, grant, grantExp, queued }`.
pub async fn admin_remote_command(_a: AdminUser, sh: Sh, headers: axum::http::HeaderMap, Json(body): Json<Value>) -> AppResult<Json<Value>> {
    use crate::link::{Queued, What};
    fresh_admin(&headers, &sh, crate::remote::FRESH_COMMAND_SECS)?;
    let now = crate::state::now();
    let kind = body["command"].as_str().unwrap_or("");
    if !crate::remote::COMMANDS.contains(&kind) {
        return Err(AppError::BadRequest("Nomaʼlum buyruq".into()));
    }
    let scope = if kind == "parties_start" { body["scope"].as_str().unwrap_or("downloaded") } else { "" };
    if !scope.is_empty() && !crate::remote::SCOPES.contains(&scope) {
        return Err(AppError::BadRequest("Nomaʼlum doira".into()));
    }
    let proof = crate::remote::Proof::parse(&body["proof"]).ok_or_else(|| AppError::BadRequest("Tasdiq kerak".into()))?;
    let word = crate::remote::command_word(kind);
    let checked = sh.remote.lock().unwrap().check(&sh.cfg, &proof, now);
    let how = match checked {
        Ok(h) => h,
        Err(why) => {
            let locked = matches!(why, crate::remote::Refused::Locked(_));
            let err = refused(&sh, why, word, "rad etildi").await;
            if locked {
                sh.outbox.send_html(sh.cfg.admin, "🔒 <b>Masofaviy boshqaruv:</b> koʻp marta notoʻgʻri tasdiq kiritildi, eshik 15 daqiqaga yopildi. Bu siz boʻlmasangiz, Render › ADMIN_EPOCH ni oʻzgartiring.", None).await;
            }
            return Err(err);
        }
    };
    // the app said it has the switch off: say so now instead of queueing a command it will refuse
    {
        let l = sh.link.lock().unwrap();
        if l.app_jobs_heard > 0 && now - l.app_jobs_heard < 300 && l.app_jobs.as_ref().map(|j| j["remote"] == json!(false)).unwrap_or(false) {
            drop(l);
            sh.remote.lock().unwrap().note(now, word, "ilovada oʻchiq", false);
            return Err(AppError::Denied("Ilovada «Masofaviy boshqaruv» oʻchiq: kompyuterdagi Sozlamalar › Telegram da yoqing".into()));
        }
    }
    let queued = sh.link.lock().unwrap().ask_command(What::Command { kind: kind.to_string(), scope: scope.to_string() }, sh.cfg.admin, now);
    let (ok, label) = match queued {
        Queued::New => (true, "queued"),
        Queued::Joined => (true, "waiting"),
        Queued::NotLinked => (false, "not_linked"),
        Queued::Full => (false, "full"),
        Queued::TooMany | Queued::Recent(_) => (false, "busy"),
    };
    sh.remote.lock().unwrap().note(now, word, how, ok);
    if !ok {
        return Err(AppError::Upstream(if label == "not_linked" { "Ilova bilan aloqa yoʻq: kompyuter oʻchiq yoki ilova ishlamayapti".into() } else { "Navbat band: birozdan soʻng qayta urining".to_string() }));
    }
    let (grant, exp) = crate::remote::make_grant(&sh.cfg, now);
    Ok(Json(json!({ "ok": true, "how": how, "queued": label, "grant": grant, "grantExp": exp })))
}

/// the person's notification inbox, the newest first (at most five): `{ notices: [{ id, at, kind, text, tin, read }], unread }`. Anyone the bot lets in has one; nothing is read from the outside.
pub async fn notices(i: Identity, sh: Sh) -> AppResult<Json<Value>> {
    if !i.access.member() {
        return Err(AppError::Forbidden);
    }
    Ok(Json(notices_view(&sh, i.user.id)))
}

/// «the page showed them»: everything up to `upto` (a notice id) is read now (two ticks); one that arrived after stays unread
pub async fn notices_read(i: Identity, sh: Sh, Json(body): Json<Value>) -> AppResult<Json<Value>> {
    if !i.access.member() {
        return Err(AppError::Forbidden);
    }
    let upto = body["upto"].as_u64().ok_or_else(|| AppError::BadRequest("upto (bildirishnoma raqami) kerak".into()))?;
    sh.notices.lock().unwrap().mark_read(i.user.id, upto);
    Ok(Json(notices_view(&sh, i.user.id)))
}

fn notices_view(sh: &Sh, user: i64) -> Value {
    let n = sh.notices.lock().unwrap();
    json!({ "ok": true, "notices": n.list(user), "unread": n.unread(user) })
}

//! The admin's side of the chat: the access requests people send, the admin panel (people, what each may do, block, remove) and the main menu everyone gets
//! (only the sections a person may use). Rules and the list itself are in `access.rs`; this is the buttons and the words.

use crate::access::{self, Access, Acl, Feat, Request, Role, ALL, FEATS, MAX_REQUESTS, VIEW};
use crate::format::esc;
use crate::state::{now, Shared};
use crate::translit::to_latin as lat;
use serde_json::{json, Value};
use std::sync::Arc;

/// people per page of the panel's list
pub const PAGE: usize = 6;

// ---- the list is changed in ONE place ----------------------------------------------------------------------------------------

/// Change the access list and write it into the admin's pinned message. Nothing changes when the list could not be read from Telegram (it would be written
/// over with an empty one) or when the change itself is refused. Gives the new list.
pub async fn change_acl(sh: &Arc<Shared>, edit: impl FnOnce(&mut Acl) -> Result<(), String>) -> Result<Acl, String> {
    let _one_at_a_time = sh.acl_write.lock().await;
    let (current, loaded) = sh.acl_snapshot().await;
    if !loaded {
        return Err("Ruxsat roʻyxati Telegramdan oʻqib boʻlmadi: birozdan soʻng qayta urining (hech narsa oʻzgarmadi).".into());
    }
    let mut next = current;
    edit(&mut next)?;
    let admin = sh.cfg.admin;
    let mut p = sh.prefs_of(admin).await;
    p.acl = next.code();
    crate::chat::persist_prefs(sh, admin, p).await;
    // persisting is skipped when the pinned message could not be read; the code in memory must then not claim it was kept
    if sh.prefs_of(admin).await.acl != next.code() {
        return Err("Ruxsat roʻyxatini Telegramga yozib boʻlmadi: qayta urining (hech narsa oʻzgarmadi).".into());
    }
    sh.acl.lock().unwrap().acl = next.clone();
    Ok(next)
}

// ---- names ----------------------------------------------------------------------------------------------------------------------

/// «Ali (123)» or just the id
pub fn who(name: &str, id: i64) -> String {
    let n = lat(name);
    let n = n.trim();
    if n.is_empty() {
        format!("<code>{id}</code>")
    } else {
        format!("<b>{}</b> · <code>{id}</code>", esc(n))
    }
}

fn count_line(feats: u32) -> String {
    format!("{}/{}", FEATS.iter().filter(|f| feats & f.feat as u32 != 0).count(), FEATS.len())
}

// ---- the main menu ------------------------------------------------------------------------------------------------------------

fn app_url(sh: &Shared, tab: &str) -> Option<String> {
    let base = sh.cfg.public_url.as_ref()?;
    Some(if tab.is_empty() { format!("{base}/app") } else { format!("{base}/app?tab={tab}") })
}

fn web(label: &str, url: Option<String>, fallback_cb: &str) -> Value {
    match url {
        Some(u) => json!({ "text": label, "web_app": { "url": u } }),
        None => json!({ "text": label, "callback_data": fallback_cb }),
    }
}

/// «/start»: what the person may do, one button each. The text says who they are and what is open to them.
pub fn menu(sh: &Shared, a: &Access) -> (String, Value) {
    let mut rows: Vec<Value> = Vec::new();
    if a.can(Feat::Companies) || a.can(Feat::Cases) || a.can(Feat::Bills) {
        rows.push(json!([web("🔎 Qidirish (Mini App)", app_url(sh, ""), "m:find")]));
    }
    let mut pair: Vec<Value> = Vec::new();
    let mut push = |rows: &mut Vec<Value>, b: Value| {
        pair.push(b);
        if pair.len() == 2 {
            rows.push(Value::Array(std::mem::take(&mut pair)));
        }
    };
    if a.can(Feat::Hearings) {
        push(&mut rows, json!({ "text": "📅 Majlislar", "callback_data": "m:hear" }));
    }
    if a.can(Feat::Orders) {
        push(&mut rows, web("📄 Qarorlar", app_url(sh, "orders"), "m:orders"));
    }
    if a.can(Feat::Companies) {
        push(&mut rows, web("🏢 Kompaniyalar", app_url(sh, "companies"), "m:stats"));
    }
    if a.can(Feat::Bills) {
        push(&mut rows, web("🧾 Toʻlovlar", app_url(sh, "bills"), "m:find"));
    }
    if a.can(Feat::Companies) {
        push(&mut rows, json!({ "text": "📊 Statistika", "callback_data": "m:stats" }));
    }
    if a.can(Feat::Remind) {
        push(&mut rows, json!({ "text": "🔔 Eslatmalar", "callback_data": "m:set" }));
    }
    push(&mut rows, json!({ "text": "🗄 Zaxira holati", "callback_data": "m:status" }));
    if !pair.is_empty() {
        rows.push(Value::Array(std::mem::take(&mut pair)));
    }
    if a.is_admin() {
        rows.push(json!([{ "text": "🛡 Admin panel", "callback_data": "ad:home" }]));
    } else {
        rows.push(json!([{ "text": "🔑 Qoʻshimcha ruxsat soʻrash", "callback_data": "rq:ask" }]));
    }
    let role = match a.role {
        Role::Admin => "🛡 Admin".to_string(),
        _ => format!("👤 Ruxsat: {}", count_line(a.feats)),
    };
    let text = format!(
        "<b>Sud tizimi</b>\n{role}\n\nIsh raqami, kvitansiya raqami, STIR yoki kompaniya nomini shunchaki yozing: qidiraman. Yoki pastdagi boʻlimlardan birini tanlang.\n<i>Maʼlumot ilovadagi oxirgi zaxira holatiga koʻra.</i>"
    );
    (text, json!({ "inline_keyboard": rows }))
}

// ---- a stranger asks for access -----------------------------------------------------------------------------------------------

pub enum Asked {
    /// sent to the admin now
    Sent,
    /// already waiting for an answer
    Waiting,
    /// the list is full of unanswered requests
    Full,
}

/// What a person who is not (or not fully) in sees: who they are, and a button to ask.
pub fn locked_text(id: i64, waiting: bool) -> (String, Option<Value>) {
    if waiting {
        return (format!("🔒 Soʻrovingiz yuborilgan: admin javobini kuting.\nSizning ID: <code>{id}</code>"), None);
    }
    (
        format!("🔒 Bu bot yopiq.\nFoydalanish uchun adminga ruxsat soʻrovini yuboring.\nSizning ID: <code>{id}</code>"),
        Some(json!({ "inline_keyboard": [[{ "text": "🔑 Ruxsat soʻrash", "callback_data": "rq:ask" }]] })),
    )
}

pub async fn ask_access(sh: &Arc<Shared>, who_: &Request, current: &Access) -> Asked {
    {
        let mut a = sh.acl.lock().unwrap();
        if a.requests.iter().any(|r| r.id == who_.id) {
            return Asked::Waiting;
        }
        if a.requests.len() >= MAX_REQUESTS {
            return Asked::Full;
        }
        a.requests.push(who_.clone());
    }
    let now_has = match current.role {
        Role::Member => format!("Hozir: {} boʻlim ochiq ({})", count_line(current.feats), access::role_word(current, false)),
        _ => "Hozir: ruxsati yoʻq".to_string(),
    };
    let user = if who_.username.is_empty() { String::new() } else { format!(" · @{}", esc(&who_.username)) };
    let text = format!("🔑 <b>Ruxsat soʻrovi</b>\n{}{user}\n{now_has}", who(&who_.name, who_.id));
    sh.outbox.send_html(sh.cfg.admin, &text, Some(request_keys(who_.id))).await;
    Asked::Sent
}

fn request_keys(id: i64) -> Value {
    json!({ "inline_keyboard": [
        [{ "text": "👁 Koʻrish ruxsati", "callback_data": format!("ad:g:{id}:v") }, { "text": "⭐ Toʻliq", "callback_data": format!("ad:g:{id}:f") }],
        [{ "text": "⚙️ Sozlash", "callback_data": format!("ad:g:{id}:c") }],
        [{ "text": "✖ Rad etish", "callback_data": format!("ad:r:{id}") }, { "text": "🚫 Bloklash", "callback_data": format!("ad:b:{id}:1") }],
    ] })
}

// ---- the admin panel ----------------------------------------------------------------------------------------------------------

pub async fn panel_home(sh: &Arc<Shared>) -> (String, Value) {
    let (acl, loaded) = sh.acl_snapshot().await;
    let reqs = sh.acl.lock().unwrap().requests.len();
    let blocked = acl.members.iter().filter(|m| m.blocked).count();
    let people = acl.members.iter().filter(|m| !m.blocked).count() + sh.cfg.allowed.iter().filter(|id| acl.get(**id).is_none() && **id != sh.cfg.admin).count();
    let warn = if loaded { String::new() } else { format!("\n⚠️ Ruxsat roʻyxati Telegramdan oʻqilmadi ({}): oʻzgartirib boʻlmaydi, birozdan soʻng qayta oching.", esc(&sh.acl_error().unwrap_or_default())) };
    let text = format!("🛡 <b>Admin panel</b>\n\n👥 Ruxsatli: <b>{people}</b>\n📨 Soʻrovlar: <b>{reqs}</b>\n🚫 Bloklangan: <b>{blocked}</b>\n\nHar bir kishiga alohida boʻlimlarni ochasiz yoki yopasiz.{warn}");
    let mut rows = vec![
        json!([{ "text": format!("👥 Foydalanuvchilar · {people}"), "callback_data": "ad:l:0" }]),
        json!([{ "text": if reqs > 0 { format!("📨 Soʻrovlar · {reqs}") } else { "📨 Soʻrovlar".to_string() }, "callback_data": "ad:q" }]),
    ];
    if let Some(u) = app_url(sh, "admin") {
        rows.push(json!([{ "text": "📱 Mini Appʼda boshqarish", "web_app": { "url": u } }]));
    }
    rows.push(json!([{ "text": "‹ Bosh menyu", "callback_data": "m:menu" }]));
    (text, json!({ "inline_keyboard": rows }))
}

/// the people of the list (the entries, then the environment's people who have no entry yet), with what each may do
struct Row {
    id: i64,
    name: String,
    access: Access,
    in_env: bool,
}

async fn people(sh: &Arc<Shared>) -> Vec<Row> {
    let (acl, _) = sh.acl_snapshot().await;
    let mut out: Vec<Row> = acl.members.iter().filter(|m| m.id != sh.cfg.admin).map(|m| Row { id: m.id, name: m.name.clone(), access: access::resolve(m.id, sh.cfg.admin, &sh.cfg.allowed, &acl), in_env: sh.cfg.allowed.contains(&m.id) }).collect();
    for id in &sh.cfg.allowed {
        if *id != sh.cfg.admin && acl.get(*id).is_none() {
            out.push(Row { id: *id, name: String::new(), access: access::resolve(*id, sh.cfg.admin, &sh.cfg.allowed, &acl), in_env: true });
        }
    }
    out
}

pub async fn panel_list(sh: &Arc<Shared>, page: usize) -> (String, Value) {
    let all = people(sh).await;
    let pages = all.len().div_ceil(PAGE).max(1);
    let page = page.min(pages - 1);
    let mut rows: Vec<Value> = all
        .iter()
        .skip(page * PAGE)
        .take(PAGE)
        .map(|r| {
            let dot = match r.access.role {
                Role::Blocked => "🚫",
                _ if r.access.feats == ALL => "⭐",
                _ if r.access.feats == 0 => "⚪",
                _ => "🔹",
            };
            let n = lat(&r.name);
            let label = if n.is_empty() { r.id.to_string() } else { format!("{n} · {}", r.id) };
            json!([{ "text": format!("{dot} {label} · {}", count_line(r.access.feats)), "callback_data": format!("ad:u:{}", r.id) }])
        })
        .collect();
    if pages > 1 {
        rows.push(json!([
            { "text": "‹", "callback_data": format!("ad:l:{}", page.saturating_sub(1)) },
            { "text": format!("{}/{pages}", page + 1), "callback_data": "ad:noop" },
            { "text": "›", "callback_data": format!("ad:l:{}", (page + 1).min(pages - 1)) },
        ]));
    }
    rows.push(json!([{ "text": "‹ Admin panel", "callback_data": "ad:home" }]));
    let head = if all.is_empty() { "👥 <b>Foydalanuvchilar</b>\n\nHozircha hech kim yoʻq. Odamlar botga yozib ruxsat soʻrashadi, yoki <code>/allow ID</code> yozing.".to_string() } else { format!("👥 <b>Foydalanuvchilar</b> · {}\n\n⭐ toʻliq · 🔹 cheklangan · ⚪ hech narsa · 🚫 bloklangan\nBirini tanlang:", all.len()) };
    (head, json!({ "inline_keyboard": rows }))
}

pub fn panel_requests(sh: &Shared) -> (String, Value) {
    let reqs = sh.acl.lock().unwrap().requests.clone();
    if reqs.is_empty() {
        return ("📨 <b>Soʻrovlar</b>\n\nYangi soʻrov yoʻq.".into(), json!({ "inline_keyboard": [[{ "text": "‹ Admin panel", "callback_data": "ad:home" }]] }));
    }
    let mut rows: Vec<Value> = Vec::new();
    for r in reqs.iter().take(10) {
        let n = lat(&r.name);
        let label = if n.is_empty() { r.id.to_string() } else { format!("{n} · {}", r.id) };
        rows.push(json!([{ "text": format!("🔑 {label}"), "callback_data": format!("ad:rq:{}", r.id) }]));
    }
    rows.push(json!([{ "text": "‹ Admin panel", "callback_data": "ad:home" }]));
    (format!("📨 <b>Soʻrovlar</b> · {}\n\nKimdir ruxsat soʻradi. Tanlang:", reqs.len()), json!({ "inline_keyboard": rows }))
}

pub fn panel_request(sh: &Shared, id: i64) -> (String, Value) {
    match sh.acl.lock().unwrap().requests.iter().find(|r| r.id == id).cloned() {
        Some(r) => {
            let user = if r.username.is_empty() { String::new() } else { format!(" · @{}", esc(&r.username)) };
            let mut k = request_keys(id);
            if let Some(a) = k["inline_keyboard"].as_array_mut() {
                a.push(json!([{ "text": "‹ Soʻrovlar", "callback_data": "ad:q" }]));
            }
            (format!("🔑 <b>Ruxsat soʻrovi</b>\n{}{user}", who(&r.name, r.id)), k)
        }
        None => ("Bu soʻrov allaqachon koʻrib chiqilgan.".into(), json!({ "inline_keyboard": [[{ "text": "‹ Soʻrovlar", "callback_data": "ad:q" }]] })),
    }
}

pub async fn panel_user(sh: &Arc<Shared>, id: i64) -> (String, Value) {
    let (acl, _) = sh.acl_snapshot().await;
    let a = access::resolve(id, sh.cfg.admin, &sh.cfg.allowed, &acl);
    let in_env = sh.cfg.allowed.contains(&id);
    let name = acl.get(id).map(|m| m.name.clone()).unwrap_or_default();
    let mut text = format!("👤 {}\n<b>Holat:</b> {}\n", who(&name, id), access::role_word(&a, in_env));
    if in_env && acl.get(id).is_none() {
        text.push_str("<i>Bu odam Render sozlamasidagi roʻyxatda: toʻliq ruxsati bor. Biror boʻlimni yopsangiz, uning oʻz yozuvi yaratiladi.</i>\n");
    }
    text.push('\n');
    for f in FEATS.iter() {
        text.push_str(&format!("{} <b>{}</b>: {}\n", if a.feats & f.feat as u32 != 0 { "✅" } else { "⬜" }, f.label, f.hint));
    }
    let mut rows: Vec<Value> = Vec::new();
    for pair in FEATS.chunks(2) {
        rows.push(Value::Array(pair.iter().map(|f| json!({ "text": format!("{} {}", if a.feats & f.feat as u32 != 0 { "✅" } else { "⬜" }, f.label), "callback_data": format!("ad:t:{id}:{}", f.feat as u32) })).collect()));
    }
    rows.push(json!([{ "text": "👁 Faqat koʻrish", "callback_data": format!("ad:p:{id}:v") }, { "text": "⭐ Hammasi", "callback_data": format!("ad:p:{id}:f") }, { "text": "⚪ Hech narsa", "callback_data": format!("ad:p:{id}:n") }]));
    let blocked = a.role == Role::Blocked;
    rows.push(json!([
        { "text": if blocked { "♻️ Blokdan chiqarish" } else { "🚫 Bloklash" }, "callback_data": format!("ad:b:{id}:{}", u8::from(!blocked)) },
        { "text": "🗑 Oʻchirish", "callback_data": format!("ad:x:{id}") },
    ]));
    rows.push(json!([{ "text": "‹ Roʻyxat", "callback_data": "ad:l:0" }]));
    (text, json!({ "inline_keyboard": rows }))
}

fn panel_confirm_remove(id: i64) -> (String, Value) {
    (
        format!("🗑 <code>{id}</code> roʻyxatdan oʻchirilsinmi?\nU botdan foydalana olmaydi (qayta soʻrashi mumkin). Render roʻyxatidagi odam oʻchirilsa ham shu roʻyxatda qoladi: uni Renderdan olib tashlang."),
        json!({ "inline_keyboard": [[{ "text": "🗑 Ha, oʻchirish", "callback_data": format!("ad:xx:{id}") }, { "text": "Yoʻq", "callback_data": format!("ad:u:{id}") }]] }),
    )
}

pub async fn panel_status(sh: &Arc<Shared>) -> (String, Value) {
    let info = sh.info().await;
    let seen = sh.link.lock().unwrap().last_seen;
    let app = if seen == 0 {
        "hali koʻrinmadi".to_string()
    } else if now() - seen <= crate::link::ALIVE_SECS {
        "ulangan".to_string()
    } else {
        format!("{} daqiqa oldin", ((now() - seen) / 60).max(1))
    };
    let state = if info.ready { "tayyor" } else { "yuklanmoqda" };
    let text = format!("⚙️ <b>Tizim holati</b>\n\nZaxira: <b>{state}</b>\nOxirgi zaxira: {}\nYozuvlar: {} · Kompaniyalar: {}\nIlova (kompyuter): {app}\nOxirgi yangilashlarda xato: {}\nAdmin ID: <code>{}</code>", crate::chat::dmy_iso(info.backup_at.as_deref().unwrap_or("")), crate::chat::fmt_int(info.indexed as i64), info.companies, info.failures, sh.cfg.admin);
    (text, json!({ "inline_keyboard": [[{ "text": "‹ Admin panel", "callback_data": "ad:home" }]] }))
}

// ---- decisions ----------------------------------------------------------------------------------------------------------------

fn preset(code: &str) -> Option<u32> {
    match code {
        "v" => Some(VIEW),
        "f" => Some(ALL),
        "n" => Some(0),
        _ => None,
    }
}

/// tell a person what the admin decided about them (the menu comes with a grant)
pub async fn tell(sh: &Arc<Shared>, id: i64, granted: bool) {
    sh.notify(id, if granted { "access_granted" } else { "access_rejected" }, if granted { "Sizga ruxsat berildi" } else { "Ruxsat soʻrovingiz rad etildi" }, "");
    if granted {
        let a = sh.access(id).await;
        let (text, keys) = menu(sh, &a);
        sh.outbox.send_html(id, &format!("✅ <b>Sizga ruxsat berildi.</b>\n\n{text}"), Some(keys)).await;
    } else {
        sh.outbox.send(id, "Soʻrovingiz rad etildi.", None).await;
    }
}

/// An admin button: `data` is what follows «ad:». Draws the answer over the message that was pressed.
pub async fn admin_press(sh: &Arc<Shared>, chat: i64, msg_id: i64, data: &str) {
    let parts: Vec<&str> = data.split(':').collect();
    let id_of = |i: usize| parts.get(i).and_then(|x| x.parse::<i64>().ok()).filter(|id| *id > 0 && *id != sh.cfg.admin);
    let (text, keys) = match parts[0] {
        "noop" => return,
        "home" => panel_home(sh).await,
        "l" => panel_list(sh, parts.get(1).and_then(|p| p.parse().ok()).unwrap_or(0)).await,
        "q" => panel_requests(sh),
        "s" => panel_status(sh).await,
        "rq" => match id_of(1) {
            Some(id) => panel_request(sh, id),
            None => return,
        },
        "u" => match id_of(1) {
            Some(id) => panel_user(sh, id).await,
            None => return,
        },
        "x" => match id_of(1) {
            Some(id) => panel_confirm_remove(id),
            None => return,
        },
        // a decision: change the list, then show the person's card (or the list when they are gone)
        "t" | "p" | "b" | "xx" | "g" | "r" => {
            let Some(id) = id_of(1) else { return };
            let req = sh.acl.lock().unwrap().requests.iter().find(|r| r.id == id).cloned();
            let name = req.as_ref().map(|r| r.name.clone()).unwrap_or_default();
            let arg = parts.get(2).copied().unwrap_or("");
            let was_member = sh.access(id).await.member();
            let result = match parts[0] {
                "t" => {
                    let bit: u32 = arg.parse().unwrap_or(0);
                    let in_env = sh.cfg.allowed.contains(&id);
                    change_acl(sh, |a| {
                        if a.get(id).is_none() {
                            a.set(id, if in_env { ALL } else { 0 }, &name)?;
                        }
                        a.toggle(id, bit).then_some(()).ok_or_else(|| "Bunday boʻlim yoʻq".to_string())
                    })
                    .await
                }
                "p" => match preset(arg) {
                    Some(f) => change_acl(sh, |a| a.set(id, f, &name)).await,
                    None => return,
                },
                "b" => change_acl(sh, |a| a.set_blocked(id, arg == "1", &name)).await,
                "xx" => change_acl(sh, |a| {
                    a.remove(id);
                    Ok(())
                })
                .await,
                "g" => match arg {
                    "v" | "f" | "c" => change_acl(sh, |a| a.set(id, if arg == "f" { ALL } else { VIEW }, &name)).await,
                    _ => return,
                },
                // reject: only the request goes; nothing in the list changes
                _ => Ok(sh.acl_snapshot().await.0),
            };
            if let Err(e) = result {
                sh.outbox.send(chat, &e, None).await;
                return;
            }
            let was_request = req.is_some();
            if matches!(parts[0], "g" | "r" | "b") {
                sh.acl.lock().unwrap().requests.retain(|r| r.id != id);
            }
            let now_member = sh.access(id).await.member();
            match parts[0] {
                "g" => tell(sh, id, true).await,
                "r" => tell(sh, id, false).await,
                "b" if arg == "1" && was_request => tell(sh, id, false).await,
                "p" | "t" if !was_member && now_member => tell(sh, id, true).await,
                _ => {}
            }
            match parts[0] {
                "xx" => panel_list(sh, 0).await,
                "r" => panel_requests(sh),
                "g" if arg != "c" => (format!("✅ <code>{id}</code> ga ruxsat berildi ({}).", if arg == "f" { "toʻliq" } else { "faqat koʻrish" }), json!({ "inline_keyboard": [[{ "text": "⚙️ Sozlash", "callback_data": format!("ad:u:{id}") }, { "text": "‹ Soʻrovlar", "callback_data": "ad:q" }]] })),
                _ => panel_user(sh, id).await,
            }
        }
        _ => return,
    };
    sh.outbox.edit_html(chat, msg_id, &text, Some(keys)).await;
}

/// «/admin»: the panel in a new message
pub async fn panel_send(sh: &Arc<Shared>, chat: i64) {
    let (t, k) = panel_home(sh).await;
    sh.outbox.send_html(chat, &t, Some(k)).await;
}

/// «/allow <id> [view|full]», «/block <id>», «/revoke <id>»: the same things by typing (a person's id is on the request they send)
pub async fn command(sh: &Arc<Shared>, chat: i64, cmd: &str, arg: &str) {
    let mut it = arg.split_whitespace();
    let Some(id) = it.next().and_then(|x| x.parse::<i64>().ok()).filter(|id| *id > 0) else {
        sh.outbox.send_html(chat, "ID yozing: <code>/allow 123456789</code> (yoki <code>/allow 123456789 full</code>), <code>/block 123456789</code>, <code>/revoke 123456789</code>", None).await;
        return;
    };
    if id == sh.cfg.admin {
        sh.outbox.send(chat, "Bu admin: uning ruxsatini oʻzgartirib boʻlmaydi.", None).await;
        return;
    }
    let was_member = sh.access(id).await.member();
    let r = match cmd {
        "/allow" => {
            let f = if it.next() == Some("full") { ALL } else { VIEW };
            change_acl(sh, |a| a.set(id, f, "")).await
        }
        "/block" => change_acl(sh, |a| a.set_blocked(id, true, "")).await,
        _ => {
            change_acl(sh, |a| {
                a.remove(id);
                Ok(())
            })
            .await
        }
    };
    match r {
        Ok(_) => {
            sh.acl.lock().unwrap().requests.retain(|r| r.id != id);
            if cmd == "/allow" && !was_member {
                tell(sh, id, true).await;
            }
            let (t, k) = panel_user(sh, id).await;
            sh.outbox.send_html(chat, &t, Some(k)).await;
        }
        Err(e) => sh.outbox.send(chat, &e, None).await,
    }
}

// ---- the Mini App's side: the same people as JSON ------------------------------------------------------------------------------------

/// what a person's access looks like to the page: one flag per feature
pub fn feats_json(feats: u32) -> Value {
    let mut m = serde_json::Map::new();
    for f in FEATS.iter() {
        m.insert(f.key.to_string(), Value::Bool(feats & f.feat as u32 != 0));
    }
    Value::Object(m)
}

pub fn features_json() -> Value {
    Value::Array(FEATS.iter().map(|f| json!({ "key": f.key, "label": f.label, "hint": f.hint, "bit": f.feat as u32 })).collect())
}

async fn person_json(sh: &Arc<Shared>, id: i64) -> Value {
    let (acl, _) = sh.acl_snapshot().await;
    let a = access::resolve(id, sh.cfg.admin, &sh.cfg.allowed, &acl);
    let in_env = sh.cfg.allowed.contains(&id);
    let m = acl.get(id);
    json!({
        "id": id.to_string(),
        "name": m.map(|m| m.name.clone()).unwrap_or_default(),
        "role": a.role,
        "word": access::role_word(&a, in_env && m.is_none()),
        "mask": a.feats,
        "feats": feats_json(a.feats),
        "env": in_env && m.is_none(),
    })
}

pub async fn people_json(sh: &Arc<Shared>) -> Vec<Value> {
    let mut out = Vec::new();
    for r in people(sh).await {
        out.push(person_json(sh, r.id).await);
    }
    out
}

pub async fn person(sh: &Arc<Shared>, id: i64) -> Value {
    person_json(sh, id).await
}

pub fn requests_json(sh: &Shared) -> Vec<Value> {
    sh.acl.lock().unwrap().requests.iter().map(|r| json!({ "id": r.id.to_string(), "name": r.name, "username": r.username, "at": r.at })).collect()
}

/// An admin action from the Mini App on one person. `action`: `preset` (arg v/f/n), `toggle` (arg = feature key), `block`, `unblock`, `remove`, `grant` (arg v/f: from a
/// request), `reject`. The person is told when they became a member (or were turned down).
pub async fn act(sh: &Arc<Shared>, id: i64, action: &str, arg: &str, name: &str) -> Result<(), String> {
    if id <= 0 || id == sh.cfg.admin {
        return Err("Bu ID ning ruxsatini oʻzgartirib boʻlmaydi".into());
    }
    let was_member = sh.access(id).await.member();
    let req_name = sh.acl.lock().unwrap().requests.iter().find(|r| r.id == id).map(|r| r.name.clone());
    let name = if name.is_empty() { req_name.clone().unwrap_or_default() } else { name.to_string() };
    let in_env = sh.cfg.allowed.contains(&id);
    match action {
        "preset" | "grant" => {
            let f = preset(arg).ok_or("Notoʻgʻri tanlov")?;
            change_acl(sh, |a| a.set(id, f, &name)).await?;
        }
        "toggle" => {
            let bit = feat_bit(arg).ok_or("Bunday boʻlim yoʻq")?;
            change_acl(sh, |a| {
                if a.get(id).is_none() {
                    a.set(id, if in_env { ALL } else { 0 }, &name)?;
                }
                a.toggle(id, bit).then_some(()).ok_or_else(|| "Bunday boʻlim yoʻq".to_string())
            })
            .await?;
        }
        "block" => {
            change_acl(sh, |a| a.set_blocked(id, true, &name)).await?;
        }
        "unblock" => {
            change_acl(sh, |a| a.set_blocked(id, false, &name)).await?;
        }
        "remove" => {
            change_acl(sh, |a| {
                a.remove(id);
                Ok(())
            })
            .await?;
        }
        "reject" => {}
        _ => return Err("Nomaʼlum amal".into()),
    }
    let had_request = {
        let mut a = sh.acl.lock().unwrap();
        let n = a.requests.len();
        if matches!(action, "grant" | "reject" | "block" | "preset" | "remove") {
            a.requests.retain(|r| r.id != id);
        }
        a.requests.len() != n
    };
    let now_member = sh.access(id).await.member();
    if action == "reject" || (action == "block" && had_request) {
        tell(sh, id, false).await;
    } else if !was_member && now_member {
        tell(sh, id, true).await;
    }
    Ok(())
}

fn feat_bit(key: &str) -> Option<u32> {
    access::feat_of_key(key).map(|f| f as u32)
}

// ---- «Kuzatuvga olish»: the admin decides ------------------------------------------------------------------------------------------

pub enum WatchAsk {
    /// the admin asked himself (or the admin approved): the app was asked
    Queued(crate::link::Queued),
    /// sent to the admin now
    Sent,
    /// already waiting for the admin
    Waiting,
    /// already on the app's «Telegram orqali kuzatilayotgan» list
    Already,
    Full,
}

fn company_line(tin: &str, name: &str) -> String {
    if name.trim().is_empty() {
        format!("<code>{tin}</code>")
    } else {
        format!("<b>{}</b> · <code>{tin}</code>", esc(&lat(name)))
    }
}

/// A person pressed «Kuzatuvga olish». An ordinary person's request goes to the admin and NOTHING else happens until he approves; the admin's own request is approved at once.
/// Approving only asks the app to put the company on its «Telegram orqali kuzatilayotgan» list: the app scrapes nothing by itself.
pub async fn ask_watch(sh: &Arc<Shared>, tin: &str, who_id: i64, is_admin: bool) -> WatchAsk {
    if sh.link.lock().unwrap().telegram.contains_key(tin) {
        return WatchAsk::Already;
    }
    let name = sh.display_name(tin).await;
    let who_ = (who_id, sh.person_name(who_id));
    if is_admin {
        return WatchAsk::Queued(sh.queue_watch(tin, true, vec![who_], name));
    }
    let r = sh.link.lock().unwrap().add_pending(tin, &name, who_.clone(), now());
    match r {
        crate::link::Pending::Joined => WatchAsk::Waiting,
        crate::link::Pending::Full => WatchAsk::Full,
        crate::link::Pending::New => {
            let text = format!("👁 <b>Kuzatuvga olish soʻrovi</b>\n{}\nSoʻragan: {}\n<i>Tasdiqlasangiz, ilova uni «Telegram orqali kuzatilayotgan» boʻlimiga qoʻshadi (hech narsa oʻzi boshlanmaydi).</i>", company_line(tin, &name), who(&who_.1, who_id));
            let waiting = sh.link.lock().unwrap().pending.len();
            let mut rows = vec![json!([{ "text": "✅ Tasdiqlash", "callback_data": format!("wa:y:{tin}") }, { "text": "✖ Rad etish", "callback_data": format!("wa:n:{tin}") }])];
            // with several waiting, the Mini App's inbox answers them all at once instead of one chat message each
            if waiting > 1 {
                if let Some(u) = app_url(sh, "admin") {
                    rows.push(json!([{ "text": format!("📱 Hammasi Mini Appʼda ({waiting})"), "web_app": { "url": u } }]));
                }
            }
            let keys = json!({ "inline_keyboard": rows });
            sh.outbox.send_html(sh.cfg.admin, &text, Some(keys)).await;
            sh.notify(sh.cfg.admin, "watch_request", &format!("Kuzatuvga olish soʻrovi: {} ({})", crate::link::plain_company(sh, tin, &name).await, crate::translit::to_latin(&who_.1)), tin);
            WatchAsk::Sent
        }
    }
}

/// what pressing «Kuzatuvga olish» / «Kuzatuvdan olish» came to: a short status word (`queued`, `joined`, `not_linked`, `full`, `too_many`, `recent`, `pending`, `already`, `not_watched`) and a plain sentence for the person
pub struct WatchOutcome {
    pub status: &'static str,
    pub message: String,
}

/// The ONE place a person's «Kuzatuvga olish» (`on`) / «Kuzatuvdan olish» (off) is decided, for the Mini App and the chat alike. ON: an ordinary person's request goes to the ADMIN (nothing happens until
/// he approves; his own request is approved at once). OFF: only the person who asked, or the admin, and straight to the app (it only removes). A refusal is an error with its sentence.
pub async fn watch_toggle(sh: &Arc<Shared>, tin: &str, on: bool, uid: i64, admin: bool) -> crate::error::AppResult<WatchOutcome> {
    use crate::link::Queued;
    let queued = |asked: Queued, done: &str| {
        let status = match &asked {
            Queued::New => "queued",
            Queued::Joined => "joined",
            Queued::NotLinked => "not_linked",
            Queued::Full => "full",
            Queued::TooMany => "too_many",
            Queued::Recent(_) => "recent",
        };
        WatchOutcome { status, message: crate::format::plain(&crate::chat::queued_text(asked, &format!("STIR {tin}"), done)) }
    };
    if !on {
        let (state, can_remove) = sh.watch_info(tin, uid, admin);
        if state != "on" {
            return Ok(WatchOutcome { status: "not_watched", message: "Bu kompaniya Telegram orqali kuzatilmayapti.".into() });
        }
        if !can_remove {
            return Err(crate::error::AppError::Denied("Kompaniyani faqat uni soʻragan odam yoki admin kuzatuvdan olishi mumkin.".into()));
        }
        let name = sh.display_name(tin).await;
        return Ok(queued(sh.queue_watch(tin, false, vec![(uid, sh.person_name(uid))], name), "kuzatuvdan olingan"));
    }
    Ok(match ask_watch(sh, tin, uid, admin).await {
        WatchAsk::Queued(q) => queued(q, "kuzatuvga olingan"),
        WatchAsk::Sent => WatchOutcome { status: "pending", message: "Soʻrov adminga yuborildi. Admin tasdiqlasa, kompaniya ilovada «Telegram orqali kuzatilayotgan» boʻlimiga qoʻshiladi va sizga xabar beraman.".into() },
        WatchAsk::Waiting => WatchOutcome { status: "pending", message: "Soʻrovingiz admin javobini kutmoqda.".into() },
        WatchAsk::Already => WatchOutcome { status: "already", message: "Bu kompaniya allaqachon Telegram orqali kuzatilmoqda.".into() },
        WatchAsk::Full => WatchOutcome { status: "full", message: "Kutilayotgan soʻrovlar juda koʻp: admin avvalgilarini hal qilsin.".into() },
    })
}

/// what the admin's decision on a watch request came to
pub enum WatchDecision {
    /// nobody is waiting for that company any more (decided by someone else a moment ago)
    Gone,
    /// rejected: the people who asked were told
    Rejected { line: String },
    /// approved: the app was asked to put it on the list, and the people who asked were told
    Approved { line: String },
    /// approved, but the app could not be asked (it is off, the queue is full…): the request STAYS so the admin can approve again; `why` says what to do
    AppOff { line: String, why: String },
}

/// The ONE place a watch request is decided, for the chat buttons and the Mini App's inbox alike: rejecting tells the people who asked; approving asks the app to put the company on its list
/// (nothing is read by the app on its own) and tells them. The request leaves the waiting list only when the decision was carried out.
pub async fn decide_watch(sh: &Arc<Shared>, tin: &str, approve: bool) -> WatchDecision {
    let Some(req) = sh.link.lock().unwrap().pending.iter().find(|r| r.tin == tin).cloned() else { return WatchDecision::Gone };
    let line = company_line(tin, &req.name);
    let label = crate::link::plain_company(sh, tin, &req.name).await;
    if !approve {
        sh.link.lock().unwrap().take_pending(tin);
        for (id, _) in &req.by {
            sh.notify(*id, "watch_rejected", &format!("{label} kuzatuvga olish soʻrovingiz rad etildi"), tin);
            sh.outbox.send_html(*id, &format!("⚠️ {line} kuzatuvga olish soʻrovingiz rad etildi."), None).await;
        }
        return WatchDecision::Rejected { line };
    }
    use crate::link::Queued;
    match sh.queue_watch(tin, true, req.by.clone(), req.name.clone()) {
        Queued::New | Queued::Joined | Queued::Recent(_) => {
            sh.link.lock().unwrap().take_pending(tin);
            for (id, _) in &req.by {
                sh.notify(*id, "watch_approved", &format!("{label} kuzatuvga olish soʻrovingiz tasdiqlandi"), tin);
                sh.outbox.send_html(*id, &format!("✅ {line} kuzatuvga olish soʻrovingiz tasdiqlandi: ilova uni qoʻshmoqda."), None).await;
            }
            WatchDecision::Approved { line }
        }
        other => WatchDecision::AppOff { line, why: crate::chat::queued_text(other, "Soʻrov", "yuborilgan") },
    }
}

/// The admin's button under a watch request (`data` is what follows «wa:»): `y:<STIR>` approves (the app is asked), `n:<STIR>` rejects (the people who asked are told).
pub async fn watch_press(sh: &Arc<Shared>, chat: i64, data: &str) {
    let mut it = data.split(':');
    let (verb, tin) = (it.next().unwrap_or(""), it.next().unwrap_or(""));
    if tin.len() != 9 || !tin.bytes().all(|b| b.is_ascii_digit()) || !(verb == "y" || verb == "n") {
        return;
    }
    let text = match decide_watch(sh, tin, verb == "y").await {
        WatchDecision::Gone => format!("Bu soʻrov allaqachon hal qilingan: {}", company_line(tin, "")),
        WatchDecision::Rejected { line } => format!("✖ Rad etildi: {line}"),
        WatchDecision::Approved { line } => format!("✅ Tasdiqlandi: {line}\nIlovaga yuborildi: u kompaniyani «Telegram orqali kuzatilayotgan» boʻlimiga qoʻshadi va sizga xabar beraman."),
        // the request stays: the admin can press again when the app is on
        WatchDecision::AppOff { line, why } => format!("{line}\n{why}\nSoʻrov kutishda qoldi: ilova ulanganda yana «Tasdiqlash» ni bosing."),
    };
    sh.outbox.send_html(chat, &text, None).await;
}

/// the watch requests waiting for the admin, oldest first, for the Mini App's inbox: `[{ tin, name, by: [{ id, name }], at }]`
pub fn watch_requests_json(sh: &Arc<Shared>) -> Vec<Value> {
    let l = sh.link.lock().unwrap();
    let mut v: Vec<&crate::link::WatchRequest> = l.pending.iter().collect();
    v.sort_by_key(|r| r.at);
    v.into_iter().map(|r| json!({ "tin": r.tin, "name": crate::translit::to_latin(&r.name), "at": r.at, "by": r.by.iter().map(|(id, n)| json!({ "id": id, "name": n })).collect::<Vec<_>>() })).collect()
}

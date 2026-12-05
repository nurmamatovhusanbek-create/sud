//! The chat side: commands and buttons. Only the listed users are answered; everyone else gets their own Telegram id (so the owner can list it) and
//! nothing else. Text is built from the typed answers of `service.rs`; sending goes through `Outbox`, so every handler is testable without Telegram.

use crate::domain::{Bill, CaseView, Company, Hearing};
use crate::format::{court_word, day_head, esc};
use crate::translit::to_latin as lat;
use crate::error::AppResult;
use crate::prefs::Prefs;
use crate::access::{Access, Feat, Role};
use crate::state::Shared;
use serde_json::{json, Value};
use std::sync::Arc;

const HELP: &str = "<b>Sud tizimi boti</b>\n\
Telegramdagi shifrlangan zaxiradan qidiradi. Sud saytlariga kirmaydi: maʼlumot oxirgi zaxira vaqtidagidek.\n\n\
<b>Qidirish</b>\n\
Shunchaki yozing: ish raqami (<code>2-1004-2603/8020</code>), kvitansiya raqami, STIR yoki kompaniya nomi.\n\n\
<b>Buyruqlar</b>\n\
/start: bosh menyu (sizga ochiq boʻlimlar)\n\
/hearings [kun] [STIR]: yaqin majlislar (14 kun); STIRsiz yozsangiz kompaniyani tanlaysiz\n\
/stats [STIR]: sonlar, kompaniyalar va ishlar\n\
/company STIR: kompaniya (kartasida «Kuzatuvga olish» / «Kuzatuvdan olish»)\n\
/watch: Telegram orqali kuzatilayotgan kompaniyalar (har biriga «Kuzatuvdan olish» tugmasi)\n\
/refresh STIR: kompaniyani sud saytlaridan qayta yigʻdirish (ilova yoqilgan boʻlsa)\n\
/orders: sud qarorlari roʻyxati (filtr tugmalari bilan); /orders ish raqami yoki STIR: shu ish yoki kompaniya qarorlari (PDF)\n\
/case raqam: ish maʼlumoti\n\
/bill raqam: kvitansiya\n\
/find matn: qidirish\n\
/app: qidiruv oynasi (Mini App)\n\
/settings: eslatma sozlamalari\n\
/status: zaxira holati\n\n\
<b>Eslatmalar</b>\n\
Ertalab yaqin kunlardagi majlislar, kechqurun ertangi majlislar oʻzi yuboriladi (majlis boʻlmasa, xabar kelmaydi). Vaqtini, kunlar sonini va kompaniyalarni /settings da har kim oʻzi tanlaydi.\n\n\
<b>Ruxsat</b>\n\
Har bir boʻlimni admin alohida ochadi. Boʻlim yopiq boʻlsa, «Ruxsat soʻrash» tugmasi adminga soʻrov yuboradi.";

pub fn fmt_int(n: i64) -> String {
    let s = n.abs().to_string();
    let mut out = String::new();
    for (i, c) in s.chars().rev().enumerate() {
        if i > 0 && i % 3 == 0 {
            out.push('\u{a0}');
        }
        out.push(c);
    }
    let r: String = out.chars().rev().collect();
    if n < 0 { format!("-{r}") } else { r }
}

/// `2026-11-22T17:41:29.546Z` → `22.11.2026`
pub fn dmy_iso(iso: &str) -> String {
    let d = iso.get(0..10).unwrap_or("");
    let p: Vec<&str> = d.split('-').collect();
    if p.len() == 3 { format!("{}.{}.{}", p[2], p[1], p[0]) } else { iso.to_string() }
}

/// epoch ms → `22.11.2026` in Uzbekistan time (UTC+5, no summer time)
pub fn dmy_ms(ms: i64) -> String {
    if ms <= 0 {
        return "-".into();
    }
    let days = (ms + 5 * 3_600_000) / 86_400_000;
    let z = days + 719_468; // civil-from-days (Howard Hinnant)
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    format!("{:02}.{:02}.{}", d, m, if m <= 2 { y + 1 } else { y })
}

/// a text field, "" when missing, empty or the registry's "-"
fn s<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().filter(|x| !x.is_empty() && *x != "-").unwrap_or("")
}

fn text(v: &Value) -> &str {
    v.as_str().filter(|x| !x.is_empty() && *x != "-").unwrap_or("")
}

/// tiyin → so'm
fn som(v: &Value) -> String {
    fmt_int(v.as_i64().unwrap_or(0) / 100)
}

/// one hearing, in three short lines: time and case, whose it is, and the other side
fn hearing_entry(h: &Hearing) -> String {
    let time = if h.time.is_empty() { "vaqti nomaʼlum".to_string() } else { h.time.clone() };
    let stage = match h.stage.as_str() {
        "appeal" => " · apellyatsiya",
        "cassation" => " · kassatsiya",
        "inspection" => " · taftish",
        _ => "",
    };
    let court = court_word(&h.court).to_lowercase();
    let mut out = format!("🕙 <b>{}</b> · <code>{}</code>{}{}\n", esc(&time), esc(&h.case_number), if court.is_empty() { String::new() } else { format!(" · {court}") }, stage);
    let who = lat(&h.company);
    if !h.role.is_empty() {
        // the company's side is known: «Javobgar» and the other party
        out.push_str(&format!("<b>{}</b> · {}\n", if who.is_empty() { "Kompaniya".to_string() } else { esc(&who) }, role_word(h.role).to_lowercase()));
        if !h.counterparty.is_empty() {
            out.push_str(&format!("↔ {}\n", esc(&lat(&h.counterparty))));
        }
    } else {
        if !who.is_empty() {
            out.push_str(&format!("<b>{}</b>\n", esc(&who)));
        }
        for (label, v) in [("Daʼvogar", &h.plaintiff), ("Javobgar", &h.defendant)] {
            let t = lat(v);
            if !t.is_empty() {
                out.push_str(&format!("{label}: {}\n", esc(&t)));
            }
        }
    }
    out
}

/// hearings grouped by day (a bold heading: «Bugun · 24.11.2026 · seshanba»), each one as `hearing_entry`, a blank line between them
pub fn fmt_hearing_block(list: &[Hearing], today: u32) -> String {
    let mut out = String::new();
    let mut day = 0;
    for h in list {
        if h.day != day {
            day = h.day;
            if !out.is_empty() {
                out.push('\n');
            }
            out.push_str(&format!("📅 <b>{}</b>\n", esc(&day_head(day, today))));
        } else {
            out.push('\n');
        }
        out.push_str(&hearing_entry(h));
    }
    out
}

/// the company's side in words
pub fn role_word(role: &str) -> &'static str {
    match role {
        "plaintiff" => "Daʼvogar",
        "defendant" => "Javobgar",
        _ => "",
    }
}

pub fn hit_line(h: &Value) -> String {
    match h["kind"].as_str() {
        Some("company") => format!("🏢 {}STIR {} · {} toʻlov · {} ish", match h["name"].as_str().filter(|n| !n.is_empty()) { Some(n) => format!("{} · ", lat(n)), None => String::new() }, h["tin"].as_str().unwrap_or(""), fmt_int(h["bills"].as_i64().unwrap_or(0)), fmt_int(h["found"].as_i64().unwrap_or(0))),
        Some("bill") => format!("🧾 {} · {}{}", h["key"].as_str().unwrap_or(""), h["year"], if s(h, "caseNumber").is_empty() { String::new() } else { format!(" · ish {}", h["caseNumber"].as_str().unwrap_or("")) }),
        _ => format!("⚖️ {} · {} · 20{}", h["key"].as_str().unwrap_or(""), h["court"].as_str().unwrap_or(""), h["year"]),
    }
}

pub fn hit_button(h: &Value) -> Value {
    let key = h["key"].as_str().unwrap_or("");
    let (label, data) = match h["kind"].as_str() {
        Some("company") => (format!("🏢 {}", h["tin"].as_str().unwrap_or("")), format!("k:{}", h["tin"].as_str().unwrap_or(""))),
        Some("bill") => (format!("🧾 {key}"), format!("b:{key}")),
        _ => (format!("⚖️ {key}"), format!("c:{key}")),
    };
    json!([{ "text": label, "callback_data": data }])
}

/// «<b>Label:</b> value», when there is a value
fn labelled(label: &str, v: &str) -> String {
    if v.is_empty() { String::new() } else { format!("<b>{label}:</b> {}\n", esc(&lat(v))) }
}

pub fn case_text(c: &CaseView) -> String {
    let mut out = format!("⚖️ <b>Ish</b> <code>{}</code>\n", esc(&c.num));
    if !c.role.is_empty() {
        out.push_str(&format!("<b>{}</b> · {}\n↔ {}\n", if c.company_name.is_empty() { "Tomon".to_string() } else { esc(&lat(&c.company_name)) }, role_word(c.role).to_lowercase(), esc(&lat(&c.counterparty))));
    }
    out.push('\n');
    let g = &c.detail["general"];
    if g.is_object() {
        for (label, k) in [("Holati", "caseStatus"), ("Turi", "caseType"), ("Sud", "court"), ("Sudya", "judge"), ("Daʼvogar", "plaintiff"), ("Javobgar", "defendant"), ("Daʼvo summasi", "claimAmount"), ("Ariza sanasi", "applicationDate")] {
            out.push_str(&labelled(label, s(g, k)));
        }
    } else if c.row.is_object() {
        for (label, k) in [("Holati", "caseStatus"), ("Turi", "caseType"), ("Sud", "courtName"), ("Sudya", "judge"), ("Daʼvogar", "plaintiff"), ("Javobgar", "defendant"), ("Daʼvo summasi", "claimAmount"), ("Ariza sanasi", "dateFiled"), ("Natija", "result")] {
            out.push_str(&labelled(label, s(&c.row, k)));
        }
    } else {
        out.push_str("<i>Batafsil maʼlumot zaxirada yoʻq (faqat kvitansiyalar orqali maʼlum).</i>\n");
    }
    for (title, key) in [("1-instansiya", "firstInstance"), ("Apellyatsiya", "appellate"), ("Kassatsiya", "cassation"), ("Taftish", "inspection")] {
        let ins = &c.detail[key];
        if !ins.is_object() {
            continue;
        }
        out.push_str(&format!("\n<b>{title}</b>\n"));
        if let Some(hs) = ins["hearings"].as_array() {
            for h in hs.iter().take(4) {
                out.push_str(&format!("📅 {} {} · {}\n", esc(s(h, "date")), esc(s(h, "time")), esc(&lat(s(h, "status")))));
            }
            if hs.len() > 4 {
                out.push_str(&format!("… yana {} ta majlis\n", hs.len() - 4));
            }
        }
        let d = &ins["decision"];
        if d.is_object() {
            out.push_str(&format!("⚖️ <b>Qaror</b> {}: {}\n", esc(s(d, "date")), esc(&lat(s(d, "text")))));
        }
    }
    if !c.bills.is_empty() {
        out.push_str("\n<b>Kvitansiyalar</b>\n");
        for b in &c.bills {
            out.push_str(&format!("🧾 <code>{}</code> · {} · {} soʻm\n", esc(text(&b.number)), esc(&lat(text(&b.cat))), som(&b.amount)));
        }
    }
    out.push_str(&format!("\n<i>STIR {} · {}</i>", esc(&c.tin), esc(&c.court)));
    out
}

pub fn bill_text(b: &Bill) -> String {
    let mut out = format!("🧾 <b>Kvitansiya</b> <code>{}</code>\n\n", esc(text(&b.number)));
    out.push_str(&labelled("Holati", text(&b.status)));
    out.push_str(&labelled("Turi", text(&b.cat)));
    out.push_str(&labelled("Sud", text(&b.court)));
    out.push_str(&format!("<b>Summa:</b> {} soʻm · <b>toʻlangan:</b> {} soʻm\n", som(&b.amount), som(&b.paid)));
    out.push_str(&labelled("Berilgan", &dmy_ms(b.issued.as_i64().unwrap_or(0))));
    if !text(&b.case_number).is_empty() {
        out.push_str(&format!("<b>Ish:</b> <code>{}</code>\n", esc(text(&b.case_number))));
    }
    out.push_str(&labelled("Toʻlovchi", text(&b.payer)));
    out.push_str(&format!("\n<i>STIR {}</i>", esc(text(&b.tin))));
    out
}

pub fn company_text(c: &Company) -> String {
    let mut out = format!("🏢 <b>{}</b>\n<code>STIR {}</code>\n\n", if c.name.is_empty() { "Nomi zaxirada yoʻq".to_string() } else { esc(&lat(&c.name)) }, esc(&c.tin));
    out.push_str(&format!("<b>Sud roʻyxatidagi ishlar:</b> {}\n", fmt_int(c.listed as i64)));
    out.push_str(&format!("<b>Toʻlovlar orqali topilgan ishlar:</b> {}\n", fmt_int(c.found as i64)));
    out.push_str(&format!("<b>Ish raqamli toʻlovlar:</b> {}\n", fmt_int(c.bills as i64)));
    out.push_str(&format!("\n<i>Birinchi yuklash {} · maʼlumot {} holatiga</i>", dmy_ms(c.first_at), dmy_ms(c.refreshed_at)));
    out
}

/// companies on one page of «/stats» (about 150 characters each: ten fit under Telegram's limit with room)
const STATS_PAGE: usize = 10;

/// «/stats»: one page of companies (`rows`), `total` of them in all, the page starting at `offset`
pub fn stats_text(rows: &[crate::domain::Overview], total: usize, offset: usize) -> String {
    let mut out = format!("📊 <b>Umumiy sonlar</b>\nKompaniyalar: <b>{}</b>", fmt_int(total as i64));
    if total > rows.len() {
        out.push_str(&format!(" · {}-{} koʻrsatilmoqda", fmt_int(offset as i64 + 1), fmt_int((offset + rows.len()) as i64)));
    }
    out.push('\n');
    for o in rows {
        out.push_str(&format!("\n🏢 <b>{}</b>\n<code>{}</code> · ishlar <b>{}</b> · toʻlovlar {}\n", if o.company.name.is_empty() { "Nomi yoʻq".to_string() } else { esc(&lat(&o.company.name)) }, esc(&o.company.tin), fmt_int(o.cases as i64), fmt_int(o.company.bills as i64)));
    }
    out
}

/// the buttons under a «/stats» page: `‹ Oldingi · 2/7 · Keyingi ›` (none when everything fits one page)
pub fn stats_keys(total: usize, offset: usize) -> Option<Value> {
    if total <= STATS_PAGE {
        return None;
    }
    let (page, pages) = (offset / STATS_PAGE + 1, total.div_ceil(STATS_PAGE));
    let mut row = Vec::new();
    if offset > 0 {
        row.push(json!({ "text": "‹ Oldingi", "callback_data": format!("t:{}", offset.saturating_sub(STATS_PAGE)) }));
    }
    row.push(json!({ "text": format!("{page}/{pages}"), "callback_data": "s:noop" }));
    if offset + STATS_PAGE < total {
        row.push(json!({ "text": "Keyingi ›", "callback_data": format!("t:{}", offset + STATS_PAGE) }));
    }
    Some(json!({ "inline_keyboard": [row] }))
}

/// the companies, the biggest first (most bills with a case, then most cases found), the same order on every page
async fn stats_companies(sh: &Arc<Shared>) -> Vec<crate::domain::Company> {
    let mut all = sh.companies().await;
    all.sort_by(|a, b| (b.bills + b.found).cmp(&(a.bills + a.found)).then_with(|| a.tin.cmp(&b.tin)));
    all
}

/// one page of «/stats» as (text, buttons); the overview is read only for the companies shown
async fn stats_page(sh: &Arc<Shared>, offset: usize) -> (String, Option<Value>) {
    let all = stats_companies(sh).await;
    let total = all.len();
    // a page that is gone (companies were removed) falls back to the last one
    let offset = if offset >= total { (total.saturating_sub(1) / STATS_PAGE) * STATS_PAGE } else { offset / STATS_PAGE * STATS_PAGE };
    let mut rows = Vec::new();
    for c in all.iter().skip(offset).take(STATS_PAGE) {
        if let Ok(o) = sh.overview(&c.tin).await {
            rows.push(o);
        }
    }
    (clip_html(&stats_text(&rows, total, offset), CHAT_MAX), stats_keys(total, offset))
}

pub fn overview_text(o: &crate::domain::Overview) -> String {
    let c = &o.company;
    let mut out = format!("📊 <b>{}</b>\n<code>STIR {}</code>\n\n", if c.name.is_empty() { "Nomi zaxirada yoʻq".to_string() } else { esc(&lat(&c.name)) }, esc(&c.tin));
    out.push_str(&format!("<b>Ishlar:</b> {}\n<b>Ish raqamli toʻlovlar:</b> {}\n", fmt_int(o.cases as i64), fmt_int(c.bills as i64)));
    let courts: Vec<String> = o.courts.iter().map(|(k, n)| format!("{} {}", { let w = court_word(k); if w.is_empty() { k.as_str() } else { w } }, fmt_int(*n as i64))).collect();
    if !courts.is_empty() {
        out.push_str(&format!("\n<b>Sudlar boʻyicha:</b> {}\n", esc(&courts.join(" · "))));
    }
    let years: Vec<&crate::domain::YearCount> = o.by_year.iter().rev().take(8).collect();
    if !years.is_empty() {
        out.push_str("\n<b>Yillar boʻyicha</b> (ariza yili)\n");
        for y in years {
            out.push_str(&format!("{} · {} ish · {} toʻlov\n", y.year, fmt_int(y.cases as i64), fmt_int(y.bills as i64)));
        }
    }
    out.push_str(&format!("\n<i>Maʼlumot {} holatiga</i>", dmy_ms(c.refreshed_at)));
    out
}

/// a button that opens the Mini App straight on this item (`/app?case=…`)
fn app_button(sh: &Shared, param: &str, key: &str) -> Option<Value> {
    let base = sh.cfg.public_url.as_ref()?;
    let q: String = form_urlencoded::Serializer::new(String::new()).append_pair(param, key).finish();
    Some(json!({ "inline_keyboard": [[{ "text": "Mini Appʼda ochish", "web_app": { "url": format!("{base}/app?{q}") } }]] }))
}

/// the watch button under a company card, for THIS person: «Kuzatuvga olish» when it is not on the app's Telegram list, «Kuzatuvdan olish» when it is and they may take it off (who asked, or the
/// admin); none while their request waits for the admin, when somebody else's company is on the list, or when the person may not ask the app
async fn watch_row(sh: &Arc<Shared>, tin: &str, uid: i64) -> Option<Value> {
    let a = sh.access(uid).await;
    if !a.can(Feat::Ask) {
        return None;
    }
    match sh.watch_info(tin, uid, a.is_admin()) {
        ("on", true) => Some(json!([{ "text": "✖ Kuzatuvdan olish", "callback_data": format!("wt:off:{tin}") }])),
        ("off", _) => Some(json!([{ "text": "👁 Kuzatuvga olish", "callback_data": format!("wt:on:{tin}") }])),
        // the button does not disappear: it says what is happening (a press explains it), for the person who asked and for everybody else
        ("pending", _) => Some(json!([{ "text": "⏳ Admin tasdiqlashini kutmoqda", "callback_data": format!("wt:wait:{tin}") }])),
        ("on", false) => Some(json!([{ "text": "👁 Kuzatuvda", "callback_data": format!("wt:info:{tin}") }])),
        _ => None,
    }
}

/// `markup` (the «Mini Appʼda ochish» row, or none) with the watch row added under it
fn with_row(markup: Option<Value>, row: Option<Value>) -> Option<Value> {
    let Some(row) = row else { return markup };
    let mut rows = markup.as_ref().and_then(|m| m["inline_keyboard"].as_array().cloned()).unwrap_or_default();
    rows.push(row);
    Some(json!({ "inline_keyboard": rows }))
}

/// «/watch»: the companies on the app's «Telegram orqali kuzatilayotgan» list, each with its «Kuzatuvdan olish» button for who may take it off
async fn watch_reply(sh: &Arc<Shared>, chat: i64, me: &Access) {
    const MAX: usize = 25;
    let (tins, heard) = sh.watched_tins();
    if tins.is_empty() {
        let first = if heard { "Telegram orqali kuzatilayotgan kompaniya yoʻq." } else { "Ilova hali ulanmagan: roʻyxat ilova yoqilgach yangilanadi." };
        sh.outbox.send(chat, &format!("{first}\nKompaniya kartasidagi «Kuzatuvga olish» tugmasi uni qoʻshadi (admin tasdiqlagach)."), None).await;
        return;
    }
    let mut lines = Vec::new();
    let mut keys = Vec::new();
    for tin in tins.iter().take(MAX) {
        let name = sh.display_name(tin).await;
        let short: String = lat(&name).chars().take(22).collect();
        lines.push(if name.is_empty() { format!("• <code>{tin}</code>") } else { format!("• <b>{}</b> · <code>{tin}</code>", esc(&lat(&name))) });
        let (_, can) = sh.watch_info(tin, chat, me.is_admin());
        if can && me.can(Feat::Ask) {
            keys.push(json!([{ "text": format!("✖ Kuzatuvdan olish · {}", if short.is_empty() { tin.clone() } else { short }), "callback_data": format!("wt:off:{tin}") }]));
        }
    }
    let more = if tins.len() > MAX { format!("\n…va yana {} ta (hammasi Mini Appʼda)", tins.len() - MAX) } else { String::new() };
    let note = if keys.is_empty() { "\n<i>Uni faqat soʻragan odam yoki admin kuzatuvdan olishi mumkin.</i>" } else { "" };
    let text = format!("👁 <b>Telegram orqali kuzatilayotgan</b> · {}\n{}{more}{note}", tins.len(), lines.join("\n"));
    sh.outbox.send_html(chat, &clip_html(&text, CHAT_MAX), if keys.is_empty() { None } else { Some(json!({ "inline_keyboard": keys })) }).await;
}

/// «wt:on:<STIR>» / «wt:off:<STIR>»: the watch button of a company card or of «/watch»; the same decision as the Mini App's button (`admin::watch_toggle`)
async fn watch_press(sh: &Arc<Shared>, me: &Access, chat: i64, data: &str) {
    let mut it = data.split(':');
    let (verb, tin) = (it.next().unwrap_or(""), it.next().unwrap_or(""));
    if tin.len() != 9 || !tin.bytes().all(|b| b.is_ascii_digit()) || !matches!(verb, "on" | "off" | "wait" | "info") {
        return;
    }
    if verb == "wait" || verb == "info" {
        let text = if verb == "wait" { "⏳ Soʻrov adminga yuborilgan: javobini kuting. Tasdiqlansa, sizga xabar beraman." } else { "Bu kompaniya Telegram orqali kuzatilmoqda. Uni faqat soʻragan odam yoki admin olib tashlay oladi." };
        sh.outbox.send(chat, text, None).await;
        return;
    }
    let text = match crate::admin::watch_toggle(sh, tin, verb == "on", chat, me.is_admin()).await {
        Ok(o) => o.message,
        Err(e) => e.message(),
    };
    sh.outbox.send(chat, &text, None).await;
}

/// at most this many hearings in one message (Telegram refuses a text over 4096 characters: a hundred rows do not fit)
const CHAT_PAGE: usize = 10;

/// the longest text a message may carry, with room to spare
const CHAT_MAX: usize = 3900;

/// cut a text at a line break below `max` bytes, and say it was cut
fn clip(s: &str, max: usize) -> String {
    if s.len() <= max {
        return s.to_string();
    }
    let mut cut = max;
    while !s.is_char_boundary(cut) {
        cut -= 1;
    }
    let head = &s[..cut];
    format!("{}\n…", head.rsplit_once('\n').map(|(h, _)| h).unwrap_or(head))
}

/// like `clip`, for HTML: cut at a line break below `max` bytes (every tag of this bot's messages opens and closes on one line, so a line break is
/// always a safe place) and say it was cut
fn clip_html(s: &str, max: usize) -> String {
    clip(s, max)
}

/// «/hearings» with no company: when several companies have hearings in the range, ask WHICH one (a button each, with its count, and «Hammasi»), plus the range
/// (7 / 14 / 30 days). With one company (or none) there is nothing to choose and the list itself is sent.
async fn hearings_choose(sh: &Arc<Shared>, chat: i64, days: u32) {
    let today = crate::date::today(crate::state::now());
    let days = days.clamp(1, crate::service::MAX_HEARING_DAYS);
    let page = match sh.hearing_page(today, days, "", "", 0, 0).await {
        Ok(p) => p,
        Err(e) => return sh.outbox.send(chat, &e.message(), None).await,
    };
    if page.companies.len() < 2 {
        return hearings_reply(sh, chat, days, "", 0).await;
    }
    let total: usize = page.companies.iter().map(|c| c.count).sum();
    let mut keys: Vec<Value> = vec![json!([{ "text": format!("📋 Hammasi · {total}"), "callback_data": format!("h:{days}::0") }])];
    for c in page.companies.iter().take(60) {
        let name = crate::translit::to_latin(&sh.name_of(&c.tin).await);
        let name: String = if name.is_empty() { c.tin.clone() } else { name.chars().take(28).collect() };
        keys.push(json!([{ "text": format!("{name} · {}", c.count), "callback_data": format!("h:{days}:{}:0", c.tin) }]));
    }
    keys.push(json!([7u32, 14, 30].map(|d| json!({ "text": if d == days { format!("• {d} kun") } else { format!("{d} kun") }, "callback_data": format!("hc:{d}") }))));
    let more = if page.companies.len() > 60 { format!("\n<i>Eng koʻp majlisli 60 ta kompaniya koʻrsatildi; boshqasi uchun /hearings STIR.</i>") } else { String::new() };
    sh.outbox.send_html(chat, &format!("📋 <b>Qaysi kompaniyaning majlislari?</b> · {days} kun\n<b>{}</b> ta kompaniyada jami <b>{total}</b> ta majlis{more}", page.companies.len()), Some(json!({ "inline_keyboard": keys }))).await;
}

/// One page of the hearings: the rows, a «next» button while there are more, and a button that opens the same list in the Mini App.
async fn hearings_reply(sh: &Arc<Shared>, chat: i64, days: u32, tin: &str, offset: usize) {
    let today = crate::date::today(crate::state::now());
    let days = days.clamp(1, crate::service::MAX_HEARING_DAYS);
    let page = match sh.hearing_page(today, days, tin, "", offset, CHAT_PAGE).await {
        Ok(p) => p,
        Err(e) => return sh.outbox.send(chat, &e.message(), None).await,
    };
    if page.total == 0 {
        let scope = if tin.is_empty() { String::new() } else { format!(" (STIR {tin})") };
        return sh.outbox.send(chat, &format!("Yaqin {days} kunda majlis yoʻq{scope} (zaxira maʼlumotiga koʻra)."), None).await;
    }
    let shown_to = offset + page.rows.len();
    let scope = if tin.is_empty() { String::new() } else { format!(", STIR {tin}") };
    let head = format!("📋 <b>Yaqin majlislar</b> · {days} kun{}\n<b>{}</b> ta · {}–{shown_to}\n\n", esc(&scope), page.total, offset + 1);
    let body = clip_html(&format!("{head}{}", fmt_hearing_block(&page.rows, today)), CHAT_MAX);
    let mut keys: Vec<Value> = Vec::new();
    if shown_to < page.total {
        keys.push(json!([{ "text": format!("Keyingi {} ›", (page.total - shown_to).min(CHAT_PAGE)), "callback_data": format!("h:{days}:{tin}:{shown_to}") }]));
    }
    // several companies have hearings: a way back to the choice, so the person can look at another company without typing a STIR
    if page.companies.len() > 1 {
        keys.push(json!([{ "text": "🏢 Boshqa kompaniya", "callback_data": format!("hc:{days}") }]));
    }
    if let Some(base) = sh.cfg.public_url.as_ref() {
        keys.push(json!([{ "text": "Hammasi Mini Appʼda", "web_app": { "url": format!("{base}/app?tab=hearings") } }]));
    }
    sh.outbox.send_html(chat, &body, if keys.is_empty() { None } else { Some(json!({ "inline_keyboard": keys })) }).await;
}

async fn search_reply(sh: &Arc<Shared>, chat: i64, q: &str, me: &Access) {
    // only what the person may see: companies need «Kompaniyalar», bills «Toʻlovlar», cases «Ishlar»
    let hits: Vec<Value> = sh.search(q, 8).await.into_iter().filter(|h| me.sees_hit(h["kind"].as_str().unwrap_or(""))).collect();
    if hits.is_empty() {
        sh.outbox.send(chat, "Topilmadi. Ish raqami (2-1004-2603), kvitansiya raqami (6+ raqam) yoki STIR (3+ raqam) yozing.", None).await;
        return;
    }
    let body = hits.iter().map(hit_line).collect::<Vec<_>>().join("\n");
    let kb: Vec<Value> = hits.iter().map(hit_button).collect();
    sh.outbox.send(chat, &body, Some(json!({ "inline_keyboard": kb }))).await;
}

async fn show(sh: &Arc<Shared>, chat: i64, what: &str, key: &str) {
    let (reply, param): (AppResult<String>, &str) = match what {
        "c" => (sh.case_view(key).await.map(|c| case_text(&c)), "case"),
        "b" => (sh.bill_view(key).await.map(|b| bill_text(&b)), "bill"),
        _ => (sh.company(key).await.map(|c| company_text(&c)).ok_or_else(|| crate::error::AppError::NotFound("Bunday kompaniya zaxirada yoʻq".into())), "company"),
    };
    match reply {
        Ok(t) => {
            let mut markup = app_button(sh, param, key);
            // a company card also carries the watch button for this person
            if what == "k" {
                markup = with_row(markup, watch_row(sh, key, chat).await);
            }
            // a case with downloaded court orders gets a button for them (all its instances)
            if what == "c" {
                let n = sh.orders_of_case(key).await.map(|o| o.len()).unwrap_or(0);
                if n > 0 {
                    let row = json!([{ "text": format!("📄 Qarorlar ({n})"), "callback_data": format!("r:{}", crate::orders::norm(key)) }]);
                    let mut rows = markup.as_ref().and_then(|m| m["inline_keyboard"].as_array().cloned()).unwrap_or_default();
                    rows.push(row);
                    markup = Some(json!({ "inline_keyboard": rows }));
                }
            }
            sh.outbox.send_html(chat, &clip_html(&t, CHAT_MAX), markup).await
        }
        Err(e) => sh.outbox.send(chat, &e.message(), None).await,
    }
}

/// «/orders <case number or STIR>»: the downloaded orders, one button per PDF
async fn orders_reply(sh: &Arc<Shared>, chat: i64, arg: &str) {
    let arg = arg.trim();
    if arg.is_empty() {
        // no number: the list of all orders, narrowed with buttons (court type, instance, file) and paged
        return crate::order_menu::show(sh, chat, None, crate::order_menu::Pick::default()).await;
    }
    let digits: String = arg.chars().filter(|c| c.is_ascii_digit()).collect();
    let by_company = digits.len() == 9 && !arg.contains('-') && !arg.contains('/');
    let (title, found, with_case) = if by_company {
        let name = sh.name_of(&digits).await;
        let title = if name.is_empty() { format!("<code>STIR {digits}</code>") } else { format!("<b>{}</b>", esc(&lat(&name))) };
        (title, sh.orders_of_company(&digits).await, true)
    } else {
        let case = crate::orders::norm(arg);
        (format!("<code>{}</code>", esc(&case)), sh.orders_of_case(&case).await, false)
    };
    match found {
        Ok(v) if v.is_empty() => {
            let text = if with_case {
                format!("📄 {title}: qaror maʼlumoti yoʻq.\n<i>Qarorlar ilovada tekshirilib, zaxira olinganidan soʻng shu yerga keladi.</i>")
            } else {
                crate::orders::none_text(&title, sh.order_check_of(arg).await)
            };
            sh.outbox.send_html(chat, &text, None).await;
        }
        Ok(v) => {
            let max = if with_case { 8 } else { 10 };
            let kb = crate::orders::keyboard(&v, max);
            // no button when no PDF is in the backup (an empty keyboard is not sent)
            let markup = kb["inline_keyboard"].as_array().filter(|r| !r.is_empty()).map(|_| kb.clone());
            sh.outbox.send_html(chat, &clip_html(&crate::orders::list_text(&title, &v, with_case, max), CHAT_MAX), markup).await;
        }
        Err(e) => sh.outbox.send(chat, &e.message(), None).await,
    }
}

/// a press on an order button: the PDF is opened from the backup in memory and sent
pub async fn order_file(sh: &Arc<Shared>, chat: i64, pdf_id: &str) {
    if let Err(message) = deliver_order(sh, chat, pdf_id).await {
        if !message.is_empty() {
            sh.outbox.send(chat, &message, None).await;
        }
    }
}

/// Send one order's PDF to a chat: opened from the backup in memory, sent with `sendDocument`. The error is a sentence for the person (empty = nothing to say: not an id).
pub async fn deliver_order(sh: &Arc<Shared>, chat: i64, pdf_id: &str) -> Result<(), String> {
    if !crate::orders::is_pdf_id(pdf_id) {
        return Err(String::new());
    }
    let meta = sh.order_meta(pdf_id).await;
    match sh.order_pdf(pdf_id).await {
        Ok(Some(bytes)) => {
            let (name, caption) = match &meta {
                Some(o) => (crate::orders::file_name(o), format!("<code>{}</code> · {}", esc(&o.case), esc(crate::orders::instance_word(&o.instance)))),
                None => ("qaror.pdf".to_string(), String::new()),
            };
            if sh.outbox.send_document(chat, &name, &bytes, &caption).await {
                Ok(())
            } else {
                Err("Faylni yuborib boʻlmadi: Telegram qabul qilmadi. Birozdan soʻng qayta urining.".into())
            }
        }
        Ok(None) => Err("Bu qaror fayli zaxirada yoʻq. Ilovada qarorni qayta yuklab, zaxira oling.".into()),
        Err(e) => Err(e.message()),
    }
}

/// the companies a person can choose for the reminders: (STIR, name)
pub async fn company_names(sh: &Arc<Shared>) -> Vec<(String, String)> {
    sh.companies().await.into_iter().map(|c| (c.tin, c.name)).collect()
}

/// «/settings»: a settings screen at the bottom of the chat. The FIRST one is pinned (it is where the settings are kept); later ones are plain messages and
/// pinning is not repeated (every pin leaves a «pinned a message» line in the chat). A press on any screen also brings the pinned one up to date.
async fn settings_reply(sh: &Arc<Shared>, chat: i64, user: i64) {
    let p = sh.prefs_of(user).await;
    let companies = company_names(sh).await;
    let Some(id) = sh.outbox.send_html_id(chat, &p.text(&companies), Some(p.keyboard(&companies, 0))).await else { return };
    if sh.settings_msg(user).is_some() {
        sh.remember_prefs(user, p, None);
    } else {
        sh.outbox.pin(chat, id).await;
        sh.remember_prefs(user, p, Some(id));
    }
}

/// A reminder went out: write the day into the person's pinned settings message (`sm=` / `se=`), the only place that survives the bot's restarts, so a restart
/// or a wake-up inside the hour after the chosen time does not send it again. A person who never opened `/settings` gets the settings screen pinned now (once).
pub async fn persist_sent(sh: &Arc<Shared>, user: i64, evening: bool, day: u32) {
    let mut p = sh.prefs_of(user).await;
    if evening {
        p.sent_e = day;
    } else {
        p.sent_m = day;
    }
    persist_prefs(sh, user, p).await;
}

/// Write a person's settings into their pinned message (edit it, or send and pin one when there is none) and remember them. NOT done when the pinned
/// message could not be read from Telegram: the defaults would be written over the person's real settings (and, for the admin, over the access list).
pub async fn persist_prefs(sh: &Arc<Shared>, user: i64, p: Prefs) {
    if !sh.prefs_loaded(user) {
        eprintln!("[bot] sozlamalar yozilmadi ({user}): pin qilingan xabar oʻqilmagan edi");
        return;
    }
    let companies = company_names(sh).await;
    let (text, keys) = (p.text(&companies), p.keyboard(&companies, 0));
    match sh.settings_msg(user) {
        Some(id) => {
            sh.remember_prefs(user, p, None);
            sh.outbox.edit_html(user, id, &text, Some(keys)).await;
        }
        None => match sh.outbox.send_html_id(user, &text, Some(keys)).await {
            Some(id) => {
                sh.outbox.pin(user, id).await;
                sh.remember_prefs(user, p, Some(id));
            }
            None => sh.remember_prefs(user, p, None),
        },
    }
}

/// a button of the settings screen: `rest` is what follows «s:» in the callback data
async fn settings_press(sh: &Arc<Shared>, user: i64, chat: i64, msg_id: i64, rest: &str) {
    let mut p = sh.prefs_of(user).await;
    let companies = company_names(sh).await;
    let all: Vec<String> = companies.iter().map(|(t, _)| t.clone()).collect();
    let Some(page) = p.apply(rest, &all) else { return };
    let (text, keys) = (p.text(&companies), p.keyboard(&companies, page));
    let pinned = sh.settings_msg(user);
    sh.remember_prefs(user, p, if pinned.is_none() { Some(msg_id) } else { None });
    sh.outbox.edit_html(chat, msg_id, &text, Some(keys.clone())).await;
    match pinned {
        // the screen that was pressed is an older one: the pinned screen (where the settings are read back from) is brought up to date too
        Some(id) if id != msg_id => sh.outbox.edit_html(chat, id, &text, Some(keys)).await,
        Some(_) => {}
        None => sh.outbox.pin(chat, msg_id).await,
    }
}

/// what to tell a person whose request went to the app's queue (or could not): the same words for a company and for an order
pub fn queued_text(asked: crate::link::Queued, what: &str, done: &str) -> String {
    use crate::link::Queued;
    match asked {
        Queued::New => format!("⏳ {what} navbatga qoʻyildi. Ilova uni bajaradi, zaxiraga yozadi va men sizga xabar beraman (odatda bir necha daqiqa)."),
        Queued::Joined => format!("⏳ {what} allaqachon navbatda: tugagach sizga ham xabar beraman."),
        Queued::NotLinked => "Ilova ulanmagan: kompyuter oʻchiq yoki Sozlamalar › Telegram da «Bot bilan ulanish» yoqilmagan. Bu ish ilova ochiq paytida bajariladi.".to_string(),
        Queued::Full => "Navbat toʻla: bir necha daqiqadan soʻng qayta urining.".to_string(),
        Queued::TooMany => "Bir vaqtning oʻzida uchtagacha soʻrov berish mumkin: avvalgilari tugashini kuting.".to_string(),
        Queued::Recent(secs) => format!("{what} {} daqiqa oldin {done}: bir oz keyin qayta urining.", secs / 60),
    }
}

/// «/refresh STIR»: ask the app (the computer that scrapes) to update one company; it tells the person when the backup and the bot have it
async fn refresh_reply(sh: &Arc<Shared>, chat: i64, arg: &str) {
    let tin: String = arg.chars().filter(|c| c.is_ascii_digit()).collect();
    if tin.len() != 9 {
        sh.outbox.send_html(chat, "Kompaniya STIRini yozing: <code>/refresh 207275139</code>", None).await;
        return;
    }
    let asked = sh.link.lock().unwrap().ask(crate::link::What::Company(tin.clone()), chat, crate::state::now());
    sh.outbox.send_html(chat, &queued_text(asked, &format!("<code>{tin}</code>"), "yangilangan"), None).await;
}

/// a press on «Yuklash» under an order whose PDF was never downloaded: the app is asked to download it (it needs the computer; the site may ask for a person)
async fn order_download(sh: &Arc<Shared>, chat: i64, pdf_id: &str) {
    if !crate::orders::is_pdf_id(pdf_id) {
        return;
    }
    match sh.request_order_download(pdf_id, chat).await {
        // it has been downloaded since the list was shown: just send it
        Ok((_, o)) if o.saved => {
            order_file(sh, chat, pdf_id).await;
        }
        Ok((asked, o)) => {
            let label = format!("Qaror <code>{}</code> · {}", esc(&o.case), esc(crate::orders::instance_word(&o.instance)));
            sh.outbox.send_html(chat, &queued_text(asked, &label, "yuklangan"), None).await;
        }
        Err(e) => sh.outbox.send(chat, &e.message(), None).await,
    }
}

/// «🔒 … sizga ochilmagan»: a person asked for something their access does not cover
async fn deny(sh: &Arc<Shared>, chat: i64, feat: Feat) {
    let label = crate::access::FEATS.iter().find(|f| f.feat == feat).map(|f| f.label).unwrap_or("Bu boʻlim");
    sh.outbox.send_html(chat, &format!("🔒 <b>{label}</b> sizga ochilmagan.\nAdmin ruxsat bersa ishlaydi."), Some(json!({ "inline_keyboard": [[{ "text": "🔑 Ruxsat soʻrash", "callback_data": "rq:ask" }]] }))).await;
}

/// the person who sent an update: their Telegram name and username (for the request the admin reads)
fn sender(from: &Value) -> crate::access::Request {
    let name = [from["first_name"].as_str().unwrap_or(""), from["last_name"].as_str().unwrap_or("")].iter().filter(|p| !p.is_empty()).copied().collect::<Vec<_>>().join(" ");
    crate::access::Request { id: from["id"].as_i64().unwrap_or(0), name, username: from["username"].as_str().unwrap_or("").to_string(), at: crate::state::now() }
}

/// «🔑 Ruxsat soʻrash»: the request goes to the admin; the person is told what happens next
pub async fn request_access(sh: &Arc<Shared>, chat: i64, req: crate::access::Request, me: &Access) {
    use crate::admin::Asked;
    let text = match crate::admin::ask_access(sh, &req, me).await {
        Asked::Sent => "📨 Soʻrovingiz adminga yuborildi. Javob shu yerga keladi.",
        Asked::Waiting => "Soʻrovingiz allaqachon yuborilgan: admin javobini kuting.",
        Asked::Full => "Hozir juda koʻp soʻrov bor. Keyinroq urinib koʻring.",
    };
    sh.outbox.send(chat, text, None).await;
}

/// «⏱ Avtomatik yuklash: dam olmoqda · yuklangan 400 · qolgan 120 · keyingi yurish 16:30»: empty when the schedule is off, was never heard of, or the last word is old
pub fn schedule_line(s: Option<&crate::link::AppSchedule>, now: i64) -> String {
    let Some(s) = s else { return String::new() };
    if s.phase == "off" || now - s.heard_at > 30 * 60 {
        return String::new();
    }
    let word = match s.phase.as_str() {
        "running" => "yuklamoqda",
        "resting" => "dam olmoqda",
        "waiting" => "kutmoqda",
        "blocked" => "⚠️ toʻxtatilgan",
        "finished" => "tugadi",
        _ => return String::new(),
    };
    let mut out = format!("\n<b>Avtomatik yuklash:</b> {word} · yuklangan {}", fmt_int(s.ok_total as i64));
    if let Some(p) = s.pending {
        out.push_str(&format!(" · qolgan {}", fmt_int(p as i64)));
    }
    if matches!(s.phase.as_str(), "resting" | "waiting" | "running") && s.next_run_at > 0 {
        let secs = s.next_run_at / 1000;
        if secs > now {
            let t = crate::date::secs_of_day(secs);
            out.push_str(&format!(" · keyingi yurish {:02}:{:02}", t / 3600, t % 3600 / 60));
        }
    }
    if s.phase == "blocked" && !s.note.is_empty() {
        out.push_str(&format!("\n<i>{}</i>", esc(&s.note)));
    }
    out
}

fn status_text(info: &crate::domain::Info, seen: i64, sched: &str) -> String {
    let mirror = if info.channel > 0 { "\n⚠️ Asosiy kanal ishlamayapti: zaxira kanaldan oʻqilmoqda.".to_string() } else { String::new() };
    let degraded = if info.failures > 0 { format!("\n⚠️ Oxirgi {} ta yangilash muvaffaqiyatsiz: eski zaxiradan javob beryapman.", info.failures) } else { String::new() };
    // the app (the computer that scrapes): on, when it last asked for work, or not seen since the bot started
    let app = if seen == 0 {
        "\n<b>Ilova:</b> hali koʻrinmadi (ulanish yoqilmagan yoki kompyuter oʻchiq)".to_string()
    } else {
        let ago = (crate::state::now() - seen).max(0);
        if ago <= crate::link::ALIVE_SECS { "\n<b>Ilova:</b> ulangan".to_string() } else { format!("\n<b>Ilova:</b> {} oldin javob bergan, hozir ulanmagan", if ago >= 3600 { format!("{} soat", ago / 3600) } else { format!("{} daqiqa", ago / 60) }) }
    };
    // when the last backup was made (the app's own clock), with how old it is: «20:31 (3 soat oldin)» tells at a glance that the app has stopped backing up
    let last = match info.backup_at.as_deref().and_then(crate::date::iso_secs) {
        Some(at) => {
            let ago = (crate::state::now() - at).max(0);
            let old = if ago >= 3600 { format!("{} soat oldin", ago / 3600) } else { format!("{} daqiqa oldin", ago / 60) };
            format!("{} ({old})", crate::date::dmy_hm(at))
        }
        None => dmy_iso(info.backup_at.as_deref().unwrap_or("")),
    };
    format!("🗄 <b>Zaxira holati</b>\n<b>Oxirgi zaxira:</b> {last}\n<b>Yozuvlar:</b> {}\n<b>Kompaniyalar:</b> {}{app}{sched}{degraded}{mirror}", fmt_int(info.indexed as i64), info.companies)
}

/// a button of the main menu (`m:…`)
async fn menu_press(sh: &Arc<Shared>, me: &Access, chat: i64, msg_id: i64, what: &str) {
    match what {
        "menu" => {
            let (t, k) = crate::admin::menu(sh, me);
            sh.outbox.edit_html(chat, msg_id, &t, Some(k)).await;
        }
        "hear" if me.can(Feat::Hearings) => hearings_choose(sh, chat, 14).await,
        "stats" if me.can(Feat::Companies) => {
            let (text, keys) = stats_page(sh, 0).await;
            sh.outbox.send_html(chat, &text, keys).await;
        }
        "set" if me.can(Feat::Remind) => settings_reply(sh, chat, me.id).await,
        "status" => {
            let (seen, sched) = { let l = sh.link.lock().unwrap(); (l.last_seen, schedule_line(l.schedule.as_ref(), crate::state::now())) };
            let info = sh.info().await;
            sh.outbox.send_html(chat, &status_text(&info, seen, &sched), None).await;
        }
        "orders" if me.can(Feat::Orders) => crate::order_menu::show(sh, chat, None, crate::order_menu::Pick::default()).await,
        "find" | "orders" => sh.outbox.send(chat, "Ish raqami, kvitansiya raqami, STIR yoki kompaniya nomini yozing.", None).await,
        "hear" => deny(sh, chat, Feat::Hearings).await,
        "stats" => deny(sh, chat, Feat::Companies).await,
        "set" => deny(sh, chat, Feat::Remind).await,
        _ => {}
    }
}

/// «@bot text» in any chat: the same search as the chat's, as small cards a person can post (the line only: the case number, the court, the year; nothing more leaves the bot).
/// Only a member sees anything, and only what their functions allow; anyone else gets an empty answer (nothing says the bot exists for them).
async fn inline_answer(sh: &Arc<Shared>, iq: &Value) {
    let id = iq["id"].as_str().unwrap_or("");
    let uid = iq["from"]["id"].as_i64().unwrap_or(0);
    let q = iq["query"].as_str().unwrap_or("").trim();
    let me = sh.access(uid).await;
    let mut results: Vec<Value> = Vec::new();
    if me.member() && sh.limiter.allow(uid) && q.chars().count() >= 3 {
        for h in sh.search(q, 10).await.into_iter().filter(|h| me.sees_hit(h["kind"].as_str().unwrap_or(""))) {
            let (kind, key) = (h["kind"].as_str().unwrap_or(""), h["key"].as_str().unwrap_or(""));
            let (title, icon) = match kind {
                "company" => (match h["name"].as_str().filter(|n| !n.is_empty()) { Some(n) => lat(n), None => format!("STIR {key}") }, "🏢"),
                "bill" => (key.to_string(), "🧾"),
                _ => (key.to_string(), "⚖️"),
            };
            let line = hit_line(&h);
            results.push(json!({
                "type": "article",
                // an id is at most 64 bytes: the kind and the key
                "id": format!("{}:{}", &kind.chars().take(1).collect::<String>(), key).chars().take(60).collect::<String>(),
                "title": format!("{icon} {title}"),
                "description": line.trim_start_matches(['🏢', '🧾', '⚖', '\u{fe0f}', ' ']).to_string(),
                "input_message_content": { "message_text": line },
            }));
        }
    }
    sh.outbox.answer_inline(id, &results).await;
}

pub async fn handle_update(sh: Arc<Shared>, u: Value) {
    if let Some(iq) = u.get("inline_query") {
        inline_answer(&sh, iq).await;
        return;
    }
    if let Some(cb) = u.get("callback_query") {
        let uid = cb["from"]["id"].as_i64().unwrap_or(0);
        let chat = cb["message"]["chat"]["id"].as_i64().unwrap_or(uid);
        sh.outbox.answer_callback(cb["id"].as_str().unwrap_or("")).await;
        let data = cb["data"].as_str().unwrap_or("");
        let me = sh.access(uid).await;
        // anyone who is not blocked may ask for access
        if data == "rq:ask" {
            if me.role != Role::Blocked && !me.is_admin() && sh.limiter.allow(uid) {
                request_access(&sh, chat, sender(&cb["from"]), &me).await;
            }
            return;
        }
        if !me.member() || !sh.limiter.allow(uid) {
            return;
        }
        let msg_id = cb["message"]["message_id"].as_i64().unwrap_or(0);
        // «ad:…»: the admin panel (the admin only)
        if let Some(rest) = data.strip_prefix("ad:") {
            if me.is_admin() {
                crate::admin::admin_press(&sh, chat, msg_id, rest).await;
            }
            return;
        }
        // «wa:…»: the admin's Tasdiqlash / Rad etish under a «Kuzatuvga olish» request (the admin only)
        if let Some(rest) = data.strip_prefix("wa:") {
            if me.is_admin() {
                crate::admin::watch_press(&sh, chat, rest).await;
            }
            return;
        }
        // «wt:on|off:<STIR>»: «Kuzatuvga olish» / «Kuzatuvdan olish» under a company card or in «/watch»
        if let Some(rest) = data.strip_prefix("wt:") {
            if !me.can(Feat::Ask) {
                return deny(&sh, chat, Feat::Ask).await;
            }
            watch_press(&sh, &me, chat, rest).await;
            return;
        }
        // «m:…»: the main menu
        if let Some(rest) = data.strip_prefix("m:") {
            menu_press(&sh, &me, chat, msg_id, rest).await;
            return;
        }
        // «s:…»: a button of the settings screen
        if let Some(rest) = data.strip_prefix("s:") {
            if !me.can(Feat::Remind) {
                return deny(&sh, chat, Feat::Remind).await;
            }
            if rest != "noop" {
                settings_press(&sh, uid, chat, msg_id, rest).await;
            }
            return;
        }
        // «t:<offset>»: another page of «/stats», drawn over the message that was pressed
        if let Some(rest) = data.strip_prefix("t:") {
            if !me.can(Feat::Companies) {
                return deny(&sh, chat, Feat::Companies).await;
            }
            if let Ok(offset) = rest.parse::<usize>() {
                let (text, keys) = stats_page(&sh, offset).await;
                sh.outbox.edit_html(chat, msg_id, &text, keys).await;
            }
            return;
        }
        // «o:<pdf id>»: send that order's PDF; «d:<pdf id>»: ask the app to download it; «r:<case number>»: the orders of a case (from the case card's button)
        if let Some(id) = data.strip_prefix("o:") {
            if !me.can(Feat::Files) {
                return deny(&sh, chat, Feat::Files).await;
            }
            order_file(&sh, chat, id).await;
            return;
        }
        if let Some(id) = data.strip_prefix("d:") {
            if !me.can(Feat::Ask) {
                return deny(&sh, chat, Feat::Ask).await;
            }
            order_download(&sh, chat, id).await;
            return;
        }
        // «of:<court><instance><file>:<offset>»: a filter or page button of the «/orders» list, drawn over the message that was pressed
        if let Some(pick) = crate::order_menu::Pick::decode(data) {
            if !me.can(Feat::Orders) {
                return deny(&sh, chat, Feat::Orders).await;
            }
            crate::order_menu::show(&sh, chat, Some(msg_id), pick).await;
            return;
        }
        if let Some(case) = data.strip_prefix("r:") {
            if !me.can(Feat::Orders) {
                return deny(&sh, chat, Feat::Orders).await;
            }
            orders_reply(&sh, chat, case).await;
            return;
        }
        // «hc:<days>»: choose the company whose hearings to see
        if let Some(days) = data.strip_prefix("hc:") {
            if !me.can(Feat::Hearings) {
                return deny(&sh, chat, Feat::Hearings).await;
            }
            hearings_choose(&sh, chat, days.parse().unwrap_or(14)).await;
            return;
        }
        // «h:<days>:<tin>:<offset>»: the next page of the hearings list
        if let Some(rest) = data.strip_prefix("h:") {
            if !me.can(Feat::Hearings) {
                return deny(&sh, chat, Feat::Hearings).await;
            }
            let p: Vec<&str> = rest.split(':').collect();
            if let [days, tin, offset] = p[..] {
                hearings_reply(&sh, chat, days.parse().unwrap_or(14), tin, offset.parse().unwrap_or(0)).await;
            }
            return;
        }
        if let Some((w, k)) = data.split_once(':') {
            let need = match w {
                "c" => Feat::Cases,
                "b" => Feat::Bills,
                _ => Feat::Companies,
            };
            if !me.can(need) {
                return deny(&sh, chat, need).await;
            }
            show(&sh, chat, w, k).await;
        }
        return;
    }
    let Some(m) = u.get("message") else { return };
    let uid = m["from"]["id"].as_i64().unwrap_or(0);
    let chat = m["chat"]["id"].as_i64().unwrap_or(uid);
    let body = m["text"].as_str().unwrap_or("").trim();
    if body.is_empty() {
        return;
    }
    let me = sh.access(uid).await;
    if me.role == Role::Blocked {
        return; // no answer at all
    }
    if !me.member() {
        eprintln!("[bot] ruxsatsiz urinish: id={uid}");
        if !sh.limiter.allow(uid) {
            return;
        }
        let waiting = sh.acl.lock().unwrap().requests.iter().any(|r| r.id == uid);
        let (text, keys) = crate::admin::locked_text(uid, waiting);
        sh.outbox.send_html(chat, &text, keys).await;
        return;
    }
    if !sh.limiter.allow(uid) {
        sh.outbox.send(chat, "Juda koʻp soʻrov. Bir daqiqadan soʻng urinib koʻring.", None).await;
        return;
    }
    let (cmd, arg) = match body.split_once(char::is_whitespace) {
        Some((c, a)) => (c, a.trim()),
        None => (body, ""),
    };
    let cmd = cmd.split('@').next().unwrap_or(cmd);
    // the admin's commands and the menu work before the backup is read
    match cmd {
        "/admin" | "/allow" | "/block" | "/revoke" if !me.is_admin() => {
            sh.outbox.send(chat, "Bu buyruq faqat admin uchun.", None).await;
            return;
        }
        "/admin" => return crate::admin::panel_send(&sh, chat).await,
        "/allow" | "/block" | "/revoke" => return crate::admin::command(&sh, chat, cmd, arg).await,
        "/start" | "/menu" => {
            let (t, k) = crate::admin::menu(&sh, &me);
            sh.outbox.send_html(chat, &t, Some(k)).await;
            return;
        }
        "/help" => {
            sh.outbox.send_html(chat, HELP, None).await;
            return;
        }
        _ => {}
    }
    let info = sh.info().await;
    if !info.ready {
        sh.outbox.send(chat, &format!("Zaxira hali yuklanmoqda…{}", info.error.map(|e| format!("\n{e}")).unwrap_or_default()), None).await;
        return;
    }
    // the feature a command needs; a person without it is told so (a plain message is a search)
    let need: Option<Feat> = match cmd {
        "/hearings" => Some(Feat::Hearings),
        "/stats" | "/company" | "/watch" => Some(Feat::Companies),
        "/case" => Some(Feat::Cases),
        "/bill" => Some(Feat::Bills),
        "/orders" | "/qarorlar" => Some(Feat::Orders),
        "/refresh" => Some(Feat::Ask),
        "/settings" | "/reminders" => Some(Feat::Remind),
        _ => None,
    };
    if let Some(f) = need {
        if !me.can(f) {
            return deny(&sh, chat, f).await;
        }
    }
    match cmd {
        "/status" => {
            let (seen, sched) = { let l = sh.link.lock().unwrap(); (l.last_seen, schedule_line(l.schedule.as_ref(), crate::state::now())) };
            sh.outbox.send_html(chat, &status_text(&info, seen, &sched), None).await;
        }
        "/settings" | "/reminders" => settings_reply(&sh, chat, uid).await,
        "/refresh" => refresh_reply(&sh, chat, arg).await,
        "/watch" => watch_reply(&sh, chat, &me).await,
        "/stats" => {
            let tin: String = arg.chars().filter(|c| c.is_ascii_digit()).collect();
            if tin.len() == 9 {
                match sh.overview(&tin).await {
                    Ok(o) => {
                        let markup = with_row(app_button(&sh, "company", &tin), watch_row(&sh, &tin, chat).await);
                        sh.outbox.send_html(chat, &clip_html(&overview_text(&o), CHAT_MAX), markup).await
                    }
                    Err(e) => sh.outbox.send(chat, &e.message(), None).await,
                }
            } else {
                let (text, keys) = stats_page(&sh, 0).await;
                sh.outbox.send_html(chat, &text, keys).await;
            }
        }
        "/app" => match &sh.cfg.public_url {
            Some(u) => sh.outbox.send(chat, "Qidiruv oynasini oching:", Some(json!({ "inline_keyboard": [[{ "text": "Qidiruv", "web_app": { "url": format!("{u}/app") } }]] }))).await,
            None => sh.outbox.send(chat, "Mini App manzili sozlanmagan (PUBLIC_URL).", None).await,
        },
        "/hearings" => {
            // «/hearings», «/hearings 30», «/hearings 207275139», «/hearings 30 207275139»
            let (mut days, mut tin) = (14u32, String::new());
            for t in arg.split_whitespace() {
                if t.len() == 9 && t.chars().all(|c| c.is_ascii_digit()) {
                    tin = t.to_string();
                } else if let Ok(n) = t.parse::<u32>() {
                    days = n.clamp(1, crate::service::MAX_HEARING_DAYS);
                }
            }
            if tin.is_empty() {
                hearings_choose(&sh, chat, days).await;
            } else {
                hearings_reply(&sh, chat, days, &tin, 0).await;
            }
        }
        "/case" => show(&sh, chat, "c", arg).await,
        "/bill" => show(&sh, chat, "b", arg).await,
        "/company" => show(&sh, chat, "k", arg).await,
        "/find" => search_reply(&sh, chat, arg, &me).await,
        "/orders" | "/qarorlar" => orders_reply(&sh, chat, arg).await,
        // not in the menu: the Mini App with its diagnostics panel (what Telegram told the page: version, fullscreen, safe areas, events)
        "/debug" => match &sh.cfg.public_url {
            Some(u) => sh.outbox.send(chat, "Mini App diagnostikasi:", Some(json!({ "inline_keyboard": [[{ "text": "Diagnostikani ochish", "web_app": { "url": format!("{u}/app?debug=1") } }]] }))).await,
            None => sh.outbox.send(chat, "Mini App manzili sozlanmagan (PUBLIC_URL).", None).await,
        },
        _ if body.starts_with('/') => sh.outbox.send_html(chat, HELP, None).await,
        _ => search_reply(&sh, chat, body, &me).await,
    }
}

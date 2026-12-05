//! The link between the bot and the operator's app (the computer that scrapes). Two small signed doors and one queue:
//!
//! * `POST /link/synced`: the app has just made a backup. The bot re-reads the manifest at once (instead of at its next 5-minute look) and tells the
//!   people whose `/refresh` that backup answered.
//! * `POST /link/pull`: the app asks for work. It gets the STIRs people asked to refresh with `/refresh`.
//!
//! The app always calls the bot (outbound), never the other way: the computer needs no open port. Each call is signed with a key derived from the bot
//! token (`HMAC-SHA256(token, "sud-link-v1")`): the same token is already on both sides, so there is no new secret to set. The signature covers the time,
//! the path and the body; a call more than two minutes old is refused. The queue lives in memory: a restart empties it, and a person simply asks again.

use crate::state::Shared;
use hmac::{Hmac, Mac};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::Sha256;
use std::sync::Arc;

type HmacSha256 = Hmac<Sha256>;

/// a call older (or newer) than this many seconds is refused
pub const WINDOW_SECS: i64 = 120;
/// the app asks for work about every minute: silent for longer than this, the link counts as down
pub const ALIVE_SECS: i64 = 180;
/// a request nobody took within this long is dropped (the computer is off)
const UNTAKEN_SECS: i64 = 600;
/// a request taken but not finished within this long is dropped
const TAKEN_SECS: i64 = 1800;
/// a company just refreshed is not queued again for this long
const COOLDOWN_SECS: i64 = 300;
pub const QUEUE_MAX: usize = 20;
pub const PER_PERSON_MAX: usize = 3;

pub fn key(token: &str) -> Vec<u8> {
    let mut m = HmacSha256::new_from_slice(token.as_bytes()).expect("hmac takes any key length");
    m.update(b"sud-link-v1");
    m.finalize().into_bytes().to_vec()
}

#[cfg_attr(not(test), allow(dead_code))]
/// hex of HMAC(key, "<ts>\n<path>\n" + body)
pub fn sign(token: &str, ts: i64, path: &str, body: &[u8]) -> String {
    let mut m = HmacSha256::new_from_slice(&key(token)).expect("hmac takes any key length");
    m.update(format!("{ts}\n{path}\n").as_bytes());
    m.update(body);
    hex::encode(m.finalize().into_bytes())
}

pub fn verify(token: &str, ts: &str, sig: &str, path: &str, body: &[u8], now: i64) -> bool {
    let Ok(ts) = ts.trim().parse::<i64>() else { return false };
    if (now - ts).abs() > WINDOW_SECS {
        return false;
    }
    let Ok(sig) = hex::decode(sig.trim()) else { return false };
    let mut m = HmacSha256::new_from_slice(&key(token)).expect("hmac takes any key length");
    m.update(format!("{ts}\n{path}\n").as_bytes());
    m.update(body);
    m.verify_slice(&sig).is_ok()
}

/// what the app is asked to do: refresh a company, or download one order's PDF
#[derive(Debug, Clone, PartialEq)]
pub enum What {
    Company(String),
    /// put a company on (`on`) or take it off the app's «Telegram orqali kuzatilayotgan» list: `by` = who asked (id, short name), `name` = the company's name for the card. Starts NOTHING in the app.
    Watch { tin: String, on: bool, by: Vec<(i64, String)>, name: String },
    /// a remote-control command from the admin (`remote.rs`): `kind` is one of `remote::COMMANDS`, `scope` one of `remote::SCOPES` or ""
    Command { kind: String, scope: String },
    /// an order that was found but whose PDF was never downloaded (`pdf_id` = the file id in the backup's record)
    Order { pdf_id: String, case: String, instance: String },
}

impl What {
    /// the identity for «already queued» and «done a moment ago»
    pub fn key(&self) -> String {
        match self {
            What::Company(t) => t.clone(),
            What::Watch { tin, on, .. } => format!("w{}:{tin}", u8::from(*on)),
            What::Order { pdf_id, .. } => format!("o:{pdf_id}"),
            What::Command { kind, scope } => format!("cmd:{kind}:{scope}"),
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Job {
    pub id: u64,
    pub what: What,
    /// everyone who asked for this company (one run answers them all)
    pub chats: Vec<i64>,
    pub at: i64,
    pub taken_at: Option<i64>,
    /// set when the app reports the result; the message to the people goes out after the next sync
    pub result: Option<(bool, String)>,
    /// people besides `chats` who are told how it ended: when a company is taken off the Telegram list, the people who had asked for it (the one who took it off knows)
    pub also: Vec<i64>,
}

/// What the app says about its download schedule in «anything for me?» (`app.schedule`): a few numbers and a sentence, kept in memory only
#[derive(Debug, Clone, PartialEq, Default)]
pub struct AppSchedule {
    /// off | waiting | running | resting | blocked | finished
    pub phase: String,
    pub note: String,
    pub pending: Option<u64>,
    pub ok_total: u64,
    pub runs: u64,
    /// epoch ms of the next run, 0 = not known
    pub next_run_at: i64,
    /// when the bot heard it (epoch seconds)
    pub heard_at: i64,
}

const PHASES: [&str; 6] = ["off", "waiting", "running", "resting", "blocked", "finished"];

/// The schedule block of a `/link/pull` body (`{"app":{"schedule":{…}}}`), read leniently: anything unknown or odd is dropped, never an error (the body is signed, but
/// a newer or older app must not break the pull). Text is cut and has no markup (the bot escapes it again when it shows it).
pub fn parse_app_schedule(body: &[u8], now: i64) -> Option<AppSchedule> {
    let v: Value = serde_json::from_slice(body).ok()?;
    let s = &v["app"]["schedule"];
    let phase = s["phase"].as_str().filter(|p| PHASES.contains(p))?.to_string();
    Some(AppSchedule {
        phase,
        note: s["note"].as_str().unwrap_or("").chars().filter(|c| !c.is_control()).take(200).collect(),
        pending: s["pending"].as_u64(),
        ok_total: s["okTotal"].as_u64().unwrap_or(0),
        runs: s["runs"].as_u64().unwrap_or(0),
        next_run_at: s["nextRunAt"].as_i64().unwrap_or(0).max(0),
        heard_at: now,
    })
}

/// the companies on the app's «Telegram orqali kuzatilayotgan» list with who asked for each (`{"app":{"telegram":[{"tin":"207…","by":[123]}]}}`), read leniently: only nine-digit STIRs and
/// whole-number ids, at most 5000 companies; None when the app did not say
pub fn parse_app_telegram(body: &[u8]) -> Option<std::collections::HashMap<String, Vec<i64>>> {
    let v: Value = serde_json::from_slice(body).ok()?;
    let a = v["app"]["telegram"].as_array()?;
    Some(
        a.iter()
            .filter_map(|e| {
                let tin = e["tin"].as_str().filter(|t| t.len() == 9 && t.bytes().all(|b| b.is_ascii_digit()))?;
                let by = e["by"].as_array().map(|b| b.iter().filter_map(|x| x.as_i64()).filter(|x| *x > 0).take(50).collect()).unwrap_or_default();
                Some((tin.to_string(), by))
            })
            .take(5000)
            .collect(),
    )
}

/// The jobs block of a `/link/pull` body (`{"app":{"jobs":{…}}}`), read leniently into a small fixed shape (numbers and short text only); None when absent or odd.
pub fn parse_app_jobs(body: &[u8]) -> Option<Value> {
    let v: Value = serde_json::from_slice(body).ok()?;
    let j = &v["app"]["jobs"];
    j.as_object()?;
    let num = |x: &Value, k: &str| x[k].as_u64().unwrap_or(0).min(100_000_000);
    let text = |x: &Value, k: &str, n: usize| x[k].as_str().unwrap_or("").chars().filter(|c| !c.is_control()).take(n).collect::<String>();
    Some(json!({
        "remote": j["remote"].as_bool().unwrap_or(false),
        "download": { "phase": text(&j["download"], "phase", 20), "done": num(&j["download"], "done"), "total": num(&j["download"], "total"), "ok": num(&j["download"], "ok"), "note": text(&j["download"], "note", 160) },
        "parties": { "phase": text(&j["parties"], "phase", 20), "scope": text(&j["parties"], "scope", 20), "done": num(&j["parties"], "done"), "total": num(&j["parties"], "total"), "parties": num(&j["parties"], "parties"), "unconfirmed": num(&j["parties"], "unconfirmed"), "etaSec": num(&j["parties"], "etaSec"), "note": text(&j["parties"], "note", 160) },
    }))
}

/// a «Kuzatuvga olish» an ordinary person pressed: it waits here (in memory, like the access requests) for the admin's «Tasdiqlash» / «Rad etish»
#[derive(Debug, Clone, PartialEq)]
pub struct WatchRequest {
    pub tin: String,
    pub name: String,
    /// everyone who asked for this company: (id, short name)
    pub by: Vec<(i64, String)>,
    pub at: i64,
}

pub const PENDING_WATCH_MAX: usize = 50;

pub enum Pending {
    /// a new request: tell the admin
    New,
    /// already waiting: this person is added to the ones who will be told
    Joined,
    Full,
}

#[derive(Default)]
pub struct Link {
    pub jobs: Vec<Job>,
    pub next_id: u64,
    /// when the app last asked for work (epoch seconds); 0 = never since this start
    pub last_seen: i64,
    /// company → when it was last reported done
    pub done_at: std::collections::HashMap<String, i64>,
    /// the app's download schedule, as it last said (in memory: a restart forgets it until the next pull, a minute later)
    pub schedule: Option<AppSchedule>,
    /// the companies on the app's «Telegram orqali kuzatilayotgan» list and who asked for each, as the app last said in a pull (in memory: a restart forgets it until the next pull, a minute later)
    pub telegram: std::collections::HashMap<String, Vec<i64>>,
    /// when the app last SAID its Telegram list (epoch seconds); 0 = not since this start, so the list above is empty because the bot does not know, not because it is empty
    pub telegram_heard: i64,
    /// what the app says about its long jobs in a pull (`app.jobs`): the admin's remote-control screen shows it; with the time the bot heard it (in memory)
    pub app_jobs: Option<Value>,
    pub app_jobs_heard: i64,
    /// «Kuzatuvga olish» requests of ordinary people that wait for the admin
    pub pending: Vec<WatchRequest>,
}

pub enum Queued {
    New,
    /// already waiting: this person is added to the ones who will be told
    Joined,
    NotLinked,
    Full,
    TooMany,
    /// refreshed this many seconds ago
    Recent(i64),
}

impl Link {
    /// a person's request waits for the admin (one entry per company: more people just join it)
    pub fn add_pending(&mut self, tin: &str, name: &str, who: (i64, String), now: i64) -> Pending {
        if let Some(r) = self.pending.iter_mut().find(|r| r.tin == tin) {
            if !r.by.iter().any(|(id, _)| *id == who.0) {
                r.by.push(who);
            }
            return Pending::Joined;
        }
        if self.pending.len() >= PENDING_WATCH_MAX {
            return Pending::Full;
        }
        self.pending.push(WatchRequest { tin: tin.to_string(), name: name.to_string(), by: vec![who], at: now });
        Pending::New
    }

    /// the admin's decision: the request leaves the waiting list
    pub fn take_pending(&mut self, tin: &str) -> Option<WatchRequest> {
        let i = self.pending.iter().position(|r| r.tin == tin)?;
        Some(self.pending.remove(i))
    }

    /// A control command for the app: the same queue and the same door, but no cooldown (the admin may stop and start again at once) and no per-person limit (one person, one admin);
    /// an identical command already waiting is the same command.
    pub fn ask_command(&mut self, what: What, chat: i64, now: i64) -> Queued {
        if !self.alive(now) {
            return Queued::NotLinked;
        }
        let key = what.key();
        if self.jobs.iter().any(|j| j.what.key() == key && j.result.is_none()) {
            return Queued::Joined;
        }
        if self.jobs.len() >= QUEUE_MAX {
            return Queued::Full;
        }
        self.next_id += 1;
        self.jobs.push(Job { id: self.next_id, what, chats: vec![chat], at: now, taken_at: None, result: None, also: Vec::new() });
        Queued::New
    }

    pub fn alive(&self, now: i64) -> bool {
        self.last_seen > 0 && now - self.last_seen <= ALIVE_SECS
    }

    pub fn ask(&mut self, what: What, chat: i64, now: i64) -> Queued {
        if !self.alive(now) {
            return Queued::NotLinked;
        }
        let key = what.key();
        if let Some(j) = self.jobs.iter_mut().find(|j| j.what.key() == key && j.result.is_none()) {
            if !j.chats.contains(&chat) {
                j.chats.push(chat);
            }
            return Queued::Joined;
        }
        if let Some(t) = self.done_at.get(&key) {
            if now - t < COOLDOWN_SECS {
                return Queued::Recent(now - t);
            }
        }
        if self.jobs.iter().filter(|j| j.chats.contains(&chat) && j.result.is_none()).count() >= PER_PERSON_MAX {
            return Queued::TooMany;
        }
        if self.jobs.len() >= QUEUE_MAX {
            return Queued::Full;
        }
        self.next_id += 1;
        self.jobs.push(Job { id: self.next_id, what, chats: vec![chat], at: now, taken_at: None, result: None, also: Vec::new() });
        Queued::New
    }

    /// the app asks for work: what nobody has taken yet, now marked taken
    pub fn pull(&mut self, now: i64) -> Vec<(u64, What)> {
        self.last_seen = now;
        let mut out = Vec::new();
        for j in self.jobs.iter_mut().filter(|j| j.taken_at.is_none() && j.result.is_none()) {
            j.taken_at = Some(now);
            out.push((j.id, j.what.clone()));
        }
        out
    }

    pub fn finish(&mut self, id: u64, ok: bool, note: &str, now: i64) {
        let Some(j) = self.jobs.iter_mut().find(|j| j.id == id && j.result.is_none()) else { return };
        j.result = Some((ok, note.chars().take(300).collect()));
        if !ok {
            return;
        }
        self.done_at.insert(j.what.key(), now);
        // the app has just put a company on (or taken it off) its Telegram list: the bot's copy follows AT ONCE, not at the next pull a minute later
        if let What::Watch { tin, on, by, .. } = &j.what {
            if *on {
                let e = self.telegram.entry(tin.clone()).or_default();
                for (id, _) in by {
                    if !e.contains(id) {
                        e.push(*id);
                    }
                }
            } else {
                let had = self.telegram.remove(tin).unwrap_or_default();
                j.also = had.into_iter().filter(|p| !j.chats.contains(p)).collect();
            }
        }
    }

    /// The app said its Telegram list (a pull). The bot's copy is replaced; the companies that were on it a moment ago and are not now were taken off IN THE APP (a removal the bot
    /// asked for is already gone from the copy: `finish`), and their requesters are returned so they can be told. Nothing is reported the first time the bot hears (it knew no list before).
    pub fn apply_app_telegram(&mut self, list: std::collections::HashMap<String, Vec<i64>>, now: i64) -> Vec<(String, Vec<i64>)> {
        let before = std::mem::replace(&mut self.telegram, list);
        let first = self.telegram_heard == 0;
        self.telegram_heard = now;
        if first {
            return Vec::new();
        }
        let mut gone: Vec<(String, Vec<i64>)> = before.into_iter().filter(|(t, _)| !self.telegram.contains_key(t)).collect();
        gone.sort();
        gone
    }

    /// requests that gave up waiting become failed results (so the people are told), and the cooldown list forgets old entries
    pub fn expire(&mut self, now: i64) {
        for j in self.jobs.iter_mut().filter(|j| j.result.is_none()) {
            match j.taken_at {
                None if now - j.at > UNTAKEN_SECS => j.result = Some((false, "Ilova javob bermadi (kompyuter oʻchiq yoki ulanish yoqilmagan).".into())),
                Some(t) if now - t > TAKEN_SECS => j.result = Some((false, "Ilova vaqtida tugata olmadi.".into())),
                _ => {}
            }
        }
        self.done_at.retain(|_, t| now - *t < COOLDOWN_SECS);
    }

    /// results waiting to be told, removed from the queue
    pub fn take_results(&mut self) -> Vec<Job> {
        let (done, keep): (Vec<Job>, Vec<Job>) = std::mem::take(&mut self.jobs).into_iter().partition(|j| j.result.is_some());
        self.jobs = keep;
        done
    }
}

#[derive(Deserialize)]
pub struct Done {
    pub id: u64,
    pub ok: bool,
    #[serde(default)]
    pub note: String,
}

#[derive(Deserialize, Default)]
pub struct SyncedBody {
    #[serde(default)]
    pub done: Vec<Done>,
}

/// the message to the people who asked, after the bot has (tried to) read the new backup
pub async fn deliver(sh: &Arc<Shared>) {
    let ready = {
        let mut l = sh.link.lock().unwrap();
        l.expire(crate::state::now());
        l.take_results()
    };
    for job in ready {
        let (ok, note) = job.result.clone().unwrap_or((false, String::new()));
        match &job.what {
            What::Company(tin) => {
                let text = if ok {
                    match sh.overview(tin).await {
                        Ok(o) => format!("✅ <b>{}</b> yangilandi\n<code>{}</code> · ishlar <b>{}</b> · toʻlovlar {}", crate::format::esc(&crate::translit::to_latin(&o.company.name)), tin, crate::chat::fmt_int(o.cases as i64), crate::chat::fmt_int(o.company.bills as i64)),
                        // the app finished but the bot has not read the backup yet: the next look will bring it
                        Err(_) => format!("✅ <code>{tin}</code> yangilandi. Bot yangi zaxirani bir necha daqiqada oʻqiydi."),
                    }
                } else {
                    format!("⚠️ <code>{tin}</code> yangilanmadi: {}", crate::format::esc(&note))
                };
                let label = plain_company(sh, tin, "").await;
                for chat in &job.chats {
                    if ok {
                        sh.notify(*chat, "refresh_done", &format!("{label} yangilandi"), tin);
                    } else {
                        sh.notify(*chat, "refresh_failed", &format!("{label} yangilanmadi: {note}"), tin);
                    }
                }
                for chat in job.chats {
                    sh.outbox.send_html(chat, &text, None).await;
                }
            }
            What::Watch { tin, on, name: given, by } => {
                let name = if given.is_empty() { sh.name_of(tin).await } else { given.clone() };
                let who = if name.is_empty() { format!("<code>{tin}</code>") } else { format!("<b>{}</b>", crate::format::esc(&crate::translit::to_latin(&name))) };
                let text = match (ok, *on) {
                    (true, true) => format!("✅ {who} Telegram orqali kuzatuvga olindi. Ilovada «Telegram orqali kuzatilayotgan» boʻlimida koʻrinadi. Maʼlumotlar ilovada toʻlovlar va sud roʻyxatlari oʻqilgach (zaxira orqali) botga keladi."),
                    (true, false) => format!("✅ {who} Telegram orqali kuzatuvdan olindi."),
                    (false, true) => format!("⚠️ {who} kuzatuvga olinmadi: {}", crate::format::esc(&note)),
                    (false, false) => format!("⚠️ {who} kuzatuvdan olinmadi: {}", crate::format::esc(&note)),
                };
                // the inbox: a failure is for who asked; a removal is also for the people who had asked for the company (the one who took it off knows)
                let label = plain_company(sh, tin, given).await;
                match (ok, *on) {
                    (false, true) => job.chats.iter().for_each(|c| sh.notify(*c, "watch_failed", &format!("{label} kuzatuvga olinmadi: {note}"), tin)),
                    (false, false) => job.chats.iter().for_each(|c| sh.notify(*c, "watch_failed", &format!("{label} kuzatuvdan olinmadi: {note}"), tin)),
                    (true, false) => {
                        let actor = by.first().map(|(id, n)| if *id == sh.cfg.admin { "admin".to_string() } else { crate::translit::to_latin(n) }).unwrap_or_else(|| "admin".into());
                        for id in &job.also {
                            sh.notify(*id, "watch_removed", &format!("{label} kuzatuvdan olindi ({actor} tomonidan)"), tin);
                            sh.outbox.send_html(*id, &format!("ℹ️ {who} kuzatuvdan olindi ({} tomonidan).", crate::format::esc(&actor)), None).await;
                        }
                    }
                    (true, true) => {}
                }
                for chat in job.chats {
                    sh.outbox.send_html(chat, &text, None).await;
                }
            }
            What::Command { kind, scope } => {
                let word = crate::remote::command_word(kind);
                let line = format!("{word}{}", if scope.is_empty() { String::new() } else { format!(" ({scope})") });
                let (text, notice) = if ok { (format!("✅ <b>Masofaviy buyruq bajarildi:</b> {}\n{}", crate::format::esc(&line), crate::format::esc(&note)), format!("{line}: {note}")) } else { (format!("⚠️ <b>Masofaviy buyruq bajarilmadi:</b> {}\n{}", crate::format::esc(&line), crate::format::esc(&note)), format!("{line} bajarilmadi: {note}")) };
                for chat in &job.chats {
                    sh.notify(*chat, if ok { "remote_done" } else { "remote_failed" }, &notice, "");
                }
                for chat in job.chats {
                    sh.outbox.send_html(chat, &text, None).await;
                }
            }
            What::Order { pdf_id, case, instance } => {
                let label = format!("<code>{}</code> · {}", crate::format::esc(case), crate::format::esc(crate::orders::instance_word(instance)));
                for chat in &job.chats {
                    if ok {
                        sh.notify(*chat, "order_done", &format!("Qaror yuklandi: {case}"), "");
                    } else {
                        sh.notify(*chat, "order_failed", &format!("Qarorni yuklab boʻlmadi: {case}: {note}"), "");
                    }
                }
                if !ok {
                    let text = format!("⚠️ Qarorni yuklab boʻlmadi ({label}): {}", crate::format::esc(&note));
                    for chat in job.chats {
                        sh.outbox.send_html(chat, &text, None).await;
                    }
                    continue;
                }
                // downloaded and backed up: the bot has just read that backup, so the file is here: send it
                let file = sh.order_pdf(pdf_id).await.ok().flatten();
                let meta = sh.order_meta(pdf_id).await;
                for chat in job.chats {
                    match (&file, &meta) {
                        (Some(bytes), Some(o)) => {
                            if !sh.outbox.send_document(chat, &crate::orders::file_name(o), bytes, &label).await {
                                sh.outbox.send_html(chat, &format!("✅ Qaror yuklandi ({label}), lekin faylni yuborib boʻlmadi. /orders bilan qayta urining."), None).await;
                            }
                        }
                        _ => {
                            sh.outbox.send_html(chat, &format!("✅ Qaror yuklandi ({label}). Bot zaxirani bir necha daqiqada oʻqiydi: keyin /orders bilan oling."), None).await;
                        }
                    }
                }
            }
        }
    }
}

/// a company as a plain line for the inbox: its name in Latin, else «STIR …»
pub async fn plain_company(sh: &Arc<Shared>, tin: &str, given: &str) -> String {
    let n = if given.trim().is_empty() { sh.display_name(tin).await } else { given.to_string() };
    if n.trim().is_empty() { format!("STIR {tin}") } else { crate::translit::to_latin(&n) }
}

/// the answer to «anything for me?»: a company job is `{id, tin}` (as before), an order job is `{id, kind: "order", pdfId}`
pub fn pull_json(jobs: &[(u64, What)]) -> Value {
    json!({ "ok": true, "jobs": jobs.iter().map(|(id, w)| match w {
        What::Company(tin) => json!({ "id": id, "tin": tin }),
        What::Order { pdf_id, .. } => json!({ "id": id, "kind": "order", "pdfId": pdf_id }),
        What::Command { kind, scope } => json!({ "id": id, "kind": "command", "command": kind, "scope": scope }),
        What::Watch { tin, on, by, name } => json!({ "id": id, "kind": "watch", "tin": tin, "on": on, "name": name, "by": by.iter().map(|(i, n)| json!({ "id": i, "name": n })).collect::<Vec<_>>() }),
    }).collect::<Vec<_>>() })
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_schedule_block_of_a_pull_is_read_leniently_and_cut() {
        let body = br#"{"app":{"schedule":{"phase":"resting","note":"Dam olmoqda\n90 daqiqa","pending":120,"okTotal":400,"runs":2,"nextRunAt":1796056163728,"extra":1}}}"#;
        let s = parse_app_schedule(body, 1000).unwrap();
        assert_eq!((s.phase.as_str(), s.pending, s.ok_total, s.runs, s.heard_at), ("resting", Some(120), 400, 2, 1000));
        assert_eq!(s.note, "Dam olmoqda90 daqiqa", "control characters are dropped");
        assert_eq!(s.next_run_at, 1_796_056_163_728);
        // nothing, an unknown phase, a wrong shape: no schedule (and no error)
        for bad in [&b"{}"[..], b"", b"not json", br#"{"app":{"schedule":{"phase":"exploding"}}}"#, br#"{"app":{"schedule":"x"}}"#] {
            assert_eq!(parse_app_schedule(bad, 1), None);
        }
        let long = format!(r#"{{"app":{{"schedule":{{"phase":"blocked","note":"{}"}}}}}}"#, "x".repeat(900));
        assert_eq!(parse_app_schedule(long.as_bytes(), 1).unwrap().note.chars().count(), 200);
        // a negative or missing number is zero, never a panic
        assert_eq!(parse_app_schedule(br#"{"app":{"schedule":{"phase":"off","nextRunAt":-5,"okTotal":-1}}}"#, 1).unwrap().next_run_at, 0);
    }

    use super::*;

    fn co(tin: &str) -> What {
        What::Company(tin.to_string())
    }

    #[test]
    fn the_signature_is_checked_against_time_path_and_body() {
        let sig = sign("123:abc", 1000, "/link/pull", b"{}");
        assert!(verify("123:abc", "1000", &sig, "/link/pull", b"{}", 1000));
        assert!(verify("123:abc", "1000", &sig, "/link/pull", b"{}", 1000 + WINDOW_SECS));
        assert!(!verify("123:abc", "1000", &sig, "/link/pull", b"{}", 1000 + WINDOW_SECS + 1), "too old");
        assert!(!verify("123:abc", "1000", &sig, "/link/pull", b"{}", 1000 - WINDOW_SECS - 1), "from the future");
        assert!(!verify("123:abc", "1000", &sig, "/link/synced", b"{}", 1000), "another door");
        assert!(!verify("123:abc", "1000", &sig, "/link/pull", b"{ }", 1000), "another body");
        assert!(!verify("123:abd", "1000", &sig, "/link/pull", b"{}", 1000), "another token");
        assert!(!verify("123:abc", "1001", &sig, "/link/pull", b"{}", 1001), "another time");
        assert!(!verify("123:abc", "1000", "zz", "/link/pull", b"{}", 1000) && !verify("123:abc", "x", &sig, "/link/pull", b"{}", 1000));
    }

    /// the app (TypeScript) computes the same signature: this vector is in `src/lib/__tests__/bot-link.test.ts` too
    #[test]
    fn the_signature_matches_the_apps_known_vector() {
        assert_eq!(hex::encode(key("123456:TEST-token")), "71bee8cd5078605f430a96601ec4ac51c8abf80c0e87d2e03ef27a28c77672d0");
        assert_eq!(sign("123456:TEST-token", 1700000000, "/link/pull", br#"{"a":1}"#), "b8e0ad794adb63a34d19ea7551a533291d4c9958806875d8ae629094b336597c");
    }

    #[test]
    fn requests_queue_dedupe_cap_and_expire() {
        let mut l = Link::default();
        assert!(matches!(l.ask(co("207275139"), 1, 100), Queued::NotLinked), "the app has not been seen");
        assert!(l.pull(100).is_empty());
        assert!(matches!(l.ask(co("207275139"), 1, 110), Queued::New));
        assert!(matches!(l.ask(co("207275139"), 2, 111), Queued::Joined) && matches!(l.ask(co("207275139"), 2, 112), Queued::Joined));
        assert_eq!(l.jobs.len(), 1);
        assert_eq!(l.jobs[0].chats, vec![1, 2]);
        assert!(matches!(l.ask(co("302678824"), 1, 113), Queued::New) && matches!(l.ask(co("200248856"), 1, 114), Queued::New));
        assert!(matches!(l.ask(co("111111111"), 1, 115), Queued::TooMany), "three at a time per person");
        // a pull hands out each job once
        assert_eq!(l.pull(120).len(), 3);
        assert!(l.pull(121).is_empty());
        // the result is kept until it is told; a finished company is not asked again at once
        l.finish(1, true, "", 130);
        assert!(matches!(l.ask(co("207275139"), 3, 140), Queued::Recent(10)));
        let told = l.take_results();
        assert_eq!(told.len(), 1);
        assert_eq!(l.jobs.len(), 2);
        // silence ends the link; an old untaken request gives up
        assert!(l.alive(121 + ALIVE_SECS) && !l.alive(121 + ALIVE_SECS + 1));
        let mut l = Link::default();
        l.pull(1000);
        assert!(matches!(l.ask(co("207275139"), 1, 1001), Queued::New));
        l.expire(1001 + UNTAKEN_SECS + 1);
        let told = l.take_results();
        assert!(told.len() == 1 && !told[0].result.as_ref().unwrap().0);
    }

    #[test]
    fn the_queue_is_capped() {
        let mut l = Link::default();
        l.pull(10);
        for i in 0..QUEUE_MAX as i64 {
            assert!(matches!(l.ask(co(&format!("{}", 200_000_000 + i)), 100 + i, 11), Queued::New));
        }
        assert!(matches!(l.ask(co("999999999"), 1, 12), Queued::Full));
    }

    #[test]
    fn an_order_download_queues_dedupes_and_is_handed_out_as_an_order_job() {
        let ord = |pdf: &str| What::Order { pdf_id: pdf.into(), case: "2-1004-2603/8020".into(), instance: "APPEAL".into() };
        let mut l = Link::default();
        l.pull(10);
        assert!(matches!(l.ask(ord("p1"), 1, 11), Queued::New));
        assert!(matches!(l.ask(ord("p1"), 2, 12), Queued::Joined), "the same order asked twice is one job");
        assert!(matches!(l.ask(co("207275139"), 1, 13), Queued::New), "a company with the same text is another thing");
        assert_eq!(l.jobs.len(), 2);
        let got = l.pull(20);
        assert_eq!(got.len(), 2);
        let j = pull_json(&got);
        assert_eq!(j["jobs"][0], json!({ "id": got[0].0, "kind": "order", "pdfId": "p1" }));
        assert_eq!(j["jobs"][1], json!({ "id": got[1].0, "tin": "207275139" }));
        // a finished order is not asked again at once; its key is not the company's
        l.finish(got[0].0, true, "", 30);
        assert!(matches!(l.ask(ord("p1"), 3, 40), Queued::Recent(10)));
        assert!(matches!(l.ask(ord("p2"), 3, 40), Queued::New));
    }

    #[test]
    fn a_watch_request_is_its_own_job_per_direction_and_the_apps_telegram_list_is_read_leniently() {
        let w = |tin: &str, on: bool| What::Watch { tin: tin.into(), on, by: vec![(7, "ali".into())], name: "X MCHJ".into() };
        let mut l = Link::default();
        l.pull(10);
        assert!(matches!(l.ask(w("207275139", true), 1, 11), Queued::New));
        assert!(matches!(l.ask(w("207275139", true), 2, 12), Queued::Joined), "the same request twice is one job");
        assert!(matches!(l.ask(w("207275139", false), 1, 13), Queued::New), "taking it off is another job than putting it on");
        assert!(matches!(l.ask(co("207275139"), 1, 14), Queued::New), "a refresh of the same company is another thing again");
        let got = l.pull(20);
        let j = pull_json(&got);
        assert_eq!(j["jobs"][0], json!({ "id": got[0].0, "kind": "watch", "tin": "207275139", "on": true, "name": "X MCHJ", "by": [{ "id": 7, "name": "ali" }] }));
        assert_eq!(j["jobs"][1]["on"], false);
        let u = parse_app_telegram(br#"{"app":{"telegram":[{"tin":"207275139","by":[7,-1,"x",8]},{"tin":"bad"},{"tin":"300000001"},{"tin":"2072751399","by":[1]}]}}"#).unwrap();
        assert_eq!(u.len(), 2, "only nine-digit STIRs");
        assert_eq!(u["207275139"], vec![7, 8], "only whole positive ids");
        assert_eq!(u["300000001"], Vec::<i64>::new());
        assert_eq!(parse_app_telegram(br#"{"app":{"schedule":{}}}"#), None, "an app that does not say leaves what the bot knew");
        assert_eq!(parse_app_telegram(b"not json"), None);
    }

    #[test]
    fn a_finished_watch_job_updates_the_bots_list_at_once_and_a_company_missing_from_the_apps_next_list_was_taken_off_in_the_app() {
        let w = |tin: &str, on: bool, who: i64| What::Watch { tin: tin.into(), on, by: vec![(who, "x".into())], name: String::new() };
        let mut l = Link::default();
        l.pull(10);
        l.ask(w("207275139", true, 7), 7, 11);
        let id = l.pull(12)[0].0;
        l.finish(id, true, "", 13);
        assert_eq!(l.telegram["207275139"], vec![7], "on: the list has it before the app's next pull");
        // a FAILED job changes nothing
        l.ask(w("300000001", true, 8), 8, 14);
        let id = l.pull(15)[0].0;
        l.finish(id, false, "x", 16);
        assert!(!l.telegram.contains_key("300000001"));
        // the first list the app says: nothing is «taken off» (the bot knew none), whatever it held
        let gone = l.apply_app_telegram([("207275139".to_string(), vec![7]), ("300000007".to_string(), vec![9])].into(), 20);
        assert!(gone.is_empty() && l.telegram_heard == 20);
        // the admin (9) takes 207275139 off through the bot: the copy loses it at once and the asker (7) is the one to tell, not the admin
        l.ask(w("207275139", false, 9), 9, 21);
        let id = l.pull(22)[0].0;
        l.finish(id, true, "", 23);
        assert!(!l.telegram.contains_key("207275139"));
        let job = l.jobs.iter().find(|j| j.id == id).unwrap();
        assert_eq!(job.also, vec![7]);
        assert!(l.apply_app_telegram([("300000007".to_string(), vec![9])].into(), 30).is_empty(), "the removal the bot asked for is already gone: not reported again");
        // the owner removes the other one IN THE APP: it is missing from the next list, and who asked for it is returned
        assert_eq!(l.apply_app_telegram(Default::default(), 40), vec![("300000007".to_string(), vec![9])]);
        assert!(l.telegram.is_empty());
    }

    #[test]
    fn a_request_waits_for_the_admin_one_per_company_and_leaves_when_decided() {
        let mut l = Link::default();
        assert!(matches!(l.add_pending("207275139", "X MCHJ", (1, "ali".into()), 10), Pending::New));
        assert!(matches!(l.add_pending("207275139", "X MCHJ", (2, "vali".into()), 11), Pending::Joined));
        assert!(matches!(l.add_pending("207275139", "X MCHJ", (2, "vali".into()), 12), Pending::Joined), "the same person twice is once");
        assert_eq!(l.pending.len(), 1);
        assert_eq!(l.pending[0].by.len(), 2);
        let r = l.take_pending("207275139").unwrap();
        assert_eq!(r.by, vec![(1, "ali".to_string()), (2, "vali".to_string())]);
        assert!(l.take_pending("207275139").is_none());
        for i in 0..PENDING_WATCH_MAX {
            assert!(matches!(l.add_pending(&format!("{}", 200_000_000 + i), "", (1, "a".into()), 1), Pending::New));
        }
        assert!(matches!(l.add_pending("999999999", "", (1, "a".into()), 1), Pending::Full));
    }
}

//! The bot's shared state: settings, where files come from, where replies go, the opened manifest, the in-memory locator, the bucket cache and the
//! per-person rate limiter. `sync` brings the locator up to date; `service.rs` answers questions from it.

use crate::backup::{fetch_bucket, open_pinned, BackupError, BucketCache, Opened, Pinned, CACHE_BYTES};
use crate::config::Config;
use crate::crypto::{BucketRef, Key, Manifest};
use crate::domain::Info;
use crate::index::Index;
use crate::access::{self, Access, Acl, Request};
use crate::prefs::Prefs;
use crate::ratelimit::RateLimiter;
use crate::telegram::{Outbox, Source, Tg};
use std::{collections::HashMap, sync::{Arc, Mutex}};
use tokio::sync::RwLock;

/// how many company parts of the locator are read from Telegram together (`sync_from`)
const INDEX_AHEAD: usize = 3;

#[derive(Default)]
pub struct State {
    pub ready: bool,
    pub error: Option<String>,
    pub manifest: Option<Manifest>,
    pub key: Option<Key>,
    pub salt: Vec<u8>,
    pub pin_file_id: String,
    pub index: Index,
    pub synced_at: i64,
    /// failed syncs in a row (the bot keeps answering from what it has)
    pub failures: u32,
    /// the channel the data was read from (index into `cfg.channels`), and why the ones before it were not used
    pub channel: usize,
    pub degraded: Option<String>,
}

pub struct Shared {
    pub cfg: Config,
    pub source: Source,
    pub outbox: Outbox,
    pub st: RwLock<State>,
    pub cache: Mutex<BucketCache>,
    /// at most one download of a given bucket at a time (a Mini App screen asks for the same bucket several times at once)
    pub inflight: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    pub limiter: RateLimiter,
    /// each person's reminder settings (read back from the message pinned in their chat, see `prefs.rs`)
    pub prefs: Mutex<HashMap<i64, PrefSlot>>,
    /// who may do what (read back from the admin's pinned message, see `access.rs`) and who has asked for access
    pub acl: Mutex<AclSlot>,
    /// one change of the access list at a time (read, edit, write the pinned message)
    pub acl_write: tokio::sync::Mutex<()>,
    /// the queue of `/refresh` requests for the app (see `link.rs`)
    pub link: Mutex<crate::link::Link>,
    /// each person's notification inbox (at most five each, in memory: see `notices.rs`)
    pub notices: Mutex<crate::notices::Notices>,
    /// remote control: wrong proofs, the lock and the audit (`remote.rs`)
    pub remote: Mutex<crate::remote::Remote>,
    /// what the screens are answered from, built once per backup (`derived.rs`); one build at a time
    pub derived: tokio::sync::Mutex<Option<Arc<crate::derived::Derived>>>,
    /// «read the backup now»: the app has just made one (the sync loop waits on this instead of only sleeping)
    pub wake: tokio::sync::Notify,
}

#[derive(Default)]
pub struct AclSlot {
    pub acl: Acl,
    /// the admin's pinned message was read (a list that could not be read is never written over)
    pub loaded: bool,
    /// why the last attempt to read the list failed (the admin panel says it instead of a bare «not loaded»)
    pub last_error: Option<String>,
    pub requests: Vec<Request>,
}

#[derive(Default)]
pub struct PrefSlot {
    pub prefs: Prefs,
    /// the pinned message was read (or there is none): the defaults are then the person's real settings
    pub loaded: bool,
    /// the settings message that is pinned in the person's chat
    pub msg_id: Option<i64>,
    /// when Telegram last failed to answer (epoch seconds): asked again after a pause
    pub failed_at: i64,
    /// what Telegram said then
    pub failed_why: String,
}

pub fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

impl Shared {
    /// put a line in a person's notification inbox (`kind` picks its picture in the Mini App; `tin` = the company it is about or "")
    pub fn notify(&self, user: i64, kind: &str, text: &str, tin: &str) {
        self.notices.lock().unwrap().push(user, kind, text, tin, now());
    }

    /// the real thing: Telegram is both the source and the outbox
    pub fn new(cfg: Config) -> Arc<Shared> {
        let source = Source::Telegram(Tg::new(&cfg.api_base, &cfg.token));
        let outbox = Outbox::Telegram(Tg::new(&cfg.api_base, &cfg.token));
        Shared::with(cfg, source, outbox)
    }

    pub fn with(cfg: Config, source: Source, outbox: Outbox) -> Arc<Shared> {
        let limiter = RateLimiter::new(cfg.rate_per_minute);
        Arc::new(Shared { cfg, source, outbox, st: RwLock::new(State::default()), cache: Mutex::new(BucketCache::default()), inflight: Mutex::new(HashMap::new()), limiter, prefs: Mutex::new(HashMap::new()), acl: Mutex::new(AclSlot::default()), acl_write: tokio::sync::Mutex::new(()), link: Mutex::new(Default::default()), notices: Mutex::new(Default::default()), remote: Mutex::new(Default::default()), derived: tokio::sync::Mutex::new(None), wake: tokio::sync::Notify::new() })
    }

    /// A person's reminder settings: from the cache, else read back from the message pinned in their chat (once; the defaults when there is none, and
    /// when Telegram does not answer, the defaults for now and another try after five minutes).
    pub async fn prefs_of(&self, user: i64) -> Prefs {
        {
            let m = self.prefs.lock().unwrap();
            if let Some(slot) = m.get(&user) {
                if slot.loaded || (slot.failed_at > 0 && now() - slot.failed_at < 300) {
                    return slot.prefs.clone();
                }
            }
        }
        let read = self.outbox.pinned_text(user).await;
        let mut m = self.prefs.lock().unwrap();
        let slot = m.entry(user).or_default();
        match read {
            Ok(Some((id, text))) => {
                if let Some(p) = Prefs::parse(&text) {
                    slot.prefs = p;
                    slot.msg_id = Some(id);
                }
                slot.loaded = true;
            }
            Ok(None) => slot.loaded = true,
            Err(e) => {
                eprintln!("[bot] sozlamalarni oʻqib boʻlmadi ({user}): {e}");
                slot.failed_at = now();
                slot.failed_why = e;
            }
        }
        slot.prefs.clone()
    }

    /// the access list, read once from the admin's pinned message (until it has been read only the admin and the environment's people get in)
    async fn ensure_acl(&self) {
        if self.acl.lock().unwrap().loaded {
            return;
        }
        let p = self.prefs_of(self.cfg.admin).await;
        let read_ok = self.prefs.lock().unwrap().get(&self.cfg.admin).map(|s| s.loaded).unwrap_or(false);
        if read_ok {
            let mut a = self.acl.lock().unwrap();
            if !a.loaded {
                a.acl = Acl::parse(&p.acl);
                a.loaded = true;
                a.last_error = None;
            }
        } else {
            let why = self.prefs.lock().unwrap().get(&self.cfg.admin).map(|s| s.failed_why.clone()).unwrap_or_default();
            self.acl.lock().unwrap().last_error = Some(if why.is_empty() { "javob yoʻq".to_string() } else { why });
        }
    }

    /// what this person is and may do
    pub async fn access(&self, user: i64) -> Access {
        if user != self.cfg.admin && !self.acl.lock().unwrap().loaded {
            self.ensure_acl().await;
        }
        let a = self.acl.lock().unwrap();
        access::resolve(user, self.cfg.admin, &self.cfg.allowed, &a.acl)
    }

    /// who gets the reminder messages: members whose access includes them (the admin, the environment's people and the list's entries)
    pub async fn reminder_users(&self) -> Vec<i64> {
        let (acl, _) = self.acl_snapshot().await;
        let mut ids: Vec<i64> = vec![self.cfg.admin];
        ids.extend(self.cfg.allowed.iter().copied());
        ids.extend(acl.members.iter().map(|m| m.id));
        ids.sort_unstable();
        ids.dedup();
        ids.into_iter().filter(|id| access::resolve(*id, self.cfg.admin, &self.cfg.allowed, &acl).can(access::Feat::Remind)).collect()
    }

    /// a copy of the list, for the panels (read first when needed)
    /// why the list could not be read, when it could not
    pub fn acl_error(&self) -> Option<String> {
        self.acl.lock().unwrap().last_error.clone()
    }

    pub async fn acl_snapshot(&self) -> (Acl, bool) {
        self.ensure_acl().await;
        let a = self.acl.lock().unwrap();
        (a.acl.clone(), a.loaded)
    }

    /// remember a person's settings, and which message of theirs is the pinned settings screen
    pub fn remember_prefs(&self, user: i64, prefs: Prefs, msg_id: Option<i64>) {
        let mut m = self.prefs.lock().unwrap();
        let slot = m.entry(user).or_default();
        slot.prefs = prefs;
        slot.loaded = true;
        if msg_id.is_some() {
            slot.msg_id = msg_id;
        }
    }

    /// the person's pinned settings message was read (or there is none): what `prefs_of` gave is real, not a stand-in for a read that failed
    pub fn prefs_loaded(&self, user: i64) -> bool {
        self.prefs.lock().unwrap().get(&user).map(|s| s.loaded).unwrap_or(false)
    }

    pub fn settings_msg(&self, user: i64) -> Option<i64> {
        self.prefs.lock().unwrap().get(&user).and_then(|s| s.msg_id)
    }

    /// Read the pinned manifest and bring the locator up to date: only the index buckets whose id changed are downloaded. Cheap when nothing changed.
    /// The main channel is tried first, then each mirror in order: a banned channel, a deleted manifest message or a deleted piece moves the bot to the
    /// next channel (and `/health` says so). A wrong passphrase stops at once: it is wrong for every channel.
    pub async fn sync(&self) -> Result<String, BackupError> {
        let mut errs: Vec<String> = Vec::new();
        let mut last: Option<BackupError> = None;
        for (i, chat) in self.cfg.channels.iter().enumerate() {
            let tried = self.sync_from(i, chat).await;
            // which channel said what: the log of a failed start must name the channel (never a token or a passphrase)
            if let Err(e) = &tried {
                eprintln!("[bot] kanal {} ({chat}): {e}", i + 1);
            }
            match tried {
                Ok(msg) => {
                    self.st.write().await.degraded = if i == 0 { None } else { Some(errs.join(" · ")) };
                    return Ok(if i == 0 || msg == "oʻzgarmagan" { msg } else { format!("zaxira kanaldan ({chat}): {msg}") });
                }
                Err(BackupError::WrongPassphrase) => return Err(BackupError::WrongPassphrase),
                Err(e) => {
                    errs.push(format!("{chat}: {e}"));
                    last = Some(e);
                }
            }
        }
        Err(match last {
            Some(e) if self.cfg.channels.len() == 1 => e,
            _ => BackupError::Source(errs.join(" · ")),
        })
    }

    async fn sync_from(&self, channel: usize, chat: &str) -> Result<String, BackupError> {
        let (known_pin, known) = {
            let s = self.st.read().await;
            // «unchanged» only means something against the channel the data came from
            (if s.ready && s.channel == channel { Some(s.pin_file_id.clone()) } else { None }, s.key.map(|k| (s.salt.clone(), k)))
        };
        let opened = match open_pinned(&self.source, chat, &self.cfg.pass, known, known_pin.as_deref()).await? {
            Pinned::Unchanged => return Ok("oʻzgarmagan".into()),
            Pinned::Opened(o) => o,
        };
        let Opened { manifest: m, key, salt, pin_file_id } = opened;

        // each changed company's part is built as soon as its text is read (compact, about 40 bytes a row) and the text is dropped: never every text at once
        let mut fresh: Vec<(String, crate::index::Shard)> = Vec::new();
        let mut alive: std::collections::HashSet<String> = std::collections::HashSet::new();
        let mut changed: Vec<(String, &crate::crypto::BucketRef)> = Vec::new();
        for b in m.buckets.iter().filter(|b| b.name.starts_with("index:")) {
            let tin = b.name["index:".len()..].to_string();
            alive.insert(tin.clone());
            // a shard of the same id is the same bytes, whichever channel it came from (the id is a keyed hash of the content)
            if self.st.read().await.index.shard_id(&tin) == Some(b.id.as_str()) {
                continue;
            }
            changed.push((tin, b));
        }
        // THREE shards are read from Telegram at a time (a cold start has hundreds): the waiting overlaps, and `fetch_bucket` holds the memory in check;
        // they are put together in the order of the manifest
        for group in changed.chunks(INDEX_AHEAD) {
            let get = |i: usize| async move {
                match group.get(i) {
                    Some((_, b)) => Some(fetch_bucket(&self.source, &key, b).await),
                    None => None,
                }
            };
            let (a, b, c) = tokio::join!(get(0), get(1), get(2));
            for ((tin, b), got) in group.iter().zip([a, b, c]) {
                let text = got.expect("one result per bucket of the group").map_err(BackupError::Source)?;
                let shard = crate::index::Shard::build(&b.id, &String::from_utf8_lossy(&text));
                fresh.push((tin.clone(), shard));
            }
        }
        let downloaded = fresh.len();
        let mut s = self.st.write().await;
        for (tin, shard) in fresh {
            s.index.insert(&tin, shard);
        }
        for tin in s.index.tins() {
            if !alive.contains(&tin) {
                s.index.remove(&tin);
            }
        }
        let created = m.created.clone();
        s.manifest = Some(m);
        s.key = Some(key);
        s.salt = salt;
        s.pin_file_id = pin_file_id;
        s.channel = channel;
        s.ready = true;
        s.error = None;
        s.failures = 0;
        s.synced_at = now();
        Ok(format!("zaxira {created}: {downloaded} ta indeks boʻlagi yuklandi, {} yozuv", s.index.rows()))
    }

    /// A bucket the current channel cannot give (its piece was deleted, the channel is banned): the same bucket from the next channel that can.
    /// The mirror has its own manifest and key, so this reads its pinned manifest afresh (about a second); it only happens when something is wrong.
    async fn from_mirrors(&self, name: &str) -> Option<Vec<u8>> {
        let current = self.st.read().await.channel;
        for (i, chat) in self.cfg.channels.iter().enumerate() {
            if i == current {
                continue;
            }
            let Ok(Pinned::Opened(o)) = open_pinned(&self.source, chat, &self.cfg.pass, None, None).await else { continue };
            let Some(b) = o.manifest.buckets.iter().find(|b| b.name == name) else { continue };
            if let Ok(text) = fetch_bucket(&self.source, &o.key, b).await {
                return Some(text);
            }
        }
        None
    }

    /// The text of a bucket by name: from the cache, or downloaded once (concurrent askers wait for the same download). `None` = the backup has no such bucket.
    pub async fn bucket_text(&self, name: &str) -> Result<Option<Arc<Vec<u8>>>, String> {
        let (b, key): (Option<BucketRef>, Key) = {
            let s = self.st.read().await;
            let (Some(m), Some(key)) = (&s.manifest, s.key) else { return Err("Zaxira hali yuklanmagan".into()) };
            (m.buckets.iter().find(|b| b.name == name).cloned(), key)
        };
        let Some(b) = b else { return Ok(None) };
        if let Some(hit) = self.cache.lock().unwrap().get(&b.id) {
            return Ok(Some(hit));
        }
        let gate = self.inflight.lock().unwrap().entry(b.id.clone()).or_default().clone();
        let _turn = gate.lock().await;
        // somebody else may have downloaded it while this call waited for its turn
        if let Some(hit) = self.cache.lock().unwrap().get(&b.id) {
            return Ok(Some(hit));
        }
        let got = match fetch_bucket(&self.source, &key, &b).await {
            Ok(t) => Ok(t),
            Err(e) => self.from_mirrors(name).await.ok_or(e),
        };
        let text = got.map(|t| {
            let t = Arc::new(t);
            self.cache.lock().unwrap().insert(&b.id, t.clone(), CACHE_BYTES);
            t
        });
        // the gate goes on every way out, AFTER the text is cached (a failed bucket used to leave its entry for good)
        self.inflight.lock().unwrap().remove(&b.id);
        Ok(Some(text?))
    }

    pub async fn info(&self) -> Info {
        let s = self.st.read().await;
        Info {
            ready: s.ready,
            error: s.error.clone(),
            indexed: s.index.rows(),
            companies: s.index.tin_count(),
            backup_at: s.manifest.as_ref().map(|m| m.created.clone()),
            synced_at: s.synced_at,
            failures: s.failures,
            channel: s.channel,
            channels: self.cfg.channels.len(),
            degraded: s.degraded.clone(),
        }
    }
}

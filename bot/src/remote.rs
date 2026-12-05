//! REMOTE CONTROL of the operator's app from the admin's phone: start / pause the download of orders and the parties job, and recheck the companies with no STIR, when the app has
//! stopped on the computer. Powerful, so it is locked with more than the admin's Telegram id:
//!
//!  1. **Who:** only the admin (`ADMIN_ID`), whose launch data Telegram signed (the bot checks the signature) AND is fresh: ten minutes for a command, two for enrolling a phone. An old
//!     page, or a copied link, does nothing.
//!  2. **Proof, every time (or once per ten minutes with a grant):** the phone's own **fingerprint / face** (Telegram's `BiometricManager`: a secret kept in the phone's secure storage that
//!     Telegram hands back only after the biometric check) or the admin's **password** (`ADMIN_PASSWORD` in Render's Environment). The secret of a phone is not stored anywhere: it is
//!     `HMAC(bot token, "bio|admin id|ADMIN_EPOCH")`, so the bot can check it after any restart, and changing `ADMIN_EPOCH` revokes every enrolled phone at once.
//!  3. **Lock:** five wrong proofs in fifteen minutes lock the door for fifteen minutes, and the admin is told in the chat each time.
//!  4. **The app agrees:** the command is a job for the app (the same signed link as everything else), and the app does it only when its owner switched «Masofaviy boshqaruv» on, and only
//!     what the same buttons do there.
//!  5. **Audit:** every attempt (who proved how, what was asked, whether it worked) is kept (last 50) and shown on the screen; the admin also gets a chat message for each command.

use crate::config::Config;
use hmac::{Hmac, Mac};
use serde_json::{json, Value};
use sha2::Sha256;
use std::collections::VecDeque;

type HmacSha256 = Hmac<Sha256>;

/// a grant (after one good proof) is valid this long
pub const GRANT_SECS: i64 = 600;
/// how fresh Telegram's launch data must be: to give a command / to enrol a phone
pub const FRESH_COMMAND_SECS: i64 = 600;
pub const FRESH_ENROLL_SECS: i64 = 120;
const MAX_FAILS: usize = 5;
const FAIL_WINDOW_SECS: i64 = 900;
const LOCK_SECS: i64 = 900;
const AUDIT_KEEP: usize = 50;

/// what the admin may ask the app to do (the app knows the same words)
pub const COMMANDS: [&str; 5] = ["downloads_run", "downloads_stop", "parties_start", "parties_stop", "parties_recheck"];
pub const SCOPES: [&str; 3] = ["downloaded", "all", "recheck"];

pub fn command_word(kind: &str) -> &'static str {
    match kind {
        "downloads_run" => "Yuklashni boshlash",
        "downloads_stop" => "Yuklashni toʻxtatish",
        "parties_start" => "Tomonlarni aniqlash",
        "parties_stop" => "Tomonlarni toʻxtatish",
        "parties_recheck" => "Aniqlanmaganlarni qayta tekshirish",
        _ => "Buyruq",
    }
}

fn mac(cfg: &Config, label: &str, body: &str) -> HmacSha256 {
    // the same token-derived key family as the app link, but a different label: a signature made for one use is worth nothing for the other
    let mut m = HmacSha256::new_from_slice(&crate::link::key(&cfg.token)).expect("hmac takes any key length");
    m.update(label.as_bytes());
    m.update(b"|");
    m.update(body.as_bytes());
    m
}

/// the secret a phone keeps behind its fingerprint / face (nothing is stored: it can be worked out again; `ADMIN_EPOCH` changes it for everybody)
pub fn bio_token(cfg: &Config) -> String {
    hex::encode(mac(cfg, "sud-remote-bio-v1", &format!("{}|{}", cfg.admin, cfg.admin_epoch)).finalize().into_bytes())
}

/// the admin's password, compared in constant time (both are hashed first, so the length is not a clue)
pub fn password_ok(cfg: &Config, given: &str) -> bool {
    let Some(pw) = cfg.admin_password.as_deref() else { return false };
    let want = mac(cfg, "sud-remote-pw-v1", pw).finalize().into_bytes();
    mac(cfg, "sud-remote-pw-v1", given).verify_slice(&want).is_ok()
}

fn bio_ok(cfg: &Config, given: &str) -> bool {
    let Ok(sig) = hex::decode(given.trim()) else { return false };
    mac(cfg, "sud-remote-bio-v1", &format!("{}|{}", cfg.admin, cfg.admin_epoch)).verify_slice(&sig).is_ok()
}

/// «<expires>.<signature>»: what the page holds for ten minutes after one good proof
pub fn make_grant(cfg: &Config, now: i64) -> (String, i64) {
    let exp = now + GRANT_SECS;
    let sig = hex::encode(mac(cfg, "sud-remote-grant-v1", &format!("{}|{}|{}", cfg.admin, cfg.admin_epoch, exp)).finalize().into_bytes());
    (format!("{exp}.{sig}"), exp)
}

fn grant_ok(cfg: &Config, given: &str, now: i64) -> bool {
    let Some((exp, sig)) = given.split_once('.') else { return false };
    let Ok(exp) = exp.parse::<i64>() else { return false };
    if exp < now || exp > now + GRANT_SECS {
        return false;
    }
    let Ok(sig) = hex::decode(sig) else { return false };
    mac(cfg, "sud-remote-grant-v1", &format!("{}|{}|{}", cfg.admin, cfg.admin_epoch, exp)).verify_slice(&sig).is_ok()
}

#[derive(Debug, Clone, PartialEq)]
pub enum Proof {
    Password(String),
    Biometric(String),
    Grant(String),
}

impl Proof {
    /// `{ kind: "password" | "biometric" | "grant", value }`; None for anything else
    pub fn parse(v: &Value) -> Option<Proof> {
        let value = v["value"].as_str()?.chars().take(200).collect::<String>();
        match v["kind"].as_str()? {
            "password" => Some(Proof::Password(value)),
            "biometric" => Some(Proof::Biometric(value)),
            "grant" => Some(Proof::Grant(value)),
            _ => None,
        }
    }
}

#[derive(Debug, PartialEq)]
pub enum Refused {
    /// too many wrong proofs: the door is shut for this many more seconds
    Locked(i64),
    /// the proof was wrong (this many tries are left before the lock)
    Wrong(usize),
    /// no way to prove is set up (no password, and no phone proof was given)
    NotSetUp,
}

#[derive(Debug, Clone)]
pub struct Audit {
    pub at: i64,
    pub what: String,
    pub how: String,
    pub ok: bool,
}

#[derive(Default)]
pub struct Remote {
    fails: Vec<i64>,
    locked_until: i64,
    audit: VecDeque<Audit>,
}

impl Remote {
    pub fn locked_for(&self, now: i64) -> i64 {
        (self.locked_until - now).max(0)
    }

    /// Check a proof. A right one clears the failures and says how it was proved; a wrong one counts, and the fifth in fifteen minutes locks the door.
    pub fn check(&mut self, cfg: &Config, proof: &Proof, now: i64) -> Result<&'static str, Refused> {
        if self.locked_for(now) > 0 {
            return Err(Refused::Locked(self.locked_for(now)));
        }
        let (ok, how) = match proof {
            Proof::Password(p) => (password_ok(cfg, p), "parol"),
            Proof::Biometric(t) => (bio_ok(cfg, t), "barmoq izi / yuz"),
            Proof::Grant(g) => (grant_ok(cfg, g, now), "10 daqiqalik ruxsat"),
        };
        if ok {
            self.fails.clear();
            return Ok(how);
        }
        if matches!(proof, Proof::Password(_)) && cfg.admin_password.is_none() {
            return Err(Refused::NotSetUp);
        }
        self.fails.retain(|t| now - *t < FAIL_WINDOW_SECS);
        self.fails.push(now);
        if self.fails.len() >= MAX_FAILS {
            self.locked_until = now + LOCK_SECS;
            self.fails.clear();
            return Err(Refused::Locked(LOCK_SECS));
        }
        Err(Refused::Wrong(MAX_FAILS - self.fails.len()))
    }

    pub fn note(&mut self, at: i64, what: &str, how: &str, ok: bool) {
        self.audit.push_back(Audit { at, what: what.chars().take(120).collect(), how: how.to_string(), ok });
        while self.audit.len() > AUDIT_KEEP {
            self.audit.pop_front();
        }
    }

    /// the last entries, newest first
    pub fn recent(&self, n: usize) -> Vec<Value> {
        self.audit.iter().rev().take(n).map(|a| json!({ "at": a.at, "what": a.what, "how": a.how, "ok": a.ok })).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg(pw: Option<&str>, epoch: &str) -> Config {
        Config { admin: 9001, admin_password: pw.map(String::from), admin_epoch: epoch.into(), ..Config::for_tests() }
    }

    #[test]
    fn the_phones_secret_is_worked_out_not_stored_and_changes_with_the_epoch_the_token_and_the_admin() {
        let a = cfg(None, "1");
        assert_eq!(bio_token(&a), bio_token(&cfg(None, "1")), "stable across restarts");
        assert_ne!(bio_token(&a), bio_token(&cfg(None, "2")), "a new epoch revokes every enrolled phone");
        assert_ne!(bio_token(&a), bio_token(&Config { admin: 9002, ..cfg(None, "1") }));
        assert_ne!(bio_token(&a), bio_token(&Config { token: "1:other".into(), ..cfg(None, "1") }));
        assert_eq!(bio_token(&a).len(), 64);
        assert!(bio_ok(&a, &bio_token(&a)) && !bio_ok(&a, &bio_token(&cfg(None, "2"))) && !bio_ok(&a, "zz") && !bio_ok(&a, ""));
    }

    #[test]
    fn the_password_is_compared_whole_and_without_one_set_nothing_passes() {
        let c = cfg(Some("correct horse"), "1");
        assert!(password_ok(&c, "correct horse"));
        for bad in ["", "correct hors", "correct horse ", "Correct horse", "x".repeat(500).as_str()] {
            assert!(!password_ok(&c, bad), "{bad}");
        }
        assert!(!password_ok(&cfg(None, "1"), "") && !password_ok(&cfg(None, "1"), "anything"));
    }

    #[test]
    fn a_grant_lasts_ten_minutes_is_for_this_admin_and_epoch_and_cannot_be_stretched() {
        let c = cfg(None, "1");
        let (g, exp) = make_grant(&c, 1000);
        assert_eq!(exp, 1000 + GRANT_SECS);
        assert!(grant_ok(&c, &g, 1000) && grant_ok(&c, &g, exp));
        assert!(!grant_ok(&c, &g, exp + 1), "expired");
        assert!(!grant_ok(&cfg(None, "2"), &g, 1000), "another epoch");
        assert!(!grant_ok(&Config { admin: 1, ..cfg(None, "1") }, &g, 1000), "another admin");
        // a later expiry with the old signature, a far-future one, and junk
        let sig = g.split_once('.').unwrap().1;
        assert!(!grant_ok(&c, &format!("{}.{sig}", exp + 500), 1000));
        let far = make_grant(&c, 1_000_000).0;
        assert!(!grant_ok(&c, &far, 1000), "a grant from the future");
        for junk in ["", ".", "1.2", "abc.def", "99999999999.zz"] {
            assert!(!grant_ok(&c, junk, 1000), "{junk}");
        }
    }

    #[test]
    fn five_wrong_proofs_lock_the_door_for_fifteen_minutes_and_a_right_one_clears_the_count() {
        let c = cfg(Some("pw"), "1");
        let mut r = Remote::default();
        for left in [4, 3, 2, 1] {
            assert_eq!(r.check(&c, &Proof::Password("no".into()), 100), Err(Refused::Wrong(left)));
        }
        // a right one in between starts the count again
        assert_eq!(r.check(&c, &Proof::Password("pw".into()), 101), Ok("parol"));
        assert_eq!(r.check(&c, &Proof::Password("no".into()), 102), Err(Refused::Wrong(4)));
        for _ in 0..3 {
            let _ = r.check(&c, &Proof::Biometric("00".into()), 103);
        }
        assert_eq!(r.check(&c, &Proof::Grant("1.2".into()), 104), Err(Refused::Locked(LOCK_SECS)));
        // locked: even the right password is refused until the time is up
        assert!(matches!(r.check(&c, &Proof::Password("pw".into()), 105), Err(Refused::Locked(_))));
        assert_eq!(r.locked_for(104 + 100), LOCK_SECS - 100);
        assert_eq!(r.check(&c, &Proof::Password("pw".into()), 104 + LOCK_SECS + 1), Ok("parol"));
        // old failures are forgotten after the window
        let mut r = Remote::default();
        for t in [0, 1, 2, 3] {
            let _ = r.check(&c, &Proof::Password("no".into()), t);
        }
        assert_eq!(r.check(&c, &Proof::Password("no".into()), FAIL_WINDOW_SECS + 10), Err(Refused::Wrong(4)), "the four old ones expired");
    }

    #[test]
    fn a_password_proof_without_a_password_set_says_so_and_does_not_count_as_an_attack() {
        let c = cfg(None, "1");
        let mut r = Remote::default();
        for _ in 0..10 {
            assert_eq!(r.check(&c, &Proof::Password("x".into()), 1), Err(Refused::NotSetUp));
        }
        assert_eq!(r.locked_for(1), 0);
        let t = bio_token(&c);
        assert_eq!(r.check(&c, &Proof::Biometric(t), 2), Ok("barmoq izi / yuz"));
    }

    #[test]
    fn the_audit_keeps_the_last_fifty_newest_first_and_proofs_are_parsed_strictly() {
        let mut r = Remote::default();
        for i in 0..60 {
            r.note(i, &format!("c{i}"), "parol", i % 2 == 0);
        }
        let l = r.recent(100);
        assert_eq!(l.len(), AUDIT_KEEP);
        assert_eq!(l[0]["what"], "c59");
        assert_eq!(r.recent(3).len(), 3);
        assert_eq!(Proof::parse(&json!({ "kind": "password", "value": "x" })), Some(Proof::Password("x".into())));
        assert_eq!(Proof::parse(&json!({ "kind": "grant", "value": "1.2" })), Some(Proof::Grant("1.2".into())));
        for bad in [json!({}), json!({ "kind": "face", "value": "x" }), json!({ "kind": "password" }), json!({ "kind": 1, "value": "x" }), json!("x")] {
            assert_eq!(Proof::parse(&bad), None, "{bad}");
        }
    }
}

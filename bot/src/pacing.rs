//! Telegram's own sending limits, kept by the bot BEFORE Telegram has to say no (a bot that ignores them is answered with `429 retry after N`, and one that keeps
//! ignoring that is limited for longer and longer). What Telegram documents (Bot FAQ, «My bot is hitting limits»):
//!   - in ONE chat, no more than about one message per second (a short burst is tolerated, a long one is not);
//!   - in a GROUP or CHANNEL, no more than 20 messages per minute;
//!   - in bulk, no more than about 30 messages per second across different chats.
//! Every send (`sendMessage`, `sendDocument`, `editMessageText`, `pinChatMessage`) first RESERVES a slot here. A reservation is a point in time: the call
//! sleeps until it, so a loop over fifty people or ten order files is spread out instead of fired at once. When Telegram answers 429 anyway, the whole bot
//! stops sending until the time it named has passed (`block_for`) and the call is repeated.
//!
//! The time is a parameter (`reserve(chat, now)`), so the rules are tested without sleeping.

use std::{
    collections::{HashMap, VecDeque},
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};

/// at least this long between two messages of one chat (a little over Telegram's one second)
pub const CHAT_GAP: Duration = Duration::from_millis(1100);
/// a file takes longer to receive and counts for more: keep a wider gap after it
pub const DOCUMENT_GAP: Duration = Duration::from_millis(2500);
/// groups and channels: messages per minute (Telegram's 20, with one to spare)
pub const GROUP_PER_MINUTE: usize = 19;
/// across all chats: messages in any one second (Telegram's about 30, with room to spare)
pub const GLOBAL_PER_SECOND: usize = 20;
/// the longest wait for one slot that is still worth sleeping for; beyond it the call is dropped with a message (a person is not left staring at a hung bot)
pub const MAX_WAIT: Duration = Duration::from_secs(90);

#[derive(Default)]
struct State {
    /// when each chat may next be written to
    chat_free_at: HashMap<i64, Instant>,
    /// the reserved times of each group chat (kept for a minute)
    group: HashMap<i64, VecDeque<Instant>>,
    /// every reserved time (kept for a second)
    all: VecDeque<Instant>,
    /// Telegram said «wait» (429): nothing is sent before this
    blocked_until: Option<Instant>,
}

#[derive(Default)]
pub struct Pacer {
    st: Mutex<State>,
}

/// a group, supergroup or channel id is negative; a private chat's is the person's own (positive) id
pub fn is_group(chat: i64) -> bool {
    chat < 0
}

impl Pacer {
    pub fn new() -> Pacer {
        Pacer::default()
    }

    /// Reserve the earliest slot at or after `now` for a message to `chat` that needs `gap` before the next one in that chat. Returns how long to wait.
    pub fn reserve(&self, chat: i64, now: Instant, gap: Duration) -> Duration {
        let mut s = self.st.lock().unwrap();
        let mut t = now;
        if let Some(b) = s.blocked_until {
            if b > t {
                t = b;
            } else {
                s.blocked_until = None;
            }
        }
        if let Some(f) = s.chat_free_at.get(&chat) {
            t = t.max(*f);
        }
        if is_group(chat) {
            let q = s.group.entry(chat).or_default();
            while q.front().map(|x| t.saturating_duration_since(*x) >= Duration::from_secs(60)).unwrap_or(false) {
                q.pop_front();
            }
            // the (n-th from last) reservation must be a minute behind this one
            if q.len() >= GROUP_PER_MINUTE {
                t = t.max(q[q.len() - GROUP_PER_MINUTE] + Duration::from_secs(60));
            }
        }
        // across chats: not more than GLOBAL_PER_SECOND reservations within a second of this one, either side
        let near = |x: &Instant, t: Instant| (if *x > t { *x - t } else { t - *x }) < Duration::from_secs(1);
        while s.all.iter().filter(|x| near(x, t)).count() >= GLOBAL_PER_SECOND {
            let first = s.all.iter().filter(|x| near(x, t)).min().copied().unwrap_or(t);
            t = first + Duration::from_secs(1);
        }
        s.all.push_back(t);
        while s.all.front().map(|x| now.saturating_duration_since(*x) > Duration::from_secs(5)).unwrap_or(false) {
            s.all.pop_front();
        }
        if is_group(chat) {
            s.group.entry(chat).or_default().push_back(t);
        }
        s.chat_free_at.insert(chat, t + gap);
        // forget chats that have been free for a while (the map must not grow with every person who ever wrote)
        if s.chat_free_at.len() > 2000 {
            s.chat_free_at.retain(|_, f| *f + Duration::from_secs(60) > now);
            s.group.retain(|_, q| q.back().map(|x| *x + Duration::from_secs(60) > now).unwrap_or(false));
        }
        t.saturating_duration_since(now)
    }

    /// Telegram answered 429: nothing is sent for `d` (the later of this and what was already blocked)
    pub fn block_for(&self, d: Duration, now: Instant) {
        let mut s = self.st.lock().unwrap();
        let until = now + d;
        if s.blocked_until.map(|b| b < until).unwrap_or(true) {
            s.blocked_until = Some(until);
        }
    }
}

/// the ONE pacer of this process: the bot makes several `Tg` clients (updates, backup source, outbox) but they all speak as the same bot, so they share it
pub fn global() -> &'static Pacer {
    static P: OnceLock<Pacer> = OnceLock::new();
    P.get_or_init(Pacer::new)
}

/// `retry_after` seconds from a Telegram error answer (`parameters.retry_after`), when it is a 429
pub fn retry_after(answer: &serde_json::Value) -> Option<u64> {
    if answer["error_code"].as_i64() != Some(429) {
        return None;
    }
    Some(answer["parameters"]["retry_after"].as_u64().unwrap_or(5).clamp(1, 3600))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const MSG: Duration = CHAT_GAP;

    #[test]
    fn one_chat_gets_about_a_message_a_second() {
        let p = Pacer::new();
        let t0 = Instant::now();
        assert_eq!(p.reserve(7, t0, MSG), Duration::ZERO);
        assert_eq!(p.reserve(7, t0, MSG), MSG);
        assert_eq!(p.reserve(7, t0, MSG), MSG * 2);
        // a later call, after the chat has rested, goes at once
        assert_eq!(p.reserve(7, t0 + Duration::from_secs(60), MSG), Duration::ZERO);
    }

    #[test]
    fn another_chat_does_not_wait_for_the_first() {
        let p = Pacer::new();
        let t0 = Instant::now();
        p.reserve(1, t0, MSG);
        p.reserve(1, t0, MSG);
        assert_eq!(p.reserve(2, t0, MSG), Duration::ZERO);
    }

    #[test]
    fn a_file_leaves_a_wider_gap() {
        let p = Pacer::new();
        let t0 = Instant::now();
        p.reserve(5, t0, DOCUMENT_GAP);
        assert_eq!(p.reserve(5, t0, MSG), DOCUMENT_GAP);
    }

    #[test]
    fn a_group_gets_at_most_twenty_a_minute() {
        let p = Pacer::new();
        let t0 = Instant::now();
        let mut last = Duration::ZERO;
        for _ in 0..40 {
            last = p.reserve(-100123, t0, MSG);
        }
        // forty messages cannot all fit in the first minute: the later ones are pushed past it, and never faster than 19 in any minute
        assert!(last >= Duration::from_secs(60), "the 40th message waits into the next minute: {last:?}");
        let q = p.st.lock().unwrap().group.get(&-100123).cloned().unwrap();
        for w in q.iter() {
            let inside = q.iter().filter(|x| **x >= *w && **x < *w + Duration::from_secs(60)).count();
            assert!(inside <= GROUP_PER_MINUTE, "{inside} in one minute");
        }
        // a private chat has no such per-minute budget (only the one-a-second rule)
        let p2 = Pacer::new();
        let mut waited = Duration::ZERO;
        for _ in 0..30 {
            waited = p2.reserve(42, t0, MSG);
        }
        assert!(waited < Duration::from_secs(40), "{waited:?}");
    }

    #[test]
    fn a_broadcast_to_many_people_is_spread_over_seconds() {
        let p = Pacer::new();
        let t0 = Instant::now();
        let waits: Vec<Duration> = (1..=100).map(|u| p.reserve(u, t0, MSG)).collect();
        // never more than GLOBAL_PER_SECOND slots inside any one second
        for w in &waits {
            let inside = waits.iter().filter(|x| **x >= *w && **x < *w + Duration::from_secs(1)).count();
            assert!(inside <= GLOBAL_PER_SECOND, "{inside} within a second");
        }
        assert!(*waits.last().unwrap() >= Duration::from_secs(4), "a hundred people take several seconds");
    }

    #[test]
    fn after_a_429_nothing_is_sent_until_the_time_telegram_named() {
        let p = Pacer::new();
        let t0 = Instant::now();
        p.block_for(Duration::from_secs(30), t0);
        assert_eq!(p.reserve(1, t0, MSG), Duration::from_secs(30));
        assert!(p.reserve(2, t0 + Duration::from_secs(1), MSG) >= Duration::from_secs(29), "another chat waits too");
        // a shorter block never shortens a longer one
        p.block_for(Duration::from_secs(5), t0);
        assert!(p.reserve(3, t0, MSG) >= Duration::from_secs(30));
        // and it ends
        assert_eq!(p.reserve(99, t0 + Duration::from_secs(120), MSG), Duration::ZERO);
    }

    #[test]
    fn only_a_429_has_a_retry_time() {
        assert_eq!(retry_after(&json!({ "ok": false, "error_code": 429, "parameters": { "retry_after": 17 } })), Some(17));
        assert_eq!(retry_after(&json!({ "ok": false, "error_code": 429 })), Some(5));
        assert_eq!(retry_after(&json!({ "ok": false, "error_code": 400, "parameters": { "retry_after": 17 } })), None);
        assert_eq!(retry_after(&json!({ "ok": false, "error_code": 429, "parameters": { "retry_after": 999999 } })), Some(3600));
    }
}

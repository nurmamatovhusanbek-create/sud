//! Each person's notification inbox: the short «what happened to you» lines the Mini App shows under the bell (the admin approved your request, a company was taken off
//! the watch list, a refresh finished…). The same events also go to the chat as a message; this is the list that stays in the app.
//!
//! * **At most five per person.** A sixth pushes the oldest out: only the newest stay, the rest are forgotten.
//! * **One tick until read, two after.** A notice is unread (one tick) until the person opens the list and the page says it was shown (`mark_read`): then it is read (two ticks).
//! * **In memory.** Like the access requests and the link queue it is not written anywhere: a restart of the bot empties the inbox (the chat messages remain).

use serde::Serialize;
use std::collections::HashMap;

pub const MAX_PER_PERSON: usize = 5;
/// people with an inbox at most (the access list is small; this only keeps a bug from growing the map)
const MAX_PEOPLE: usize = 1000;
const TEXT_MAX: usize = 220;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Notice {
    /// grows with time (it starts at the clock, in milliseconds), so a restart never hands out an id an old page has already marked read
    pub id: u64,
    /// epoch seconds
    pub at: i64,
    /// what happened: the page picks the little picture from it
    pub kind: String,
    /// plain text (no markup), Latin
    pub text: String,
    /// the company it is about, "" when none (the page opens it on a press)
    pub tin: String,
    pub read: bool,
}

#[derive(Default)]
pub struct Notices {
    next: u64,
    by: HashMap<i64, Vec<Notice>>,
}

impl Notices {
    /// a new notice for a person; the oldest one goes when there are more than `MAX_PER_PERSON`. Returns its id (0 = nothing was stored).
    pub fn push(&mut self, user: i64, kind: &str, text: &str, tin: &str, now: i64) -> u64 {
        if user <= 0 {
            return 0;
        }
        if !self.by.contains_key(&user) && self.by.len() >= MAX_PEOPLE {
            return 0;
        }
        self.next = (self.next + 1).max(now.max(0) as u64 * 1000);
        let id = self.next;
        let text: String = text.chars().filter(|c| !c.is_control()).take(TEXT_MAX).collect();
        let tin = if tin.len() == 9 && tin.bytes().all(|b| b.is_ascii_digit()) { tin.to_string() } else { String::new() };
        let list = self.by.entry(user).or_default();
        list.push(Notice { id, at: now, kind: kind.to_string(), text, tin, read: false });
        while list.len() > MAX_PER_PERSON {
            list.remove(0);
        }
        id
    }

    /// the person's notices, the newest first
    pub fn list(&self, user: i64) -> Vec<Notice> {
        self.by.get(&user).map(|l| l.iter().rev().cloned().collect()).unwrap_or_default()
    }

    pub fn unread(&self, user: i64) -> usize {
        self.by.get(&user).map(|l| l.iter().filter(|n| !n.read).count()).unwrap_or(0)
    }

    /// the person has seen the notices up to and including `upto`: they are read now (one that arrived after is still unread). Returns how many changed.
    pub fn mark_read(&mut self, user: i64, upto: u64) -> usize {
        let mut changed = 0;
        if let Some(l) = self.by.get_mut(&user) {
            for n in l.iter_mut().filter(|n| !n.read && n.id <= upto) {
                n.read = true;
                changed += 1;
            }
        }
        changed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_five_newest_stay_and_the_rest_are_forgotten() {
        let mut n = Notices::default();
        for i in 0..8 {
            n.push(7, "watch_approved", &format!("n{i}"), "", 100 + i);
        }
        let l = n.list(7);
        assert_eq!(l.len(), MAX_PER_PERSON);
        assert_eq!(l.iter().map(|x| x.text.as_str()).collect::<Vec<_>>(), ["n7", "n6", "n5", "n4", "n3"], "newest first; n0..n2 are gone");
        assert_eq!(n.list(8).len(), 0, "another person has their own list");
    }

    #[test]
    fn a_notice_is_unread_until_the_page_says_it_was_shown_then_read_and_a_later_one_is_unread() {
        let mut n = Notices::default();
        let a = n.push(7, "watch_approved", "a", "", 100);
        let b = n.push(7, "watch_removed", "b", "207275139", 101);
        assert_eq!(n.unread(7), 2);
        assert!(n.list(7).iter().all(|x| !x.read));
        assert_eq!(n.mark_read(7, b), 2);
        assert_eq!(n.unread(7), 0);
        assert!(n.list(7).iter().all(|x| x.read));
        // one that arrives after the page looked is not marked by that look
        let c = n.push(7, "watch_failed", "c", "", 102);
        assert_eq!(n.mark_read(7, b), 0);
        assert_eq!(n.unread(7), 1);
        assert!(c > b && b > a, "ids grow");
        assert_eq!(n.mark_read(7, c), 1);
        // reading someone else's list changes nothing of yours
        assert_eq!(n.mark_read(8, c), 0);
    }

    #[test]
    fn ids_start_at_the_clock_so_a_restart_never_reuses_one_an_old_page_marked_read() {
        let mut first = Notices::default();
        let old = first.push(7, "x", "a", "", 1_000_000);
        let mut after_restart = Notices::default();
        let newer = after_restart.push(7, "x", "b", "", 1_000_060);
        assert!(newer > old);
    }

    #[test]
    fn text_is_clean_and_cut_a_stir_must_be_nine_digits_and_nobody_is_not_a_person() {
        let mut n = Notices::default();
        assert_eq!(n.push(0, "x", "no one", "", 1), 0);
        assert_eq!(n.push(-5, "x", "no one", "", 1), 0);
        n.push(7, "x", &format!("a\nb\u{7}{}", "z".repeat(500)), "12345", 1);
        let l = n.list(7);
        assert_eq!(l[0].text.chars().count(), TEXT_MAX);
        assert!(!l[0].text.contains('\n'));
        assert_eq!(l[0].tin, "", "a malformed STIR is dropped");
        n.push(7, "x", "ok", "207275139", 2);
        assert_eq!(n.list(7)[0].tin, "207275139");
    }
}

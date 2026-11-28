//! Who may use the bot, and what each person may do.
//!
//! * The ADMIN (`ADMIN_ID`, 1668239329 unless the environment says otherwise) can do everything and is the only one who can change anyone's access.
//! * People listed in `ALLOWED_USER_IDS` (the older way) keep full access until the admin gives them an entry of their own.
//! * Everyone else is a stranger: they can ask for access (the admin gets a message with buttons), nothing more. A BLOCKED person gets no answer at all.
//!
//! Access is a set of FEATURES (`Feat`), one bit each, so the admin gives a person exactly the functions they need.
//!
//! WHERE THE LIST LIVES. The bot's host loses its disk at every restart and the bot must not write to the backup channel, so the list is kept like the
//! reminder settings: in the message pinned in the ADMIN's own chat with the bot (see `prefs.rs`: its second line, «kirish kodi»). Nothing else stores it;
//! if that message is lost the list is empty again and only the admin (and the environment's people) get in.

use serde::Serialize;

/// the admin when `ADMIN_ID` is not set
pub const DEFAULT_ADMIN: i64 = 1_668_239_329;

/// at most this many entries (the pinned message holds ~4000 characters)
pub const MAX_MEMBERS: usize = 70;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Feat {
    /// companies, their numbers and the overview
    Companies = 1,
    /// court cases and the search
    Cases = 2,
    /// bills (to'lovlar)
    Bills = 4,
    /// the hearings list
    Hearings = 8,
    /// the court orders list
    Orders = 16,
    /// getting an order's PDF in the chat
    Files = 32,
    /// asking the app to download or refresh something (work on the owner's computer)
    Ask = 64,
    /// reminder messages and their settings
    Remind = 128,
}

pub struct FeatInfo {
    pub feat: Feat,
    /// the key the Mini App uses
    pub key: &'static str,
    pub label: &'static str,
    pub hint: &'static str,
}

pub const FEATS: [FeatInfo; 8] = [
    FeatInfo { feat: Feat::Companies, key: "companies", label: "Kompaniyalar", hint: "kompaniyalar, STIR, umumiy koʻrinish" },
    FeatInfo { feat: Feat::Cases, key: "cases", label: "Ishlar", hint: "sud ishlari va qidiruv" },
    FeatInfo { feat: Feat::Bills, key: "bills", label: "Toʻlovlar", hint: "kvitansiyalar va summalar" },
    FeatInfo { feat: Feat::Hearings, key: "hearings", label: "Majlislar", hint: "yaqin sud majlislari" },
    FeatInfo { feat: Feat::Orders, key: "orders", label: "Qarorlar", hint: "sud qarorlari roʻyxati" },
    FeatInfo { feat: Feat::Files, key: "files", label: "Qaror fayllari", hint: "qaror PDF faylini chatga olish" },
    FeatInfo { feat: Feat::Ask, key: "ask", label: "Ilovadan soʻrash", hint: "qaror yuklash, kompaniyani yangilash (egasining kompyuterida ish)" },
    FeatInfo { feat: Feat::Remind, key: "remind", label: "Eslatmalar", hint: "ertalabki va kechki majlis xabarlari" },
];

pub const ALL: u32 = 255;
/// «faqat koʻrish»: look things up, no files, no work for the app, no reminders
pub const VIEW: u32 = Feat::Companies as u32 | Feat::Cases as u32 | Feat::Hearings as u32 | Feat::Orders as u32;

pub fn feat_of_key(k: &str) -> Option<Feat> {
    FEATS.iter().find(|f| f.key == k).map(|f| f.feat)
}

pub fn feat_of_bit(b: u32) -> Option<&'static FeatInfo> {
    FEATS.iter().find(|f| f.feat as u32 == b)
}

/// what a person is
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Admin,
    /// has an entry (or is on the environment's list)
    Member,
    Blocked,
    Stranger,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Access {
    pub id: i64,
    pub role: Role,
    pub feats: u32,
}

impl Access {
    pub fn can(&self, f: Feat) -> bool {
        self.feats & f as u32 != 0
    }
    pub fn is_admin(&self) -> bool {
        self.role == Role::Admin
    }
    /// may use the bot at all
    pub fn member(&self) -> bool {
        matches!(self.role, Role::Admin | Role::Member)
    }
    /// does the search hit of this kind («company», «bill», «case») show to this person
    pub fn sees_hit(&self, kind: &str) -> bool {
        match kind {
            "company" => self.can(Feat::Companies),
            "bill" => self.can(Feat::Bills),
            _ => self.can(Feat::Cases),
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Member {
    pub id: i64,
    pub feats: u32,
    pub blocked: bool,
    /// a short name to recognise them by (Latin letters, digits, `_`)
    pub name: String,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Acl {
    pub members: Vec<Member>,
}

/// a name that is safe inside the code: letters, digits, `_` `.` `-`, 14 characters at most
pub fn clean_name(s: &str) -> String {
    let lat = crate::translit::to_latin(s);
    let mut out = String::new();
    for c in lat.chars() {
        if out.chars().count() >= 14 {
            break;
        }
        if c.is_ascii_alphanumeric() || matches!(c, '.' | '-') {
            out.push(c);
        } else if c == ' ' || c == '_' {
            if !out.ends_with('_') && !out.is_empty() {
                out.push('_');
            }
        }
    }
    out.trim_end_matches('_').to_string()
}

impl Acl {
    pub fn get(&self, id: i64) -> Option<&Member> {
        self.members.iter().find(|m| m.id == id)
    }

    /// the line kept in the admin's pinned message: `id:feats:b:name;id:feats:b:name`
    pub fn code(&self) -> String {
        self.members.iter().map(|m| format!("{}:{}:{}:{}", m.id, m.feats, u8::from(m.blocked), m.name)).collect::<Vec<_>>().join(";")
    }

    pub fn parse(code: &str) -> Acl {
        let mut members: Vec<Member> = Vec::new();
        for part in code.trim().split(';') {
            let f: Vec<&str> = part.split(':').collect();
            let (Some(id), Some(feats), Some(b)) = (f.first().and_then(|x| x.parse::<i64>().ok()), f.get(1).and_then(|x| x.parse::<u32>().ok()), f.get(2)) else { continue };
            if id <= 0 || members.iter().any(|m| m.id == id) {
                continue;
            }
            members.push(Member { id, feats: feats & ALL, blocked: *b == "1", name: clean_name(f.get(3).copied().unwrap_or("")) });
            if members.len() >= MAX_MEMBERS {
                break;
            }
        }
        Acl { members }
    }

    /// give someone exactly these features (adds them when new, keeps the name they already have unless a new one is given). Err when the list is full.
    pub fn set(&mut self, id: i64, feats: u32, name: &str) -> Result<(), String> {
        let name = clean_name(name);
        if let Some(m) = self.members.iter_mut().find(|m| m.id == id) {
            m.feats = feats & ALL;
            m.blocked = false;
            if !name.is_empty() {
                m.name = name;
            }
            return Ok(());
        }
        if self.members.len() >= MAX_MEMBERS {
            return Err(format!("Roʻyxat toʻla ({MAX_MEMBERS} kishi). Keraksizini oʻchiring."));
        }
        self.members.push(Member { id, feats: feats & ALL, blocked: false, name });
        Ok(())
    }

    /// turn one feature on or off
    pub fn toggle(&mut self, id: i64, feat: u32) -> bool {
        match self.members.iter_mut().find(|m| m.id == id) {
            Some(m) if feat != 0 && feat & ALL == feat => {
                m.feats ^= feat;
                true
            }
            _ => false,
        }
    }

    pub fn set_blocked(&mut self, id: i64, blocked: bool, name: &str) -> Result<(), String> {
        if self.get(id).is_none() {
            self.set(id, 0, name)?;
        }
        if let Some(m) = self.members.iter_mut().find(|m| m.id == id) {
            m.blocked = blocked;
        }
        Ok(())
    }

    pub fn remove(&mut self, id: i64) -> bool {
        let n = self.members.len();
        self.members.retain(|m| m.id != id);
        self.members.len() != n
    }
}

/// What a person is and may do: the admin everything; an entry overrides the environment's list; the environment's people get everything; the rest nothing.
pub fn resolve(id: i64, admin: i64, env_allowed: &[i64], acl: &Acl) -> Access {
    if id == admin {
        return Access { id, role: Role::Admin, feats: ALL };
    }
    match acl.get(id) {
        Some(m) if m.blocked => Access { id, role: Role::Blocked, feats: 0 },
        Some(m) => Access { id, role: Role::Member, feats: m.feats },
        None if env_allowed.contains(&id) => Access { id, role: Role::Member, feats: ALL },
        None => Access { id, role: Role::Stranger, feats: 0 },
    }
}

/// a person who asked for access and has not been answered
#[derive(Clone, Debug, PartialEq)]
pub struct Request {
    pub id: i64,
    pub name: String,
    pub username: String,
    pub at: i64,
}

pub const MAX_REQUESTS: usize = 40;

/// the words for a role, as the panels show it
pub fn role_word(a: &Access, in_env: bool) -> &'static str {
    match a.role {
        Role::Admin => "Admin",
        Role::Blocked => "Bloklangan",
        Role::Member if a.feats == ALL => {
            if in_env {
                "Toʻliq (Render roʻyxati)"
            } else {
                "Toʻliq"
            }
        }
        Role::Member if a.feats == 0 => "Hech narsa ochilmagan",
        Role::Member => "Cheklangan",
        Role::Stranger => "Ruxsatsiz",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ADMIN: i64 = 1_668_239_329;

    #[test]
    fn the_admin_can_do_everything_and_cannot_be_locked_out() {
        let mut acl = Acl::default();
        acl.set_blocked(ADMIN, true, "x").unwrap(); // even a block entry changes nothing for the admin
        let a = resolve(ADMIN, ADMIN, &[], &acl);
        assert!(a.is_admin() && a.member() && a.feats == ALL);
        assert!(FEATS.iter().all(|f| a.can(f.feat)));
    }

    #[test]
    fn strangers_get_nothing_the_environment_list_gets_everything_and_an_entry_overrides_it() {
        let mut acl = Acl::default();
        assert_eq!(resolve(5, ADMIN, &[], &acl).role, Role::Stranger);
        assert!(!resolve(5, ADMIN, &[], &acl).member());
        assert_eq!(resolve(5, ADMIN, &[5], &acl).feats, ALL); // the older way keeps working
        acl.set(5, VIEW, "Ali").unwrap();
        let a = resolve(5, ADMIN, &[5], &acl);
        assert!(a.can(Feat::Hearings) && a.can(Feat::Orders) && !a.can(Feat::Files) && !a.can(Feat::Ask) && !a.can(Feat::Bills) && !a.can(Feat::Remind), "{a:?}");
        acl.set_blocked(5, true, "").unwrap();
        let b = resolve(5, ADMIN, &[5], &acl);
        assert_eq!((b.role, b.member(), b.feats), (Role::Blocked, false, 0));
    }

    #[test]
    fn the_code_reads_back_exactly_and_nonsense_is_ignored() {
        let mut acl = Acl::default();
        acl.set(11, VIEW, "Ali Valiyev").unwrap();
        acl.set(22, ALL, "").unwrap();
        acl.set_blocked(33, true, "Oʻktam").unwrap();
        let code = acl.code();
        assert!(!code.contains(' ') && !code.contains('\n'), "{code}");
        assert_eq!(Acl::parse(&code), acl);
        assert_eq!(Acl::parse("").members.len(), 0);
        assert_eq!(Acl::parse("x:y:z;;5:999:0:A;-4:1:0:n;5:1:0:dup").members, vec![Member { id: 5, feats: 999 & ALL, blocked: false, name: "A".into() }]);
    }

    #[test]
    fn features_are_toggled_one_at_a_time_and_unknown_bits_are_refused() {
        let mut acl = Acl::default();
        acl.set(7, VIEW, "").unwrap();
        assert!(acl.toggle(7, Feat::Files as u32));
        assert!(Acl { members: acl.members.clone() }.get(7).unwrap().feats & Feat::Files as u32 != 0);
        assert!(acl.toggle(7, Feat::Files as u32));
        assert_eq!(acl.get(7).unwrap().feats, VIEW);
        assert!(!acl.toggle(7, 0) && !acl.toggle(7, 256) && !acl.toggle(8, 1));
        assert!(acl.remove(7) && !acl.remove(7));
    }

    #[test]
    fn names_are_made_safe_and_the_list_is_capped() {
        assert_eq!(clean_name("Ali  Valiyev; drop:table"), "Ali_Valiyev_dr");
        assert_eq!(clean_name("Оʻктам"), "Oktam");
        assert_eq!(clean_name("  "), "");
        let mut acl = Acl::default();
        for i in 1..=MAX_MEMBERS as i64 {
            acl.set(i, VIEW, "").unwrap();
        }
        assert!(acl.set(999, VIEW, "").is_err());
        assert!(acl.set(1, ALL, "").is_ok()); // changing an existing one still works when full
    }

    #[test]
    fn search_hits_follow_the_features() {
        let a = Access { id: 1, role: Role::Member, feats: Feat::Companies as u32 };
        assert!(a.sees_hit("company") && !a.sees_hit("bill") && !a.sees_hit("case"));
    }
}

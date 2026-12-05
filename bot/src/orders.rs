//! Court orders in the bot («Qarorlar»): the decisions the operator downloaded in the app (public.sud.uz) travel in the backup as `orders:<yy>` records and
//! `pdf:<id>` files. The bot never goes to public.sud.uz (its firewall refuses scripts); it only reads what the backup holds, and sends a PDF to the
//! chat by opening its piece in memory, so nothing is written to the host's disk.
//!
//! A line of `orders:<yy>`: `[id, case number, instance, result, court, judge, category, pdf id, file name, size, court type, saved at (ms)]`; saved at 0 =
//! the order is known but its PDF was never downloaded (it has no `pdf:<id>` file). A line `["k", case number, checked at (ms)]` says the case was checked and
//! nothing was published. Older backups hold downloaded orders only (saved at above 0).

use crate::format::esc;
use serde_json::{json, Value};
use std::sync::Arc;

#[derive(Debug, Clone, PartialEq)]
pub struct Order {
    pub id: String,
    pub case: String,
    pub instance: Arc<str>,
    pub result: Arc<str>,
    pub court: Arc<str>,
    pub judge: Arc<str>,
    pub category: Arc<str>,
    pub pdf_id: String,
    pub pdf_name: String,
    pub size: u64,
    /// the PDF is in the backup (`pdf:<id>`); false = found, not downloaded
    pub saved: bool,
    /// ECONOMIC | CIVIL | ADMINISTRATIVE | CRIMINAL, as the app stored it
    pub court_type: Arc<str>,
    /// when the PDF was saved on the computer (ms); 0 = not downloaded
    pub saved_at: i64,
    /// the parties of the order's case (the app's «Tomonlar» job: `parties:<yy>` buckets); empty when the app has not looked at the case
    pub parties: Parties,
}

/// The parties of a case, shared by every order of that case (one copy, not one per order); empty = the app has not looked at the case
pub type Parties = std::sync::Arc<Vec<Party>>;

/// the shared empty list (an order of a case nobody looked at holds a pointer to it, not an allocation of its own)
pub fn no_parties() -> Parties {
    static EMPTY: std::sync::OnceLock<Parties> = std::sync::OnceLock::new();
    EMPTY.get_or_init(Default::default).clone()
}

/// One party of a case. `tin` is empty when no company could be chosen (`conf` says why: `ambiguous` / `none`) or the party is a person.
#[derive(Debug, Clone, PartialEq)]
pub struct Party {
    /// plaintiff | defendant | third
    pub role: String,
    pub name: String,
    pub tin: String,
    /// exact | partial | ambiguous | none | given | known | empty
    pub conf: String,
    /// company | person | other
    pub kind: String,
}

/// the parties of one `parties:<yy>` bucket: normalised case number → its parties (a line is `[case, court, looked at, [[role, name, STIR, conf, kind, source, orginfo name]]]`; a damaged one is skipped)
pub fn parse_parties(bytes: &[u8]) -> Vec<(String, Parties)> {
    String::from_utf8_lossy(bytes)
        .lines()
        .filter_map(|l| serde_json::from_str::<Vec<Value>>(l).ok())
        .filter_map(|r| {
            let case = norm(r.first()?.as_str()?);
            let ps: Vec<Party> = r
                .get(3)?
                .as_array()?
                .iter()
                .filter_map(|p| {
                    let p = p.as_array()?;
                    let party = Party { role: text(p, 0), name: text(p, 1), tin: text(p, 2), conf: text(p, 3), kind: text(p, 4) };
                    (!party.name.is_empty() && matches!(party.role.as_str(), "plaintiff" | "defendant" | "third") && (party.tin.is_empty() || (party.tin.len() == 9 && party.tin.chars().all(|c| c.is_ascii_digit())))).then_some(party)
                })
                .collect();
            (!case.is_empty() && !ps.is_empty()).then_some((case, Parties::new(ps)))
        })
        .collect()
}

/// a name in the one spelling the search compares: Latin, lower case, letters and digits only, one space between words («"ИПОТЕКА БАНК" АЖ» and «Ipoteka bank AJ» meet)
pub fn fold_name(s: &str) -> String {
    crate::translit::to_latin(s)
        .to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// does this party match what the person typed or picked: a nine-digit STIR exactly, or the words of a name (three letters at least)
pub fn party_matches(p: &Party, want: &str) -> bool {
    let w = want.trim();
    if w.len() == 9 && w.chars().all(|c| c.is_ascii_digit()) {
        return p.tin == w;
    }
    let f = fold_name(w);
    f.chars().count() >= 3 && fold_name(&p.name).contains(&f)
}

pub fn role_word(r: &str) -> &'static str {
    match r {
        "plaintiff" => "Daʼvogar",
        "defendant" => "Javobgar",
        _ => "Uchinchi shaxs",
    }
}

/// «Daʼvogar: X (STIR …) · Javobgar: Y»: the STIR when one was found («≈» when it rests on a part of the name); a name with none is just the name: nothing is said about what is not known
pub fn party_line(parties: &[Party], max: usize) -> String {
    let short = |s: &str| -> String { if s.chars().count() > 50 { format!("{}…", s.chars().take(49).collect::<String>()) } else { s.to_string() } };
    let mut bits: Vec<String> = parties
        .iter()
        .take(max)
        .map(|p| {
            // a STIR that rests on a weaker claim than the exact name (part of the name, the brand word, a liquidated registration) carries «≈»: never shown as certain
            let weak = matches!(p.conf.as_str(), "partial" | "brand" | "liquidated");
            let tail = if !p.tin.is_empty() { format!(" (STIR {}{})", p.tin, if weak { " ≈" } else { "" }) } else { String::new() };
            format!("{}: {}{}", role_word(&p.role), esc(&short(&crate::translit::to_latin(&p.name))), tail)
        })
        .collect();
    if parties.len() > max {
        bits.push(format!("+{}", parties.len() - max));
    }
    bits.join(" · ")
}

/// The parties the Qarorlar filter offers: companies and bodies (not people), one entry per STIR (or per name when there is none), with the number of ORDERS they appear in.
/// `value` is what the filter sends back (the STIR, else the name); the commonest first.
pub fn party_values<'a>(orders: impl Iterator<Item = &'a Order>, n: usize) -> Vec<(String, String, String, usize)> {
    let mut seen: std::collections::HashMap<String, (String, String, String, usize)> = std::collections::HashMap::new();
    for o in orders {
        let mut once = std::collections::HashSet::new();
        for p in o.parties.iter() {
            if p.kind == "person" {
                continue;
            }
            let key = if p.tin.is_empty() { format!("n:{}", fold_name(&p.name)) } else { format!("t:{}", p.tin) };
            if once.insert(key.clone()) {
                let e = seen.entry(key).or_insert_with(|| (if p.tin.is_empty() { p.name.clone() } else { p.tin.clone() }, p.name.clone(), p.tin.clone(), 0));
                e.3 += 1;
            }
        }
    }
    let mut out: Vec<(String, String, String, usize)> = seen.into_values().collect();
    out.sort_by(|a, b| b.3.cmp(&a.3).then_with(|| a.1.cmp(&b.1)));
    out.truncate(n);
    out
}

fn text(v: &[Value], i: usize) -> String {
    v.get(i).and_then(Value::as_str).unwrap_or("").to_string()
}

/// the orders of one `orders:<yy>` bucket (a damaged line is skipped)
pub fn parse(bytes: &[u8]) -> Vec<Order> {
    let rows: Vec<Vec<Value>> = String::from_utf8_lossy(bytes).lines().filter_map(|l| serde_json::from_str::<Vec<Value>>(l).ok()).collect();
    // tombstones: ["x", pdf id, when, case]: an order the app removed because its file can never be downloaded; it is in no list any more
    let gone: std::collections::HashSet<String> = rows.iter().filter(|r| r.first().and_then(Value::as_str) == Some("x") && r.get(4).and_then(Value::as_i64) != Some(1)).filter_map(|r| r.get(1).and_then(Value::as_str)).map(str::to_lowercase).collect();
    // the courts, judges, categories, instances and results repeat across thousands of orders: one copy of each text
    let mut seen: std::collections::HashMap<String, Arc<str>> = std::collections::HashMap::new();
    let mut share = |r: &[Value], i: usize| -> Arc<str> {
        let t = r.get(i).and_then(Value::as_str).unwrap_or("");
        if let Some(a) = seen.get(t) {
            return a.clone();
        }
        let a: Arc<str> = Arc::from(t);
        seen.insert(t.to_string(), a.clone());
        a
    };
    rows.into_iter()
        .filter_map(|r| {
            let o = Order { id: text(&r, 0), case: text(&r, 1), instance: share(&r, 2), result: share(&r, 3), court: share(&r, 4), judge: share(&r, 5), category: share(&r, 6), pdf_id: text(&r, 7), pdf_name: text(&r, 8), size: r.get(9).and_then(Value::as_u64).unwrap_or(0), saved: r.get(11).and_then(Value::as_i64).unwrap_or(1) > 0, court_type: share(&r, 10), saved_at: r.get(11).and_then(Value::as_i64).unwrap_or(0).max(0) , parties: no_parties() };
            (!o.id.is_empty() && is_pdf_id(&o.pdf_id) && !o.case.is_empty() && !gone.contains(&o.pdf_id.to_lowercase())).then_some(o)
        })
        .collect()
}

/// the cases of an `orders:<yy>` bucket that were checked and have no order: case number → when it was checked (ms)
pub fn parse_checks(bytes: &[u8]) -> Vec<(String, i64)> {
    String::from_utf8_lossy(bytes)
        .lines()
        .filter_map(|l| serde_json::from_str::<Vec<Value>>(l).ok())
        .filter(|r| r.first().and_then(Value::as_str) == Some("k"))
        .filter_map(|r| Some((r.get(1)?.as_str()?.to_string(), r.get(2)?.as_i64()?)))
        .collect()
}

/// an order file's id as the app writes it (a uuid, or `old-<court>-<key>`): the only shapes that may name a bucket
pub fn is_pdf_id(s: &str) -> bool {
    (4..=80).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// the registration year (two digits) of a case number: «2-1004-2603/8020» → 26; None when the number does not say
pub fn year_of(case: &str) -> Option<u32> {
    let mut it = case.split('-');
    let (a, b, c) = (it.next()?, it.next()?, it.next()?);
    if !a.bytes().all(|x| x.is_ascii_digit()) || !b.bytes().all(|x| x.is_ascii_digit()) || a.is_empty() || b.is_empty() {
        return None;
    }
    let ym = c.split('/').next()?;
    (ym.len() == 4 && ym.bytes().all(|x| x.is_ascii_digit())).then(|| ym[..2].parse().ok()).flatten()
}

/// cases compare case- and space-insensitively
/// a company the PUBLISHED ORDERS name as a party (the app's «Tomonlar» job): the Kompaniyalar tab lists them next to the watched companies, so the bot can help with ANY company that
/// is in a court order, not only the few the app scrapes. EVERY figure is a count of ORDERS (live cases are the app's business, not the bot's): `orders` = `plaintiff + defendant + third`,
/// each order counted once, in the company's role in it (plaintiff first, then defendant, then third party, when a company is on both sides of one order)
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PartyCompany {
    pub tin: String,
    /// the name the courts wrote most often
    pub name: String,
    pub orders: usize,
    pub plaintiff: usize,
    pub defendant: usize,
    pub third: usize,
}

/// a STIR the app is sure of (the court gave it, one of its own companies, or the exact name on orginfo): the only kind that makes a party «this company»
pub fn is_sure(conf: &str) -> bool {
    matches!(conf, "exact" | "given" | "known" | "manual")
}

/// the company's one role in this order (plaintiff, else defendant, else third party), by a sure STIR; None when the order does not name it
pub fn role_in(o: &Order, tin: &str) -> Option<&'static str> {
    let mut role = None;
    for p in o.parties.iter().filter(|p| p.tin == tin && is_sure(&p.conf)) {
        match p.role.as_str() {
            "plaintiff" => return Some("plaintiff"),
            "defendant" => role = Some("defendant"),
            _ => role = role.or(Some("third")),
        }
    }
    role
}

/// every company with a sure STIR among the parties of the orders, the busiest first
pub fn party_companies(all: &[Order]) -> Vec<PartyCompany> {
    use std::collections::{BTreeMap, BTreeSet};
    #[derive(Default)]
    struct Acc {
        names: BTreeMap<String, usize>,
        by_role: [BTreeSet<String>; 3],
    }
    let mut by: BTreeMap<String, Acc> = BTreeMap::new();
    for o in all {
        let tins: BTreeSet<&str> = o.parties.iter().filter(|p| p.kind == "company" && p.tin.len() == 9 && is_sure(&p.conf)).map(|p| p.tin.as_str()).collect();
        for tin in tins {
            let Some(role) = role_in(o, tin) else { continue };
            let a = by.entry(tin.to_string()).or_default();
            for p in o.parties.iter().filter(|p| p.tin == tin && !p.name.trim().is_empty()) {
                *a.names.entry(p.name.trim().to_string()).or_default() += 1;
            }
            a.by_role[match role { "plaintiff" => 0, "defendant" => 1, _ => 2 }].insert(o.id.clone());
        }
    }
    let mut out: Vec<PartyCompany> = by
        .into_iter()
        .map(|(tin, a)| {
            let (plaintiff, defendant, third) = (a.by_role[0].len(), a.by_role[1].len(), a.by_role[2].len());
            PartyCompany { name: a.names.iter().max_by(|x, y| x.1.cmp(y.1).then(y.0.cmp(x.0))).map(|(n, _)| n.clone()).unwrap_or_default(), tin, orders: plaintiff + defendant + third, plaintiff, defendant, third }
        })
        .collect();
    out.sort_by(|a, b| b.orders.cmp(&a.orders).then(a.tin.cmp(&b.tin)));
    out
}

pub fn norm(case: &str) -> String {
    case.split_whitespace().collect::<String>().to_uppercase()
}

pub fn instance_word(i: &str) -> &str {
    match i.to_uppercase().as_str() {
        "FIRST" => "Birinchi instansiya",
        "APPEAL" => "Apellyatsiya",
        "CASSATION" => "Kassatsiya",
        "CASSATION_REPEATED" => "Takroriy kassatsiya",
        "INSPECTION" | "SUPERVISION" => "Taftish",
        _ => "Qaror",
    }
}

pub fn instance_rank(i: &str) -> u8 {
    match i.to_uppercase().as_str() {
        "FIRST" => 0,
        "APPEAL" => 1,
        "CASSATION" => 2,
        "CASSATION_REPEATED" => 3,
        "INSPECTION" | "SUPERVISION" => 4,
        _ => 5,
    }
}

/// ONE outcome of an order, whatever the spelling it came in: `REFUSED`, `CASSATION_REFUSED`, «Даъво рад этилди» and «rad etildi» are all «rad etildi». The word is shown, the tone
/// colours it (the Mini App's status kinds: `done` green, `bad` rose, `hold` half-filled blue, `live` blue ring, `void` grey), and the key is what the Qarorlar filter sends back.
/// The instance (kassatsiya, apellyatsiya) is NOT part of the outcome: the order shows it on its own.
#[derive(Debug, PartialEq, Eq)]
pub struct Outcome {
    pub key: &'static str,
    pub word: &'static str,
    pub tone: &'static str,
}

pub const OUTCOMES: [Outcome; 10] = [
    Outcome { key: "fulfilled", word: "Qanoatlantirildi", tone: "done" },
    Outcome { key: "partial", word: "Qisman qanoatlantirildi", tone: "hold" },
    Outcome { key: "rejected", word: "Rad etildi", tone: "bad" },
    Outcome { key: "unchanged", word: "Oʻzgarishsiz qoldirildi", tone: "void" },
    Outcome { key: "changed", word: "Oʻzgartirildi", tone: "live" },
    Outcome { key: "cancelled", word: "Bekor qilindi", tone: "void" },
    Outcome { key: "returned", word: "Qaytarildi", tone: "void" },
    Outcome { key: "unconsidered", word: "Koʻrmasdan qoldirildi", tone: "void" },
    Outcome { key: "joined", word: "Birlashtirildi", tone: "void" },
    Outcome { key: "ended", word: "Tugatildi", tone: "void" },
];

/// The outcome a result stands for, from the site's enum (`FULFILLED`, `CASSATION_UNCHANGED`) or from the court's own words in either script («Даъво рад этилди»); None for a
/// value nobody has taught us (it is then shown as it is). The same rules, in the same order, as the Mini App's `core/outcome.js` (both are tested against one table).
pub fn outcome(r: &str) -> Option<&'static Outcome> {
    let t = crate::translit::to_latin(r).to_lowercase().replace('_', " ");
    if t.trim().is_empty() {
        return None;
    }
    let has = |s: &str| t.contains(s);
    let key = if has("qisman") || has("partial") {
        "partial"
    } else if has("qanoatlantirilma") || has("not satisf") || has("not fulfil") || has("rad et") || has("rad qil") || has("refus") || has("reject") || has("dismiss") {
        "rejected"
    } else if has("qanoatlantir") || has("fulfil") || has("satisf") {
        "fulfilled"
    } else if has("zgarishsiz") || has("unchanged") {
        "unchanged"
    } else if has("zgartir") || has("changed") {
        "changed"
    } else if has("bekor") || has("cancel") {
        "cancelled"
    } else if has("qaytar") || has("return") {
        "returned"
    } else if has("rmasdan") || has("unconsidered") {
        "unconsidered"
    } else if has("birlashtir") || has("joined") {
        "joined"
    } else if has("tugat") || has("ended") || has("terminat") || has("stopped") {
        "ended"
    } else {
        return None;
    };
    OUTCOMES.iter().find(|o| o.key == key)
}

/// the court's decision, in words: the outcome's one word when it is a known outcome; an unknown value is put together word by word (never shown in English)
pub fn result_word(r: &str) -> String {
    if let Some(o) = outcome(r) {
        return o.word.to_string();
    }
    match r.to_uppercase().as_str() {
        "FULFILLED" => "qanoatlantirildi".into(),
        "PARTIALLY_FULFILLED" => "qisman qanoatlantirildi".into(),
        "REFUSED" => "rad etildi".into(),
        "RETURNED" => "qaytarildi".into(),
        "UNCONSIDERED" => "koʻrmasdan qoldirildi".into(),
        "CASE_ENDED" => "tugatildi".into(),
        "CASSATION_UNCHANGED" => "kassatsiya: oʻzgarishsiz qoldirildi".into(),
        "APPEAL_UNCHANGED" => "apellyatsiya: oʻzgarishsiz qoldirildi".into(),
        "JOINED_TO_OTHER_CASE" => "boshqa ish bilan birlashtirildi".into(),
        "" => String::new(),
        other => {
            let words: Vec<String> = other
                .to_lowercase()
                .split('_')
                .filter(|w| !w.is_empty())
                .map(|w| match w {
                    "cassation" => "kassatsiya",
                    "appeal" => "apellyatsiya",
                    "unchanged" => "oʻzgarishsiz",
                    "changed" => "oʻzgartirildi",
                    "cancelled" | "canceled" => "bekor qilindi",
                    "joined" => "birlashtirildi",
                    "other" => "boshqa",
                    "case" => "ish",
                    "partially" => "qisman",
                    "ended" => "tugatildi",
                    "returned" => "qaytarildi",
                    "refused" | "rejected" | "dismissed" => "rad etildi",
                    "accepted" | "approved" | "satisfied" => "qabul qilindi",
                    "terminated" | "stopped" => "tugatildi",
                    "left" | "without" => "",
                    "fulfilled" => "qanoatlantirildi",
                    "to" | "of" | "the" => "",
                    x => x,
                }.to_string())
                .filter(|w| !w.is_empty())
                .collect();
            let joined = words.join(" ");
            let mut cs = joined.chars();
            cs.next().map_or(String::new(), |f| f.to_uppercase().collect::<String>() + cs.as_str())
        }
    }
}

/// an order as the Mini App reads it (camelCase, the words already in Uzbek)
pub fn to_json(o: &Order) -> Value {
    json!({
        "id": o.id, "caseNumber": o.case, "instance": o.instance, "instanceWord": instance_word(&o.instance), "result": o.result, "resultWord": result_word(&o.result), "resultKey": outcome(&o.result).map_or("", |g| g.key), "resultTone": outcome(&o.result).map_or("void", |g| g.tone),
        "court": o.court, "judge": o.judge, "category": o.category, "courtType": o.court_type.to_lowercase(), "pdfId": o.pdf_id, "name": file_name(o),
        "size": o.size, "sizeLabel": size_label(o.size), "saved": o.saved, "savedAt": o.saved_at,
        "parties": o.parties.iter().map(|p| json!({ "role": p.role, "roleWord": role_word(&p.role), "name": p.name, "tin": p.tin, "conf": p.conf, "kind": p.kind })).collect::<Vec<_>>(),
    })
}

/// what the Qarorlar tab filters by
#[derive(Debug, Default, Clone)]
pub struct Query {
    /// a case number (any part), or a word of the court, the judge or the category
    pub q: String,
    /// economic | civil | administrative | criminal
    pub court: String,
    /// an outcome key (`rejected`, `fulfilled` …: `outcome`), or the result as stored (`REFUSED`), case-insensitive
    pub result: String,
    /// Some(true) = downloaded only, Some(false) = not downloaded only
    pub saved: Option<bool>,
    /// the case's registration year, two digits
    pub year: Option<u32>,
    /// first | appeal | cassation | …: the instance enum as stored, case-insensitive
    pub instance: String,
    /// only orders of these cases (normalised numbers): one company's cases
    pub cases: Option<std::collections::HashSet<String>>,
    /// one named court («Toshkent shahar iqtisodiy sudi»), the whole name, case-insensitive: the app's «Sud» filter
    pub court_name: String,
    /// one category (the site's own kind of claim), the whole name
    pub category: String,
    /// one judge, the whole name
    pub judge: String,
    /// a party of the order's case: a nine-digit STIR, or the words of a name (the app's «Tomonlar»)
    pub party: String,
}

fn same(a: &str, b: &str) -> bool {
    a.trim().to_lowercase() == b.trim().to_lowercase()
}

/// The most common values of a text field with their counts, spelling kept from the first one seen (`Toshkent` and `toshkent` are one value); blank ones are left
/// out; the commonest first, equal counts in alphabetical order; at most `n`. For the choice lists of the Qarorlar filters.
pub fn top_values<'a>(values: impl Iterator<Item = &'a str>, n: usize) -> Vec<(String, usize)> {
    let mut seen: std::collections::HashMap<String, (String, usize)> = std::collections::HashMap::new();
    for v in values {
        let t = v.trim();
        if t.is_empty() {
            continue;
        }
        seen.entry(t.to_lowercase()).or_insert_with(|| (t.to_string(), 0)).1 += 1;
    }
    let mut out: Vec<(String, usize)> = seen.into_values().collect();
    out.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    out.truncate(n);
    out
}

impl Query {
    pub fn matches(&self, o: &Order) -> bool {
        if !self.court.is_empty() && !o.court_type.eq_ignore_ascii_case(&self.court) {
            return false;
        }
        // the filter sends an outcome key («rejected»: every spelling of «rad etildi»); a raw value as stored still works (an old link)
        if !self.result.is_empty() && !(outcome(&o.result).is_some_and(|g| g.key.eq_ignore_ascii_case(&self.result)) || o.result.eq_ignore_ascii_case(&self.result)) {
            return false;
        }
        if !self.instance.is_empty() && !o.instance.eq_ignore_ascii_case(&self.instance) {
            return false;
        }
        if self.cases.as_ref().is_some_and(|c| !c.contains(&norm(&o.case))) {
            return false;
        }
        if (!self.court_name.is_empty() && !same(&o.court, &self.court_name)) || (!self.category.is_empty() && !same(&o.category, &self.category)) || (!self.judge.is_empty() && !same(&o.judge, &self.judge)) {
            return false;
        }
        if !self.party.is_empty() && !o.parties.iter().any(|p| party_matches(p, &self.party)) {
            return false;
        }
        if self.saved.is_some_and(|s| s != o.saved) || self.year.is_some_and(|y| year_of(&o.case) != Some(y)) {
            return false;
        }
        let q = self.q.trim().to_lowercase();
        q.is_empty() || o.case.to_lowercase().contains(&q) || crate::translit::to_latin(&format!("{} {} {}", o.court, o.judge, o.category)).to_lowercase().contains(&crate::translit::to_latin(&q).to_lowercase()) || o.parties.iter().any(|p| party_matches(p, &self.q))
    }
}

/// the line for a case with no order: checked (when) or never checked
pub fn none_text(title: &str, checked_ms: Option<i64>) -> String {
    match checked_ms {
        Some(ms) => format!("📄 {title}: <b>qaror eʼlon qilinmagan</b>\n<i>Ilova {} da tekshirgan. Sud qarorni keyinroq eʼlon qilishi mumkin.</i>", crate::chat::dmy_ms(ms)),
        None => format!("📄 {title}: qaror maʼlumoti yoʻq.\n<i>Ish hali tekshirilmagan yoki qarorlar ilovada yuklanmagan. Ilovada ishning «Qarorlar» tugmasini bosing, soʻng zaxira oling.</i>"),
    }
}

/// «412 KB», «1,3 MB»
pub fn size_label(bytes: u64) -> String {
    if bytes >= 1024 * 1024 {
        format!("{:.1} MB", bytes as f64 / 1_048_576.0).replace('.', ",")
    } else {
        format!("{} KB", (bytes / 1024).max(1))
    }
}

/// a company's orders: the newest case number first, and inside a case its instances in their natural order
pub fn newest_case_first(mut v: Vec<Order>) -> Vec<Order> {
    v.sort_by(|a, b| b.case.cmp(&a.case).then(instance_rank(&a.instance).cmp(&instance_rank(&b.instance))).then(a.id.cmp(&b.id)));
    v
}

/// the same case's orders, first instance first
pub fn sorted(mut v: Vec<Order>) -> Vec<Order> {
    v.sort_by(|a, b| a.case.cmp(&b.case).then(instance_rank(&a.instance).cmp(&instance_rank(&b.instance))).then(a.id.cmp(&b.id)));
    v
}

fn line(o: &Order, label: &str, with_case: bool) -> String {
    let mut out = String::new();
    if with_case {
        out.push_str(&format!("<code>{}</code>\n", esc(&o.case)));
    }
    let r = result_word(&o.result);
    out.push_str(&format!("<b>{}</b>{}\n", esc(label), if r.is_empty() { String::new() } else { format!(" · {}", esc(&r)) }));
    let who = [&*o.court, &*o.judge].iter().filter(|s| !s.is_empty()).map(|s| esc(s)).collect::<Vec<_>>().join(" · ");
    if !who.is_empty() {
        out.push_str(&format!("{who}\n"));
    }
    if !o.category.is_empty() {
        out.push_str(&format!("<i>{}</i>\n", esc(&o.category)));
    }
    if !o.parties.is_empty() {
        out.push_str(&format!("{}\n", party_line(&o.parties, 3)));
    }
    if !o.saved {
        out.push_str("⏳ <i>PDF hali yuklanmagan</i>\n");
    }
    out
}

/// the message for a case (`title` = the case number) or a company's list; at most `max` orders are listed
pub fn list_text(title: &str, orders: &[Order], with_case: bool, max: usize) -> String {
    let saved = orders.iter().filter(|o| o.saved).count();
    let mut out = if saved == orders.len() {
        format!("📄 <b>Qarorlar</b> · {title}\n<b>{}</b> ta yuklangan\n", orders.len())
    } else {
        format!("📄 <b>Qarorlar</b> · {title}\n<b>{}</b> ta qaror: {} ta yuklangan, {} ta yuklanmagan\n", orders.len(), saved, orders.len() - saved)
    };
    for (i, o) in orders.iter().enumerate().take(max) {
        out.push('\n');
        out.push_str(&line(o, &label_of(orders, i), with_case));
    }
    if orders.len() > max {
        out.push_str(&format!("\n…yana <b>{}</b> ta. Aniq ishni yozing: <code>/orders ish raqami</code>\n", orders.len() - max));
    }
    out
}

/// «Apellyatsiya», or «Apellyatsiya 2» when the same case has several orders of that instance (the order within its case and instance, 1-based)
fn label_of(orders: &[Order], at: usize) -> String {
    let o = &orders[at];
    let same = |x: &&Order| x.case == o.case && instance_rank(&x.instance) == instance_rank(&o.instance);
    let total = orders.iter().filter(same).count();
    if total < 2 {
        return instance_word(&o.instance).to_string();
    }
    let n = orders[..=at].iter().filter(same).count();
    format!("{} {n}", instance_word(&o.instance))
}

/// one button per order (at most `max`): its PDF, or «Yuklash» (ask the app to download it) when the PDF was never downloaded. A case has one order per
/// instance (first, appeal, cassation, …), sometimes several in one instance.
pub fn keyboard(orders: &[Order], max: usize) -> Value {
    let rows: Vec<Value> = (0..orders.len().min(max))
        .map(|i| {
            let o = &orders[i];
            if !o.saved {
                let label = if orders.iter().any(|x| x.case != o.case) { format!("⬇️ {} · {} · yuklash", o.case, label_of(orders, i)) } else { format!("⬇️ {} · yuklash", label_of(orders, i)) };
                return json!([{ "text": label, "callback_data": format!("d:{}", o.pdf_id) }]);
            }
            let label = if orders.iter().any(|x| x.case != o.case) { format!("📄 {} · {}", o.case, label_of(orders, i)) } else { format!("📄 {} · {}", label_of(orders, i), size_label(o.size)) };
            json!([{ "text": label, "callback_data": format!("o:{}", o.pdf_id) }])
        })
        .collect();
    json!({ "inline_keyboard": rows })
}

/// the file name the person gets: under the CASE NUMBER («2-1004-2603-8020-Birinchi instansiya.pdf»), never the court's own name (a uuid-like or Russian
/// scan name tells nothing); no case number → the court's name, else «qaror»; always ends in `.pdf`, no path or quote characters
pub fn file_name(o: &Order) -> String {
    let case = o.case.trim().replace('/', "-");
    let base = if !case.is_empty() { format!("{case}-{}", instance_word(&o.instance)) } else if !o.pdf_name.trim().is_empty() { o.pdf_name.trim().to_string() } else { "qaror".to_string() };
    let clean: String = base.chars().map(|c| if c.is_control() || matches!(c, '"' | '\\' | '/' | ':' | '*' | '?' | '<' | '>' | '|') { '_' } else { c }).collect();
    let clean = clean.trim().to_string();
    if clean.to_lowercase().ends_with(".pdf") { clean } else { format!("{clean}.pdf") }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn o(id: &str, case: &str, inst: &str, result: &str) -> Order {
        Order { id: id.into(), case: case.into(), instance: inst.into(), result: result.into(), court: "Andijon iqtisodiy sudi".into(), judge: "J. J.".into(), category: "Qarz".into(), pdf_id: format!("pdf-{id}"), pdf_name: "qaror.pdf".into(), size: 412 * 1024, saved: true, court_type: "ECONOMIC".into(), saved_at: 1, parties: no_parties() }
    }

    #[test]
    fn parties_parse_and_match_by_stir_or_by_name_in_either_script() {
        let text = concat!(
            r#"["2-1004-2503/8020","economic",1700000000000,[["plaintiff","«ИПОТЕКА БАНК» АЖ","202858483","exact","company","orginfo","IPOTEKA BANK AJ"],["defendant","KARIMOV A.","","","person","",""],["foo","BAD ROLE","","","",""]]]"#, "\n",
            r#"["2-1004-2503/8021","economic",1,[["defendant","X MCHJ","12345","","company","",""]]]"#, "\n", // a STIR that is not nine digits drops the party, and a case with none left is no line
            "not json\n",
        );
        let v = parse_parties(text.as_bytes());
        assert_eq!(v.len(), 1);
        assert_eq!(v[0].0, norm("2-1004-2503/8020"));
        assert_eq!(v[0].1.len(), 2);
        let bank = &v[0].1[0];
        assert!(party_matches(bank, "202858483") && !party_matches(bank, "202858484"));
        assert!(party_matches(bank, "ipoteka bank") && party_matches(bank, "Ипотека банк") && party_matches(bank, "«IPOTEKA»"));
        assert!(!party_matches(bank, "ip") && !party_matches(bank, "anor bank"), "two letters mean nothing; another bank is not this one");
    }

    #[test]
    fn the_filter_and_the_search_box_use_the_parties_and_the_choice_list_skips_people() {
        let mut a = o("1", "2-1004-2503/8020", "FIRST", "FULFILLED");
        a.parties = Parties::new(vec![
            Party { role: "plaintiff".into(), name: "IPOTEKA BANK AJ".into(), tin: "202858483".into(), conf: "exact".into(), kind: "company".into() },
            Party { role: "defendant".into(), name: "KARIMOV A.".into(), tin: String::new(), conf: String::new(), kind: "person".into() },
        ]);
        let mut b = o("2", "2-1004-2503/8020", "APPEAL", "REFUSED");
        b.parties = a.parties.clone();
        let c = o("3", "2-1004-2503/8021", "FIRST", "FULFILLED"); // not looked at
        let q = Query { party: "202858483".into(), ..Query::default() };
        assert!(q.matches(&a) && q.matches(&b) && !q.matches(&c));
        assert!(Query { q: "ipoteka".into(), ..Query::default() }.matches(&a));
        assert!(!Query { q: "ipoteka".into(), ..Query::default() }.matches(&c));
        let v = party_values([&a, &b, &c].into_iter(), 10);
        assert_eq!(v, vec![("202858483".to_string(), "IPOTEKA BANK AJ".to_string(), "202858483".to_string(), 2)], "one entry per company, counted in orders; the person is not offered");
        // the chat line: roles, the STIR when there is one, the names in Latin; a name with no STIR is just the name (no «?», nothing is said about what is not known)
        let line = party_line(&[Party { role: "plaintiff".into(), name: "«ИПОТЕКА БАНК» АЖ".into(), tin: "202858483".into(), conf: "exact".into(), kind: "company".into() }, Party { role: "defendant".into(), name: "ULTRA MAX MCHJ".into(), tin: String::new(), conf: "none".into(), kind: "company".into() }, Party { role: "defendant".into(), name: "KARIMOV A.".into(), tin: String::new(), conf: String::new(), kind: "person".into() }], 2);
        assert!(line.contains("Daʼvogar: ") && line.contains("(STIR 202858483)") && line.contains("Javobgar: ULTRA MAX MCHJ") && !line.contains('?') && line.ends_with("+1"), "{line}");
        // a STIR that rests on a weaker claim (part of the name, the brand word, a liquidated registration) is marked «≈», an exact one is not
        for conf in ["partial", "brand", "liquidated"] {
            let weak = party_line(&[Party { role: "defendant".into(), name: "PROKAB TRADE".into(), tin: "300000009".into(), conf: conf.into(), kind: "company".into() }], 2);
            assert!(weak.contains("(STIR 300000009 ≈)"), "{conf}: {weak}");
        }
    }

    #[test]
    fn lines_parse_and_a_damaged_or_unsafe_one_is_dropped() {
        let ok = r#"["o1","2-1004-2603/8020","FIRST","FULFILLED","Sud","J","Qarz","11111111-2222-3333-4444-555555555555","qaror.pdf",421888,"ECONOMIC",1700000000000]"#;
        let text = format!("{ok}\nnot json\n[\"x\"]\n[\"o2\",\"2-1004-2603/8021\",\"FIRST\",\"\",\"\",\"\",\"\",\"../etc\",\"\",1,\"\",0]\n");
        let v = parse(text.as_bytes());
        assert_eq!(v.len(), 1, "{v:?}");
        assert_eq!((v[0].case.as_str(), v[0].size, v[0].pdf_id.as_str()), ("2-1004-2603/8020", 421888, "11111111-2222-3333-4444-555555555555"));
        assert!(is_pdf_id("old-civil-123") && !is_pdf_id("a/b") && !is_pdf_id("..") && !is_pdf_id("a:b") && !is_pdf_id(""));
    }

    #[test]
    fn the_year_comes_from_the_number_as_the_app_computes_it() {
        assert_eq!(year_of("2-1004-2603/8020"), Some(26));
        assert_eq!(year_of("4-1001-2218/44965"), Some(22));
        assert_eq!(year_of("5-2001-2102/901"), Some(21));
        for bad in ["", "abc", "2-1004/8020", "2-1004-26/1", "x-1004-2603/1", "2-1004-26a3/1"] {
            assert_eq!(year_of(bad), None, "{bad}");
        }
        assert_eq!(norm(" 2-1004-2603 / 8020 "), "2-1004-2603/8020");
    }

    /// ONE table of spellings and the outcome each is, shared with the Mini App (`bot/static/js/core/outcome.js`, tested in `src/lib/__tests__/bot-miniapp-outcome.test.ts`)
    pub const OUTCOME_TABLE: &str = include_str!("../tests/fixtures/outcomes.json");

    #[test]
    fn every_spelling_of_a_result_is_one_outcome() {
        let table: serde_json::Value = serde_json::from_str(OUTCOME_TABLE).unwrap();
        for (key, spellings) in table.as_object().unwrap() {
            for s in spellings.as_array().unwrap() {
                let s = s.as_str().unwrap();
                assert_eq!(outcome(s).map(|o| o.key), if key == "none" { None } else { Some(key.as_str()) }, "{s:?} should be {key}");
            }
        }
        // the word and the colour belong to the outcome, not to the spelling
        assert_eq!(outcome("Даъво рад этилди").map(|o| (o.word, o.tone)), Some(("Rad etildi", "bad")));
        assert_eq!(outcome("REFUSED"), outcome("рад этилди"));
    }

    #[test]
    fn the_filter_takes_an_outcome_key_and_still_an_old_raw_value() {
        let a = o("1", "2-1-25/1", "FIRST", "REFUSED");
        let b = o("2", "2-1-25/2", "FIRST", "Даъво рад этилди");
        let c = o("3", "2-1-25/3", "APPEAL", "FULFILLED");
        let q = |r: &str| Query { result: r.into(), ..Default::default() };
        assert!(q("rejected").matches(&a) && q("rejected").matches(&b) && !q("rejected").matches(&c));
        assert!(q("REFUSED").matches(&a) && !q("REFUSED").matches(&b), "a raw value as stored still works");
    }

    #[test]
    fn words_and_sizes() {
        assert_eq!(instance_word("FIRST"), "Birinchi instansiya");
        assert_eq!(instance_word("inspection"), "Taftish");
        assert_eq!(instance_word("???"), "Qaror");
        assert_eq!(result_word("PARTIALLY_FULFILLED"), "Qisman qanoatlantirildi");
        assert_eq!(result_word("CASSATION_REJECTED"), "Rad etildi", "the instance is shown on its own, not inside the outcome");
        assert_eq!(result_word("REJECTED"), "Rad etildi");
        assert_eq!(result_word("SOMETHING_ODD"), "Something odd", "an unknown word is left as it is (first letter capital)");
        assert_eq!(result_word("CASSATION_UNCHANGED"), "Oʻzgarishsiz qoldirildi");
        assert_eq!(result_word("JOINED_TO_OTHER_CASE"), "Birlashtirildi");
        assert_eq!(result_word("CASSATION_CANCELLED"), "Bekor qilindi");
        assert_eq!(result_word(""), "");
        assert_eq!(size_label(412 * 1024), "412 KB");
        assert_eq!(size_label(10), "1 KB");
        assert_eq!(size_label(1_500_000), "1,4 MB");
    }

    #[test]
    fn the_list_names_instance_result_and_court_and_the_buttons_open_the_pdfs() {
        let v = sorted(vec![o("b", "2-1004-2603/8020", "APPEAL", "REFUSED"), o("a", "2-1004-2603/8020", "FIRST", "FULFILLED")]);
        assert_eq!(&*v[0].instance, "FIRST", "first instance first");
        let t = list_text("<code>2-1004-2603/8020</code>", &v, false, 10);
        assert!(t.contains("<b>2</b> ta yuklangan") && t.contains("<b>Birinchi instansiya</b> · Qanoatlantirildi") && t.contains("<b>Apellyatsiya</b> · Rad etildi") && t.contains("Andijon iqtisodiy sudi · J. J."), "{t}");
        let k = keyboard(&v, 10).to_string();
        assert!(k.contains("o:pdf-a") && k.contains("o:pdf-b") && k.contains("412 KB"), "{k}");
        for r in keyboard(&v, 10)["inline_keyboard"].as_array().unwrap() {
            assert!(r[0]["callback_data"].as_str().unwrap().len() <= 64);
        }
        // a long list is cut and says so; a name cannot break the message
        let many: Vec<Order> = (0..15).map(|i| o(&format!("{i:02}"), &format!("2-1004-2603/{i}"), "FIRST", "FULFILLED")).collect();
        let t = list_text("x", &many, true, 10);
        assert!(t.contains("yana <b>5</b> ta") && t.len() < 3900, "{}", t.len());
        let mut evil = o("e", "2-1004-2603/1", "FIRST", "FULFILLED");
        evil.court = "A & B <b>".into();
        assert!(list_text("x", &[evil], false, 10).contains("A &amp; B &lt;b&gt;"));
    }

    #[test]
    fn one_case_keeps_every_instance_and_several_orders_of_one_instance_are_told_apart() {
        // the same case number: first instance, two appeal orders, a cassation: four orders, four PDFs, none overwrites another
        let v = sorted(vec![
            o("d", "2-1004-2603/8020", "CASSATION", "REFUSED"),
            o("b", "2-1004-2603/8020", "APPEAL", "REFUSED"),
            o("c", "2-1004-2603/8020", "APPEAL", "FULFILLED"),
            o("a", "2-1004-2603/8020", "FIRST", "FULFILLED"),
            o("z", "2-1004-2603/8021", "FIRST", "FULFILLED"),
        ]);
        let mine: Vec<Order> = v.iter().filter(|x| x.case == "2-1004-2603/8020").cloned().collect();
        assert_eq!(mine.iter().map(|x| x.id.as_str()).collect::<Vec<_>>(), vec!["a", "b", "c", "d"]);
        let k = keyboard(&mine, 10);
        let labels: Vec<String> = k["inline_keyboard"].as_array().unwrap().iter().map(|r| r[0]["text"].as_str().unwrap().to_string()).collect();
        assert_eq!(labels, vec!["📄 Birinchi instansiya · 412 KB", "📄 Apellyatsiya 1 · 412 KB", "📄 Apellyatsiya 2 · 412 KB", "📄 Kassatsiya · 412 KB"]);
        let ids: Vec<&str> = k["inline_keyboard"].as_array().unwrap().iter().map(|r| r[0]["callback_data"].as_str().unwrap()).collect();
        assert_eq!(ids, vec!["o:pdf-a", "o:pdf-b", "o:pdf-c", "o:pdf-d"]);
        // a list over several cases names the case on each button, and each case keeps its own numbering
        let both = keyboard(&v, 10).to_string();
        assert!(both.contains("2-1004-2603/8021 · Birinchi instansiya") && both.contains("2-1004-2603/8020 · Apellyatsiya 2"), "{both}");
        let t = list_text("x", &mine, false, 10);
        assert!(t.contains("<b>Apellyatsiya 1</b> · Rad etildi") && t.contains("<b>Apellyatsiya 2</b> · Qanoatlantirildi"), "{t}");
    }

    #[test]
    fn the_file_name_is_the_case_number() {
        let mut x = o("a", "2-1004-2603/8020", "FIRST", "");
        // the court's own name is not used: the file is named after the case
        assert_eq!(file_name(&x), "2-1004-2603-8020-Birinchi instansiya.pdf");
        x.pdf_name = "  ../a\"b\\c.PDF ".into();
        assert_eq!(file_name(&x), "2-1004-2603-8020-Birinchi instansiya.pdf");
        x.instance = "APPEAL".into();
        assert_eq!(file_name(&x), "2-1004-2603-8020-Apellyatsiya.pdf");
        // no case number: the court's name (made safe), else «qaror»
        x.case = String::new();
        assert!(file_name(&x).ends_with(".PDF") && !file_name(&x).contains('/') && !file_name(&x).contains('"') && !file_name(&x).contains('\\'), "{}", file_name(&x));
        x.pdf_name = "noext".into();
        assert_eq!(file_name(&x), "noext.pdf");
        x.pdf_name = String::new();
        assert_eq!(file_name(&x), "qaror.pdf");
        // a case number with odd characters is made safe too
        x.case = "2-1/2:3*".into();
        assert!(!file_name(&x).contains(['/', ':', '*']));
    }

    fn order_of(id: &str, case: &str, parties: Vec<Party>) -> Order {
        Order { id: id.into(), case: case.into(), instance: "FIRST".into(), result: "".into(), court: "".into(), judge: "".into(), category: "".into(), pdf_id: String::new(), pdf_name: String::new(), size: 0, saved: false, court_type: "ECONOMIC".into(), saved_at: 0, parties: parties.into() }
    }
    fn party(role: &str, name: &str, tin: &str, conf: &str) -> Party {
        Party { role: role.into(), name: name.into(), tin: tin.into(), conf: conf.into(), kind: "company".into() }
    }

    #[test]
    fn a_company_known_from_the_orders_counts_orders_only_and_the_roles_add_up_to_them() {
        let bank = |role: &str| party(role, "ANOR BANK AJ", "202858483", "exact");
        let other = |role: &str| party(role, "ULTRA MAX MCHJ", "300000001", "exact");
        let all = vec![
            order_of("1", "2-1-2501/1", vec![bank("plaintiff"), other("defendant")]),
            order_of("2", "2-1-2501/1", vec![bank("plaintiff"), other("defendant")]), // the same case's second order: counted as an ORDER
            order_of("3", "2-1-2502/2", vec![other("plaintiff"), bank("defendant")]),
            order_of("4", "2-1-2503/3", vec![other("plaintiff"), bank("third")]),
            order_of("5", "2-1-2504/4", vec![bank("defendant"), bank("plaintiff"), other("defendant")]), // on both sides of one order: ONE order, as the plaintiff
            order_of("6", "2-1-2505/5", vec![party("defendant", "WEAK MCHJ", "202858483", "partial")]), // a weak match is never this company
        ];
        let l = party_companies(&all);
        let c = l.iter().find(|c| c.tin == "202858483").unwrap();
        assert_eq!((c.orders, c.plaintiff, c.defendant, c.third), (5, 3, 1, 1));
        assert_eq!(c.orders, c.plaintiff + c.defendant + c.third);
        for c in &l {
            assert_eq!(c.orders, c.plaintiff + c.defendant + c.third, "{c:?}");
        }
    }
}

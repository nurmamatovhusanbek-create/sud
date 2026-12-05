//! The profile of a judge or of a court, worked out from the orders the backup holds (nothing is asked from any site): how the claims were decided, per instance, per
//! kind of claim and per year, and how often a higher court left the decision as it was. Read-only over `Derived`; the same spelling in Latin and Cyrillic is one judge.

use crate::derived::{ComboIx, Derived};
use crate::orders::{self, Order};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum By {
    Judge,
    Court,
}

impl By {
    pub fn parse(s: &str) -> Option<By> {
        match s {
            "judge" => Some(By::Judge),
            "court" => Some(By::Court),
            _ => None,
        }
    }
    fn text<'a>(&self, c: &'a ComboIx) -> &'a str {
        match self {
            By::Judge => &c.judge_lc,
            By::Court => &c.court_lc,
        }
    }
    fn shown<'a>(&self, o: &'a Order) -> &'a str {
        match self {
            By::Judge => &o.judge,
            By::Court => &o.court,
        }
    }
}

/// how many of each kind of decision
#[derive(Default, Clone)]
struct Tally {
    total: usize,
    fulfilled: usize,
    partial: usize,
    rejected: usize,
}

impl Tally {
    fn add(&mut self, key: Option<&str>) {
        self.total += 1;
        match key {
            Some("fulfilled") => self.fulfilled += 1,
            Some("partial") => self.partial += 1,
            Some("rejected") => self.rejected += 1,
            _ => {}
        }
    }
    fn json(&self, label_key: &str, label: &str) -> Value {
        json!({ label_key: label, "total": self.total, "fulfilled": self.fulfilled, "partial": self.partial, "rejected": self.rejected })
    }
}

const TOP: usize = 8;

fn latin_key(s: &str) -> String {
    crate::translit::to_latin(s.trim()).to_lowercase()
}

fn top(map: HashMap<String, (String, Tally)>, label_key: &str) -> Vec<Value> {
    let mut v: Vec<(String, Tally)> = map.into_values().collect();
    v.sort_by(|a, b| b.1.total.cmp(&a.1.total).then_with(|| a.0.cmp(&b.0)));
    v.into_iter().take(TOP).map(|(l, t)| t.json(label_key, &l)).collect()
}

/// The profile of the judge (or court) the value names, or None when no order carries it.
pub fn profile(d: &Derived, by: By, value: &str) -> Option<Value> {
    let want = latin_key(value);
    if want.is_empty() {
        return None;
    }
    // a combination of court + judge + category is shared by many orders: the name is compared once per combination
    let mut seen: HashMap<*const ComboIx, bool> = HashMap::new();
    let mut rows: Vec<usize> = Vec::new();
    for (i, x) in d.ix.iter().enumerate() {
        let hit = *seen.entry(Arc::as_ptr(&x.combo)).or_insert_with(|| latin_key(by.text(&x.combo)) == want);
        if hit {
            rows.push(i);
        }
    }
    if rows.is_empty() {
        return None;
    }
    let shown = rows.iter().map(|i| by.shown(&d.orders[*i]).trim()).find(|s| !s.is_empty()).unwrap_or(value).to_string();

    let mut all = Tally::default();
    let mut outcomes: BTreeMap<&'static str, usize> = BTreeMap::new();
    let mut unknown = 0usize;
    let mut instances: BTreeMap<u8, (String, Tally)> = BTreeMap::new();
    let mut categories: HashMap<String, (String, Tally)> = HashMap::new();
    let mut years: BTreeMap<u32, Tally> = BTreeMap::new();
    let mut others: HashMap<String, (String, Tally)> = HashMap::new(); // the courts of a judge, the judges of a court
    let mut first_cases: HashMap<&str, ()> = HashMap::new(); // the cases this judge / court decided in the first instance (normalised numbers)
    for &i in &rows {
        let (o, x) = (&d.orders[i], &d.ix[i]);
        all.add(x.outcome);
        match x.outcome {
            Some(k) => *outcomes.entry(k).or_default() += 1,
            None => unknown += 1,
        }
        let rank = orders::instance_rank(&o.instance);
        instances.entry(rank).or_insert_with(|| (orders::instance_word(&o.instance).to_string(), Tally::default())).1.add(x.outcome);
        if rank == 0 {
            first_cases.insert(&x.case.norm, ());
            // the kinds of claim and the years are about the CLAIM: the first instance decides it, the higher ones decide whether that stands
            let cat = o.category.trim();
            if !cat.is_empty() {
                categories.entry(latin_key(cat)).or_insert_with(|| (cat.to_string(), Tally::default())).1.add(x.outcome);
            }
            if let Some(y) = x.year {
                years.entry(y).or_default().add(x.outcome);
            }
            let other = by_other(by, o);
            if !other.is_empty() {
                others.entry(latin_key(other)).or_insert_with(|| (other.to_string(), Tally::default())).1.add(x.outcome);
            }
        }
    }

    // what the higher courts did with the decisions this judge / court gave in the first instance: «oʻzgarishsiz» = it stood, «oʻzgartirildi» / «bekor» = it did not
    let mut appeal = [0usize; 3]; // upheld, reversed, other
    let mut cassation = [0usize; 3];
    for norm in first_cases.keys() {
        let Some(list) = d.by_case.get(*norm) else { continue };
        for &j in list {
            let slot = match orders::instance_rank(&d.orders[j].instance) {
                1 => &mut appeal,
                2 | 3 => &mut cassation,
                _ => continue,
            };
            match d.ix[j].outcome {
                Some("unchanged") => slot[0] += 1,
                Some("changed") | Some("cancelled") => slot[1] += 1,
                _ => slot[2] += 1,
            }
        }
    }
    let pair = |a: [usize; 3]| json!({ "upheld": a[0], "reversed": a[1], "other": a[2] });

    let outcome_list: Vec<Value> = {
        let mut v: Vec<(&&'static str, &usize)> = outcomes.iter().collect();
        v.sort_by(|a, b| b.1.cmp(a.1).then_with(|| a.0.cmp(b.0)));
        v.into_iter()
            .filter_map(|(k, n)| orders::OUTCOMES.iter().find(|o| o.key == *k).map(|o| json!({ "key": o.key, "word": o.word, "tone": o.tone, "count": n })))
            .collect()
    };
    Some(json!({
        "by": match by { By::Judge => "judge", By::Court => "court" },
        "value": shown,
        "total": all.total,
        "firstInstance": instances.get(&0).map_or(0, |(_, t)| t.total),
        "outcomes": outcome_list,
        "unknown": unknown,
        "instances": instances.into_values().map(|(w, t)| t.json("word", &w)).collect::<Vec<_>>(),
        "categories": top(categories, "value"),
        "years": years.into_iter().rev().take(6).map(|(y, t)| t.json("year", &y.to_string())).collect::<Vec<_>>(),
        "others": top(others, "value"),
        "appeal": pair(appeal),
        "cassation": pair(cassation),
    }))
}

/// One company's file across all the orders (a STIR the courts or the app are sure of): how it fared as plaintiff and as defendant (from ITS side: «won» = its claim was
/// satisfied as plaintiff, or refused as defendant), whom it sued and who sued it, and which of those are companies the backup scrapes («ours»). None when no order names it.
pub fn opponent(d: &Derived, tin: &str) -> Option<Value> {
    let rows: Vec<usize> = d.by_party_tin.get(tin)?.iter().copied().filter(|i| orders::role_in(&d.orders[*i], tin).is_some()).collect();
    if rows.is_empty() {
        return None;
    }
    #[derive(Default)]
    struct Side {
        cases: usize,
        won: usize,
        partial: usize,
        lost: usize,
    }
    let (mut plaintiff, mut defendant) = (Side::default(), Side::default());
    let mut names: HashMap<&str, usize> = HashMap::new();
    let mut cases: HashMap<&str, ()> = HashMap::new();
    // the other side of each case, once per case: key → (name, kind, tin, cases)
    let mut sued: HashMap<String, (String, String, String, usize)> = HashMap::new();
    let mut sued_by: HashMap<String, (String, String, String, usize)> = HashMap::new();
    let mut counted: HashMap<(&str, bool), ()> = HashMap::new();
    for &i in &rows {
        let (o, x) = (&d.orders[i], &d.ix[i]);
        let role = orders::role_in(o, tin).unwrap_or("third");
        for p in o.parties.iter().filter(|p| p.tin == tin && !p.name.trim().is_empty()) {
            *names.entry(p.name.trim()).or_default() += 1;
        }
        cases.insert(&x.case.norm, ());
        if role == "third" {
            continue;
        }
        // the case once, whatever number of instances (the claim is decided in the first instance)
        let plaintiff_side = role == "plaintiff";
        if counted.insert((&x.case.norm, plaintiff_side), ()).is_none() {
            let other_role = if plaintiff_side { "defendant" } else { "plaintiff" };
            let target = if plaintiff_side { &mut sued } else { &mut sued_by };
            let mut seen_here: HashMap<String, ()> = HashMap::new();
            for p in o.parties.iter().filter(|p| p.role == other_role && p.tin != tin && !p.name.trim().is_empty()) {
                let key = if p.tin.is_empty() { format!("n:{}", latin_key(&p.name)) } else { format!("t:{}", p.tin) };
                if seen_here.insert(key.clone(), ()).is_some() {
                    continue;
                }
                let e = target.entry(key).or_insert_with(|| (p.name.trim().to_string(), p.kind.clone(), if orders::is_sure(&p.conf) { p.tin.clone() } else { String::new() }, 0));
                e.3 += 1;
            }
        }
        if orders::instance_rank(&o.instance) == 0 {
            let side = if plaintiff_side { &mut plaintiff } else { &mut defendant };
            side.cases += 1;
            match (x.outcome, plaintiff_side) {
                (Some("fulfilled"), true) | (Some("rejected"), false) => side.won += 1,
                (Some("partial"), _) => side.partial += 1,
                (Some("rejected"), true) | (Some("fulfilled"), false) => side.lost += 1,
                _ => {}
            }
        }
    }
    let name = names.into_iter().max_by(|a, b| a.1.cmp(&b.1).then_with(|| b.0.cmp(a.0))).map(|(n, _)| n.to_string()).unwrap_or_default();
    let list = |m: HashMap<String, (String, String, String, usize)>| -> Vec<Value> {
        let mut v: Vec<(String, String, String, usize)> = m.into_values().collect();
        v.sort_by(|a, b| b.3.cmp(&a.3).then_with(|| a.0.cmp(&b.0)));
        v.into_iter().take(TOP).map(|(n, kind, t, c)| json!({ "name": n, "kind": kind, "tin": t, "cases": c, "ours": !t.is_empty() && d.company_by_tin.contains_key(&t) })).collect()
    };
    let side = |s: &Side| json!({ "cases": s.cases, "won": s.won, "partial": s.partial, "lost": s.lost });
    Some(json!({
        "tin": tin, "name": name, "orders": rows.len(), "cases": cases.len(),
        "asPlaintiff": side(&plaintiff), "asDefendant": side(&defendant),
        "sued": list(sued), "suedBy": list(sued_by),
    }))
}

/// a judge sits in courts, a court has judges
fn by_other(by: By, o: &Order) -> &str {
    match by {
        By::Judge => o.court.trim(),
        By::Court => o.judge.trim(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::orders::Party;

    #[allow(clippy::too_many_arguments)]
    fn order(id: &str, case: &str, instance: &str, result: &str, court: &str, judge: &str, category: &str) -> Order {
        Order {
            id: id.into(),
            case: case.into(),
            instance: instance.into(),
            result: result.into(),
            court: court.into(),
            judge: judge.into(),
            category: category.into(),
            pdf_id: format!("pdf-{id}"),
            pdf_name: String::new(),
            size: 1,
            saved: true,
            court_type: "ECONOMIC".into(),
            saved_at: 0,
            parties: std::sync::Arc::new(vec![Party { role: "plaintiff".into(), name: "A MCHJ".into(), tin: "200000001".into(), conf: "exact".into(), kind: "company".into() }]),
        }
    }

    fn d() -> Derived {
        let j = "Karimov Anvar";
        let all = vec![
            // Karimov decided five claims in the first instance: 2 satisfied, 1 partly, 2 refused (one of them in Cyrillic spelling of the judge)
            order("1", "4-1001-2601/1", "FIRST", "FULFILLED", "Toshkent sudi", j, "Qarz"),
            order("2", "4-1001-2601/2", "FIRST", "FULFILLED", "Toshkent sudi", j, "Qarz"),
            order("3", "4-1001-2601/3", "FIRST", "PARTIALLY_FULFILLED", "Toshkent sudi", j, "Qarz"),
            order("4", "4-1001-2601/4", "FIRST", "REFUSED", "Toshkent sudi", j, "Ijara"),
            order("5", "4-1001-2502/5", "FIRST", "Даъво рад этилди", "Toshkent sudi", "Каримов Анвар", "Ijara"),
            // what the appeal did: case 4 stood, case 1 was changed, case 5 cancelled; case 2 went to cassation and stood
            order("6", "4-1001-2601/4", "APPEAL", "APPEAL_UNCHANGED", "Toshkent apellyatsiya sudi", "Aliyev B", "Ijara"),
            order("7", "4-1001-2601/1", "APPEAL", "Oʻzgartirildi", "Toshkent apellyatsiya sudi", "Aliyev B", "Qarz"),
            order("8", "4-1001-2502/5", "APPEAL", "Bekor qilindi", "Toshkent apellyatsiya sudi", "Aliyev B", "Ijara"),
            order("9", "4-1001-2601/2", "CASSATION", "CASSATION_UNCHANGED", "Oliy sud", "Soliyev T", "Qarz"),
            // another judge
            order("10", "4-1001-2601/10", "FIRST", "FULFILLED", "Samarqand sudi", "Soliyev T", "Qarz"),
        ];
        Derived::build("g".into(), all, Vec::new(), Vec::new(), &|_, _| {})
    }

    fn n(v: &Value, k: &str) -> u64 {
        v[k].as_u64().unwrap_or_else(|| panic!("{k} in {v}"))
    }

    #[test]
    fn a_judge_profile_counts_the_claims_and_what_the_higher_courts_did() {
        let p = profile(&d(), By::Judge, "karimov anvar").unwrap();
        assert_eq!(p["value"], "Karimov Anvar");
        assert_eq!(n(&p, "total"), 5, "Latin and Cyrillic spellings are one judge");
        assert_eq!(n(&p, "firstInstance"), 5);
        let inst = &p["instances"][0];
        assert_eq!((n(inst, "fulfilled"), n(inst, "partial"), n(inst, "rejected")), (2, 1, 2));
        // years follow the case number: three of 2026, one of 2025 (+ the Cyrillic one, 2025)
        let y: Vec<(String, u64)> = p["years"].as_array().unwrap().iter().map(|r| (r["year"].as_str().unwrap().to_string(), n(r, "total"))).collect();
        assert_eq!(y, vec![("26".to_string(), 4), ("25".to_string(), 1)]);
        // kinds of claim, the commonest first
        assert_eq!(p["categories"][0]["value"], "Qarz");
        assert_eq!(n(&p["categories"][0], "total"), 3);
        assert_eq!(n(&p["categories"][0], "fulfilled"), 2);
        // higher courts: the appeal left case 4 as it was, changed case 1, cancelled case 5; cassation (of case 2) stood only for cases he decided
        assert_eq!((n(&p["appeal"], "upheld"), n(&p["appeal"], "reversed"), n(&p["appeal"], "other")), (1, 2, 0));
        assert_eq!((n(&p["cassation"], "upheld"), n(&p["cassation"], "reversed")), (1, 0));
        assert_eq!(p["others"][0]["value"], "Toshkent sudi");
    }

    fn opponent_orders() -> Derived {
        let party = |role: &str, name: &str, tin: &str, kind: &str| Party { role: role.into(), name: name.into(), tin: tin.into(), conf: if tin.is_empty() { "none".into() } else { "exact".into() }, kind: kind.into() };
        let mk = |id: &str, case: &str, inst: &str, result: &str, parties: Vec<Party>| {
            let mut o = order(id, case, inst, result, "Toshkent sudi", "Karimov Anvar", "Qarz");
            o.parties = std::sync::Arc::new(parties);
            o
        };
        let a = |role: &str| party(role, "A MCHJ", "200000001", "company");
        let b = |role: &str| party(role, "B MCHJ", "200000002", "company");
        let c = |role: &str| party(role, "C MCHJ", "200000003", "company");
        let all = vec![
            mk("1", "4-1001-2601/1", "FIRST", "FULFILLED", vec![a("plaintiff"), b("defendant")]), // A sued B and won
            mk("2", "4-1001-2601/2", "FIRST", "REFUSED", vec![a("plaintiff"), b("defendant")]), // A sued B and lost
            mk("3", "4-1001-2601/2", "APPEAL", "APPEAL_UNCHANGED", vec![a("plaintiff"), b("defendant")]), // the appeal of the same case: not a second case
            mk("4", "4-1001-2601/3", "FIRST", "REFUSED", vec![c("plaintiff"), a("defendant")]), // C sued A, refused: A won
            mk("5", "4-1001-2601/4", "FIRST", "FULFILLED", vec![c("plaintiff"), a("defendant"), party("defendant", "Karimov Anvar", "", "person")]), // C sued A and a person: A lost
            mk("6", "4-1001-2601/5", "FIRST", "FULFILLED", vec![b("plaintiff"), c("defendant")]), // does not involve A
        ];
        Derived::build("g".into(), all, vec![crate::domain::Company { tin: "200000003".into(), name: "C MCHJ".into(), ..Default::default() }], Vec::new(), &|_, _| {})
    }

    #[test]
    fn an_opponent_file_counts_each_case_once_from_the_companys_own_side() {
        let p = opponent(&opponent_orders(), "200000001").unwrap();
        assert_eq!(p["name"], "A MCHJ");
        assert_eq!((n(&p, "orders"), n(&p, "cases")), (5, 4));
        let (pl, df) = (&p["asPlaintiff"], &p["asDefendant"]);
        assert_eq!((n(pl, "cases"), n(pl, "won"), n(pl, "lost")), (2, 1, 1));
        assert_eq!((n(df, "cases"), n(df, "won"), n(df, "lost")), (2, 1, 1));
        // whom it sued: B in two cases (the appeal is the same case); who sued it: C in two cases, and the company C is one the backup holds
        assert_eq!((p["sued"][0]["name"].as_str(), n(&p["sued"][0], "cases")), (Some("B MCHJ"), 2));
        assert_eq!(p["sued"][0]["ours"], false);
        assert_eq!((p["suedBy"][0]["name"].as_str(), n(&p["suedBy"][0], "cases")), (Some("C MCHJ"), 2));
        assert_eq!(p["suedBy"][0]["ours"], true);
        assert!(opponent(&opponent_orders(), "999999999").is_none());
    }

    #[test]
    fn a_court_profile_lists_its_judges_and_an_unknown_name_has_none() {
        let p = profile(&d(), By::Court, "Toshkent sudi").unwrap();
        assert_eq!(n(&p, "total"), 5);
        assert_eq!(p["others"][0]["value"], "Karimov Anvar");
        assert!(profile(&d(), By::Judge, "Nobody Here").is_none());
        assert!(profile(&d(), By::Judge, "   ").is_none());
    }
}

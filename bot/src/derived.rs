//! What the screens are answered from, built ONCE per backup (the manifest's id) instead of once per request.
//!
//! The bot runs on a small shared machine (0.15 of a CPU, 512 MB): the Qarorlar tab, the search box and every company list used to parse every `orders:` and `parties:`
//! bucket, attach the parties, sort twelve thousand orders and rescan the whole manifest for EACH request, and a typed search transliterated every order again. Now a new
//! backup builds this once (right after it is read: `sync::keep_synced`), and a request only reads it:
//!
//! * `orders` / `ix`: every order with its parties, newest case first, and for each order the strings a filter compares (lower case, Latin, folded) computed once;
//! * `by_case` / `by_party_tin` / `case_owners`: indexes, so «the orders of this case / company» is a lookup, not a scan;
//! * `companies` / `party_companies`: the lists of the Kompaniyalar tab and the search, with the words of each name already split;
//! * `pages`: the counts behind the Qarorlar filter chips and the matching rows of a query, kept per query, so turning pages costs nothing.
//!
//! Nothing here asks Telegram or the app: the inputs are handed in (`Derived::build`), so the whole thing is tested without a network.

use crate::domain::{Company, Hearing};
use crate::orders::{self, fold_name, Order, PartyCompany, Query};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{Arc, Mutex};

/// per order: what a filter compares. The long texts are SHARED: every order of one case holds ONE pointer to the case's texts and party lists, every order of one court + judge +
/// category ONE pointer to the lower-case texts (a few hundred combinations in a whole archive), so an order costs two pointers and two small values, not a few hundred bytes.
#[derive(Debug, Default, Clone)]
pub struct RowIx {
    pub case: Arc<CaseIx>,
    pub combo: Arc<ComboIx>,
    /// the outcome key of the result («rejected»), when the result is one we know
    pub outcome: Option<&'static str>,
    pub year: Option<u32>,
}

/// what is worked out once per case (all its instances share it)
#[derive(Debug, Default)]
pub struct CaseIx {
    /// the normalised case number (`orders::norm`)
    pub norm: String,
    pub case_lc: String,
    /// `fold_name` of each party's name (for the party filter and the text filter)
    pub pfold: Vec<String>,
    /// the keys of the non-person parties of the order's case (`t:<STIR>` or `n:<folded name>`), once each, with the party they came from
    pub pkeys: Vec<(String, u16)>,
}

/// what is worked out once per court + judge + category
#[derive(Debug, Default)]
pub struct ComboIx {
    /// «court judge category» in Latin, lower case (the text filter's haystack)
    pub hay: String,
    pub court_lc: String,
    pub cat_lc: String,
    pub judge_lc: String,
}

/// what is worked out once per case / per court-judge-category combination, for `row_ix`
#[derive(Default)]
struct Shares<'a> {
    cases: HashMap<(&'a str, usize), Arc<CaseIx>>,
    combos: HashMap<(&'a str, &'a str, &'a str), Arc<ComboIx>>,
}

fn case_share(o: &Order) -> Arc<CaseIx> {
    let mut once = HashSet::new();
    let mut pkeys = Vec::new();
    let pfold: Vec<String> = o.parties.iter().map(|p| fold_name(&p.name)).collect();
    for (i, p) in o.parties.iter().enumerate() {
        if p.kind == "person" {
            continue;
        }
        let key = if p.tin.is_empty() { format!("n:{}", pfold[i]) } else { format!("t:{}", p.tin) };
        if once.insert(key.clone()) {
            pkeys.push((key, i as u16));
        }
    }
    Arc::new(CaseIx { norm: orders::norm(&o.case), case_lc: o.case.to_lowercase(), pfold, pkeys })
}

fn combo_share(o: &Order) -> Arc<ComboIx> {
    Arc::new(ComboIx {
        hay: crate::translit::to_latin(&format!("{} {} {}", o.court, o.judge, o.category)).to_lowercase(),
        court_lc: o.court.trim().to_lowercase(),
        cat_lc: o.category.trim().to_lowercase(),
        judge_lc: o.judge.trim().to_lowercase(),
    })
}

fn row_ix<'a>(o: &'a Order, sh: &mut Shares<'a>) -> RowIx {
    // the parties of a case are ONE shared list (`Parties`), so the case text plus that list's address says «the same case with the same parties»
    let case = sh.cases.entry((o.case.as_str(), Arc::as_ptr(&o.parties) as usize)).or_insert_with(|| case_share(o)).clone();
    let combo = sh.combos.entry((&*o.court, &*o.judge, &*o.category)).or_insert_with(|| combo_share(o)).clone();
    RowIx { case, combo, outcome: orders::outcome(&o.result).map(|g| g.key), year: orders::year_of(&o.case) }
}

/// a party filter as it is compared: a STIR exactly, or a folded name that is at least three letters (`orders::party_matches`, with the name folded once)
enum Want {
    Tin(String),
    Fold(String),
    Never,
}

fn want_of(s: &str) -> Want {
    let w = s.trim();
    if w.len() == 9 && w.chars().all(|c| c.is_ascii_digit()) {
        return Want::Tin(w.to_string());
    }
    let f = fold_name(w);
    if f.chars().count() >= 3 { Want::Fold(f) } else { Want::Never }
}

fn want_hits(w: &Want, o: &Order, ix: &RowIx) -> bool {
    match w {
        Want::Tin(t) => o.parties.iter().any(|p| &p.tin == t),
        Want::Fold(f) => ix.case.pfold.iter().any(|n| n.contains(f.as_str())),
        Want::Never => false,
    }
}

// the filters, one bit each: a row's `fails` says which of them it does not pass
const COURT: u16 = 1;
const RESULT: u16 = 2;
const INSTANCE: u16 = 4;
const CASES: u16 = 8;
const CNAME: u16 = 16;
const CATEGORY: u16 = 32;
const JUDGE: u16 = 64;
const PARTY: u16 = 128;
const SAVED: u16 = 256;
const YEAR: u16 = 512;
const TEXT: u16 = 1024;

/// a `Query` with everything a row comparison needs worked out once (lower cases, the transliterated text, the parties' filter)
struct Prep<'a> {
    q: &'a Query,
    /// the company filter: which orders (by index) are in its cases or name it as a party
    cases: Option<Vec<bool>>,
    court_name: String,
    category: String,
    judge: String,
    text_lc: String,
    text_lat: String,
    text_want: Want,
    party: Want,
}

impl<'a> Prep<'a> {
    fn new(q: &'a Query, cases: Option<Vec<bool>>) -> Prep<'a> {
        let text_lc = q.q.trim().to_lowercase();
        Prep {
            q,
            cases,
            court_name: q.court_name.trim().to_lowercase(),
            category: q.category.trim().to_lowercase(),
            judge: q.judge.trim().to_lowercase(),
            text_lat: if text_lc.is_empty() { String::new() } else { crate::translit::to_latin(&text_lc).to_lowercase() },
            text_want: want_of(&q.q),
            text_lc,
            party: if q.party.is_empty() { Want::Never } else { want_of(&q.party) },
        }
    }

    /// which filters this order does NOT pass (0 = it matches the query). The same rules, in the same words, as `Query::matches`: a test compares the two.
    fn fails(&self, i: usize, o: &Order, ix: &RowIx) -> u16 {
        let q = self.q;
        let mut f = 0;
        if !q.court.is_empty() && !o.court_type.eq_ignore_ascii_case(&q.court) {
            f |= COURT;
        }
        if !q.result.is_empty() && !(ix.outcome.is_some_and(|k| k.eq_ignore_ascii_case(&q.result)) || o.result.eq_ignore_ascii_case(&q.result)) {
            f |= RESULT;
        }
        if !q.instance.is_empty() && !o.instance.eq_ignore_ascii_case(&q.instance) {
            f |= INSTANCE;
        }
        if self.cases.as_ref().is_some_and(|c| !c[i]) {
            f |= CASES;
        }
        if !self.court_name.is_empty() && *ix.combo.court_lc != *self.court_name {
            f |= CNAME;
        }
        if !self.category.is_empty() && *ix.combo.cat_lc != *self.category {
            f |= CATEGORY;
        }
        if !self.judge.is_empty() && *ix.combo.judge_lc != *self.judge {
            f |= JUDGE;
        }
        if !q.party.is_empty() && !want_hits(&self.party, o, ix) {
            f |= PARTY;
        }
        if q.saved.is_some_and(|s| s != o.saved) {
            f |= SAVED;
        }
        if q.year.is_some_and(|y| ix.year != Some(y)) {
            f |= YEAR;
        }
        if !self.text_lc.is_empty() && !(ix.case.case_lc.contains(self.text_lc.as_str()) || ix.combo.hay.contains(self.text_lat.as_str()) || want_hits(&self.text_want, o, ix)) {
            f |= TEXT;
        }
        f
    }
}

/// the orders downloaded in a period (`Derived::saved_since`)
#[derive(Default, Debug, PartialEq)]
pub struct WeekOrders {
    pub total: usize,
    pub cases: usize,
    /// the outcome word and how many orders ended that way, the commonest first
    pub outcomes: Vec<(&'static str, usize)>,
}

/// The counts behind one query's filter chips and the rows it matches (indexes into `orders`); everything but the page itself, so it is the same for every page.
pub struct PageMeta {
    meta: Value,
    matched: Vec<u32>,
}

/// the keys of a Qarorlar query (and the company it is narrowed to) that decide its counts: the page's offset and size are not among them
fn page_key(q: &Query, tin: &str) -> String {
    format!("{}|{}|{}|{}|{:?}|{}|{}|{}|{}|{}|{}", q.q, q.court, q.result, q.instance, q.saved, q.year.map_or(String::new(), |y| y.to_string()), q.court_name, q.category, q.judge, q.party, tin)
}

/// the commonest values of a text field (spelling kept from the first seen, blank ones left out), commonest first, equal counts alphabetical; at most `n`
#[derive(Default)]
struct TopCounter<'a> {
    seen: HashMap<&'a str, (&'a str, usize)>,
}

impl<'a> TopCounter<'a> {
    /// counted as the rows go by (no list of every row's pair is built first: at 200 000 rows that list alone was 6 MB per facet)
    fn add(&mut self, lc: &'a str, shown: &'a str) {
        let t = shown.trim();
        if lc.is_empty() || t.is_empty() {
            return;
        }
        self.seen.entry(lc).or_insert((t, 0)).1 += 1;
    }
    fn top(self, n: usize) -> Vec<(String, usize)> {
        let mut out: Vec<(String, usize)> = self.seen.into_values().map(|(t, c)| (t.to_string(), c)).collect();
        out.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        out.truncate(n);
        out
    }
}

#[cfg(test)]
fn top_counts<'a>(items: impl Iterator<Item = (&'a str, &'a str)>, n: usize) -> Vec<(String, usize)> {
    let mut c = TopCounter::default();
    for (lc, shown) in items {
        c.add(lc, shown);
    }
    c.top(n)
}

pub struct Derived {
    /// the manifest id this was built from
    pub gen: String,
    /// every order, with its case's parties, the newest case first
    pub orders: Vec<Order>,
    pub ix: Vec<RowIx>,
    /// normalised case number → the orders of that case (indexes into `orders`)
    pub by_case: HashMap<String, Vec<usize>>,
    /// a sure STIR → the orders that name it as a party (any role)
    pub by_party_tin: HashMap<String, Vec<usize>>,
    /// every company the backup holds, the busiest first
    pub companies: Vec<Company>,
    pub company_tokens: Vec<Vec<String>>,
    pub company_by_tin: HashMap<String, usize>,
    /// per company (the same order as `companies`): the orders of the cases its lists hold (indexes into `orders`; every instance of such a case)
    pub company_orders: Vec<Vec<u32>>,
    /// per order: the companies (indexes into `companies`) whose lists hold its case
    order_owners: Vec<Vec<u16>>,
    /// every company the orders name as a party with a sure STIR, the busiest first
    pub party_companies: Vec<PartyCompany>,
    pub party_tokens: Vec<Vec<String>>,
    pub party_by_tin: HashMap<String, usize>,
    /// every upcoming hearing of every company (the app writes only those), by day and time, each with its side already worked out; `hearing_hay` is the text a typed filter looks in
    pub hearings: Vec<Hearing>,
    pub hearing_hay: Vec<String>,
    /// false when a bucket could not be read while building (Telegram unreachable): the screens still answer from what was read, and `Shared::derived` builds again after a minute
    pub complete: bool,
    pub built: std::time::Instant,
    pages: Mutex<HashMap<String, Arc<PageMeta>>>,
}

/// how many queries' counts are kept (each holds at most one index per matching order)
const PAGES_KEPT: usize = 48;
/// the most matched-row indexes the cached pages hold together (3 million = 12 MB)
const PAGES_ROWS: usize = 3_000_000;
const TOP: usize = 200;

impl Derived {
    /// Build from what the service has read: the orders (parties attached), the companies, and `cases_of`, which calls back with each case number of a company's list (the locator's).
    pub fn build(gen: String, orders: Vec<Order>, companies: Vec<Company>, mut hearings: Vec<Hearing>, cases_of: &dyn Fn(&str, &mut dyn FnMut(&str))) -> Derived {
        let orders = orders::newest_case_first(orders);
        let mut shares = Shares::default();
        let ix: Vec<RowIx> = orders.iter().map(|o| row_ix(o, &mut shares)).collect();
        drop(shares);
        let mut by_case: HashMap<String, Vec<usize>> = HashMap::new();
        let mut by_party_tin: HashMap<String, Vec<usize>> = HashMap::new();
        for (i, (o, x)) in orders.iter().zip(&ix).enumerate() {
            by_case.entry(x.case.norm.clone()).or_default().push(i);
            let mut seen: HashSet<&str> = HashSet::new();
            for p in o.parties.iter().filter(|p| p.tin.len() == 9 && orders::is_sure(&p.conf)) {
                if seen.insert(p.tin.as_str()) {
                    by_party_tin.entry(p.tin.clone()).or_default().push(i);
                }
            }
        }
        let company_tokens = companies.iter().map(|c| crate::party::distinctive(&c.name)).collect();
        let company_by_tin = companies.iter().enumerate().map(|(i, c)| (c.tin.clone(), i)).collect();
        // only the cases that HAVE orders matter here (a company's locator holds tens of thousands of cases): each is looked up, nothing is stored for the others
        let mut company_orders: Vec<Vec<u32>> = Vec::with_capacity(companies.len());
        let mut order_owners: Vec<Vec<u16>> = vec![Vec::new(); orders.len()];
        for (ci, c) in companies.iter().enumerate() {
            let mut hit: std::collections::BTreeSet<u32> = std::collections::BTreeSet::new();
            cases_of(&c.tin, &mut |case| {
                if let Some(v) = by_case.get(case) {
                    hit.extend(v.iter().map(|i| *i as u32));
                } else if case.bytes().any(|b| b.is_ascii_lowercase() || b == b' ') {
                    // a locator number that is not in the canonical spelling: normalised like the orders'
                    if let Some(v) = by_case.get(&orders::norm(case)) {
                        hit.extend(v.iter().map(|i| *i as u32));
                    }
                }
            });
            for i in &hit {
                order_owners[*i as usize].push(ci.min(u16::MAX as usize) as u16);
            }
            company_orders.push(hit.into_iter().collect());
        }
        let party_companies = orders::party_companies(&orders);
        let party_tokens = party_companies.iter().map(|c| crate::party::distinctive(&c.name)).collect();
        let party_by_tin = party_companies.iter().enumerate().map(|(i, c)| (c.tin.clone(), i)).collect();
        hearings.sort_by(|a, b| a.day.cmp(&b.day).then(a.time.cmp(&b.time)).then(a.case_number.cmp(&b.case_number)));
        let hearing_hay = hearings.iter().map(|h| [&h.case_number, &h.plaintiff, &h.defendant].iter().map(|f| crate::translit::to_latin(f).to_lowercase()).collect::<Vec<_>>().join("\u{1f}")).collect();
        Derived { complete: true, built: std::time::Instant::now(), hearings, hearing_hay, gen, orders, ix, by_case, by_party_tin, companies, company_tokens, company_by_tin, company_orders, order_owners, party_companies, party_tokens, party_by_tin, pages: Mutex::new(HashMap::new()) }
    }

    /// the hearings from `from` to `to` (yyyymmdd, both included), by date and time: a slice of what was built
    pub fn hearings_between(&self, from: u32, to: u32) -> &[Hearing] {
        let a = self.hearings.partition_point(|h| h.day < from);
        let b = self.hearings.partition_point(|h| h.day <= to);
        &self.hearings[a..b.max(a)]
    }

    /// the company, when the backup holds it
    pub fn company(&self, tin: &str) -> Option<&Company> {
        self.company_by_tin.get(tin).map(|i| &self.companies[*i])
    }

    /// the orders of one case, first instance first
    pub fn orders_of_case(&self, norm_case: &str) -> Vec<Order> {
        let v: Vec<Order> = self.by_case.get(norm_case).map(|ix| ix.iter().map(|i| self.orders[*i].clone()).collect()).unwrap_or_default();
        orders::sorted(v)
    }

    /// The companies the orders name as a party that the backup does NOT scrape, filtered by a name (either script, the first letters of its words) or a STIR prefix, as one page.
    pub fn party_page(&self, mine: &HashSet<String>, q: &str, offset: usize, limit: usize) -> (usize, Vec<PartyCompany>) {
        let q = q.trim();
        let digits = !q.is_empty() && q.chars().all(|c| c.is_ascii_digit());
        let want: Vec<String> = if q.is_empty() || digits { Vec::new() } else { crate::party::distinctive(q) };
        let mut total = 0;
        let mut rows = Vec::new();
        for (i, c) in self.party_companies.iter().enumerate() {
            if mine.contains(&c.tin) {
                continue;
            }
            let ok = q.is_empty() || if digits { c.tin.starts_with(q) } else { tokens_match(&self.party_tokens[i], &want) };
            if !ok {
                continue;
            }
            if total >= offset && rows.len() < limit {
                rows.push(c.clone());
            }
            total += 1;
        }
        (total, rows)
    }

    /// the page of the Qarorlar tab: the counts behind the filter chips (of everything the OTHER filters leave) and the rows of one page. `tin` narrows to one company (its cases, and the
    /// cases where it is only a PARTY with a sure STIR).
    pub fn orders_page(&self, q: &Query, tin: &str, offset: usize, limit: usize) -> Value {
        let page = self.page_for(q, tin);
        let mut out = page.meta.clone();
        out["total"] = json!(page.matched.len());
        out["rows"] = Value::Array(page.matched.iter().skip(offset).take(limit).map(|i| orders::to_json(&self.orders[*i as usize])).collect());
        out
    }

    /// The orders whose file was downloaded since `since_ms` (the app's own clock, milliseconds), for the companies `wants` accepts (an order no company of the backup owns counts only
    /// when `all` is asked for): how many, in how many cases, and how they ended (the commonest first). The week's summary on Monday morning.
    pub fn saved_since(&self, since_ms: i64, all: bool, wants: &dyn Fn(&str) -> bool) -> WeekOrders {
        let mut out = WeekOrders::default();
        let mut cases: HashSet<&str> = HashSet::new();
        let mut by: HashMap<&'static str, usize> = HashMap::new();
        for (i, o) in self.orders.iter().enumerate() {
            if !o.saved || o.saved_at < since_ms {
                continue;
            }
            if !(all || self.order_owners[i].iter().any(|c| wants(&self.companies[*c as usize].tin))) {
                continue;
            }
            out.total += 1;
            cases.insert(&self.ix[i].case.norm);
            if let Some(k) = self.ix[i].outcome {
                *by.entry(k).or_default() += 1;
            }
        }
        out.cases = cases.len();
        let mut v: Vec<(&'static str, usize)> = by.into_iter().collect();
        v.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(b.0)));
        out.outcomes = v.into_iter().filter_map(|(k, n)| orders::OUTCOMES.iter().find(|o| o.key == k).map(|o| (o.word, n))).collect();
        out
    }

    /// every order a query matches, in the list's order (the export of the Qarorlar tab)
    pub fn matched_orders<'a>(&'a self, q: &Query, tin: &str) -> impl Iterator<Item = &'a Order> + 'a {
        let page = self.page_for(q, tin);
        (0..page.matched.len()).map(move |k| &self.orders[page.matched[k] as usize])
    }

    /// the counts and matched rows of a query: from the small cache, or worked out (and kept)
    fn page_for(&self, q: &Query, tin: &str) -> Arc<PageMeta> {
        let key = page_key(q, tin);
        let cached = self.pages.lock().unwrap().get(&key).cloned();
        let page = match cached {
            Some(p) => p,
            None => {
                let p = Arc::new(self.compute_page(q, tin));
                let mut m = self.pages.lock().unwrap();
                // by count AND by size: a page keeps the index of every row it matched (4 bytes each), and 48 pages of a 200 000-order list are 38 MB
                if m.len() >= PAGES_KEPT || m.values().map(|p| p.matched.len()).sum::<usize>() + p.matched.len() > PAGES_ROWS {
                    m.clear();
                }
                m.insert(key, p.clone());
                p
            }
        };
        page
    }

    fn compute_page(&self, q: &Query, tin: &str) -> PageMeta {
        // the company filter: its own cases, plus the cases where it is only a PARTY (the app's «Tomonlar», a sure STIR: typically the defendant, in none of its lists)
        let cases = if tin.is_empty() {
            None
        } else {
            let mut mask = vec![false; self.orders.len()];
            if let Some(ci) = self.company_by_tin.get(tin) {
                for i in &self.company_orders[*ci] {
                    mask[*i as usize] = true;
                }
            }
            if let Some(rows) = self.by_party_tin.get(tin) {
                // the cases where it is only a party count with every instance of the case (the parties belong to the case)
                for i in rows.iter().filter(|i| orders::role_in(&self.orders[**i], tin).is_some()) {
                    for j in &self.by_case[&self.ix[*i].case.norm] {
                        mask[*j] = true;
                    }
                }
            }
            Some(mask)
        };
        let prep = Prep::new(q, cases);
        // counted by the text as it is held (no new String per row), folded to lower/upper case once at the end
        let mut courts_raw: HashMap<&str, usize> = HashMap::new();
        let mut outcomes: HashMap<&str, usize> = HashMap::new();
        let mut results_raw: HashMap<&str, usize> = HashMap::new();
        let mut instances_raw: HashMap<&str, usize> = HashMap::new();
        let mut years: BTreeMap<u32, usize> = BTreeMap::new();
        let (mut saved, mut unsaved, mut all_companies) = (0usize, 0usize, 0usize);
        let mut by_company = vec![0usize; self.companies.len()];
        let (mut cname, mut cats, mut judges) = (TopCounter::default(), TopCounter::default(), TopCounter::default());
        let mut party_seen: HashMap<&str, (usize, usize, u16)> = HashMap::new(); // key → (count, order index of the first, its party index)
        let mut matched: Vec<u32> = Vec::new();
        // a facet counts what the OTHER filters leave, so a choice never promises an empty list: a row counts for a facet when it fails at most that facet's own filter
        let only = |f: u16, bit: u16| f & !bit == 0;
        for (i, (o, x)) in self.orders.iter().zip(&self.ix).enumerate() {
            let f = prep.fails(i, o, x);
            if f == 0 {
                matched.push(i as u32);
            }
            if only(f, COURT) {
                *courts_raw.entry(&*o.court_type).or_default() += 1;
            }
            if only(f, RESULT) && !o.result.is_empty() {
                match x.outcome {
                    Some(g) => *outcomes.entry(g).or_default() += 1,
                    None => *results_raw.entry(&*o.result).or_default() += 1,
                }
            }
            if only(f, INSTANCE) && !o.instance.is_empty() {
                *instances_raw.entry(&*o.instance).or_default() += 1;
            }
            if only(f, YEAR) {
                if let Some(y) = x.year {
                    *years.entry(y).or_default() += 1;
                }
            }
            if only(f, SAVED) {
                if o.saved { saved += 1 } else { unsaved += 1 }
            }
            if only(f, CASES) {
                all_companies += 1;
                for c in &self.order_owners[i] {
                    by_company[*c as usize] += 1;
                }
            }
            if only(f, CNAME) {
                cname.add(&x.combo.court_lc, &o.court);
            }
            if only(f, CATEGORY) {
                cats.add(&x.combo.cat_lc, &o.category);
            }
            if only(f, JUDGE) {
                judges.add(&x.combo.judge_lc, &o.judge);
            }
            if only(f, PARTY) {
                for (k, pi) in x.case.pkeys.iter() {
                    party_seen.entry(k.as_str()).or_insert((0, i, *pi)).0 += 1;
                }
            }
        }
        let mut courts: BTreeMap<String, usize> = BTreeMap::new();
        for (k, n) in courts_raw {
            *courts.entry(k.to_lowercase()).or_default() += n;
        }
        let mut instances: BTreeMap<String, usize> = BTreeMap::new();
        for (k, n) in instances_raw {
            *instances.entry(k.to_lowercase()).or_default() += n;
        }
        let mut results: BTreeMap<String, usize> = BTreeMap::new();
        for (k, n) in outcomes {
            *results.entry(k.to_string()).or_default() += n;
        }
        for (k, n) in results_raw {
            *results.entry(k.to_uppercase()).or_default() += n;
        }
        let values = |v: Vec<(String, usize)>| v.into_iter().map(|(k, n)| json!({ "value": k, "count": n })).collect::<Vec<_>>();
        let mut party_list: Vec<(String, String, String, usize)> = party_seen
            .into_values()
            .map(|(n, oi, pi)| {
                let p = &self.orders[oi].parties[pi as usize];
                (if p.tin.is_empty() { p.name.clone() } else { p.tin.clone() }, p.name.clone(), p.tin.clone(), n)
            })
            .collect();
        party_list.sort_by(|a, b| b.3.cmp(&a.3).then_with(|| a.1.cmp(&b.1)));
        party_list.truncate(TOP);
        let companies_json: Vec<Value> = self.companies.iter().enumerate().filter_map(|(ci, c)| (by_company[ci] > 0 || c.tin == tin).then(|| json!({ "tin": c.tin, "name": c.name, "count": by_company[ci] }))).collect();
        let mut years: Vec<(u32, usize)> = years.into_iter().collect();
        years.sort_unstable_by(|a, b| b.0.cmp(&a.0));
        let results_json: Vec<Value> = {
            let mut v: Vec<_> = results.into_iter().collect();
            v.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
            v.into_iter().map(|(k, n)| json!({ "value": k, "word": orders::result_word(&k), "tone": orders::outcome(&k).map_or("void", |g| g.tone), "count": n })).collect()
        };
        let meta = json!({
            "saved": saved, "unsaved": unsaved, "allCompanies": all_companies,
            "years": years.into_iter().map(|(y, n)| json!({ "value": y, "count": n })).collect::<Vec<_>>(),
            "courts": courts,
            "results": results_json,
            "instances": instances.into_iter().map(|(k, n)| json!({ "value": k, "word": orders::instance_word(&k), "count": n })).collect::<Vec<_>>(),
            "courtNames": values(cname.top(TOP)), "categories": values(cats.top(TOP)), "judges": values(judges.top(TOP)),
            "parties": party_list.into_iter().map(|(value, label, tin, n)| json!({ "value": value, "label": label, "tin": tin, "count": n })).collect::<Vec<_>>(),
            "companies": companies_json,
        });
        PageMeta { meta, matched }
    }
}

/// every word of the typed query is the start of one of the name's words (both already split and folded: `party::distinctive`)
pub fn tokens_match(name: &[String], query: &[String]) -> bool {
    !query.is_empty() && !name.is_empty() && query.iter().all(|w| name.iter().any(|x| x.starts_with(w.as_str())))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::orders::Party;

    fn party(role: &str, name: &str, tin: &str, kind: &str) -> Party {
        Party { role: role.into(), name: name.into(), tin: tin.into(), conf: if tin.is_empty() { "none".into() } else { "exact".into() }, kind: kind.into() }
    }

    fn order(n: usize) -> Order {
        let courts = ["Toshkent iqtisodiy sudi", "Андижон туманлараро иқтисодий суди", "Samarqand sudi"];
        let judges = ["J. Karimov", "Ж. Каримов", "A. Aliyev"];
        let cats = ["Qarz", "Oldi-sotdi shartnomasi", ""];
        Order {
            id: format!("o{n}"),
            case: format!("4-1001-2{}{:02}/{}", 4 + n % 3, n % 12 + 1, 100 + n),
            instance: if n % 4 == 0 { "APPEAL".into() } else { "FIRST".into() },
            result: ["FULFILLED", "REFUSED", "Даъво рад этилди", "", "weird"][n % 5].into(),
            court: courts[n % 3].into(),
            judge: judges[n % 3].into(),
            category: cats[n % 3].into(),
            pdf_id: format!("pdf-{n}"),
            pdf_name: String::new(),
            size: 10,
            saved: n % 3 != 0,
            court_type: ["ECONOMIC", "CIVIL", "ADMINISTRATIVE"][n % 3].into(),
            saved_at: 0,
            parties: std::sync::Arc::new(vec![
                party("plaintiff", &format!("«COMPANY{} TRADE» MCHJ", n % 7), &format!("30000000{}", n % 7), "company"),
                party("defendant", if n % 2 == 0 { "Karimov Anvar Olimovich" } else { "ABC Servis" }, "", if n % 2 == 0 { "person" } else { "company" }),
            ]),
        }
    }

    fn company(tin: &str, name: &str) -> Company {
        Company { tin: tin.into(), name: name.into(), ..Default::default() }
    }

    fn derived(n: usize) -> Derived {
        let all: Vec<Order> = (0..n).map(order).collect();
        let mine: Vec<String> = (0..n).step_by(3).map(|i| all[i].case.clone()).collect();
        Derived::build("g1".into(), all, vec![company("300000003", "COMPANY3 TRADE"), company("207275139", "Other")], Vec::new(), &|tin, f| {
            if tin == "300000003" {
                mine.iter().for_each(|c| f(&orders::norm(c)));
            }
        })
    }

    #[test]
    fn the_weeks_downloads_count_what_was_saved_since_and_only_for_the_companies_asked_for() {
        let mut d = derived(60);
        let (old, recent) = (1_000_000_000_000_i64, 2_000_000_000_000_i64);
        for (i, o) in d.orders.iter_mut().enumerate() {
            o.saved = true;
            o.saved_at = if i % 5 == 0 { old } else { recent };
        }
        let since = 1_500_000_000_000_i64;
        let expect = d.orders.iter().filter(|o| o.saved && o.saved_at >= since).count();
        assert!(expect > 0);
        let all = d.saved_since(since, true, &|_| true);
        assert_eq!(all.total, expect);
        assert!(all.cases > 0 && all.cases <= expect);
        assert_eq!(all.outcomes.iter().map(|(_, n)| n).sum::<usize>() <= expect, true);
        // one company: only the orders of ITS cases
        let mine = d.saved_since(since, false, &|t| t == "300000003");
        let owned = d.company_by_tin["300000003"];
        let want = d.company_orders[owned].iter().filter(|i| d.orders[**i as usize].saved && d.orders[**i as usize].saved_at >= since).count();
        assert_eq!(mine.total, want);
        assert!(mine.total > 0 && mine.total < all.total);
        // nobody asked for: nothing
        assert_eq!(d.saved_since(since, false, &|_| false).total, 0);
        // a later cut-off: nothing
        assert_eq!(d.saved_since(recent + 1, true, &|_| true).total, 0);
    }

    /// the prepared filter and `Query::matches` are one rule written twice: they must agree on every order for every kind of query
    #[test]
    fn the_prepared_filter_agrees_with_the_plain_query_on_every_order() {
        let d = derived(120);
        let sets: HashSet<String> = d.orders.iter().step_by(4).map(|o| orders::norm(&o.case)).collect();
        let mask: Vec<bool> = d.ix.iter().map(|x| sets.contains(x.case.norm.as_str())).collect();
        let queries: Vec<Query> = vec![
            Query::default(),
            Query { q: "company3".into(), ..Default::default() },
            Query { q: "  КАРИМОВ ".into(), ..Default::default() },
            Query { q: "4-1001-25".into(), ..Default::default() },
            Query { q: "300000003".into(), ..Default::default() },
            Query { q: "abc servis".into(), ..Default::default() },
            Query { q: "zz".into(), ..Default::default() },
            Query { court: "economic".into(), saved: Some(true), ..Default::default() },
            Query { result: "rejected".into(), ..Default::default() },
            Query { result: "weird".into(), instance: "appeal".into(), ..Default::default() },
            Query { year: Some(25), court_name: "Toshkent iqtisodiy sudi".into(), ..Default::default() },
            Query { judge: " j. karimov ".into(), category: "QARZ".into(), ..Default::default() },
            Query { party: "300000004".into(), ..Default::default() },
            Query { party: "company5 trade".into(), saved: Some(false), ..Default::default() },
            Query { party: "ab".into(), ..Default::default() },
            Query { cases: Some(sets.clone()), q: "toshkent".into(), ..Default::default() },
        ];
        for q in &queries {
            let prep = Prep::new(q, q.cases.as_ref().map(|_| mask.clone()));
            for (i, (o, x)) in d.orders.iter().zip(&d.ix).enumerate() {
                assert_eq!(prep.fails(i, o, x) == 0, q.matches(o), "{q:?} on {} ({})", o.case, o.court);
            }
        }
    }

    #[test]
    fn the_page_counts_what_the_other_filters_leave_and_turning_a_page_changes_only_the_rows() {
        let d = derived(60);
        let q = Query { court: "economic".into(), ..Default::default() };
        let first = d.orders_page(&q, "", 0, 5);
        let second = d.orders_page(&q, "", 5, 5);
        assert_eq!(first["total"], second["total"]);
        assert_eq!(first["total"], 20, "{first}");
        assert_ne!(first["rows"], second["rows"]);
        assert_eq!(first["rows"].as_array().unwrap().len(), 5);
        // the court chips count what the OTHER filters leave (here none): all three courts show, while `total` is only the economic ones
        let courts = first["courts"].as_object().unwrap();
        assert_eq!(courts.len(), 3);
        assert_eq!(courts.values().map(|v| v.as_u64().unwrap()).sum::<u64>(), 60);
        // the year chips count what the court filter leaves
        let years: u64 = first["years"].as_array().unwrap().iter().map(|y| y["count"].as_u64().unwrap()).sum();
        assert_eq!(years, 20);
        // saved / unsaved count what the other filters leave: every economic order here
        assert_eq!(first["saved"].as_u64().unwrap() + first["unsaved"].as_u64().unwrap(), 20);
    }

    #[test]
    fn a_company_page_holds_its_cases_and_the_cases_where_it_is_only_a_party() {
        let d = derived(60);
        let company_only = d.orders_page(&Query::default(), "207275139", 0, 100);
        assert_eq!(company_only["total"], 0, "a company with no cases and no party role has no orders");
        let party = d.orders_page(&Query::default(), "300000003", 0, 100);
        let n = party["total"].as_u64().unwrap();
        assert!(n >= 8, "{n}: its own cases (every third) and the ones where it is the plaintiff");
        // the company chips list the companies with orders (and always the asked one): the other company has no cases here
        let names: Vec<&str> = party["companies"].as_array().unwrap().iter().map(|c| c["tin"].as_str().unwrap()).collect();
        assert_eq!(names, ["300000003"], "{names:?}");
        let none = d.orders_page(&Query::default(), "207275139", 0, 1);
        assert!(none["companies"].as_array().unwrap().iter().any(|c| c["tin"] == "207275139"), "the asked company is listed even with no orders");
    }

    #[test]
    fn the_party_list_counts_orders_once_per_party_and_leaves_persons_out() {
        let d = derived(14);
        let page = d.orders_page(&Query::default(), "", 0, 1);
        let parties = page["parties"].as_array().unwrap();
        assert!(parties.iter().all(|p| p["label"].as_str().unwrap() != "Karimov Anvar Olimovich"), "a person is not a company: {parties:?}");
        assert_eq!(parties.iter().find(|p| p["tin"] == "300000000").unwrap()["count"], 2);
        assert!(parties.iter().any(|p| p["value"] == "ABC Servis" && p["tin"] == ""), "no STIR: the name is the value");
    }

    #[test]
    fn the_party_companies_page_skips_the_scraped_ones_and_matches_names_by_the_start_of_each_word() {
        let d = derived(30);
        let mine: HashSet<String> = ["300000003".to_string()].into();
        let (total, rows) = d.party_page(&mine, "", 0, 100);
        assert_eq!(total, 6, "seven companies minus the scraped one");
        assert!(rows.iter().all(|c| c.tin != "300000003"));
        let (total, rows) = d.party_page(&mine, "compa", 0, 3);
        assert_eq!((total, rows.len()), (6, 3));
        assert_eq!(d.party_page(&mine, "30000000", 0, 100).0, 6);
        assert_eq!(d.party_page(&mine, "300000001", 0, 100).0, 1);
        assert_eq!(d.party_page(&mine, "nobody", 0, 100).0, 0);
        assert_eq!(d.party_page(&mine, "compa", 4, 10).1.len(), 2, "the second page");
    }

    #[test]
    fn the_orders_of_a_case_come_first_instance_first_and_the_cache_is_bounded() {
        let mut o1 = order(1);
        let mut o2 = order(1);
        o1.id = "a".into();
        o1.instance = "APPEAL".into();
        o2.id = "b".into();
        o2.instance = "FIRST".into();
        let d = Derived::build("g".into(), vec![o1.clone(), o2], Vec::new(), Vec::new(), &|_, _| {});
        let got = d.orders_of_case(&orders::norm(&o1.case));
        assert_eq!(got.iter().map(|o| o.id.as_str()).collect::<Vec<_>>(), ["b", "a"]);
        assert!(d.orders_of_case("NOPE").is_empty());
        for i in 0..(PAGES_KEPT + 5) {
            d.orders_page(&Query { q: format!("x{i}"), ..Default::default() }, "", 0, 1);
        }
        assert!(d.pages.lock().unwrap().len() <= PAGES_KEPT);
    }

    #[test]
    fn hearings_are_a_slice_by_day_and_a_typed_filter_looks_in_the_prepared_text() {
        let h = |case: &str, day: u32, time: &str, p: &str| Hearing { tin: "300000003".into(), company: "C".into(), case_number: case.into(), court: "civil".into(), day, time: time.into(), stage: String::new(), status: String::new(), plaintiff: p.into(), defendant: "Д".into(), role: "", counterparty: String::new() };
        let d = Derived::build("g".into(), Vec::new(), Vec::new(), vec![h("2-1-25/2", 20261205, "10:00", "ПРОКАБ"), h("2-1-25/1", 20261203, "09:00", "x"), h("2-1-25/3", 20261205, "09:00", "x")], &|_, _| {});
        let days: Vec<u32> = d.hearings_between(20261203, 20261205).iter().map(|h| h.day).collect();
        assert_eq!(days, [20261203, 20261205, 20261205]);
        assert_eq!(d.hearings_between(20261204, 20261204).len(), 0);
        assert_eq!(d.hearings_between(20261206, 20261201).len(), 0, "an empty or backwards range is nothing");
        assert_eq!(d.hearings[1].time, "09:00", "same day: by time");
        assert!(d.hearing_hay.iter().any(|t| t.contains("prokab")), "the Cyrillic name is searchable in Latin");
    }
}

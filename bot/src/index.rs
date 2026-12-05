//! The locator in memory: every case number and bill number of every company, searched by prefix. One shard per company (the app's `index:<tin>` bucket),
//! replaced as a whole when its bucket id changes.
//!
//! Compact on purpose (1 M rows were 268 bytes each, 255 MB, with a `BTreeMap` of `Arc<str>` and a `Vec` per case number): a shard keeps ALL its texts in ONE
//! string and its rows as 8-16 byte records pointing into it; the searches walk the shards (a binary search in each), so there is no second, global copy.

use serde::Serialize;
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex, OnceLock};

/// The courts' kinds are a handful of words: a case row holds a one-byte id, the words live once for the whole index.
const KNOWN_COURTS: [&str; 5] = ["", "economic", "civil", "administrative", "criminal"];

fn other_courts() -> &'static Mutex<Vec<&'static str>> {
    static OTHER: OnceLock<Mutex<Vec<&'static str>>> = OnceLock::new();
    OTHER.get_or_init(Default::default)
}

fn court_id(c: &str) -> u8 {
    if let Some(i) = KNOWN_COURTS.iter().position(|k| *k == c) {
        return i as u8;
    }
    // an unknown kind (a new one the app starts to write): kept once; a bug that writes endless distinct ones cannot grow it (past 32 they all read as «»)
    let mut v = other_courts().lock().unwrap();
    if let Some(i) = v.iter().position(|k| *k == c) {
        return (KNOWN_COURTS.len() + i) as u8;
    }
    if v.len() >= 32 {
        return 0;
    }
    v.push(Box::leak(c.to_string().into_boxed_str()));
    (KNOWN_COURTS.len() + v.len() - 1) as u8
}

fn court_name(id: u8) -> &'static str {
    match KNOWN_COURTS.get(id as usize) {
        Some(k) => k,
        None => other_courts().lock().unwrap().get(id as usize - KNOWN_COURTS.len()).copied().unwrap_or(""),
    }
}

/// where a company's case is held: the first company's row for that number
#[derive(Clone, Debug)]
pub struct CaseEntry {
    pub tin: Arc<str>,
    pub court: &'static str,
    pub yy: u8,
}

#[derive(Clone, Debug)]
pub struct BillEntry {
    pub tin: Arc<str>,
    pub year: u32,
}

/// one case of one company: its number is `blob[off..off+len]`
#[derive(Clone, Copy, Debug)]
pub struct ShardCase {
    off: u32,
    len: u16,
    court: u8,
    pub yy: u8,
}

impl ShardCase {
    pub fn court(&self) -> &'static str {
        court_name(self.court)
    }
}

#[derive(Clone, Copy, Debug)]
struct BillRow {
    off: u32,
    len: u16,
    year: u16,
    case_off: u32,
    case_len: u16,
}

/// a company's part of the locator: its cases newest first (sorted ONCE, when the shard is read), and the counts the company screen shows
pub struct Shard {
    id: String,
    /// every text of the shard: the case numbers, the bill numbers, the cases the bills belong to
    blob: Box<str>,
    pub cases: Vec<ShardCase>,
    /// positions in `cases`, ordered by case number (the prefix search)
    by_key: Vec<u32>,
    /// ordered by bill number
    bills: Vec<BillRow>,
    /// cases per court kind, over all of them
    pub courts: BTreeMap<&'static str, usize>,
    /// cases per registration year (two digits)
    pub years: BTreeMap<u32, usize>,
}

impl Shard {
    pub fn key(&self, c: &ShardCase) -> &str {
        &self.blob[c.off as usize..c.off as usize + c.len as usize]
    }
    fn bill_key(&self, b: &BillRow) -> &str {
        &self.blob[b.off as usize..b.off as usize + b.len as usize]
    }
    fn bill_case(&self, b: &BillRow) -> &str {
        &self.blob[b.case_off as usize..b.case_off as usize + b.case_len as usize]
    }
    fn case_at(&self, i: u32) -> &ShardCase {
        &self.cases[i as usize]
    }
    /// the cases whose number starts with `prefix`, in number order, at most `limit`
    fn cases_with_prefix<'a>(&'a self, prefix: &'a str, limit: usize) -> impl Iterator<Item = &'a ShardCase> + 'a {
        let start = self.by_key.partition_point(|&i| self.key(self.case_at(i)) < prefix);
        self.by_key[start..].iter().map(|&i| self.case_at(i)).take_while(move |c| self.key(c).starts_with(prefix)).take(limit)
    }
    fn bills_with_prefix<'a>(&'a self, prefix: &'a str, limit: usize) -> impl Iterator<Item = &'a BillRow> + 'a {
        let start = self.bills.partition_point(|b| self.bill_key(b) < prefix);
        self.bills[start..].iter().take_while(move |b| self.bill_key(b).starts_with(prefix)).take(limit)
    }
    fn rows(&self) -> usize {
        self.cases.len() + self.bills.len()
    }
}

#[derive(Default)]
pub struct Index {
    shards: HashMap<Arc<str>, Shard>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    pub kind: &'static str,
    pub key: String,
    pub tin: String,
    pub court: String,
    pub year: u32,
    pub case_number: String,
}

/// newest first: registration year, then the running number, then the number as text
fn newest_first(blob: &str, a: &ShardCase, b: &ShardCase) -> std::cmp::Ordering {
    let key = |c: &ShardCase| &blob[c.off as usize..c.off as usize + c.len as usize];
    let tail = |k: &str| k.rsplit('/').next().and_then(|n| n.parse::<u64>().ok()).unwrap_or(0);
    b.yy.cmp(&a.yy).then(tail(key(b)).cmp(&tail(key(a)))).then(key(b).cmp(key(a)))
}

impl Index {
    pub fn shard_id(&self, tin: &str) -> Option<&str> {
        self.shards.get(tin).map(|s| s.id.as_str())
    }
    pub fn tins(&self) -> Vec<String> {
        self.shards.keys().map(|k| k.to_string()).collect()
    }
    pub fn tin_count(&self) -> usize {
        self.shards.len()
    }
    pub fn rows(&self) -> usize {
        self.shards.values().map(Shard::rows).sum()
    }
    /// a company's part, when the backup holds one
    pub fn shard(&self, tin: &str) -> Option<&Shard> {
        self.shards.get(tin)
    }

    pub fn remove(&mut self, tin: &str) {
        self.shards.remove(tin);
    }

    /// `text` = the bucket's lines: `["c", number, court, yy]` and `["b", number, year, case]`
    #[cfg(test)]
    pub fn replace(&mut self, tin: &str, id: &str, text: &str) {
        self.insert(tin, Shard::build(id, text));
    }

    /// a company's part, built from its bucket's text (no lock needed: the caller puts it in when it is ready)
    pub fn insert(&mut self, tin: &str, shard: Shard) {
        self.shards.insert(Arc::from(tin), shard);
    }
}

impl Shard {
    pub fn build(id: &str, text: &str) -> Shard {
        let mut blob = String::with_capacity(text.len() / 3);
        let mut cases: Vec<ShardCase> = Vec::new();
        let mut bills: Vec<BillRow> = Vec::new();
        // a text that cannot be addressed by 32 bits is not a locator bucket
        let room = |blob: &String, add: usize| blob.len() + add < u32::MAX as usize;
        for line in text.lines().filter(|l| !l.is_empty()) {
            let Ok(r) = serde_json::from_str::<Vec<Value>>(line) else { continue };
            if r.len() < 4 {
                continue;
            }
            let Some(key) = r[1].as_str().filter(|k| !k.is_empty() && k.len() <= u16::MAX as usize) else { continue };
            match r[0].as_str() {
                Some("c") if room(&blob, key.len()) => {
                    let (court, yy) = (court_id(r[2].as_str().unwrap_or("")), r[3].as_u64().unwrap_or(0).min(255) as u8);
                    cases.push(ShardCase { off: blob.len() as u32, len: key.len() as u16, court, yy });
                    blob.push_str(key);
                }
                Some("b") => {
                    let case = r[3].as_str().filter(|c| c.len() <= u16::MAX as usize).unwrap_or("");
                    if !room(&blob, key.len() + case.len()) {
                        continue;
                    }
                    let off = blob.len() as u32;
                    blob.push_str(key);
                    let case_off = blob.len() as u32;
                    blob.push_str(case);
                    bills.push(BillRow { off, len: key.len() as u16, year: r[2].as_u64().unwrap_or(0).min(u64::from(u16::MAX)) as u16, case_off, case_len: case.len() as u16 });
                }
                _ => {}
            }
        }
        // a case listed twice in one shard is ONE case of the company
        cases.sort_by(|a, b| newest_first(&blob, a, b));
        cases.dedup_by(|a, b| blob[a.off as usize..a.off as usize + a.len as usize] == blob[b.off as usize..b.off as usize + b.len as usize]);
        let mut courts: BTreeMap<&'static str, usize> = BTreeMap::new();
        let mut years: BTreeMap<u32, usize> = BTreeMap::new();
        for c in &cases {
            *courts.entry(court_name(c.court)).or_default() += 1;
            *years.entry(u32::from(c.yy)).or_default() += 1;
        }
        let mut by_key: Vec<u32> = (0..cases.len() as u32).collect();
        by_key.sort_by(|&a, &b| {
            let k = |i: u32| {
                let c = &cases[i as usize];
                &blob[c.off as usize..c.off as usize + c.len as usize]
            };
            k(a).cmp(k(b))
        });
        bills.sort_by(|a, b| blob[a.off as usize..a.off as usize + a.len as usize].cmp(&blob[b.off as usize..b.off as usize + b.len as usize]));
        bills.dedup_by(|a, b| blob[a.off as usize..a.off as usize + a.len as usize] == blob[b.off as usize..b.off as usize + b.len as usize]);
        cases.shrink_to_fit();
        by_key.shrink_to_fit();
        bills.shrink_to_fit();
        blob.shrink_to_fit();
        Shard { id: id.to_string(), blob: blob.into_boxed_str(), cases, by_key, bills, courts, years }
    }
}

impl Index {

    /// the first `limit` case numbers (in number order) that start with `prefix`, with the companies that hold them
    pub fn search_cases(&self, prefix: &str, limit: usize) -> Vec<Hit> {
        // each company can give at most `limit` of the first `limit`
        let mut found: Vec<(&str, &str, &ShardCase)> = Vec::new();
        for (tin, sh) in &self.shards {
            for c in sh.cases_with_prefix(prefix, limit) {
                found.push((sh.key(c), tin, c));
            }
        }
        found.sort_by(|a, b| a.0.cmp(b.0).then(a.1.cmp(b.1)));
        found.truncate(limit);
        found.into_iter().map(|(k, tin, c)| Hit { kind: "case", key: k.to_string(), tin: tin.to_string(), court: c.court().to_string(), year: u32::from(c.yy), case_number: k.to_string() }).collect()
    }

    pub fn search_bills(&self, prefix: &str, limit: usize) -> Vec<Hit> {
        let mut found: Vec<(&str, &str, &Shard, &BillRow)> = Vec::new();
        for (tin, sh) in &self.shards {
            for b in sh.bills_with_prefix(prefix, limit) {
                found.push((sh.bill_key(b), tin, sh, b));
            }
        }
        found.sort_by(|a, b| a.0.cmp(b.0).then(a.1.cmp(b.1)));
        found.truncate(limit);
        found.into_iter().map(|(k, tin, sh, b)| Hit { kind: "bill", key: k.to_string(), tin: tin.to_string(), court: String::new(), year: u32::from(b.year), case_number: sh.bill_case(b).to_string() }).collect()
    }

    /// every case number of a company with its court and registration year, newest first (for tests and small callers; the company screen reads `shard` and slices)
    #[cfg(test)]
    pub fn shard_cases(&self, tin: &str) -> Vec<(String, String, u32)> {
        self.shard(tin).map(|s| s.cases.iter().map(|c| (s.key(c).to_string(), c.court().to_string(), u32::from(c.yy))).collect()).unwrap_or_default()
    }

    /// the bill with exactly this number (the first company's, when two hold it)
    pub fn bill(&self, number: &str) -> Option<BillEntry> {
        self.shards
            .iter()
            .filter_map(|(tin, sh)| sh.bills_with_prefix(number, usize::MAX).find(|b| sh.bill_key(b) == number).map(|b| (tin, sh, b)))
            .min_by(|a, b| a.0.cmp(b.0))
            .map(|(tin, _, b)| BillEntry { tin: tin.clone(), year: u32::from(b.year) })
    }
    /// every company's row of the case with exactly this number, by company number
    pub fn case_holders(&self, number: &str) -> Vec<CaseEntry> {
        let mut v: Vec<CaseEntry> = self
            .shards
            .iter()
            .filter_map(|(tin, sh)| sh.cases_with_prefix(number, usize::MAX).find(|c| sh.key(c) == number).map(|c| CaseEntry { tin: tin.clone(), court: c.court(), yy: c.yy }))
            .collect();
        v.sort_by(|a, b| a.tin.cmp(&b.tin));
        v
    }
}

/// what the search box means: a case number (has `-` or `/`), digits (a STIR up to 9, a bill number from 6)
pub fn is_case_like(q: &str) -> bool {
    q.chars().all(|c| c.is_ascii_digit() || c == '-' || c == '/') && (q.contains('-') || q.contains('/'))
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: &str = "[\"c\",\"2-1004-2403/1\",\"civil\",24]\n[\"c\",\"2-1004-2411/2\",\"civil\",24]\n[\"b\",\"260880770031\",2024,\"2-1004-2403/1\"]\n";
    const B: &str = "[\"c\",\"2-1004-2403/1\",\"economic\",24]\n[\"b\",\"260880770099\",2025,\"\"]\n";

    #[test]
    fn prefix_search_over_cases_and_bills() {
        let mut ix = Index::default();
        ix.replace("111111111", "id1", A);
        assert_eq!(ix.search_cases("2-1004-24", 10).len(), 2);
        assert_eq!(ix.search_cases("2-1004-2411", 10)[0].key, "2-1004-2411/2");
        assert!(ix.search_cases("9-", 10).is_empty());
        let b = ix.search_bills("2608807", 10);
        assert_eq!(b.len(), 1);
        assert_eq!(b[0].case_number, "2-1004-2403/1");
        assert_eq!(ix.rows(), 3);
    }

    #[test]
    fn the_same_case_in_two_companies_gives_two_hits_and_a_shard_is_replaced_whole() {
        let mut ix = Index::default();
        ix.replace("111111111", "id1", A);
        ix.replace("222222222", "id2", B);
        assert_eq!(ix.search_cases("2-1004-2403/1", 10).len(), 2);
        // company 1 changes: its old rows go, the other company's stay
        ix.replace("111111111", "id1b", "[\"c\",\"2-1004-2509/9\",\"civil\",25]\n");
        assert_eq!(ix.shard_id("111111111"), Some("id1b"));
        assert_eq!(ix.search_cases("2-1004-2403/1", 10).len(), 1);
        assert_eq!(ix.search_cases("2-1004-2403/1", 10)[0].tin, "222222222");
        assert!(ix.search_bills("260880770031", 5).is_empty());
        ix.remove("222222222");
        assert_eq!(ix.rows(), 1);
    }

    #[test]
    fn a_company_lists_its_own_cases() {
        let mut ix = Index::default();
        ix.replace("111111111", "id1", A);
        ix.replace("222222222", "id2", B);
        let mut l = ix.shard_cases("111111111");
        l.sort();
        assert_eq!(l, vec![("2-1004-2403/1".to_string(), "civil".to_string(), 24), ("2-1004-2411/2".to_string(), "civil".to_string(), 24)]);
        assert_eq!(ix.shard_cases("222222222")[0].1, "economic");
        assert!(ix.shard_cases("999999999").is_empty());
    }

    #[test]
    fn limit_and_query_kinds() {
        let mut ix = Index::default();
        ix.replace("111111111", "id1", A);
        assert_eq!(ix.search_cases("2-", 1).len(), 1);
        assert!(is_case_like("2-1004-24"));
        assert!(!is_case_like("2608807"));
        assert!(!is_case_like("abc-1"));
    }
}

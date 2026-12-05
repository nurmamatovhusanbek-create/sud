//! The locator in memory: every case number and bill number of every company, searched by prefix. One shard per company (the app's `index:<tin>` bucket),
//! replaced as a whole when its bucket id changes.

use serde::Serialize;
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex, OnceLock};

/// The courts' kinds are a handful of words: one copy of each for the whole index (a case entry holds a pointer, not its own string).
fn intern_court(c: &str) -> &'static str {
    match c {
        "economic" => "economic",
        "civil" => "civil",
        "administrative" => "administrative",
        "criminal" => "criminal",
        "" => "",
        other => {
            // an unknown kind (a new one the app starts to write): kept once; a bug that writes endless distinct ones cannot grow it (past 32 they all read as «»)
            static OTHER: OnceLock<Mutex<Vec<&'static str>>> = OnceLock::new();
            let mut v = OTHER.get_or_init(Default::default).lock().unwrap();
            if let Some(k) = v.iter().find(|k| **k == other) {
                return k;
            }
            if v.len() >= 32 {
                return "";
            }
            let k: &'static str = Box::leak(other.to_string().into_boxed_str());
            v.push(k);
            k
        }
    }
}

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
    pub case: String,
}

/// one case of one company, as its page lists it
#[derive(Clone, Debug)]
pub struct ShardCase {
    pub key: Arc<str>,
    pub court: &'static str,
    pub yy: u8,
}

/// a company's part of the locator: its cases newest first (sorted ONCE, when the shard is read), and the counts the company screen shows
pub struct Shard {
    id: String,
    pub cases: Vec<ShardCase>,
    bills: Vec<Arc<str>>,
    /// cases per court kind, over all of them
    pub courts: BTreeMap<&'static str, usize>,
    /// cases per registration year (two digits)
    pub years: BTreeMap<u32, usize>,
}

#[derive(Default)]
pub struct Index {
    shards: HashMap<Arc<str>, Shard>,
    cases: BTreeMap<Arc<str>, Vec<CaseEntry>>,
    bills: BTreeMap<Arc<str>, BillEntry>,
    /// how many case entries the map holds (kept up to date, so counting is not a walk over every entry)
    n_cases: usize,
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
fn newest_first(a: &ShardCase, b: &ShardCase) -> std::cmp::Ordering {
    let tail = |k: &str| k.rsplit('/').next().and_then(|n| n.parse::<u64>().ok()).unwrap_or(0);
    b.yy.cmp(&a.yy).then(tail(&b.key).cmp(&tail(&a.key))).then(b.key.cmp(&a.key))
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
        self.n_cases + self.bills.len()
    }
    /// a company's part, when the backup holds one
    pub fn shard(&self, tin: &str) -> Option<&Shard> {
        self.shards.get(tin)
    }

    pub fn remove(&mut self, tin: &str) {
        if let Some(s) = self.shards.remove(tin) {
            for c in s.cases {
                if let Some(v) = self.cases.get_mut(&c.key) {
                    let before = v.len();
                    v.retain(|e| &*e.tin != tin);
                    self.n_cases -= before - v.len();
                    if v.is_empty() {
                        self.cases.remove(&c.key);
                    }
                }
            }
            for k in s.bills {
                if self.bills.get(&k).map(|e| &*e.tin == tin).unwrap_or(false) {
                    self.bills.remove(&k);
                }
            }
        }
    }

    /// `text` = the bucket's lines: `["c", number, court, yy]` and `["b", number, year, case]`
    pub fn replace(&mut self, tin: &str, id: &str, text: &str) {
        self.remove(tin);
        let tin_key: Arc<str> = Arc::from(tin);
        let mut shard = Shard { id: id.to_string(), cases: Vec::new(), bills: Vec::new(), courts: BTreeMap::new(), years: BTreeMap::new() };
        for line in text.lines().filter(|l| !l.is_empty()) {
            let Ok(r) = serde_json::from_str::<Vec<Value>>(line) else { continue };
            if r.len() < 4 {
                continue;
            }
            let Some(key) = r[1].as_str().filter(|k| !k.is_empty()) else { continue };
            match r[0].as_str() {
                Some("c") => {
                    let (court, yy) = (intern_court(r[2].as_str().unwrap_or("")), r[3].as_u64().unwrap_or(0).min(255) as u8);
                    // the same case number in another company's shard shares one copy of the text
                    let key: Arc<str> = match self.cases.get_key_value(key) {
                        Some((k, _)) => k.clone(),
                        None => Arc::from(key),
                    };
                    self.cases.entry(key.clone()).or_default().push(CaseEntry { tin: tin_key.clone(), court, yy });
                    self.n_cases += 1;
                    *shard.courts.entry(court).or_default() += 1;
                    *shard.years.entry(u32::from(yy)).or_default() += 1;
                    shard.cases.push(ShardCase { key, court, yy });
                }
                Some("b") => {
                    let key: Arc<str> = Arc::from(key);
                    self.bills.insert(key.clone(), BillEntry { tin: tin_key.clone(), year: r[2].as_u64().unwrap_or(0) as u32, case: r[3].as_str().unwrap_or("").to_string() });
                    shard.bills.push(key);
                }
                _ => {}
            }
        }
        // a case listed twice in one shard keeps both lines in the locator but is ONE case of the company
        shard.cases.sort_by(newest_first);
        shard.cases.dedup_by(|a, b| a.key == b.key);
        self.shards.insert(tin_key, shard);
    }

    pub fn search_cases(&self, prefix: &str, limit: usize) -> Vec<Hit> {
        let mut out = Vec::new();
        for (k, v) in self.cases.range::<str, _>((std::ops::Bound::Included(prefix), std::ops::Bound::Unbounded)) {
            if !k.starts_with(prefix) {
                break;
            }
            for e in v {
                if out.len() >= limit {
                    return out;
                }
                out.push(Hit { kind: "case", key: k.to_string(), tin: e.tin.to_string(), court: e.court.to_string(), year: u32::from(e.yy), case_number: k.to_string() });
            }
        }
        out
    }

    pub fn search_bills(&self, prefix: &str, limit: usize) -> Vec<Hit> {
        let mut out = Vec::new();
        for (k, e) in self.bills.range::<str, _>((std::ops::Bound::Included(prefix), std::ops::Bound::Unbounded)) {
            if !k.starts_with(prefix) || out.len() >= limit {
                break;
            }
            out.push(Hit { kind: "bill", key: k.to_string(), tin: e.tin.to_string(), court: String::new(), year: e.year, case_number: e.case.clone() });
        }
        out
    }

    /// every case number of a company with its court and registration year, newest first (for tests and small callers; the company screen reads `shard` and slices)
    #[cfg(test)]
    pub fn shard_cases(&self, tin: &str) -> Vec<(String, String, u32)> {
        self.shard(tin).map(|s| s.cases.iter().map(|c| (c.key.to_string(), c.court.to_string(), u32::from(c.yy))).collect()).unwrap_or_default()
    }

    pub fn bill(&self, number: &str) -> Option<&BillEntry> {
        self.bills.get(number)
    }
    pub fn case(&self, number: &str) -> Option<&Vec<CaseEntry>> {
        self.cases.get(number)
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

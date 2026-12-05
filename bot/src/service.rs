//! The questions the bot answers, over the locator in memory and the buckets fetched on demand. Pure of HTTP and chat: `http/` and `chat.rs` only
//! call these and format the result.

use crate::domain::{Bill, BillPage, CaseRef, CasePage, CaseView, Company, CompanyHit, Hearing, HearingCompany, HearingPage, Overview, PartyStats, YearBills, YearCount};
use crate::error::{AppError, AppResult};
use crate::index::is_case_like;
use crate::orders::{self, Order};
use crate::date::add_days;
use crate::party::{learn_name, side_by_aliases, side_by_tin, Side};
use crate::state::Shared;

/// the furthest the hearings are looked at (days from today)
pub const MAX_HEARING_DAYS: u32 = 90;
use serde_json::{json, Value};
use std::{collections::BTreeMap, io::Read};

/// one bucket's lines, as JSON arrays
fn rows(text: &[u8]) -> Vec<Vec<Value>> {
    String::from_utf8_lossy(text).lines().filter(|l| !l.is_empty()).filter_map(|l| serde_json::from_str::<Vec<Value>>(l).ok()).collect()
}

fn str_at(r: &[Value], i: usize) -> &str {
    r.get(i).and_then(|v| v.as_str()).unwrap_or("")
}

fn gunzip(b: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    flate2::read::GzDecoder::new(b).read_to_end(&mut out).ok()?;
    Some(out)
}

/// a bill row (the app's column order) as an object
pub fn bill_of(r: &[Value]) -> Bill {
    let g = |i: usize| r.get(i).cloned().unwrap_or(Value::Null);
    Bill { tin: g(0), number: g(1), status: g(2), issued: g(3), amount: g(4), paid: g(5), must_pay: g(6), balance: g(7), overdue: g(8), cat: g(9), court: g(11), court_type: g(13), case_number: g(14), payer: g(17), payer_tin: g(18) }
}

impl Shared {
    fn upstream(e: String) -> AppError {
        AppError::Upstream(e)
    }

    /// every company the backup holds, known by its dates (manifest) or by its index bucket
    async fn tins(&self) -> Vec<String> {
        let s = self.st.read().await;
        let mut set: std::collections::BTreeSet<String> = s.index.tins().into_iter().collect();
        if let Some(m) = &s.manifest {
            set.extend(m.companies.keys().cloned());
        }
        set.into_iter().collect()
    }

    /// The company's name in the courts' spelling: the one the backup recorded (its own bills spell it), else the party that is in most of its hearings'
    /// cases (the list was found by its TIN, so the company is nearly every case's party); "" when neither is known.
    pub async fn name_of(&self, tin: &str) -> String {
        let recorded = { self.st.read().await.manifest.as_ref().and_then(|m| m.companies.get(tin)).and_then(|c| c.name.clone()) };
        if let Some(n) = recorded.filter(|n| !n.trim().is_empty()) {
            return n;
        }
        let Ok(Some(t)) = self.bucket_text(&format!("hearings:{tin}")).await else { return String::new() };
        let parties: Vec<(String, String)> = rows(&t).iter().map(|r| (str_at(r, 6).to_string(), str_at(r, 7).to_string())).collect();
        learn_name(&parties).unwrap_or_default()
    }

    /// Every name the company goes by: the one its bills spell (the displayed one) and the one its cases use (the party that is in most of them): a
    /// branch or a short form in one does not hide the company in the other.
    pub async fn aliases_of(&self, tin: &str) -> Vec<String> {
        let mut out = vec![self.name_of(tin).await];
        if let Ok(Some(t)) = self.bucket_text(&format!("hearings:{tin}")).await {
            let parties: Vec<(String, String)> = rows(&t).iter().map(|r| (str_at(r, 6).to_string(), str_at(r, 7).to_string())).collect();
            if let Some(l) = learn_name(&parties) {
                out.push(l);
            }
        }
        out.retain(|n| !n.trim().is_empty());
        out.dedup();
        out
    }

    /// the company as the backup describes it, read from the manifest (one scan of its buckets): what `derived` is built from. Screens use `company`, which is a lookup.
    pub(crate) async fn company_raw(&self, tin: &str) -> Option<Company> {
        let name = self.name_of(tin).await;
        let s = self.st.read().await;
        let m = s.manifest.as_ref()?;
        let (mut bills, mut found, mut listed, mut years) = (0usize, 0usize, 0usize, Vec::new());
        let mut bill_years: Vec<YearBills> = Vec::new();
        let mut known = false;
        for b in &m.buckets {
            let p: Vec<&str> = b.name.split(':').collect();
            if p.get(1) != Some(&tin) {
                continue;
            }
            known = true;
            match p[0] {
                "bills" => {
                    bills += b.rows;
                    if let Some(y) = p.get(2) {
                        years.push(y.to_string());
                        if let Ok(year) = y.parse::<u32>() {
                            bill_years.push(YearBills { year, bills: b.rows });
                        }
                    }
                }
                "found" => found += b.rows,
                "lists" => listed += b.rows,
                _ => {}
            }
        }
        if !known && !m.companies.contains_key(tin) {
            return None;
        }
        years.sort();
        years.dedup();
        bill_years.sort_by(|a, b| b.year.cmp(&a.year));
        let d = m.companies.get(tin);
        Some(Company { tin: tin.to_string(), name, bills, found, listed, years, bill_years, first_at: d.map(|d| d.first_at).unwrap_or(0), refreshed_at: d.map(|d| d.refreshed_at).unwrap_or(0) })
    }

    /// the company, when the backup holds it (a lookup in what was built for this backup)
    pub async fn company(&self, tin: &str) -> Option<Company> {
        self.derived().await.ok()?.company(tin).cloned()
    }

    /// every company the backup holds, the busiest first (built once per backup)
    pub async fn companies(&self) -> Vec<Company> {
        self.derived().await.map(|d| d.companies.clone()).unwrap_or_default()
    }

    /// Everything the screens are answered from, built once per backup (`derived.rs`): the first call after a new backup waits for the build (the sync loop does it right after reading the
    /// backup, so a person normally never does), the rest are a lookup. One build at a time.
    pub async fn derived(&self) -> AppResult<std::sync::Arc<crate::derived::Derived>> {
        let gen = self.st.read().await.manifest.as_ref().map(|m| m.id.clone());
        let Some(gen) = gen else { return Err(AppError::Upstream("Zaxira hali yuklanmagan".into())) };
        let mut slot = self.derived.lock().await;
        if let Some(d) = slot.as_ref() {
            // the same backup; one that could not be read completely is tried again after a minute (not at every request)
            if d.gen == gen && (d.complete || d.built.elapsed() < std::time::Duration::from_secs(60)) {
                return Ok(d.clone());
            }
        }
        let built = std::sync::Arc::new(self.build_derived(gen).await?);
        *slot = Some(built.clone());
        Ok(built)
    }

    async fn build_derived(&self, gen: String) -> AppResult<crate::derived::Derived> {
        let started = std::time::Instant::now();
        let mut companies = Vec::new();
        for t in self.tins().await {
            if let Some(c) = self.company_raw(&t).await {
                companies.push(c);
            }
        }
        companies.sort_by(|a, b| (b.bills + b.found + b.listed).cmp(&(a.bills + a.found + a.listed)).then(a.tin.cmp(&b.tin)));
        // every found order of the backup with its case's parties filled in
        let mut names: Vec<String> = { self.st.read().await.manifest.as_ref().map(|m| m.buckets.iter().filter(|b| b.name.starts_with("orders:")).map(|b| b.name.clone()).collect()).unwrap_or_default() };
        names.sort_by(|a, b| b.cmp(a));
        // a bucket that cannot be read (Telegram unreachable) leaves its part empty and marks the build incomplete: the other screens keep answering
        let mut complete = true;
        let mut all = Vec::new();
        for n in names {
            match self.bucket_text(&n).await {
                Ok(Some(t)) => all.extend(orders::parse(&t)),
                Ok(None) => {}
                Err(e) => {
                    complete = false;
                    eprintln!("[bot] {n} oʻqilmadi: {e}");
                }
            }
        }
        let all = self.with_parties(all, None).await;
        let hearings = match self.read_hearings().await {
            Ok(h) => h,
            Err(e) => {
                complete = false;
                eprintln!("[bot] majlislar oʻqilmadi: {}", e.message());
                Vec::new()
            }
        };
        // the build only reads the locator (no waiting inside), so the read lock is held for its few milliseconds
        let mut d = {
            let s = self.st.read().await;
            crate::derived::Derived::build(gen, all, companies, hearings, &|tin, f| {
                if let Some(sh) = s.index.shard(tin) {
                    for c in &sh.cases {
                        f(sh.key(c));
                    }
                }
            })
        };
        d.complete = complete;
        // the orders and parties are now held in `d`, parsed: their texts need not stay in the cache (they were the biggest part of it)
        {
            let ids: Vec<String> = self.st.read().await.manifest.as_ref().map(|m| m.buckets.iter().filter(|b| b.name.starts_with("orders:") || b.name.starts_with("parties:") || b.name.starts_with("hearings:")).map(|b| b.id.clone()).collect()).unwrap_or_default();
            let mut c = self.cache.lock().unwrap();
            for id in ids {
                c.remove(&id);
            }
        }
        println!("[bot] ekranlar uchun maʼlumot tayyor: {} qaror, {} kompaniya, {} tomon-kompaniya ({} ms)", d.orders.len(), d.companies.len(), d.party_companies.len(), started.elapsed().as_millis());
        Ok(d)
    }

    /// the «Kuzatuvda» list: the backup's companies plus the ones the app has on its «Telegram orqali kuzatilayotgan» list that it has not scraped yet (no data in the backup: they show with zeros
    /// until the person starts the workflows in the app and a backup carries them)
    pub async fn watched_companies(&self) -> Vec<Company> {
        let mut out = self.companies().await;
        let telegram: Vec<String> = { self.link.lock().unwrap().telegram.keys().cloned().collect() };
        for tin in telegram {
            if !out.iter().any(|c| c.tin == tin) {
                let name = self.display_name(&tin).await;
                out.push(Company { tin, name, ..Default::default() });
            }
        }
        out
    }

    /// the STIRs on the app's «Telegram orqali kuzatilayotgan» list, and whether the app has said it since this start (before that the list is empty because the bot does not know)
    pub fn watched_tins(&self) -> (Vec<String>, bool) {
        let l = self.link.lock().unwrap();
        let mut t: Vec<String> = l.telegram.keys().cloned().collect();
        t.sort();
        (t, l.telegram_heard > 0)
    }

    /// The dashboard of a company: its numbers, its cases per court type and per registration year, and its bills per year.
    pub async fn overview(&self, tin: &str) -> AppResult<Overview> {
        let Some(company) = self.company(tin).await else { return self.party_overview(tin).await };
        // the court and year counts were made when the company's part of the locator was read; the bills per year are in the company
        let (n_cases, courts, mut per_year) = {
            let s = self.st.read().await;
            match s.index.shard(tin) {
                Some(sh) => (sh.cases.len(), sh.courts.iter().map(|(k, n)| (k.to_string(), *n)).collect::<BTreeMap<String, usize>>(), sh.years.iter().map(|(yy, n)| (2000 + yy, (*n, 0usize))).collect::<BTreeMap<u32, (usize, usize)>>()),
                None => (0, BTreeMap::new(), BTreeMap::new()),
            }
        };
        for b in &company.bill_years {
            per_year.entry(b.year).or_default().1 += b.bills;
        }
        let by_year = per_year.into_iter().filter(|(y, _)| *y >= 2000).map(|(year, (cases, bills))| YearCount { year, cases, bills }).collect();
        Ok(Overview { company, cases: n_cases, courts, by_year, party: None })
    }

    /// Every company the published orders name as a party with a sure STIR (the app's «Tomonlar»), the busiest first.
    pub async fn party_companies(&self) -> Vec<orders::PartyCompany> {
        self.derived().await.map(|d| d.party_companies.clone()).unwrap_or_default()
    }

    /// One page of the companies the orders name that the backup does NOT scrape (those are in the other list), filtered by a name (either script) or a STIR prefix.
    pub async fn party_companies_page(&self, q: &str, offset: usize, limit: usize) -> (usize, Vec<orders::PartyCompany>) {
        match self.derived().await {
            Ok(d) => {
                let mine: std::collections::HashSet<String> = d.company_by_tin.keys().cloned().collect();
                d.party_page(&mine, q, offset, limit)
            }
            Err(_) => (0, Vec::new()),
        }
    }

    /// The dashboard of a company the backup does not scrape but the orders name as a party: ONLY what the orders say (live cases belong to the app): its orders, in which role, in which
    /// court types and in which years (of the case's registration). `cases` and `by_year[].cases` carry ORDER counts here.
    async fn party_overview(&self, tin: &str) -> AppResult<Overview> {
        let none = || AppError::NotFound("Bunday kompaniya zaxirada yoʻq".into());
        let d = self.derived().await?;
        let Some(pc) = d.party_by_tin.get(tin).map(|i| d.party_companies[*i].clone()) else {
            // on the app's Telegram list but not scraped yet and not in any order: an empty dashboard (the screen says the app has not read it)
            if self.link.lock().unwrap().telegram.contains_key(tin) {
                let name = self.display_name(tin).await;
                return Ok(Overview { company: Company { tin: tin.to_string(), name, ..Default::default() }, cases: 0, courts: BTreeMap::new(), by_year: Vec::new(), party: None });
            }
            return Err(none());
        };
        let mut courts: BTreeMap<String, usize> = BTreeMap::new();
        let mut per_year: BTreeMap<u32, usize> = BTreeMap::new();
        for o in d.by_party_tin.get(tin).into_iter().flatten().map(|i| &d.orders[*i]).filter(|o| orders::role_in(o, tin).is_some()) {
            *courts.entry(o.court_type.to_lowercase()).or_default() += 1;
            if let Some(yy) = orders::year_of(&orders::norm(&o.case)) {
                *per_year.entry(2000 + yy).or_default() += 1;
            }
        }
        let by_year = per_year.into_iter().map(|(year, n)| YearCount { year, cases: n, bills: 0 }).collect();
        let company = Company { tin: tin.to_string(), name: pc.name.clone(), ..Default::default() };
        Ok(Overview { company, cases: pc.orders, courts, by_year, party: Some(PartyStats { orders: pc.orders, plaintiff: pc.plaintiff, defendant: pc.defendant, third: pc.third }) })
    }

    /// the search box: a STIR (company), a bill number or a case number, by prefix
    pub async fn search(&self, raw: &str, limit: usize) -> Vec<Value> {
        let q = raw.trim();
        let mut out: Vec<Value> = Vec::new();
        if q.len() < 3 || q.len() > 40 {
            return out;
        }
        let digits = q.chars().all(|c| c.is_ascii_digit());
        if digits && q.len() <= 9 {
            for t in self.tins().await.into_iter().filter(|t| t.starts_with(q)).take(limit) {
                if let Some(c) = self.company(&t).await {
                    let hit = CompanyHit { kind: "company", key: t.clone(), tin: t, name: c.name, bills: c.bills, found: c.found, refreshed_at: c.refreshed_at };
                    out.push(serde_json::to_value(hit).unwrap_or(Value::Null));
                }
            }
        }
        // a name (the first letters of its words, in either script): the companies of the backup
        if !digits && !is_case_like(q) {
            for c in self.companies().await.into_iter().filter(|c| crate::party::name_matches_query(&c.name, q)).take(limit) {
                let hit = CompanyHit { kind: "company", key: c.tin.clone(), tin: c.tin, name: c.name, bills: c.bills, found: c.found, refreshed_at: c.refreshed_at };
                out.push(serde_json::to_value(hit).unwrap_or(Value::Null));
            }
        }
        // and the companies the published orders name as a party (not scraped, so not above): a STIR prefix or a name in either script
        if (digits && q.len() <= 9) || (!digits && !is_case_like(q)) {
            let have: std::collections::HashSet<String> = out.iter().filter_map(|v| v["tin"].as_str().map(String::from)).collect();
            let (_, party) = self.party_companies_page(q, 0, limit).await;
            for c in party.into_iter().filter(|c| !have.contains(&c.tin)) {
                out.push(json!({ "kind": "company", "key": c.tin, "tin": c.tin, "name": c.name, "bills": 0, "found": 0, "refreshedAt": 0, "partyOnly": true, "orders": c.orders }));
            }
        }
        let s = self.st.read().await;
        let mut hits = Vec::new();
        if digits && q.len() >= 6 {
            hits.extend(s.index.search_bills(q, limit));
        }
        if is_case_like(q) {
            hits.extend(s.index.search_cases(q, limit));
        }
        out.extend(hits.into_iter().map(|h| serde_json::to_value(h).unwrap_or(Value::Null)));
        out.truncate(limit);
        out
    }

    /// A company's cases (from its locator), newest registration first, filtered by a part of the number and a court type; one page.
    pub async fn company_cases(&self, tin: &str, q: &str, court: &str, offset: usize, limit: usize) -> CasePage {
        let s = self.st.read().await;
        let Some(sh) = s.index.shard(tin) else { return CasePage { total: 0, rows: Vec::new(), courts: BTreeMap::new() } };
        // the list is already sorted newest first (when the company's part of the locator was read): filter and cut one page, nothing is copied but that page
        let courts: BTreeMap<String, usize> = sh.courts.iter().map(|(k, n)| (k.to_string(), *n)).collect();
        let q = q.trim();
        let mut total = 0;
        let mut rows = Vec::new();
        for c in sh.cases.iter().filter(|c| (court.is_empty() || c.court() == court) && (q.is_empty() || sh.key(c).contains(q))) {
            if total >= offset && rows.len() < limit {
                rows.push(CaseRef { key: sh.key(c).to_string(), court: c.court().to_string(), year: u32::from(c.yy) });
            }
            total += 1;
        }
        CasePage { total, rows, courts }
    }

    /// A company's bills of one year (a bucket), newest first, filtered by a text; one page.
    pub async fn company_bills(&self, tin: &str, year: u32, q: &str, offset: usize, limit: usize) -> AppResult<BillPage> {
        let t = self.bucket_text(&format!("bills:{tin}:{year}")).await.map_err(Self::upstream)?.ok_or_else(|| AppError::NotFound("Bu yil uchun kvitansiyalar zaxirada yoʻq".into()))?;
        let q = q.trim().to_lowercase();
        let mut list: Vec<(i64, Bill)> = Vec::new();
        let (mut sum, mut paid) = (0i64, 0i64);
        for r in rows(&t) {
            if !q.is_empty() && !serde_json::to_string(&r).unwrap_or_default().to_lowercase().contains(&q) {
                continue;
            }
            sum += r.get(4).and_then(|v| v.as_i64()).unwrap_or(0);
            paid += r.get(5).and_then(|v| v.as_i64()).unwrap_or(0);
            list.push((r.get(3).and_then(|v| v.as_i64()).unwrap_or(0), bill_of(&r)));
        }
        list.sort_by(|a, b| b.0.cmp(&a.0));
        let total = list.len();
        Ok(BillPage { total, rows: list.into_iter().skip(offset).take(limit).map(|x| x.1).collect(), sum, paid })
    }

    /// One case: its stored detail, its list row, and its bills (the registration year and the years around it).
    pub async fn case_view(&self, num: &str) -> AppResult<CaseView> {
        let entries = { self.st.read().await.index.case_holders(num) };
        let Some(e) = entries.first().cloned() else { return self.case_from_details(num).await };
        let mut detail = Value::Null;
        if let Some(t) = self.bucket_text(&format!("details:{}:{}", e.court, e.yy)).await.map_err(Self::upstream)? {
            for r in rows(&t).into_iter().filter(|r| str_at(r, 1) == num) {
                if let Some(j) = base64_gunzip_json(str_at(&r, 3)) {
                    detail = j;
                }
                break;
            }
        }
        let mut row = Value::Null;
        if let Some(t) = self.bucket_text(&format!("found:{}:{}:{}", e.tin, e.court, e.yy)).await.map_err(Self::upstream)? {
            for r in rows(&t).into_iter().filter(|r| str_at(r, 2) == num) {
                row = serde_json::from_str(str_at(&r, 6)).unwrap_or(Value::Null);
                break;
            }
        }
        // a case the company's TIN lists show but nothing found by number: the list row (status, parties, next hearing)
        if row.is_null() {
            if let Some(t) = self.bucket_text(&format!("lists:{}", e.tin)).await.map_err(Self::upstream)? {
                for r in rows(&t).into_iter().filter(|r| str_at(r, 1) == num) {
                    row = serde_json::from_str(str_at(&r, 2)).unwrap_or(Value::Null);
                    break;
                }
            }
        }
        let mut bills = Vec::new();
        let yy = u32::from(e.yy);
        for year in [2000 + yy, 2001 + yy, (2000 + yy).saturating_sub(1)] {
            if let Some(t) = self.bucket_text(&format!("bills:{}:{}", e.tin, year)).await.map_err(Self::upstream)? {
                bills.extend(rows(&t).into_iter().filter(|r| str_at(r, 14) == num).map(|r| bill_of(&r)));
            }
        }
        // the company's side: a party's TIN in the detail decides (exact), otherwise the names
        let company_name = self.name_of(&e.tin).await;
        let g = &detail["general"];
        let js = |v: &Value, k: &str| v[k].as_str().unwrap_or("").to_string();
        let mut side = if g.is_object() { side_by_tin(&e.tin, &js(g, "plaintiff"), &js(g, "plaintiffTin"), &js(g, "defendant"), &js(g, "defendantTin")) } else { Side::default() };
        if side.role.is_empty() {
            let src = if g.is_object() { g } else { &row };
            side = side_by_aliases(&self.aliases_of(&e.tin).await, &js(src, "plaintiff"), &js(src, "defendant"));
        }
        Ok(CaseView { num: num.to_string(), court: e.court.to_string(), tin: e.tin.to_string(), year: u32::from(e.yy), detail, row, bills, companies: entries.iter().map(|x| x.tin.to_string()).collect(), company_name, role: side.role, counterparty: side.counterparty })
    }

    /// A case no company's list holds (the index is built from the companies' lists, found cases and bills) but whose full page the app has stored: the app's «Tomonlar» job
    /// reads and stores the court page of every case of the published orders, and the `details:<court>:<year>` buckets hold EVERY stored page, not only the companies'. So an order
    /// whose company is only a party (typically the defendant) still has its case here: no company, no bills, no side, but the whole page (status, hearings, instances).
    async fn case_from_details(&self, num: &str) -> AppResult<CaseView> {
        let none = || AppError::NotFound("Bunday ish raqami zaxirada yoʻq".into());
        let yy = orders::year_of(num).ok_or_else(none)?;
        for court in ["economic", "civil", "administrative", "criminal"] {
            let Some(t) = self.bucket_text(&format!("details:{court}:{yy}")).await.map_err(Self::upstream)? else { continue };
            if let Some(detail) = rows(&t).into_iter().find(|r| str_at(r, 1) == num).and_then(|r| base64_gunzip_json(str_at(&r, 3))) {
                return Ok(CaseView { num: num.to_string(), court: court.to_string(), tin: String::new(), year: yy, detail, row: Value::Null, bills: Vec::new(), companies: Vec::new(), company_name: String::new(), role: "", counterparty: String::new() });
            }
        }
        Err(none())
    }

    /// The hearings from `from` to `to` (yyyymmdd, both included) over every company of the backup, by date and time. Each company's hearings are ONE
    /// small bucket, so this is a few downloads on a cold start and none afterwards.
    pub async fn hearings(&self, from: u32, to: u32) -> AppResult<Vec<Hearing>> {
        Ok(self.derived().await?.hearings_between(from, to).to_vec())
    }

    /// Every hearing of every company, read from the `hearings:<tin>` buckets with each row's side worked out (one bucket per company, small): what `derived` keeps.
    async fn read_hearings(&self) -> AppResult<Vec<Hearing>> {
        let names: Vec<(String, String)> = {
            let s = self.st.read().await;
            s.manifest.iter().flat_map(|m| m.buckets.iter()).filter_map(|b| b.name.strip_prefix("hearings:").map(|t| (b.name.clone(), t.to_string()))).collect()
        };
        let mut out = Vec::new();
        for (name, tin) in names {
            let Some(t) = self.bucket_text(&name).await.map_err(Self::upstream)? else { continue };
            let aliases = self.aliases_of(&tin).await;
            let company = self.name_of(&tin).await;
            for r in rows(&t) {
                let day = r.get(2).and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                let Side { role, counterparty } = side_by_aliases(&aliases, str_at(&r, 6), str_at(&r, 7));
                out.push(Hearing { tin: tin.clone(), company: company.clone(), case_number: str_at(&r, 0).into(), court: str_at(&r, 1).into(), day, time: str_at(&r, 3).into(), stage: str_at(&r, 4).into(), status: str_at(&r, 5).into(), plaintiff: str_at(&r, 6).into(), defendant: str_at(&r, 7).into(), role, counterparty });
            }
        }
        Ok(out)
    }

    /// One page of the upcoming hearings of the next `days` days (today included), for one company (`tin`, empty = all) and a text (a part of a case
    /// number or of a party's name, in Latin), plus the company cards and the range counts the tab shows around it. The whole list is small (a few
    /// hundred rows from a handful of buckets, cached), so the filters run in memory; only `limit` rows travel to the phone.
    pub async fn hearing_page(&self, today: u32, days: u32, tin: &str, q: &str, offset: usize, limit: usize) -> AppResult<HearingPage> {
        let days = days.clamp(1, MAX_HEARING_DAYS);
        let d = self.derived().await?;
        let (from, to) = (today, add_days(today, i64::from(MAX_HEARING_DAYS) - 1));
        let q = crate::translit::to_latin(q.trim()).to_lowercase();
        // the window by day is a slice, and the typed text is looked for in the text prepared for each hearing
        let start = d.hearings.partition_point(|h| h.day < from);
        let matching: Vec<&Hearing> = d.hearings_between(from, to).iter().enumerate().filter(|(i, _)| q.is_empty() || d.hearing_hay[start + i].contains(&q)).map(|(_, h)| h).collect();
        let last = add_days(today, i64::from(days) - 1);
        let in_range: Vec<&Hearing> = matching.iter().copied().filter(|h| h.day <= last).collect();

        let mut companies: Vec<HearingCompany> = Vec::new();
        for h in &in_range {
            match companies.iter_mut().find(|c| c.tin == h.tin) {
                Some(c) => c.count += 1,
                None => companies.push(HearingCompany { tin: h.tin.clone(), count: 1, next_day: h.day, next_time: h.time.clone() }),
            }
        }
        companies.sort_by(|a, b| b.count.cmp(&a.count).then(a.tin.cmp(&b.tin)));

        let scoped: Vec<&Hearing> = matching.iter().copied().filter(|h| tin.is_empty() || h.tin == tin).collect();
        let ranges = [1u32, 7, 14, 30, 60, MAX_HEARING_DAYS].into_iter().map(|d| (d, scoped.iter().filter(|h| h.day <= add_days(today, i64::from(d) - 1)).count())).collect();
        let rows_all: Vec<&Hearing> = scoped.into_iter().filter(|h| h.day <= last).collect();
        let total = rows_all.len();
        let rows = rows_all.into_iter().skip(offset).take(limit).cloned().collect();
        Ok(HearingPage { today, days, total, rows, companies, ranges })
    }

    /// The parties of the cases of these registration years (all years when `None`), from the `parties:<yy>` buckets the app's «Tomonlar» job writes: normalised case number → parties.
    async fn parties_of_years(&self, years: Option<&std::collections::BTreeSet<u32>>) -> std::collections::HashMap<String, orders::Parties> {
        let names: Vec<String> = {
            self.st.read().await.manifest.as_ref().map(|m| m.buckets.iter().filter(|b| b.name.strip_prefix("parties:").and_then(|y| y.parse::<u32>().ok()).is_some_and(|y| years.is_none_or(|ys| ys.contains(&y)))).map(|b| b.name.clone()).collect()).unwrap_or_default()
        };
        let mut out = std::collections::HashMap::new();
        for n in names {
            if let Ok(Some(t)) = self.bucket_text(&n).await {
                out.extend(orders::parse_parties(&t));
            }
        }
        out
    }

    /// the orders with their cases' parties filled in (an order of a case the app has not looked at keeps none)
    async fn with_parties(&self, mut v: Vec<Order>, years: Option<&std::collections::BTreeSet<u32>>) -> Vec<Order> {
        let map = self.parties_of_years(years).await;
        if map.is_empty() {
            return v;
        }
        for o in &mut v {
            if let Some(ps) = map.get(&orders::norm(&o.case)) {
                o.parties = ps.clone();
            }
        }
        v
    }

    /// Every found order of ONE case (downloaded or not): all its instances (first, appeal, cassation, …) and every order within an instance, first instance first. Empty when the app has downloaded none.
    pub async fn orders_of_case(&self, num: &str) -> AppResult<Vec<Order>> {
        let n = orders::norm(num);
        Ok(self.derived().await?.orders_of_case(&n))
    }

    /// When the app checked this case and found no published order (ms), if it did: the bot says «tekshirilgan, qaror eʼlon qilinmagan» instead of «unknown».
    pub async fn order_check_of(&self, num: &str) -> Option<i64> {
        let n = orders::norm(num);
        let yy = orders::year_of(&n)?;
        let t = self.bucket_text(&format!("orders:{yy}")).await.ok()??;
        orders::parse_checks(&t).into_iter().find(|(c, _)| orders::norm(c) == n).map(|(_, at)| at)
    }

    /// The downloaded orders of every case the company has (by case number, so one case's several instances stay together), newest case first, and the orders of cases where it is only a PARTY
    /// (the app's «Tomonlar»), which neither its court lists nor its bills show: typically the cases it is the defendant in.
    pub async fn orders_of_company(&self, tin: &str) -> AppResult<Vec<Order>> {
        let d = self.derived().await?;
        let mut idx: std::collections::BTreeSet<usize> = std::collections::BTreeSet::new();
        if let Some(ci) = d.company_by_tin.get(tin) {
            idx.extend(d.company_orders[*ci].iter().map(|i| *i as usize));
        }
        if let Some(v) = d.by_party_tin.get(tin) {
            idx.extend(v.iter().copied().filter(|i| orders::role_in(&d.orders[*i], tin).is_some()));
        }
        Ok(orders::newest_case_first(idx.into_iter().map(|i| d.orders[i].clone()).collect()))
    }

    /// One page of the filtered orders, with the counts behind the filter chips (of everything that matches the other filters). Counted once per query (see `derived.rs`): turning a page is a slice.
    /// the profile of a judge or of a court (`profile.rs`); None = no order carries that name
    pub async fn order_profile(&self, by: crate::profile::By, value: &str) -> AppResult<Option<Value>> {
        Ok(crate::profile::profile(&*self.derived().await?, by, value))
    }

    /// one company's file across the orders (`profile::opponent`); None = no order names it
    pub async fn order_opponent(&self, tin: &str) -> AppResult<Option<Value>> {
        Ok(crate::profile::opponent(&*self.derived().await?, tin))
    }

    /// the orders a query matches as a CSV file: (the file, rows in it, rows the query matched)
    pub async fn export_orders(&self, q: &orders::Query, tin: &str) -> AppResult<(Vec<u8>, usize, usize)> {
        let d = self.derived().await?;
        let total = d.matched_orders(q, tin).count();
        let (bytes, n) = crate::export::orders_csv(d.matched_orders(q, tin));
        Ok((bytes, n, total))
    }

    /// what the app downloaded over the last seven days, for the companies a person's reminders are about (all of them when the list is empty)
    pub async fn week_orders(&self, now_secs: i64, p: &crate::prefs::Prefs) -> AppResult<crate::derived::WeekOrders> {
        let d = self.derived().await?;
        Ok(d.saved_since((now_secs - 7 * 86_400) * 1000, p.tins.is_empty(), &|tin| p.wants(tin)))
    }

    pub async fn orders_page(&self, q: &orders::Query, tin: &str, offset: usize, limit: usize) -> AppResult<Value> {
        Ok(self.derived().await?.orders_page(q, tin, offset, limit))
    }

    /// Ask the app to download one order that was found but never downloaded (the same queue as `/refresh`). Only an id the backup's own records know is queued.
    pub async fn request_order_download(&self, pdf_id: &str, chat: i64) -> Result<(crate::link::Queued, Order), AppError> {
        if !orders::is_pdf_id(pdf_id) {
            return Err(AppError::BadRequest("Qaror identifikatori notoʻgʻri".into()));
        }
        let o = self.order_meta(pdf_id).await.ok_or_else(|| AppError::NotFound("Bu qaror zaxirada yoʻq: ilovada ishni tekshirib, zaxira oling.".into()))?;
        if o.saved {
            return Ok((crate::link::Queued::Recent(0), o)); // it has been downloaded since: nothing to ask
        }
        let what = crate::link::What::Order { pdf_id: pdf_id.to_string(), case: o.case.clone(), instance: o.instance.to_string() };
        let asked = self.link.lock().unwrap().ask(what, chat, crate::state::now());
        Ok((asked, o))
    }

    /// the name a company goes by for a card or a message: the backup's, else the one the published orders give it; "" when nobody knows it
    pub async fn display_name(&self, tin: &str) -> String {
        let n = self.name_of(tin).await;
        if !n.is_empty() {
            return n;
        }
        self.derived().await.ok().and_then(|d| d.party_by_tin.get(tin).map(|i| d.party_companies[*i].name.clone())).unwrap_or_default()
    }

    /// a person's short name for a message («ali»), else their id
    pub fn person_name(&self, id: i64) -> String {
        self.acl.lock().unwrap().acl.get(id).map(|m| m.name.clone()).filter(|n| !n.is_empty()).unwrap_or_else(|| id.to_string())
    }

    /// ask the app to put a company on (`on`) or take it off its «Telegram orqali kuzatilayotgan» list: one job, everyone who asked is told when it is done. It starts NOTHING in the app.
    pub fn queue_watch(&self, tin: &str, on: bool, by: Vec<(i64, String)>, name: String) -> crate::link::Queued {
        let first = by.first().map(|b| b.0).unwrap_or(0);
        let mut l = self.link.lock().unwrap();
        let rest: Vec<i64> = by.iter().skip(1).map(|b| b.0).collect();
        let r = l.ask(crate::link::What::Watch { tin: tin.to_string(), on, by, name: name.clone() }, first, crate::state::now());
        // the others who asked join the same job (they are told too)
        for chat in rest {
            let key = format!("w{}:{tin}", u8::from(on));
            if let Some(j) = l.jobs.iter_mut().find(|j| j.what.key() == key && j.result.is_none()) {
                if !j.chats.contains(&chat) {
                    j.chats.push(chat);
                }
            }
        }
        r
    }

    /// where a company stands for this person: «on» (on the app's Telegram list), «pending» (waiting for the admin), «off»; and whether they may take it off (the admin, or who asked)
    pub fn watch_info(&self, tin: &str, uid: i64, admin: bool) -> (&'static str, bool) {
        let l = self.link.lock().unwrap();
        if let Some(by) = l.telegram.get(tin) {
            return ("on", admin || by.contains(&uid));
        }
        if l.pending.iter().any(|r| r.tin == tin) {
            return ("pending", false);
        }
        ("off", false)
    }

    /// The record of an order by its file id, for a caption.
    pub async fn order_meta(&self, pdf_id: &str) -> Option<Order> {
        let d = self.derived().await.ok()?;
        d.orders.iter().find(|o| o.pdf_id == pdf_id).cloned()
    }

    /// The bytes of an order's PDF, opened in memory (hash, authentication tag and keyed id are checked). None = the backup has no such file.
    pub async fn order_pdf(&self, pdf_id: &str) -> AppResult<Option<Vec<u8>>> {
        if !orders::is_pdf_id(pdf_id) {
            return Ok(None);
        }
        Ok(self.bucket_text(&format!("pdf:{pdf_id}")).await.map_err(Self::upstream)?.map(|t| t.as_ref().clone()))
    }

    pub async fn bill_view(&self, number: &str) -> AppResult<Bill> {
        let e = { self.st.read().await.index.bill(number) }.ok_or_else(|| AppError::NotFound("Bunday kvitansiya zaxirada yoʻq".into()))?;
        let t = self.bucket_text(&format!("bills:{}:{}", e.tin, e.year)).await.map_err(Self::upstream)?.ok_or_else(|| AppError::NotFound("Kvitansiya boʻlagi zaxirada yoʻq".into()))?;
        rows(&t).into_iter().find(|r| str_at(r, 1) == number).map(|r| bill_of(&r)).ok_or_else(|| AppError::NotFound("Kvitansiya topilmadi".into()))
    }
}

fn base64_gunzip_json(b64: &str) -> Option<Value> {
    use base64::Engine;
    let gz = base64::engine::general_purpose::STANDARD.decode(b64).ok()?;
    serde_json::from_slice(&gunzip(&gz)?).ok()
}

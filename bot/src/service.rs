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

    pub async fn company(&self, tin: &str) -> Option<Company> {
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

    pub async fn companies(&self) -> Vec<Company> {
        let mut out = Vec::new();
        for t in self.tins().await {
            if let Some(c) = self.company(&t).await {
                out.push(c);
            }
        }
        out.sort_by(|a, b| (b.bills + b.found + b.listed).cmp(&(a.bills + a.found + a.listed)));
        out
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
        let cases = { self.st.read().await.index.shard_cases(tin) };
        let mut courts: BTreeMap<String, usize> = BTreeMap::new();
        let mut per_year: BTreeMap<u32, (usize, usize)> = BTreeMap::new();
        for (_, court, yy) in &cases {
            *courts.entry(court.clone()).or_default() += 1;
            per_year.entry(2000 + yy).or_default().0 += 1;
        }
        {
            let s = self.st.read().await;
            if let Some(m) = &s.manifest {
                for b in &m.buckets {
                    let p: Vec<&str> = b.name.split(':').collect();
                    if p.first() == Some(&"bills") && p.get(1) == Some(&tin) {
                        if let Some(y) = p.get(2).and_then(|y| y.parse::<u32>().ok()) {
                            per_year.entry(y).or_default().1 += b.rows;
                        }
                    }
                }
            }
        }
        let by_year = per_year.into_iter().filter(|(y, _)| *y >= 2000).map(|(year, (cases, bills))| YearCount { year, cases, bills }).collect();
        Ok(Overview { company, cases: cases.len(), courts, by_year, party: None })
    }

    /// Every company the published orders name as a party with a sure STIR (the app's «Tomonlar»), the busiest first.
    pub async fn party_companies(&self) -> Vec<orders::PartyCompany> {
        match self.orders_all().await {
            Ok(all) => orders::party_companies(&all),
            Err(_) => Vec::new(),
        }
    }

    /// One page of the companies the orders name that the backup does NOT scrape (those are in the other list), filtered by a name (either script) or a STIR prefix.
    pub async fn party_companies_page(&self, q: &str, offset: usize, limit: usize) -> (usize, Vec<orders::PartyCompany>) {
        let mine: std::collections::HashSet<String> = self.tins().await.into_iter().collect();
        let q = q.trim();
        let digits = !q.is_empty() && q.chars().all(|c| c.is_ascii_digit());
        let list: Vec<orders::PartyCompany> = self
            .party_companies()
            .await
            .into_iter()
            .filter(|c| !mine.contains(&c.tin) && (q.is_empty() || if digits { c.tin.starts_with(q) } else { crate::party::name_matches_query(&c.name, q) }))
            .collect();
        (list.len(), list.into_iter().skip(offset).take(limit).collect())
    }

    /// The dashboard of a company the backup does not scrape but the orders name as a party: ONLY what the orders say (live cases belong to the app): its orders, in which role, in which
    /// court types and in which years (of the case's registration). `cases` and `by_year[].cases` carry ORDER counts here.
    async fn party_overview(&self, tin: &str) -> AppResult<Overview> {
        let none = || AppError::NotFound("Bunday kompaniya zaxirada yoʻq".into());
        let all = self.orders_all().await?;
        let Some(pc) = orders::party_companies(&all).into_iter().find(|c| c.tin == tin) else {
            // on the app's Telegram list but not scraped yet and not in any order: an empty dashboard (the screen says the app has not read it)
            if self.link.lock().unwrap().telegram.contains_key(tin) {
                let name = self.display_name(tin).await;
                return Ok(Overview { company: Company { tin: tin.to_string(), name, ..Default::default() }, cases: 0, courts: BTreeMap::new(), by_year: Vec::new(), party: None });
            }
            return Err(none());
        };
        let mut courts: BTreeMap<String, usize> = BTreeMap::new();
        let mut per_year: BTreeMap<u32, usize> = BTreeMap::new();
        for o in all.iter().filter(|o| orders::role_in(o, tin).is_some()) {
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
        let mut list = { self.st.read().await.index.shard_cases(tin) };
        let mut courts: BTreeMap<String, usize> = BTreeMap::new();
        for r in &list {
            *courts.entry(r.1.clone()).or_default() += 1;
        }
        let q = q.trim();
        list.retain(|r| (court.is_empty() || r.1 == court) && (q.is_empty() || r.0.contains(q)));
        // newest first: registration year, then the running number
        let tail = |k: &str| k.rsplit('/').next().and_then(|n| n.parse::<u64>().ok()).unwrap_or(0);
        list.sort_by(|a, b| b.2.cmp(&a.2).then(tail(&b.0).cmp(&tail(&a.0))).then(b.0.cmp(&a.0)));
        let total = list.len();
        let rows = list.into_iter().skip(offset).take(limit).map(|r| CaseRef { key: r.0, court: r.1, year: r.2 }).collect();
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
        let found = { self.st.read().await.index.case(num).cloned() };
        let Some(entries) = found else { return self.case_from_details(num).await };
        let e = entries.first().cloned().ok_or_else(|| AppError::NotFound("Bunday ish raqami zaxirada yoʻq".into()))?;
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
        for year in [2000 + e.yy, 2001 + e.yy, (2000 + e.yy).saturating_sub(1)] {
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
        Ok(CaseView { num: num.to_string(), court: e.court.clone(), tin: e.tin.clone(), year: e.yy, detail, row, bills, companies: entries.iter().map(|x| x.tin.clone()).collect(), company_name, role: side.role, counterparty: side.counterparty })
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
                if day < from || day > to {
                    continue;
                }
                let Side { role, counterparty } = side_by_aliases(&aliases, str_at(&r, 6), str_at(&r, 7));
                out.push(Hearing { tin: tin.clone(), company: company.clone(), case_number: str_at(&r, 0).into(), court: str_at(&r, 1).into(), day, time: str_at(&r, 3).into(), stage: str_at(&r, 4).into(), status: str_at(&r, 5).into(), plaintiff: str_at(&r, 6).into(), defendant: str_at(&r, 7).into(), role, counterparty });
            }
        }
        out.sort_by(|a, b| a.day.cmp(&b.day).then(a.time.cmp(&b.time)).then(a.case_number.cmp(&b.case_number)));
        Ok(out)
    }

    /// One page of the upcoming hearings of the next `days` days (today included), for one company (`tin`, empty = all) and a text (a part of a case
    /// number or of a party's name, in Latin), plus the company cards and the range counts the tab shows around it. The whole list is small (a few
    /// hundred rows from a handful of buckets, cached), so the filters run in memory; only `limit` rows travel to the phone.
    pub async fn hearing_page(&self, today: u32, days: u32, tin: &str, q: &str, offset: usize, limit: usize) -> AppResult<HearingPage> {
        let days = days.clamp(1, MAX_HEARING_DAYS);
        let all = self.hearings(today, add_days(today, i64::from(MAX_HEARING_DAYS) - 1)).await?;
        let q = crate::translit::to_latin(q.trim()).to_lowercase();
        let wanted = |h: &Hearing| q.is_empty() || [&h.case_number, &h.plaintiff, &h.defendant].iter().any(|f| crate::translit::to_latin(f).to_lowercase().contains(&q));
        let matching: Vec<Hearing> = all.into_iter().filter(wanted).collect();
        let last = add_days(today, i64::from(days) - 1);
        let in_range: Vec<&Hearing> = matching.iter().filter(|h| h.day <= last).collect();

        let mut companies: Vec<HearingCompany> = Vec::new();
        for h in &in_range {
            match companies.iter_mut().find(|c| c.tin == h.tin) {
                Some(c) => c.count += 1,
                None => companies.push(HearingCompany { tin: h.tin.clone(), count: 1, next_day: h.day, next_time: h.time.clone() }),
            }
        }
        companies.sort_by(|a, b| b.count.cmp(&a.count).then(a.tin.cmp(&b.tin)));

        let scoped: Vec<&Hearing> = matching.iter().filter(|h| tin.is_empty() || h.tin == tin).collect();
        let ranges = [1u32, 7, 14, 30, 60, MAX_HEARING_DAYS].into_iter().map(|d| (d, scoped.iter().filter(|h| h.day <= add_days(today, i64::from(d) - 1)).count())).collect();
        let rows_all: Vec<&Hearing> = scoped.into_iter().filter(|h| h.day <= last).collect();
        let total = rows_all.len();
        let rows = rows_all.into_iter().skip(offset).take(limit).cloned().collect();
        Ok(HearingPage { today, days, total, rows, companies, ranges })
    }

    /// The parties of the cases of these registration years (all years when `None`), from the `parties:<yy>` buckets the app's «Tomonlar» job writes: normalised case number → parties.
    async fn parties_of_years(&self, years: Option<&std::collections::BTreeSet<u32>>) -> std::collections::HashMap<String, Vec<orders::Party>> {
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

    /// Every found order of ONE case (downloaded or not): all its instances (first, appeal, cassation, …) and every order within an instance, first instance first.
    /// They are `orders:<yy>` records of the case's registration year; empty when the app has downloaded none.
    pub async fn orders_of_case(&self, num: &str) -> AppResult<Vec<Order>> {
        let n = orders::norm(num);
        let Some(yy) = orders::year_of(&n) else { return Ok(Vec::new()) };
        let Some(t) = self.bucket_text(&format!("orders:{yy}")).await.map_err(Self::upstream)? else { return Ok(Vec::new()) };
        let found: Vec<Order> = orders::parse(&t).into_iter().filter(|o| orders::norm(&o.case) == n).collect();
        Ok(orders::sorted(self.with_parties(found, Some(&std::collections::BTreeSet::from([yy]))).await))
    }

    /// When the app checked this case and found no published order (ms), if it did: the bot says «tekshirilgan, qaror eʼlon qilinmagan» instead of «unknown».
    pub async fn order_check_of(&self, num: &str) -> Option<i64> {
        let n = orders::norm(num);
        let yy = orders::year_of(&n)?;
        let t = self.bucket_text(&format!("orders:{yy}")).await.ok()??;
        orders::parse_checks(&t).into_iter().find(|(c, _)| orders::norm(c) == n).map(|(_, at)| at)
    }

    /// The downloaded orders of every case the company has (by case number, so one case's several instances stay together), newest case first.
    pub async fn orders_of_company(&self, tin: &str) -> AppResult<Vec<Order>> {
        let cases: Vec<(String, String, u32)> = { self.st.read().await.index.shard_cases(tin) };
        let wanted: std::collections::HashSet<String> = cases.iter().map(|(n, _, _)| orders::norm(n)).collect();
        let years: std::collections::BTreeSet<u32> = wanted.iter().filter_map(|n| orders::year_of(n)).collect();
        let mut out = Vec::new();
        for yy in years {
            if let Some(t) = self.bucket_text(&format!("orders:{yy}")).await.map_err(Self::upstream)? {
                out.extend(orders::parse(&t).into_iter().filter(|o| wanted.contains(&orders::norm(&o.case))));
            }
        }
        let mut out = self.with_parties(out, Some(&{ let ys: std::collections::BTreeSet<u32> = wanted.iter().filter_map(|n| orders::year_of(n)).collect(); ys })).await;
        // and the orders of cases where the company is a PARTY (the app's «Tomonlar»), which neither its court lists nor its bills show: typically the cases it is the defendant in
        let have: std::collections::HashSet<String> = out.iter().map(|o| o.id.clone()).collect();
        for o in self.orders_all().await? {
            if !have.contains(&o.id) && o.parties.iter().any(|p| orders::party_matches(p, tin)) {
                out.push(o);
            }
        }
        Ok(orders::newest_case_first(out))
    }

    /// Every order the backup knows, the newest case first (the Qarorlar tab). The `orders:<yy>` buckets are small (one per registration year) and cached.
    pub async fn orders_all(&self) -> AppResult<Vec<Order>> {
        let mut names: Vec<String> = { self.st.read().await.manifest.as_ref().map(|m| m.buckets.iter().filter(|b| b.name.starts_with("orders:")).map(|b| b.name.clone()).collect()).unwrap_or_default() };
        names.sort_by(|a, b| b.cmp(a));
        let mut out = Vec::new();
        for n in names {
            if let Some(t) = self.bucket_text(&n).await.map_err(Self::upstream)? {
                out.extend(orders::parse(&t));
            }
        }
        Ok(orders::newest_case_first(self.with_parties(out, None).await))
    }

    /// One page of the filtered orders, with the counts behind the filter chips (of everything that matches the other filters).
    pub async fn orders_page(&self, q: &orders::Query, tin: &str, offset: usize, limit: usize) -> AppResult<Value> {
        let all = self.orders_all().await?;
        // each company's cases (normalised): for the company filter and for the per-company counts
        let companies = self.companies().await;
        let mut sets: Vec<(String, String, std::collections::HashSet<String>)> = Vec::new();
        for c in &companies {
            let cs: std::collections::HashSet<String> = { self.st.read().await.index.shard_cases(&c.tin) }.into_iter().map(|(n, _, _)| orders::norm(&n)).collect();
            sets.push((c.tin.clone(), c.name.clone(), cs));
        }
        let mut q = q.clone();
        if !tin.is_empty() {
            let mut cases = sets.iter().find(|(t, _, _)| t == tin).map(|(_, _, cs)| cs.clone()).unwrap_or_default();
            // and the cases where the company is only a PARTY (the app's «Tomonlar», a sure STIR): typically the defendant, in none of its lists
            for o in all.iter().filter(|o| orders::role_in(o, tin).is_some()) {
                cases.insert(orders::norm(&o.case));
            }
            q.cases = Some(cases);
        }
        // a facet counts what the OTHER filters leave, so a choice never promises an empty list
        let without = |f: &dyn Fn(&mut orders::Query)| { let mut c = q.clone(); f(&mut c); c };
        let q_court = without(&|c| c.court.clear());
        let q_result = without(&|c| c.result.clear());
        let q_inst = without(&|c| c.instance.clear());
        let q_year = without(&|c| c.year = None);
        let q_saved = without(&|c| c.saved = None);
        let q_company = without(&|c| c.cases = None);
        let q_cname = without(&|c| c.court_name.clear());
        let q_category = without(&|c| c.category.clear());
        let q_judge = without(&|c| c.judge.clear());
        let q_party = without(&|c| c.party.clear());
        let mut courts: BTreeMap<String, usize> = BTreeMap::new();
        let mut results: BTreeMap<String, usize> = BTreeMap::new(); // by OUTCOME key (every spelling of «rad etildi» is one), else by the raw value
        let mut instances: BTreeMap<String, usize> = BTreeMap::new();
        let mut years: BTreeMap<u32, usize> = BTreeMap::new();
        let (mut saved, mut unsaved) = (0usize, 0usize);
        for o in &all {
            if q_court.matches(o) {
                *courts.entry(o.court_type.to_lowercase()).or_default() += 1;
            }
            if q_result.matches(o) && !o.result.is_empty() {
                *results.entry(orders::outcome(&o.result).map_or_else(|| o.result.to_uppercase(), |g| g.key.to_string())).or_default() += 1;
            }
            if q_inst.matches(o) && !o.instance.is_empty() {
                *instances.entry(o.instance.to_lowercase()).or_default() += 1;
            }
            if q_year.matches(o) {
                if let Some(y) = orders::year_of(&o.case) {
                    *years.entry(y).or_default() += 1;
                }
            }
            if q_saved.matches(o) {
                if o.saved { saved += 1 } else { unsaved += 1 }
            }
        }
        let by_company: Vec<Value> = sets
            .iter()
            .filter_map(|(t, name, cs)| {
                let n = all.iter().filter(|o| q_company.matches(o) && cs.contains(&orders::norm(&o.case))).count();
                (n > 0 || t == tin).then(|| serde_json::json!({ "tin": t, "name": name, "count": n }))
            })
            .collect();
        let all_companies = all.iter().filter(|o| q_company.matches(o)).count();
        // the named court, the category and the judge: the commonest values of what the OTHER filters leave (a long list: the Mini App searches it)
        const TOP: usize = 200;
        let court_names = orders::top_values(all.iter().filter(|o| q_cname.matches(o)).map(|o| o.court.as_str()), TOP);
        let categories = orders::top_values(all.iter().filter(|o| q_category.matches(o)).map(|o| o.category.as_str()), TOP);
        let judges = orders::top_values(all.iter().filter(|o| q_judge.matches(o)).map(|o| o.judge.as_str()), TOP);
        let party_list: Vec<Value> = orders::party_values(all.iter().filter(|o| q_party.matches(o)), TOP).into_iter().map(|(value, label, tin, n)| serde_json::json!({ "value": value, "label": label, "tin": tin, "count": n })).collect();
        let values = |v: Vec<(String, usize)>| v.into_iter().map(|(k, n)| serde_json::json!({ "value": k, "count": n })).collect::<Vec<_>>();
        let rows: Vec<&Order> = all.iter().filter(|o| q.matches(o)).collect();
        let mut years: Vec<(u32, usize)> = years.into_iter().collect();
        years.sort_unstable_by(|a, b| b.0.cmp(&a.0));
        let results_json: Vec<serde_json::Value> = {
            let mut v: Vec<_> = results.into_iter().collect();
            v.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
            v.into_iter().map(|(k, n)| serde_json::json!({ "value": k, "word": orders::result_word(&k), "tone": orders::outcome(&k).map_or("void", |g| g.tone), "count": n })).collect()
        };
        Ok(serde_json::json!({
            "total": rows.len(), "saved": saved, "unsaved": unsaved, "allCompanies": all_companies,
            "years": years.into_iter().map(|(y, n)| serde_json::json!({ "value": y, "count": n })).collect::<Vec<_>>(),
            "courts": courts,
            "results": results_json,
            "instances": instances.into_iter().map(|(k, n)| serde_json::json!({ "value": k, "word": orders::instance_word(&k), "count": n })).collect::<Vec<_>>(),
            "courtNames": values(court_names), "categories": values(categories), "judges": values(judges), "parties": party_list,
            "companies": by_company,
            "rows": rows.iter().skip(offset).take(limit).map(|o| orders::to_json(o)).collect::<Vec<_>>(),
        }))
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
        let what = crate::link::What::Order { pdf_id: pdf_id.to_string(), case: o.case.clone(), instance: o.instance.clone() };
        let asked = self.link.lock().unwrap().ask(what, chat, crate::state::now());
        Ok((asked, o))
    }

    /// the name a company goes by for a card or a message: the backup's, else the one the published orders give it; "" when nobody knows it
    pub async fn display_name(&self, tin: &str) -> String {
        let n = self.name_of(tin).await;
        if !n.is_empty() {
            return n;
        }
        self.party_companies().await.into_iter().find(|c| c.tin == tin).map(|c| c.name).unwrap_or_default()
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

    /// The record of an order by its file id (the buckets `orders:*` the backup names are small), for a caption.
    pub async fn order_meta(&self, pdf_id: &str) -> Option<Order> {
        let names: Vec<String> = { self.st.read().await.manifest.as_ref().map(|m| m.buckets.iter().filter(|b| b.name.starts_with("orders:")).map(|b| b.name.clone()).collect()).unwrap_or_default() };
        for n in names {
            if let Ok(Some(t)) = self.bucket_text(&n).await {
                if let Some(o) = orders::parse(&t).into_iter().find(|o| o.pdf_id == pdf_id) {
                    return Some(o);
                }
            }
        }
        None
    }

    /// The bytes of an order's PDF, opened in memory (hash, authentication tag and keyed id are checked). None = the backup has no such file.
    pub async fn order_pdf(&self, pdf_id: &str) -> AppResult<Option<Vec<u8>>> {
        if !orders::is_pdf_id(pdf_id) {
            return Ok(None);
        }
        Ok(self.bucket_text(&format!("pdf:{pdf_id}")).await.map_err(Self::upstream)?.map(|t| t.as_ref().clone()))
    }

    pub async fn bill_view(&self, number: &str) -> AppResult<Bill> {
        let e = { self.st.read().await.index.bill(number).cloned() }.ok_or_else(|| AppError::NotFound("Bunday kvitansiya zaxirada yoʻq".into()))?;
        let t = self.bucket_text(&format!("bills:{}:{}", e.tin, e.year)).await.map_err(Self::upstream)?.ok_or_else(|| AppError::NotFound("Kvitansiya boʻlagi zaxirada yoʻq".into()))?;
        rows(&t).into_iter().find(|r| str_at(r, 1) == number).map(|r| bill_of(&r)).ok_or_else(|| AppError::NotFound("Kvitansiya topilmadi".into()))
    }
}

fn base64_gunzip_json(b64: &str) -> Option<Value> {
    use base64::Engine;
    let gz = base64::engine::general_purpose::STANDARD.decode(b64).ok()?;
    serde_json::from_slice(&gunzip(&gz)?).ok()
}

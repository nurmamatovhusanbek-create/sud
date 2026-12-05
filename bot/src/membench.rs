//! Memory and speed of the bot's big structures at the archive sizes that matter (the host has 512 MB).
//! Run:  N=200000 cargo test --release membench -- --ignored --nocapture
//! (a counting allocator is installed for the test build only; it reports the live bytes a structure holds)

use crate::domain::Company;
use crate::orders::{Order, Party};
use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Instant;

pub struct Counting;
pub static LIVE: AtomicUsize = AtomicUsize::new(0);
pub static PEAK: AtomicUsize = AtomicUsize::new(0);

unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 {
        let now = LIVE.fetch_add(l.size(), Ordering::Relaxed) + l.size();
        PEAK.fetch_max(now, Ordering::Relaxed);
        System.alloc(l)
    }
    unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
        LIVE.fetch_sub(l.size(), Ordering::Relaxed);
        System.dealloc(p, l)
    }
    unsafe fn realloc(&self, p: *mut u8, l: Layout, n: usize) -> *mut u8 {
        let now = LIVE.fetch_add(n, Ordering::Relaxed) + n - l.size();
        LIVE.fetch_sub(l.size(), Ordering::Relaxed);
        PEAK.fetch_max(now, Ordering::Relaxed);
        System.realloc(p, l, n)
    }
}

fn live() -> usize {
    LIVE.load(Ordering::Relaxed)
}
fn mb(x: usize) -> usize {
    x / 1048576
}

const COURTS: [&str; 6] = ["Toshkent shahar iqtisodiy sudi", "Samarqand viloyat iqtisodiy sudi", "Andijon tumanlararo iqtisodiy sudi", "Fargʻona viloyati iqtisodiy sudi", "Тошкент шаҳар фуқаролик ишлари суди", "Buxoro viloyati iqtisodiy sudi"];
const JUDGES: [&str; 5] = ["Aliyev Bahodir Karimovich", "Рустамова Дилфуза Анваровна", "Qodirov Sherzod Abdullayevich", "Ёқубов Ёдгор Нурмаматович", "Gʻaniyev Gʻayrat"];
const CATS: [&str; 4] = ["Shartnomaviy munosabatlardan kelib chiqadigan nizolar", "Bank va moliya nizolari", "Mulkiy huquqlar", "Soliq nizolari"];

fn make_orders(n: usize) -> Vec<Order> {
    // one copy of each repeated text, as `orders::parse` keeps them
    let arc = |v: &[&str]| -> Vec<std::sync::Arc<str>> { v.iter().map(|s| std::sync::Arc::from(*s)).collect() };
    let (courts, judges, cats) = (arc(&COURTS), arc(&JUDGES), arc(&CATS));
    let insts = arc(&["FIRST", "APPEAL", "CASSATION"]);
    let results = arc(&["FULFILLED", "REFUSED", "PARTIALLY"]);
    let ctype: std::sync::Arc<str> = std::sync::Arc::from("ECONOMIC");
    let mut cases: std::collections::HashMap<usize, crate::orders::Parties> = std::collections::HashMap::new();
    (0..n)
        .map(|i| {
            let c = i / 3; // about three orders per case (one per instance)
            let case = format!("4-1001-26{:02}/{}", 1 + c % 12, c);
            let parties = cases.entry(i / 3).or_insert_with(|| std::sync::Arc::new(vec![
                Party { role: "plaintiff".into(), name: format!("\"COMPANY {}\" MCHJ", (i / 3) % 3000), tin: format!("{:09}", 200_000_000 + (i / 3) % 3000), conf: "exact".into(), kind: "company".into() },
                Party { role: "defendant".into(), name: format!("\"DEFENDANT {}\" AJ", (i / 3) % 5000), tin: format!("{:09}", 300_000_000 + (i / 3) % 5000), conf: "exact".into(), kind: "company".into() },
            ])).clone();
            Order {
                id: format!("{:08x}-1111-4000-8000-{:012x}", i, i * 7919),
                case,
                instance: insts[i % 3].clone(),
                result: results[i % 3].clone(),
                court: courts[i % 6].clone(),
                judge: judges[i % 5].clone(),
                category: cats[i % 4].clone(),
                pdf_id: format!("{:08x}-2222-4000-8000-{:012x}", i, i * 104729),
                pdf_name: format!("qaror_{i}.pdf"),
                size: 100_000,
                saved: i % 4 == 0,
                court_type: ctype.clone(),
                saved_at: if i % 4 == 0 { 1_700_000_000_000 + i as i64 } else { 0 },
                parties,
            }
        })
        .collect()
}

#[test]
#[ignore]
fn membench() {
    let n: usize = std::env::var("N").ok().and_then(|x| x.parse().ok()).unwrap_or(200_000);
    let base = live();
    let t = Instant::now();
    let orders = make_orders(n);
    let raw = live() - base;
    println!("orders as parsed: {n} orders = {} MB ({} bytes each); made in {:?}", mb(raw), raw / n, t.elapsed());
    let companies: Vec<Company> = Vec::new();
    PEAK.store(live(), Ordering::Relaxed);
    let before = live();
    let t = Instant::now();
    let d = crate::derived::Derived::build("g".into(), orders, companies, Vec::new(), &|_t, _f| {});
    let peak = PEAK.load(Ordering::Relaxed) - before;
    println!("Derived::build: {:?}; holds {} MB in all ({} bytes an order); the build peaked {} MB above the start", t.elapsed(), mb(live() - base), (live() - base) / n, mb(peak));
    let t = Instant::now();
    let q = crate::orders::Query::default();
    let v = d.orders_page(&q, "", 0, 20);
    println!("first Qarorlar page (no filter): {:?} ({} bytes)", t.elapsed(), v.to_string().len());
    let q = crate::orders::Query { q: "toshkent".into(), ..Default::default() };
    let t = Instant::now();
    let v = d.orders_page(&q, "", 0, 20);
    println!("a text filter «toshkent»: {:?} ({} bytes)", t.elapsed(), v.to_string().len());
}

#[test]
#[ignore]
fn membench_locator() {
    let companies: usize = std::env::var("C").ok().and_then(|x| x.parse().ok()).unwrap_or(100);
    let per: usize = std::env::var("P").ok().and_then(|x| x.parse().ok()).unwrap_or(5000);
    let mut texts: Vec<(String, String)> = Vec::new();
    for c in 0..companies {
        let tin = format!("{:09}", 200_000_000 + c);
        let mut t = String::new();
        for i in 0..per {
            t.push_str(&format!("[\"c\",\"4-1001-26{:02}/{}\",\"economic\",26]\n", 1 + i % 12, c * per + i));
            t.push_str(&format!("[\"b\",\"{:012}\",2026,\"4-1001-26{:02}/{}\"]\n", 260_000_000_000u64 + (c * per + i) as u64, 1 + i % 12, c * per + i));
        }
        texts.push((tin, t));
    }
    let base = live();
    let t0 = Instant::now();
    let mut ix = crate::index::Index::default();
    for (tin, t) in &texts {
        ix.replace(tin, "id", t);
    }
    let held = live() - base;
    let rows = ix.rows();
    println!("locator: {companies} companies, {rows} rows = {} MB ({} bytes a row); built in {:?}", mb(held), held / rows.max(1), t0.elapsed());
    let t = Instant::now();
    let h = ix.search_cases("4-1001-2605/1", 20);
    println!("search by case prefix: {:?} ({} hits)", t.elapsed(), h.len());
}

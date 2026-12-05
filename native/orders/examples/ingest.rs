use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Instant;

struct Counting;
static LIVE: AtomicUsize = AtomicUsize::new(0);
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 {
        LIVE.fetch_add(l.size(), Ordering::Relaxed);
        System.alloc(l)
    }
    unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
        LIVE.fetch_sub(l.size(), Ordering::Relaxed);
        System.dealloc(p, l)
    }
    unsafe fn realloc(&self, p: *mut u8, l: Layout, n: usize) -> *mut u8 {
        LIVE.fetch_add(n, Ordering::Relaxed);
        LIVE.fetch_sub(l.size(), Ordering::Relaxed);
        System.realloc(p, l, n)
    }
}
#[global_allocator]
static A: Counting = Counting;

fn main() {
    let n: u32 = std::env::args().nth(1).and_then(|x| x.parse().ok()).unwrap_or(200000);
    let mut lines = String::new();
    for i in 0..n {
        lines.push_str(&format!(r#"{{"id":"id-{i}","caseNumber":"4-1001-26{:02}/{i}","instance":"FIRST","result":"FULFILLED","court":"Toshkent shahar iqtisodiy sudi","judge":"Judge {}","category":"Shartnomaviy munosabatlardan kelib chiqadigan nizolar","pdfId":"{:08x}-0000-4000-8000-{:012x}","pdfName":"qaror_{i}.pdf","pdfSize":5000,"courtType":"ECONOMIC"}}"#, i % 30, i % 7, i, i as u64 * 7919));
        lines.push('\n');
    }
    let before = LIVE.load(Ordering::Relaxed);
    let t = Instant::now();
    let mut ix = sud_orders::bench_index();
    let rows = ix.append_lines(1, lines.as_bytes());
    let dt = t.elapsed();
    let live = LIVE.load(Ordering::Relaxed) - before;
    println!("ingest {rows} rows: {dt:?}; index holds {} MB = {} bytes per order", live / 1048576, live / rows.max(1));
    for i in (0..n).step_by(3) {
        ix.file_set(&format!("{:08x}-0000-4000-8000-{:012x}", i, i as u64 * 7919), 1000.0, 1.7e12 + i as f64);
    }
    for (label, q) in [("all, first page", r#"{"status":"all","limit":25}"#), ("never, first page", r#"{"status":"never","limit":25}"#), ("word «rustamova»", r#"{"qn":"RUSTAMOVA","ql":"rustamova","searching":true,"status":"all","limit":25}"#), ("case part", r#"{"qn":"4-1001-2615/4","ql":"4-1001-2615/4","searching":true,"status":"all","limit":25}"#), ("deep page", r#"{"status":"all","offset":300000,"limit":25}"#)] {
        let query: sud_orders::Query = serde_json::from_str(q).unwrap();
        let t = Instant::now();
        let out = ix.search(&query);
        println!("search {label}: {:?} ({} bytes of answer)", t.elapsed(), out.len());
    }
    let st = ix.stats();
    println!("text buffer {} MB ({} bytes per order)", st.text_bytes / 1048576, st.text_bytes / rows.max(1));
}

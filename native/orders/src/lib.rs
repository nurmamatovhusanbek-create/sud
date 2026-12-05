//! The index of published orders as a WebAssembly module (raw C ABI, no generated glue). The app (`src/lib/native/orders-index.ts`) owns the files and feeds this
//! module bytes; every answer is JSON in the OUT buffer (`out_ptr()` / `out_len()`), valid until the next call.
//!
//! Memory: the host `alloc`s a buffer, writes its input, calls, and `free`s the buffer. A function returns the length of its answer (negative = nothing / error).

mod fold;
mod index;

pub use index::Query;
use index::{HashSet, Index};
use std::cell::RefCell;

pub const ABI_VERSION: u32 = 1;

/// for the example that times a load on the host (not part of the ABI)
pub fn bench_index() -> Index {
    Index::new()
}

thread_local! {
    static IDX: RefCell<Index> = RefCell::new(Index::new());
    static OUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

fn input<'a>(ptr: *const u8, len: usize) -> &'a [u8] {
    if len == 0 {
        return &[];
    }
    unsafe { core::slice::from_raw_parts(ptr, len) }
}

fn lines(b: &[u8]) -> Vec<&str> {
    b.split(|c| *c == b'\n').filter(|l| !l.is_empty()).filter_map(|l| core::str::from_utf8(l).ok()).collect()
}

fn reply(s: String) -> i32 {
    OUT.with(|o| {
        let mut o = o.borrow_mut();
        o.clear();
        o.extend_from_slice(s.as_bytes());
        o.len() as i32
    })
}

fn with<R>(f: impl FnOnce(&mut Index) -> R) -> R {
    IDX.with(|i| f(&mut i.borrow_mut()))
}

#[no_mangle]
pub extern "C" fn ox_abi_version() -> u32 {
    ABI_VERSION
}

#[no_mangle]
pub extern "C" fn ox_alloc(len: usize) -> *mut u8 {
    let mut v: Vec<u8> = Vec::with_capacity(len.max(1));
    let p = v.as_mut_ptr();
    core::mem::forget(v);
    p
}

#[no_mangle]
pub extern "C" fn ox_free(ptr: *mut u8, len: usize) {
    unsafe { drop(Vec::from_raw_parts(ptr, 0, len.max(1))) }
}

#[no_mangle]
pub extern "C" fn ox_out_ptr() -> *const u8 {
    OUT.with(|o| o.borrow().as_ptr())
}

#[no_mangle]
pub extern "C" fn ox_reset() {
    with(|i| i.reset());
    OUT.with(|o| *o.borrow_mut() = Vec::new());
}

// ---- orders ----

#[no_mangle]
pub extern "C" fn ox_ingest_shard(shard: u32, ptr: *const u8, len: usize) -> i32 {
    with(|i| i.ingest_shard(shard as u16, input(ptr, len)) as i32)
}

#[no_mangle]
pub extern "C" fn ox_append_lines(shard: u32, ptr: *const u8, len: usize) -> i32 {
    with(|i| i.append_lines(shard as u16, input(ptr, len)) as i32)
}

#[no_mangle]
pub extern "C" fn ox_drop_shard(shard: u32) {
    with(|i| i.drop_shard(shard as u16));
}

#[no_mangle]
pub extern "C" fn ox_dump(offset: usize, limit: usize) -> i32 {
    reply(with(|i| i.dump(offset, limit)))
}

#[no_mangle]
pub extern "C" fn ox_by_pdf(ptr: *const u8, len: usize) -> i32 {
    let id = core::str::from_utf8(input(ptr, len)).unwrap_or("").to_string();
    match with(|i| i.by_pdf(&id)) {
        Some(s) => reply(s),
        None => -1,
    }
}

#[no_mangle]
pub extern "C" fn ox_has_order(ptr: *const u8, len: usize) -> i32 {
    let id = core::str::from_utf8(input(ptr, len)).unwrap_or("");
    with(|i| i.has_order(id)) as i32
}

#[no_mangle]
pub extern "C" fn ox_has_pdf(ptr: *const u8, len: usize) -> i32 {
    let id = core::str::from_utf8(input(ptr, len)).unwrap_or("").to_string();
    with(|i| i.has_pdf(&id)) as i32
}

/// the orders of these cases: a newline-separated list of exact case numbers
#[no_mangle]
pub extern "C" fn ox_by_cases(ptr: *const u8, len: usize) -> i32 {
    let set: HashSet<String> = lines(input(ptr, len)).into_iter().map(|s| s.to_string()).collect();
    reply(with(|i| i.by_cases(&set)))
}

/// one order by its id
#[no_mangle]
pub extern "C" fn ox_by_id(ptr: *const u8, len: usize) -> i32 {
    let id = core::str::from_utf8(input(ptr, len)).unwrap_or("").to_string();
    match with(|i| i.by_id(&id)) {
        Some(s) => reply(s),
        None => -1,
    }
}

/// the orders whose file id is in this newline-separated list (lower case)
#[no_mangle]
pub extern "C" fn ox_by_pdfs(ptr: *const u8, len: usize) -> i32 {
    let ids: HashSet<&str> = lines(input(ptr, len)).into_iter().collect();
    reply(with(|i| i.by_pdfs(&ids)))
}

/// [[case, court type, has a downloaded file]] for the distinct cases, in list order
#[no_mangle]
pub extern "C" fn ox_cases_list() -> i32 {
    reply(with(|i| i.cases_list()))
}

/// of these cases (newline-separated) the ones that have an order with a file id
#[no_mangle]
pub extern "C" fn ox_cases_with_orders(ptr: *const u8, len: usize) -> i32 {
    let cases: HashSet<&str> = lines(input(ptr, len)).into_iter().collect();
    reply(with(|i| i.cases_with_orders(&cases)).join("\n"))
}

/// [[year, lines]] of the backup's `orders:<yy>` buckets
#[no_mangle]
pub extern "C" fn ox_order_years() -> i32 {
    reply(with(|i| i.order_years()))
}

/// the bytes of one `orders:<yy>` bucket; `extra` is a JSON array of [key, line] the app adds (checks, tombstones). Negative = the extra lines were not understood.
#[no_mangle]
pub extern "C" fn ox_render_year(year: u32, ptr: *const u8, len: usize) -> i32 {
    let Ok(extra) = serde_json::from_slice::<Vec<(String, String)>>(input(ptr, len)) else { return -1 };
    let bytes = with(|i| i.render_year(year, extra));
    OUT.with(|o| {
        let mut o = o.borrow_mut();
        o.clear();
        o.extend_from_slice(&bytes);
        o.len() as i32
    })
}

/// the file ids on disk that an order carries, sorted, newline-separated
#[no_mangle]
pub extern "C" fn ox_linked_pdfs() -> i32 {
    reply(with(|i| i.linked_pdfs()).join("\n"))
}

#[no_mangle]
pub extern "C" fn ox_search(ptr: *const u8, len: usize) -> i32 {
    match serde_json::from_slice::<Query>(input(ptr, len)) {
        Ok(q) => reply(with(|i| i.search(&q))),
        Err(_) => -1,
    }
}

// ---- files, the download log, cleared and purged ----

#[no_mangle]
pub extern "C" fn ox_files_diff(names_ptr: *const u8, names_len: usize, redo_ptr: *const u8, redo_len: usize) -> i32 {
    let names = lines(input(names_ptr, names_len));
    let redo: HashSet<&str> = lines(input(redo_ptr, redo_len)).into_iter().collect();
    let need = with(|i| i.files_diff(&names, &redo));
    reply(need.join("\n"))
}

/// JSON array of `{id, size, savedAt}`
#[no_mangle]
pub extern "C" fn ox_files_set(ptr: *const u8, len: usize) -> i32 {
    #[derive(serde::Deserialize)]
    struct F {
        id: String,
        size: f64,
        #[serde(rename = "savedAt")]
        saved_at: f64,
    }
    match serde_json::from_slice::<Vec<F>>(input(ptr, len)) {
        Ok(v) => {
            with(|i| v.iter().for_each(|f| i.file_set(&f.id, f.size, f.saved_at)));
            v.len() as i32
        }
        Err(_) => -1,
    }
}

#[no_mangle]
pub extern "C" fn ox_files_del(ptr: *const u8, len: usize) {
    let ids = lines(input(ptr, len));
    with(|i| ids.iter().for_each(|id| i.file_del(id)));
}

#[no_mangle]
pub extern "C" fn ox_files_page(offset: usize, limit: usize) -> i32 {
    reply(with(|i| i.files_page(offset, limit)))
}

#[no_mangle]
pub extern "C" fn ox_files_unseen() -> i32 {
    reply(with(|i| i.files_unseen()))
}

#[no_mangle]
pub extern "C" fn ox_history_clear() {
    with(|i| i.history_clear());
}

#[no_mangle]
pub extern "C" fn ox_history_ingest(ptr: *const u8, len: usize) -> i32 {
    with(|i| i.history_ingest(input(ptr, len)) as i32)
}

#[no_mangle]
pub extern "C" fn ox_history_page(offset: usize, limit: usize) -> i32 {
    reply(with(|i| i.history_page(offset, limit)))
}

#[no_mangle]
pub extern "C" fn ox_set_hidden(ptr: *const u8, len: usize) {
    let ids = lines(input(ptr, len));
    with(|i| i.set_hidden(&ids));
}

#[no_mangle]
pub extern "C" fn ox_set_purged(ptr: *const u8, len: usize) {
    let ids = lines(input(ptr, len));
    with(|i| i.set_purged(&ids));
}

#[no_mangle]
pub extern "C" fn ox_stats() -> i32 {
    reply(serde_json::to_string(&with(|i| i.stats())).unwrap_or_default())
}

#[cfg(test)]
mod tests;

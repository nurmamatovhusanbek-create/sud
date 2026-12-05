//! The index of published orders. Pure data structure: no clock, no files, no globals (those are in `lib.rs`).
//!
//! What it holds, and what the app holds instead of it:
//!   * `rows`   every stored order (the shards' lines, deduplicated by order id: the last copy wins, the first position stays)
//!   * `pdfs`   per PDF id (lower case): is the file on disk now (`saved`, size, time), was it ever saved (`hist`: the download log), cleared by the person (`hidden`),
//!              purged (`purged`: the order is gone from every list)
//!   The app (TypeScript) owns the files; it feeds this index what it reads and asks it questions. Nothing here is written to disk.
//!
//! Memory: the strings a search scans (case number, the folded haystack, the file name) live side by side in ONE buffer (`Text`), the repeated ones (court, judge, category…)
//! are interned, and the per-PDF state is 32 bytes: about 250 bytes an order instead of the ≈ 1.8 KB a JS object with its strings costs.

use crate::fold::fold;
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

pub const NONE: u32 = u32::MAX;

// ---- ids the app accepts (UUID, or `old-<type>-<n>[-<t>]`): the same two rules as `isOrderFileId` in core/public-orders.ts ------------------------------

pub fn is_order_file_id(s: &str) -> bool {
    is_uuid(s) || is_legacy(s)
}

fn is_uuid(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 36 && b.iter().enumerate().all(|(i, c)| if matches!(i, 8 | 13 | 18 | 23) { *c == b'-' } else { c.is_ascii_hexdigit() })
}

fn is_legacy(s: &str) -> bool {
    let Some(rest) = s.strip_prefix("old-") else { return false };
    let mut parts = rest.splitn(2, '-');
    let kind = parts.next().unwrap_or("");
    if !matches!(kind, "economic" | "civil" | "administrative" | "criminal") {
        return false;
    }
    let tail = parts.next().unwrap_or("");
    let mut nums = tail.splitn(2, '-');
    let n = nums.next().unwrap_or("");
    let t = nums.next();
    let digits = |x: &str, max: usize| !x.is_empty() && x.len() <= max && x.bytes().all(|c| c.is_ascii_digit());
    digits(n, 12) && t.map_or(true, |t| digits(t, 4))
}

// ---- interning --------------------------------------------------------------------------------------------------------------------------------

struct Interner {
    map: HashMap<Rc<str>, u32>,
    list: Vec<Rc<str>>,
}

impl Interner {
    /// `list[0]` is the empty string, so «none» costs nothing
    fn new() -> Self {
        let mut i = Interner { map: HashMap::new(), list: Vec::new() };
        i.id("");
        i
    }
    fn id(&mut self, s: &str) -> u32 {
        if let Some(&i) = self.map.get(s) {
            return i;
        }
        let rc: Rc<str> = Rc::from(s);
        let i = self.list.len() as u32;
        self.list.push(rc.clone());
        self.map.insert(rc, i);
        i
    }
    fn get(&self, i: u32) -> &str {
        &self.list[i as usize]
    }
}

/// text of the rows in one buffer, side by side: scanning a hundred thousand case numbers or haystacks reads memory in order instead of chasing a pointer per row
#[derive(Default)]
struct Text {
    buf: Vec<u8>,
    /// bytes of `buf` that no row points to any more (a replaced order's old strings)
    garbage: usize,
}

type Span = (u32, u32);

impl Text {
    fn push(&mut self, s: &str) -> Span {
        let off = self.buf.len() as u32;
        self.buf.extend_from_slice(s.as_bytes());
        (off, s.len() as u32)
    }
    fn get(&self, (off, len): Span) -> &str {
        // only whole `&str`s are ever pushed, and spans only come from `push`
        unsafe { core::str::from_utf8_unchecked(&self.buf[off as usize..(off + len) as usize]) }
    }
}

// ---- what a line of a shard holds ----------------------------------------------------------------------------------------------------------

fn lenient_string<'de, D: serde::Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum E {
        S(String),
        Other(serde::de::IgnoredAny),
    }
    Ok(match E::deserialize(d)? {
        E::S(s) => s,
        E::Other(_) => String::new(),
    })
}

fn lenient_f64<'de, D: serde::Deserializer<'de>>(d: D) -> Result<f64, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum E {
        N(f64),
        Other(serde::de::IgnoredAny),
    }
    Ok(match E::deserialize(d)? {
        E::N(n) => n,
        E::Other(_) => 0.0,
    })
}

#[derive(Deserialize)]
struct Raw {
    id: String,
    #[serde(rename = "caseNumber")]
    case_number: String,
    #[serde(default, deserialize_with = "lenient_string")]
    instance: String,
    #[serde(default, deserialize_with = "lenient_string")]
    result: String,
    #[serde(default, deserialize_with = "lenient_string")]
    court: String,
    #[serde(default, deserialize_with = "lenient_string")]
    judge: String,
    #[serde(default, deserialize_with = "lenient_string")]
    category: String,
    #[serde(default, rename = "pdfId", deserialize_with = "lenient_string")]
    pdf_id: String,
    #[serde(default, rename = "pdfName", deserialize_with = "lenient_string")]
    pdf_name: String,
    #[serde(default, rename = "pdfSize", deserialize_with = "lenient_f64")]
    pdf_size: f64,
    #[serde(default, rename = "courtType", deserialize_with = "lenient_string")]
    court_type: String,
}

struct Row {
    shard: u16,
    seq: u32,
    id: Rc<str>,
    case: Span,
    /// the file id as the court wrote it, when it is not already the lower-case key of `pid` (almost never)
    pdf_raw: Option<Box<str>>,
    pdf_name: Span,
    /// `fold(court judge category pdfName)`: what a word typed in the search box is looked for in
    hay: Span,
    instance: u32,
    result: u32,
    court: u32,
    judge: u32,
    category: u32,
    ctype: u32,
    pdf_size: f64,
    pid: u32,
}

const F_SAVED: u8 = 1;
const F_HIST: u8 = 2;
const F_HIDDEN: u8 = 4;
const F_PURGED: u8 = 8;

#[derive(Default, Clone)]
struct Pdf {
    flags: u8,
    h_via: u8,
    /// the file on disk: its size and when it was saved
    size: u32,
    saved_at: f64,
    /// the download log's last line: size, time, and the file name the court gave (an index into `names`, 0 = none)
    h_size: u32,
    h_at: f64,
    h_name: u32,
}

impl Pdf {
    fn has(&self, f: u8) -> bool {
        self.flags & f != 0
    }
    fn set(&mut self, f: u8, on: bool) {
        if on {
            self.flags |= f
        } else {
            self.flags &= !f
        }
    }
}

const VIA: [&str; 3] = ["download", "import", "seen"];

pub struct Index {
    rows: Vec<Option<Row>>,
    free: Vec<u32>,
    by_id: HashMap<Rc<str>, u32>,
    shard_rows: HashMap<u16, Vec<u32>>,
    seq: u32,
    strs: Interner,
    /// file names the court gave, from the download log
    names: Interner,
    text: Text,
    pids: HashMap<Rc<str>, u32>,
    pid_keys: Vec<Rc<str>>,
    pdfs: Vec<Pdf>,
    /// pid → the slot of the order (the LAST in list order) that carries this PDF id; NONE when there is none
    owner: Vec<u32>,
    owner_dirty: bool,
    files: usize,
    hist: usize,
    hidden: usize,
    purged: usize,
    live: usize,
    order_cache: Option<Vec<u32>>,
}

impl Default for Index {
    fn default() -> Self {
        Index {
            rows: Vec::new(),
            free: Vec::new(),
            by_id: HashMap::new(),
            shard_rows: HashMap::new(),
            seq: 0,
            strs: Interner::new(),
            names: Interner::new(),
            text: Text::default(),
            pids: HashMap::new(),
            pid_keys: Vec::new(),
            pdfs: Vec::new(),
            owner: Vec::new(),
            owner_dirty: false,
            files: 0,
            hist: 0,
            hidden: 0,
            purged: 0,
            live: 0,
            order_cache: None,
        }
    }
}

// ---- results ----------------------------------------------------------------------------------------------------------------------------------

#[derive(Serialize)]
pub struct OrderOut<'a> {
    pub id: &'a str,
    #[serde(rename = "caseNumber")]
    pub case_number: &'a str,
    pub instance: &'a str,
    pub result: &'a str,
    pub court: &'a str,
    pub judge: &'a str,
    pub category: &'a str,
    #[serde(rename = "pdfId")]
    pub pdf_id: &'a str,
    #[serde(rename = "pdfName")]
    pub pdf_name: &'a str,
    #[serde(rename = "pdfSize")]
    pub pdf_size: f64,
    #[serde(rename = "courtType")]
    pub court_type: &'a str,
}

#[derive(Serialize)]
pub struct ItemOut<'a> {
    #[serde(flatten)]
    pub order: OrderOut<'a>,
    pub state: &'static str,
    pub downloaded: bool,
    pub size: f64,
    #[serde(rename = "savedAt")]
    pub saved_at: f64,
    pub hidden: bool,
}

#[derive(Serialize, Default)]
pub struct Counts {
    pub all: usize,
    pub saved: usize,
    pub gone: usize,
    pub never: usize,
    pub hidden: usize,
}

#[derive(Serialize)]
pub struct SearchOut<'a> {
    pub total: usize,
    pub items: Vec<ItemOut<'a>>,
    pub counts: Counts,
    /// stored orders (not purged)
    pub stored: usize,
    /// PDFs on disk
    #[serde(rename = "savedPdfs")]
    pub saved_pdfs: usize,
}

#[derive(Deserialize)]
pub struct Query {
    #[serde(default)]
    pub qn: String,
    #[serde(default)]
    pub ql: String,
    #[serde(default)]
    pub searching: bool,
    #[serde(default)]
    pub status: String,
    #[serde(default, rename = "courtType")]
    pub court_type: String,
    #[serde(default)]
    pub instance: String,
    #[serde(default, rename = "partyCases")]
    pub party_cases: Option<Vec<String>>,
    #[serde(default)]
    pub offset: usize,
    #[serde(default)]
    pub limit: usize,
}

#[derive(Serialize)]
pub struct FileOut<'a> {
    pub id: &'a str,
    pub size: f64,
    #[serde(rename = "savedAt")]
    pub saved_at: f64,
}

#[derive(Serialize)]
pub struct HistOut<'a> {
    #[serde(rename = "pdfId")]
    pub pdf_id: &'a str,
    pub size: f64,
    #[serde(rename = "savedAt")]
    pub saved_at: f64,
    pub name: &'a str,
    pub via: &'static str,
}

#[derive(Serialize)]
pub struct Stats {
    pub orders: usize,
    pub files: usize,
    pub history: usize,
    pub hidden: usize,
    pub purged: usize,
    pub pdf_ids: usize,
    /// bytes of the row text buffer, and how many of them no row uses any more
    pub text_bytes: usize,
    pub text_garbage: usize,
}

/// the app's `localeCompare` on the strings this index compares (case numbers, instances: digits, capital letters, `-` and `/`); anything else compares by code point
fn cmp_text(a: &str, b: &str) -> Ordering {
    a.cmp(b)
}

const SAVED: u8 = 0;
const GONE: u8 = 1;
const NEVER: u8 = 2;

/// file sizes are kept in 32 bits (a court order is a few MB); a number that does not fit is capped, never wrapped
fn to_u32(x: f64) -> u32 {
    if x.is_finite() && x > 0.0 {
        x.min(u32::MAX as f64) as u32
    } else {
        0
    }
}

impl Index {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn reset(&mut self) {
        *self = Self::default();
    }

    fn pid_of(&mut self, lower_id: &str) -> u32 {
        if let Some(&p) = self.pids.get(lower_id) {
            return p;
        }
        let rc: Rc<str> = Rc::from(lower_id);
        let p = self.pdfs.len() as u32;
        self.pids.insert(rc.clone(), p);
        self.pid_keys.push(rc);
        self.pdfs.push(Pdf::default());
        self.owner.push(NONE);
        p
    }

    fn order_key(&self, slot: u32) -> (u16, u32) {
        let r = self.rows[slot as usize].as_ref().expect("live slot");
        (r.shard, r.seq)
    }

    fn set_owner(&mut self, pid: u32, slot: u32) {
        if pid == NONE {
            return;
        }
        let cur = self.owner[pid as usize];
        if cur == NONE || cur == slot || self.rows[cur as usize].is_none() || self.order_key(slot) >= self.order_key(cur) {
            self.owner[pid as usize] = slot;
        }
    }

    /// sequence numbers run out only after four billion rows were read; then they are numbered again in list order
    fn next_seq(&mut self) -> u32 {
        if self.seq == u32::MAX - 1 {
            let slots = self.ordered();
            for (n, slot) in slots.iter().enumerate() {
                self.rows[*slot as usize].as_mut().expect("live").seq = n as u32 + 1;
            }
            self.seq = slots.len() as u32;
            self.order_cache = None;
        }
        self.seq += 1;
        self.seq
    }

    /// the text buffer is rebuilt without the strings of replaced rows once they are most of it
    fn maybe_compact(&mut self) {
        if self.text.garbage < (1 << 20) || self.text.garbage * 2 < self.text.buf.len() {
            return;
        }
        let mut fresh = Text::default();
        fresh.buf.reserve(self.text.buf.len() - self.text.garbage);
        for r in self.rows.iter_mut().flatten() {
            let (c, n, h) = (self.text.get(r.case), self.text.get(r.pdf_name), self.text.get(r.hay));
            r.case = fresh.push(c);
            r.pdf_name = fresh.push(n);
            r.hay = fresh.push(h);
        }
        self.text = fresh;
    }

    // ---- orders ----

    /// one stored line; `false` when it is not an order (not JSON, or no `id` / `caseNumber` strings): the app skips such a line too
    fn put_line(&mut self, shard: u16, line: &[u8]) -> bool {
        let Ok(raw) = serde_json::from_slice::<Raw>(line) else { return false };
        let instance = self.strs.id(&raw.instance);
        let result = self.strs.id(&raw.result);
        let court = self.strs.id(&raw.court);
        let judge = self.strs.id(&raw.judge);
        let category = self.strs.id(&raw.category);
        let ctype = self.strs.id(&raw.court_type);
        let hay = fold(&[raw.court.as_str(), raw.judge.as_str(), raw.category.as_str(), raw.pdf_name.as_str()].join(" "));
        let key = raw.pdf_id.to_lowercase();
        let pid = if raw.pdf_id.is_empty() { NONE } else { self.pid_of(&key) };
        let pdf_raw: Option<Box<str>> = if raw.pdf_id != key { Some(raw.pdf_id.as_str().into()) } else { None };
        let id: Rc<str> = Rc::from(raw.id.as_str());
        if let Some(&slot) = self.by_id.get(&id) {
            // a re-crawled order: the new copy replaces the old in place (the position of the first copy stays); a copy from an earlier shard never replaces a later one
            let old = self.rows[slot as usize].as_ref().expect("live slot");
            if old.shard > shard {
                return true;
            }
            let (keep_shard, keep_seq, old_pid) = (old.shard, old.seq, old.pid);
            self.text.garbage += (old.case.1 + old.pdf_name.1 + old.hay.1) as usize;
            let case = self.text.push(&raw.case_number);
            let pdf_name = self.text.push(&raw.pdf_name);
            let hay = self.text.push(&hay);
            self.rows[slot as usize] = Some(Row { shard: keep_shard, seq: keep_seq, id, case, pdf_raw, pdf_name, hay, instance, result, court, judge, category, ctype, pdf_size: raw.pdf_size, pid });
            if old_pid != pid {
                if old_pid != NONE && self.owner[old_pid as usize] == slot {
                    self.owner_dirty = true;
                }
                self.set_owner(pid, slot);
            }
            self.order_cache = None;
            self.maybe_compact();
            return true;
        }
        let seq = self.next_seq();
        let case = self.text.push(&raw.case_number);
        let pdf_name = self.text.push(&raw.pdf_name);
        let hay = self.text.push(&hay);
        let row = Row { shard, seq, id: id.clone(), case, pdf_raw, pdf_name, hay, instance, result, court, judge, category, ctype, pdf_size: raw.pdf_size, pid };
        let slot = if let Some(s) = self.free.pop() {
            self.rows[s as usize] = Some(row);
            s
        } else {
            self.rows.push(Some(row));
            (self.rows.len() - 1) as u32
        };
        self.by_id.insert(id, slot);
        self.shard_rows.entry(shard).or_default().push(slot);
        self.live += 1;
        self.set_owner(pid, slot);
        self.order_cache = None;
        true
    }

    /// add the lines of `text` (no removal); the number of orders read
    pub fn append_lines(&mut self, shard: u16, text: &[u8]) -> usize {
        let mut n = 0;
        for line in text.split(|b| *b == b'\n') {
            if line.is_empty() {
                continue;
            }
            if self.put_line(shard, line) {
                n += 1;
            }
        }
        n
    }

    pub fn drop_shard(&mut self, shard: u16) {
        let Some(slots) = self.shard_rows.remove(&shard) else { return };
        for slot in slots {
            // a slot may have been taken over by a later shard's copy: only this shard's own rows go
            let mine = self.rows[slot as usize].as_ref().is_some_and(|r| r.shard == shard);
            if !mine {
                continue;
            }
            let r = self.rows[slot as usize].take().expect("live slot");
            self.text.garbage += (r.case.1 + r.pdf_name.1 + r.hay.1) as usize;
            self.by_id.remove(&r.id);
            if r.pid != NONE && self.owner[r.pid as usize] == slot {
                self.owner[r.pid as usize] = NONE;
                self.owner_dirty = true;
            }
            self.free.push(slot);
            self.live -= 1;
        }
        self.order_cache = None;
        self.maybe_compact();
    }

    /// the shard's file was read again: its rows are exactly these lines
    pub fn ingest_shard(&mut self, shard: u16, text: &[u8]) -> usize {
        self.drop_shard(shard);
        self.append_lines(shard, text)
    }

    fn rebuild_owner(&mut self) {
        for o in self.owner.iter_mut() {
            *o = NONE;
        }
        let slots = self.ordered();
        for slot in slots {
            let pid = self.rows[slot as usize].as_ref().expect("live").pid;
            if pid != NONE {
                self.owner[pid as usize] = slot; // the later one in list order wins
            }
        }
        self.owner_dirty = false;
    }

    /// live slots in LIST ORDER (the app's `allOrders()`): by shard, then by position in the shard
    fn ordered(&mut self) -> Vec<u32> {
        if let Some(c) = &self.order_cache {
            return c.clone();
        }
        let mut v: Vec<u32> = (0..self.rows.len() as u32).filter(|&s| self.rows[s as usize].is_some()).collect();
        v.sort_by_key(|&s| self.order_key(s));
        self.order_cache = Some(v.clone());
        v
    }

    fn is_purged(&self, r: &Row) -> bool {
        r.pid != NONE && self.pdfs[r.pid as usize].has(F_PURGED)
    }

    fn order_out<'a>(&'a self, r: &'a Row) -> OrderOut<'a> {
        OrderOut {
            id: &r.id,
            case_number: self.text.get(r.case),
            instance: self.strs.get(r.instance),
            result: self.strs.get(r.result),
            court: self.strs.get(r.court),
            judge: self.strs.get(r.judge),
            category: self.strs.get(r.category),
            pdf_id: match (&r.pdf_raw, r.pid) {
                (Some(raw), _) => raw,
                (None, NONE) => "",
                (None, p) => &self.pid_keys[p as usize],
            },
            pdf_name: self.text.get(r.pdf_name),
            pdf_size: r.pdf_size,
            court_type: self.strs.get(r.ctype),
        }
    }

    /// orders in list order, not purged: a window of them
    pub fn dump(&mut self, offset: usize, limit: usize) -> String {
        let slots = self.ordered();
        let mut out: Vec<OrderOut> = Vec::new();
        let mut seen = 0usize;
        for slot in slots.iter() {
            let r = self.rows[*slot as usize].as_ref().expect("live");
            if self.is_purged(r) {
                continue;
            }
            if seen >= offset && out.len() < limit {
                out.push(self.order_out(r));
            }
            seen += 1;
            if out.len() >= limit && seen > offset {
                break;
            }
        }
        serde_json::to_string(&out).unwrap_or_else(|_| "[]".into())
    }

    /// the order whose file has this id (lower case): the LAST such order in list order, as the app's lookup table gives
    pub fn by_pdf(&mut self, pdf_lower: &str) -> Option<String> {
        if self.owner_dirty {
            self.rebuild_owner();
        }
        let &pid = self.pids.get(pdf_lower)?;
        let slot = self.owner[pid as usize];
        if slot == NONE {
            return None;
        }
        let r = self.rows[slot as usize].as_ref()?;
        if self.is_purged(r) {
            return None;
        }
        serde_json::to_string(&self.order_out(r)).ok()
    }

    pub fn has_order(&self, id: &str) -> bool {
        self.by_id.get(id).is_some_and(|&s| self.rows[s as usize].as_ref().is_some_and(|r| !self.is_purged(r)))
    }

    pub fn has_pdf(&mut self, pdf_lower: &str) -> bool {
        if self.owner_dirty {
            self.rebuild_owner();
        }
        let Some(&p) = self.pids.get(pdf_lower) else { return false };
        let slot = self.owner[p as usize];
        slot != NONE && self.rows[slot as usize].as_ref().is_some_and(|r| !self.is_purged(r))
    }

    /// the orders of these cases (exact case numbers), in list order
    pub fn by_cases(&mut self, cases: &HashSet<String>) -> String {
        let slots = self.ordered();
        let mut out: Vec<OrderOut> = Vec::new();
        for slot in slots.iter() {
            let r = self.rows[*slot as usize].as_ref().expect("live");
            if !self.is_purged(r) && cases.contains(self.text.get(r.case)) {
                out.push(self.order_out(r));
            }
        }
        serde_json::to_string(&out).unwrap_or_else(|_| "[]".into())
    }

    // ---- file state ----

    /// The folder was listed: `names` are the ids (lower case) of the PDFs in it. A saved file that is not in it is gone. Returns the ids to look at (`stat`): new ones, and `redo`.
    pub fn files_diff(&mut self, names: &[&str], redo: &HashSet<&str>) -> Vec<String> {
        let present: HashSet<&str> = names.iter().copied().collect();
        for pid in 0..self.pdfs.len() {
            if self.pdfs[pid].has(F_SAVED) && !present.contains(&*self.pid_keys[pid]) {
                self.pdfs[pid].set(F_SAVED, false);
                self.files -= 1;
            }
        }
        let mut need = Vec::new();
        for n in names {
            let known = self.pids.get(*n).is_some_and(|&p| self.pdfs[p as usize].has(F_SAVED));
            if !known || redo.contains(n) {
                need.push((*n).to_string());
            }
        }
        need
    }

    pub fn file_set(&mut self, id_lower: &str, size: f64, saved_at: f64) {
        let p = self.pid_of(id_lower) as usize;
        if !self.pdfs[p].has(F_SAVED) {
            self.pdfs[p].set(F_SAVED, true);
            self.files += 1;
        }
        self.pdfs[p].size = to_u32(size);
        self.pdfs[p].saved_at = saved_at;
    }

    pub fn file_del(&mut self, id_lower: &str) {
        if let Some(&p) = self.pids.get(id_lower) {
            if self.pdfs[p as usize].has(F_SAVED) {
                self.pdfs[p as usize].set(F_SAVED, false);
                self.files -= 1;
            }
        }
    }

    pub fn files_page(&self, offset: usize, limit: usize) -> String {
        let mut out = Vec::new();
        let mut seen = 0usize;
        for (p, d) in self.pdfs.iter().enumerate() {
            if !d.has(F_SAVED) {
                continue;
            }
            if seen >= offset && out.len() < limit {
                out.push(FileOut { id: &self.pid_keys[p], size: d.size as f64, saved_at: d.saved_at });
            }
            seen += 1;
        }
        serde_json::to_string(&out).unwrap_or_else(|_| "[]".into())
    }

    /// files on disk the download log does not know
    pub fn files_unseen(&self) -> String {
        let out: Vec<FileOut> = self.pdfs.iter().enumerate().filter(|(_, d)| d.has(F_SAVED) && !d.has(F_HIST)).map(|(p, d)| FileOut { id: &self.pid_keys[p], size: d.size as f64, saved_at: d.saved_at }).collect();
        serde_json::to_string(&out).unwrap_or_else(|_| "[]".into())
    }

    // ---- the download log ----

    pub fn history_clear(&mut self) {
        for d in self.pdfs.iter_mut() {
            d.set(F_HIST, false);
            d.h_name = 0;
        }
        self.hist = 0;
    }

    /// lines of `downloads.jsonl`: the last line of an id wins; a line that is not a record the app accepts is skipped
    pub fn history_ingest(&mut self, text: &[u8]) -> usize {
        #[derive(Deserialize)]
        struct L {
            #[serde(rename = "pdfId")]
            pdf_id: String,
            size: f64,
            #[serde(rename = "savedAt")]
            saved_at: f64,
            #[serde(default, deserialize_with = "lenient_string")]
            name: String,
            #[serde(default, deserialize_with = "lenient_string")]
            via: String,
        }
        let mut n = 0;
        for line in text.split(|b| *b == b'\n') {
            if line.is_empty() {
                continue;
            }
            let Ok(l) = serde_json::from_slice::<L>(line) else { continue };
            if !is_order_file_id(&l.pdf_id) {
                continue;
            }
            let p = self.pid_of(&l.pdf_id.to_lowercase()) as usize;
            if !self.pdfs[p].has(F_HIST) {
                self.pdfs[p].set(F_HIST, true);
                self.hist += 1;
            }
            let name = self.names.id(&l.name);
            let d = &mut self.pdfs[p];
            d.h_size = to_u32(l.size);
            d.h_at = l.saved_at;
            d.h_name = name;
            d.h_via = match l.via.as_str() {
                "import" => 1,
                "seen" => 2,
                _ => 0,
            };
            n += 1;
        }
        n
    }

    pub fn history_page(&self, offset: usize, limit: usize) -> String {
        let mut out = Vec::new();
        let mut seen = 0usize;
        for (p, d) in self.pdfs.iter().enumerate() {
            if !d.has(F_HIST) {
                continue;
            }
            if seen >= offset && out.len() < limit {
                out.push(HistOut { pdf_id: &self.pid_keys[p], size: d.h_size as f64, saved_at: d.h_at, name: self.names.get(d.h_name), via: VIA[d.h_via as usize] });
            }
            seen += 1;
        }
        serde_json::to_string(&out).unwrap_or_else(|_| "[]".into())
    }

    // ---- cleared and purged ----

    pub fn set_hidden(&mut self, ids: &[&str]) {
        for d in self.pdfs.iter_mut() {
            d.set(F_HIDDEN, false);
        }
        self.hidden = 0;
        for id in ids {
            let p = self.pid_of(id) as usize;
            if !self.pdfs[p].has(F_HIDDEN) {
                self.pdfs[p].set(F_HIDDEN, true);
                self.hidden += 1;
            }
        }
    }

    pub fn set_purged(&mut self, ids: &[&str]) {
        for d in self.pdfs.iter_mut() {
            d.set(F_PURGED, false);
        }
        self.purged = 0;
        for id in ids {
            let p = self.pid_of(id) as usize;
            if !self.pdfs[p].has(F_PURGED) {
                self.pdfs[p].set(F_PURGED, true);
                self.purged += 1;
            }
        }
    }

    pub fn stats(&self) -> Stats {
        Stats { orders: self.live, files: self.files, history: self.hist, hidden: self.hidden, purged: self.purged, pdf_ids: self.pdfs.len(), text_bytes: self.text.buf.len(), text_garbage: self.text.garbage }
    }

    // ---- the Qarorlar page ----

    fn state_of(&self, r: &Row) -> (u8, f64, f64, bool) {
        if r.pid == NONE {
            return (NEVER, 0.0, 0.0, false);
        }
        let d = &self.pdfs[r.pid as usize];
        let hidden = d.has(F_HIDDEN);
        if d.has(F_SAVED) {
            (SAVED, d.size as f64, d.saved_at, hidden)
        } else if d.has(F_HIST) {
            (GONE, d.h_size as f64, d.h_at, hidden)
        } else {
            (NEVER, 0.0, 0.0, hidden)
        }
    }

    /// `searchLibrary` of core/public-orders.ts: the same filters, counts, order and window
    pub fn search(&self, q: &Query) -> String {
        let party: Option<HashSet<&str>> = q.party_cases.as_ref().map(|v| v.iter().map(|s| s.as_str()).collect());
        let ct = if q.court_type.is_empty() { None } else { self.strs.map.get(q.court_type.as_str()).copied().or(Some(NONE)) };
        let inst = if q.instance.is_empty() { None } else { self.strs.map.get(q.instance.as_str()).copied().or(Some(NONE)) };
        struct M {
            slot: u32,
            state: u8,
            hidden: bool,
            at: f64,
            case: Span,
            inst: u32,
            ord: (u16, u32),
        }
        let mut matched: Vec<M> = Vec::new();
        let mut stored = 0usize;
        let text = &self.text;
        for (slot, r) in self.rows.iter().enumerate() {
            let Some(r) = r else { continue };
            if self.is_purged(r) {
                continue;
            }
            stored += 1;
            if ct.is_some_and(|c| r.ctype != c) || inst.is_some_and(|i| r.instance != i) {
                continue;
            }
            if !q.qn.is_empty() && !text.get(r.case).contains(q.qn.as_str()) && !(!q.ql.is_empty() && text.get(r.hay).contains(q.ql.as_str())) && !party.as_ref().is_some_and(|p| p.contains(text.get(r.case))) {
                continue;
            }
            let (state, _size, at, hidden) = self.state_of(r);
            matched.push(M { slot: slot as u32, state, hidden, at, case: r.case, inst: r.instance, ord: (r.shard, r.seq) });
        }
        let visible = |m: &M| q.searching || !m.hidden;
        let mut counts = Counts::default();
        for m in matched.iter().filter(|m| visible(m)) {
            counts.all += 1;
            match m.state {
                SAVED => counts.saved += 1,
                GONE => counts.gone += 1,
                _ => counts.never += 1,
            }
        }
        counts.hidden = matched.iter().filter(|m| m.hidden).count();
        let mut out: Vec<&M> = match q.status.as_str() {
            "hidden" => matched.iter().filter(|m| m.hidden).collect(),
            "all" | "" => matched.iter().filter(|m| visible(m)).collect(),
            s => {
                let want = match s {
                    "saved" => SAVED,
                    "gone" => GONE,
                    _ => NEVER,
                };
                matched.iter().filter(|m| visible(m) && m.state == want).collect()
            }
        };
        let cmp = |a: &&M, b: &&M| -> Ordering {
            a.state
                .cmp(&b.state)
                .then_with(|| b.at.partial_cmp(&a.at).unwrap_or(Ordering::Equal))
                .then_with(|| cmp_text(text.get(a.case), text.get(b.case)))
                .then_with(|| cmp_text(self.strs.get(a.inst), self.strs.get(b.inst)))
                .then_with(|| a.ord.cmp(&b.ord))
        };
        let total = out.len();
        let start = q.offset.min(total);
        let end = (start + q.limit.max(1)).min(total);
        // only the window is put in order when it is a small part of the matches (a deep page of a huge result sorts everything)
        if end < total && end * 8 < total && end > 0 {
            out.select_nth_unstable_by(end - 1, cmp);
            out[..end].sort_unstable_by(cmp);
        } else {
            out.sort_unstable_by(cmp);
        }
        let items: Vec<ItemOut> = out[start..end]
            .iter()
            .map(|m| {
                let r = self.rows[m.slot as usize].as_ref().expect("live");
                let (state, size, at, hidden) = self.state_of(r);
                ItemOut { order: self.order_out(r), state: ["saved", "gone", "never"][state as usize], downloaded: state == SAVED, size, saved_at: at, hidden }
            })
            .collect();
        let res = SearchOut { total, items, counts, stored, saved_pdfs: self.files };
        serde_json::to_string(&res).unwrap_or_else(|_| "{}".into())
    }
}

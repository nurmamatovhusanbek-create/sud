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
use std::borrow::Cow;
use std::cmp::Ordering;
use std::collections::{HashMap as StdHashMap, HashSet as StdHashSet};
use std::hash::{BuildHasherDefault, Hasher};
use std::rc::Rc;

pub const NONE: u32 = u32::MAX;

/// A small, fast, NOT collision-resistant hasher (FxHash): the keys are the app's own ids read from its own files, and the std hasher's protection against hostile keys cost more than the whole parse. 
#[derive(Default, Clone, Copy)]
pub struct Fx(u64);

impl Hasher for Fx {
    fn write(&mut self, bytes: &[u8]) {
        const K: u64 = 0x517c_c1b7_2722_0a95;
        let mut h = self.0;
        let mut chunks = bytes.chunks_exact(8);
        for c in &mut chunks {
            h = (h.rotate_left(5) ^ u64::from_le_bytes(c.try_into().unwrap())).wrapping_mul(K);
        }
        let rest = chunks.remainder();
        if !rest.is_empty() {
            let mut b = [0u8; 8];
            b[..rest.len()].copy_from_slice(rest);
            h = (h.rotate_left(5) ^ u64::from_le_bytes(b)).wrapping_mul(K);
        }
        // the length too, so «ab» and «ab\0» differ
        self.0 = (h.rotate_left(5) ^ bytes.len() as u64).wrapping_mul(K);
    }
    fn write_u8(&mut self, i: u8) {
        self.0 = (self.0.rotate_left(5) ^ i as u64).wrapping_mul(0x517c_c1b7_2722_0a95);
    }
    fn write_u32(&mut self, i: u32) {
        self.0 = (self.0.rotate_left(5) ^ i as u64).wrapping_mul(0x517c_c1b7_2722_0a95);
    }
    fn write_u64(&mut self, i: u64) {
        self.0 = (self.0.rotate_left(5) ^ i).wrapping_mul(0x517c_c1b7_2722_0a95);
    }
    fn write_usize(&mut self, i: usize) {
        self.write_u64(i as u64)
    }
    fn finish(&self) -> u64 {
        self.0
    }
}

pub type Hasher64 = BuildHasherDefault<Fx>;
pub type HashMap<K, V> = StdHashMap<K, V, Hasher64>;
pub type HashSet<K> = StdHashSet<K, Hasher64>;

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
        let mut i = Interner { map: HashMap::default(), list: Vec::new() };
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

/// a value the app would keep as it is but this index only wants when it is text (or a number): anything else reads as empty, and is skipped without being built
struct Lenient<T>(core::marker::PhantomData<T>);

macro_rules! lenient_visitor {
    ($t:ty, $expect:expr, $empty:expr, { $($fns:tt)* }) => {
        impl<'de> serde::de::Visitor<'de> for Lenient<$t> {
            type Value = $t;
            fn expecting(&self, f: &mut core::fmt::Formatter) -> core::fmt::Result {
                f.write_str($expect)
            }
            $($fns)*
            fn visit_bool<E>(self, _: bool) -> Result<$t, E> { Ok($empty) }
            fn visit_unit<E>(self) -> Result<$t, E> { Ok($empty) }
            fn visit_none<E>(self) -> Result<$t, E> { Ok($empty) }
            fn visit_seq<A: serde::de::SeqAccess<'de>>(self, mut a: A) -> Result<$t, A::Error> {
                while a.next_element::<serde::de::IgnoredAny>()?.is_some() {}
                Ok($empty)
            }
            fn visit_map<A: serde::de::MapAccess<'de>>(self, mut a: A) -> Result<$t, A::Error> {
                while a.next_entry::<serde::de::IgnoredAny, serde::de::IgnoredAny>()?.is_some() {}
                Ok($empty)
            }
        }
    };
}

lenient_visitor!(String, "a string", String::new(), {
    fn visit_str<E>(self, v: &str) -> Result<String, E> { Ok(v.to_owned()) }
    fn visit_string<E>(self, v: String) -> Result<String, E> { Ok(v) }
    fn visit_i64<E>(self, _: i64) -> Result<String, E> { Ok(String::new()) }
    fn visit_u64<E>(self, _: u64) -> Result<String, E> { Ok(String::new()) }
    fn visit_f64<E>(self, _: f64) -> Result<String, E> { Ok(String::new()) }
});

lenient_visitor!(f64, "a number", 0.0, {
    fn visit_f64<E>(self, v: f64) -> Result<f64, E> { Ok(v) }
    fn visit_i64<E>(self, v: i64) -> Result<f64, E> { Ok(v as f64) }
    fn visit_u64<E>(self, v: u64) -> Result<f64, E> { Ok(v as f64) }
    fn visit_str<E>(self, _: &str) -> Result<f64, E> { Ok(0.0) }
});

fn lenient_string<'de, D: serde::Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    d.deserialize_any(Lenient::<String>(core::marker::PhantomData))
}

fn lenient_f64<'de, D: serde::Deserializer<'de>>(d: D) -> Result<f64, D::Error> {
    d.deserialize_any(Lenient::<f64>(core::marker::PhantomData))
}

/// text that is only BORROWED from the line when it has no escapes (the usual case): no allocation per field
struct LenientCow;
impl<'de> serde::de::Visitor<'de> for LenientCow {
    type Value = Cow<'de, str>;
    fn expecting(&self, f: &mut core::fmt::Formatter) -> core::fmt::Result {
        f.write_str("a string")
    }
    fn visit_borrowed_str<E>(self, v: &'de str) -> Result<Cow<'de, str>, E> { Ok(Cow::Borrowed(v)) }
    fn visit_str<E>(self, v: &str) -> Result<Cow<'de, str>, E> { Ok(Cow::Owned(v.to_owned())) }
    fn visit_string<E>(self, v: String) -> Result<Cow<'de, str>, E> { Ok(Cow::Owned(v)) }
    fn visit_i64<E>(self, _: i64) -> Result<Cow<'de, str>, E> { Ok(Cow::Borrowed("")) }
    fn visit_u64<E>(self, _: u64) -> Result<Cow<'de, str>, E> { Ok(Cow::Borrowed("")) }
    fn visit_f64<E>(self, _: f64) -> Result<Cow<'de, str>, E> { Ok(Cow::Borrowed("")) }
    fn visit_bool<E>(self, _: bool) -> Result<Cow<'de, str>, E> { Ok(Cow::Borrowed("")) }
    fn visit_unit<E>(self) -> Result<Cow<'de, str>, E> { Ok(Cow::Borrowed("")) }
    fn visit_none<E>(self) -> Result<Cow<'de, str>, E> { Ok(Cow::Borrowed("")) }
    fn visit_seq<A: serde::de::SeqAccess<'de>>(self, mut a: A) -> Result<Cow<'de, str>, A::Error> {
        while a.next_element::<serde::de::IgnoredAny>()?.is_some() {}
        Ok(Cow::Borrowed(""))
    }
    fn visit_map<A: serde::de::MapAccess<'de>>(self, mut a: A) -> Result<Cow<'de, str>, A::Error> {
        while a.next_entry::<serde::de::IgnoredAny, serde::de::IgnoredAny>()?.is_some() {}
        Ok(Cow::Borrowed(""))
    }
}

fn lenient_cow<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Cow<'de, str>, D::Error> {
    d.deserialize_any(LenientCow)
}

#[derive(Deserialize)]
struct Raw<'a> {
    #[serde(borrow)]
    id: Cow<'a, str>,
    #[serde(borrow, rename = "caseNumber")]
    case_number: Cow<'a, str>,
    #[serde(default, borrow, deserialize_with = "lenient_cow")]
    instance: Cow<'a, str>,
    #[serde(default, borrow, deserialize_with = "lenient_cow")]
    result: Cow<'a, str>,
    #[serde(default, borrow, deserialize_with = "lenient_cow")]
    court: Cow<'a, str>,
    #[serde(default, borrow, deserialize_with = "lenient_cow")]
    judge: Cow<'a, str>,
    #[serde(default, borrow, deserialize_with = "lenient_cow")]
    category: Cow<'a, str>,
    #[serde(default, borrow, rename = "pdfId", deserialize_with = "lenient_cow")]
    pdf_id: Cow<'a, str>,
    #[serde(default, borrow, rename = "pdfName", deserialize_with = "lenient_cow")]
    pdf_name: Cow<'a, str>,
    #[serde(default, rename = "pdfSize", deserialize_with = "lenient_f64")]
    pdf_size: f64,
    #[serde(default, borrow, rename = "courtType", deserialize_with = "lenient_cow")]
    court_type: Cow<'a, str>,
}

/// A PDF id as a key: the 128 bits of a UUID (16 bytes instead of a 36-character string and a map entry for it), or the text of a legacy id (`old-economic-123`)
#[derive(Clone, PartialEq, Eq, Hash)]
enum Key {
    Uuid(u128),
    Other(Rc<str>),
}

fn parse_key(s: &str) -> Key {
    let b = s.as_bytes();
    if b.len() == 36 && b.iter().enumerate().all(|(i, c)| if matches!(i, 8 | 13 | 18 | 23) { *c == b'-' } else { c.is_ascii_hexdigit() }) {
        let mut v: u128 = 0;
        for (i, c) in b.iter().enumerate() {
            if matches!(i, 8 | 13 | 18 | 23) {
                continue;
            }
            v = (v << 4) | (*c as char).to_digit(16).unwrap() as u128;
        }
        return Key::Uuid(v);
    }
    Key::Other(Rc::from(s))
}

fn key_string(k: &Key) -> String {
    match k {
        Key::Uuid(v) => {
            let h = format!("{:032x}", v);
            format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32])
        }
        Key::Other(s) => s.to_string(),
    }
}

/// court, judge and category of an order are interned together (a few hundred combinations in a whole archive); `prefix` is `fold(court judge category)`
struct Combo {
    court: u32,
    judge: u32,
    category: u32,
    prefix: Span,
}

/// the haystack holds `ql` although `prefix` alone does not: in `tail`, or across the space between them
fn tail_has(prefix: &str, tail: &str, ql: &str) -> bool {
    if tail.is_empty() {
        return false;
    }
    if tail.contains(ql) {
        return true;
    }
    !prefix.is_empty() && ql.match_indices(' ').any(|(i, _)| prefix.ends_with(&ql[..i]) && tail.starts_with(&ql[i + 1..]))
}

/// `fold(court judge category pdfName)` contains `ql`? The haystack is `prefix`, a space, `tail` (an empty part is left out, as `fold` collapses its space).
pub fn hay_has(prefix: &str, tail: &str, ql: &str) -> bool {
    prefix.contains(ql) || tail_has(prefix, tail, ql)
}

struct Row {
    shard: u16,
    seq: u32,
    id: Rc<str>,
    case: Span,
    pdf_name: Span,
    /// `fold(pdfName)`: the same bytes as `pdf_name` when the name is already folded (usually)
    tail: Span,
    /// court, judge, category (interned together)
    combo: u32,
    instance: u32,
    result: u32,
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
    pids: HashMap<Key, u32>,
    pid_keys: Vec<Key>,
    combos: Vec<Combo>,
    combo_ix: HashMap<(u32, u32, u32), u32>,
    /// the file id as the court wrote it, for the few orders where it is not the lower case of the key: order id → text
    raw_pdf: HashMap<Rc<str>, Box<str>>,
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
            by_id: HashMap::default(),
            shard_rows: HashMap::default(),
            seq: 0,
            strs: Interner::new(),
            names: Interner::new(),
            text: Text::default(),
            pids: HashMap::default(),
            pid_keys: Vec::new(),
            combos: Vec::new(),
            combo_ix: HashMap::default(),
            raw_pdf: HashMap::default(),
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
    pub pdf_id: Cow<'a, str>,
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
pub struct FileOut {
    pub id: String,
    pub size: f64,
    #[serde(rename = "savedAt")]
    pub saved_at: f64,
}

#[derive(Serialize)]
pub struct HistOut<'a> {
    #[serde(rename = "pdfId")]
    pub pdf_id: String,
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
    /// the size of the PDFs on disk, bytes
    pub file_bytes: f64,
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

/// the case's registration year (two digits) from its number («2-1004-2603/8020» → 26): 0 when the number does not say. `registeredKey` / `orderYear` of the app.
pub fn year_of(case: &str) -> u32 {
    let b = case.as_bytes();
    let mut i = 0;
    let digits = |i: &mut usize| {
        let s = *i;
        while *i < b.len() && b[*i].is_ascii_digit() {
            *i += 1;
        }
        *i > s
    };
    if !digits(&mut i) || b.get(i) != Some(&b'-') {
        return 0;
    }
    i += 1;
    if !digits(&mut i) || b.get(i) != Some(&b'-') {
        return 0;
    }
    i += 1;
    if i + 5 <= b.len() && b[i..i + 4].iter().all(|c| c.is_ascii_digit()) && b[i + 4] == b'/' {
        let yymm: u32 = case[i..i + 4].parse().unwrap_or(0);
        return yymm / 100;
    }
    0
}

/// a JS number as `JSON.stringify` writes it (a whole number without «.0»)
fn js_number(x: f64) -> String {
    if x.is_finite() && x.fract() == 0.0 && x.abs() < 1e15 {
        format!("{}", x as i64)
    } else {
        serde_json::to_string(&x).unwrap_or_else(|_| "null".into())
    }
}

fn js_str(s: &str) -> String {
    serde_json::to_string(s).unwrap_or_else(|_| "\"\"".into())
}

/// `orderLine` of lib/orders-buckets.ts: [id, case, instance, result, court, judge, category, file id (lower case), file name, size, court type, saved at (rounded)]
fn order_line(ix: &Index, r: &Row, saved_at: f64) -> String {
    let pdf = ix.key_text(r.pid);
    let combo = &ix.combos[r.combo as usize];
    format!(
        "[{},{},{},{},{},{},{},{},{},{},{},{}]",
        js_str(&r.id),
        js_str(ix.text.get(r.case)),
        js_str(ix.strs.get(r.instance)),
        js_str(ix.strs.get(r.result)),
        js_str(ix.strs.get(combo.court)),
        js_str(ix.strs.get(combo.judge)),
        js_str(ix.strs.get(combo.category)),
        js_str(&pdf),
        js_str(ix.text.get(r.pdf_name)),
        js_number(r.pdf_size),
        js_str(ix.strs.get(r.ctype)),
        js_number((saved_at + 0.5).floor()),
    )
}

impl Index {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn reset(&mut self) {
        *self = Self::default();
    }

    fn pid_of(&mut self, lower_id: &str) -> u32 {
        let k = parse_key(lower_id);
        if let Some(&p) = self.pids.get(&k) {
            return p;
        }
        let p = self.pdfs.len() as u32;
        self.pids.insert(k.clone(), p);
        self.pid_keys.push(k);
        self.pdfs.push(Pdf::default());
        self.owner.push(NONE);
        p
    }

    /// the pid of this id (lower case) when there is one
    fn find_pid(&self, id: &str) -> Option<u32> {
        self.pids.get(&parse_key(id)).copied()
    }

    fn key_text(&self, pid: u32) -> String {
        key_string(&self.pid_keys[pid as usize])
    }

    fn combo_of(&mut self, court: u32, judge: u32, category: u32) -> u32 {
        if let Some(&c) = self.combo_ix.get(&(court, judge, category)) {
            return c;
        }
        let prefix = fold(&[self.strs.get(court), self.strs.get(judge), self.strs.get(category)].join(" "));
        let span = self.text.push(&prefix);
        let c = self.combos.len() as u32;
        self.combos.push(Combo { court, judge, category, prefix: span });
        self.combo_ix.insert((court, judge, category), c);
        c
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
        for c in self.combos.iter_mut() {
            c.prefix = fresh.push(self.text.get(c.prefix));
        }
        for r in self.rows.iter_mut().flatten() {
            let same = r.tail == r.pdf_name;
            let (c, n, h) = (self.text.get(r.case), self.text.get(r.pdf_name), self.text.get(r.tail));
            r.case = fresh.push(c);
            r.pdf_name = fresh.push(n);
            r.tail = if same { r.pdf_name } else { fresh.push(h) };
        }
        self.text = fresh;
    }

    // ---- orders ----

    /// one stored line; `false` when it is not an order (not JSON, or no `id` / `caseNumber` strings): the app skips such a line too
    fn put_line(&mut self, shard: u16, line: &[u8]) -> bool {
        let Ok(raw) = serde_json::from_slice::<Raw>(line) else { return false };
        let raw = &raw;
        let instance = self.strs.id(&raw.instance);
        let result = self.strs.id(&raw.result);
        let court = self.strs.id(&raw.court);
        let judge = self.strs.id(&raw.judge);
        let category = self.strs.id(&raw.category);
        let ctype = self.strs.id(&raw.court_type);
        let combo = self.combo_of(court, judge, category);
        let name_folded = fold(&raw.pdf_name);
        let key = raw.pdf_id.to_lowercase();
        let pid = if raw.pdf_id.is_empty() { NONE } else { self.pid_of(&key) };
        // the file id as written, kept only when it is not the canonical lower-case form of its key
        let pdf_raw: Option<Box<str>> = if pid != NONE && *raw.pdf_id != *self.key_text(pid) { Some((&*raw.pdf_id).into()) } else { None };
        let id: Rc<str> = Rc::from(&*raw.id);
        if let Some(&slot) = self.by_id.get(&id) {
            // a re-crawled order: the new copy replaces the old in place (the position of the first copy stays); a copy from an earlier shard never replaces a later one
            let old = self.rows[slot as usize].as_ref().expect("live slot");
            if old.shard > shard {
                return true;
            }
            let (keep_shard, keep_seq, old_pid) = (old.shard, old.seq, old.pid);
            self.text.garbage += (old.case.1 + old.pdf_name.1 + if old.tail == old.pdf_name { 0 } else { old.tail.1 }) as usize;
            let case = self.text.push(&raw.case_number);
            let pdf_name = self.text.push(&raw.pdf_name);
            let tail = if *name_folded == *raw.pdf_name { pdf_name } else { self.text.push(&name_folded) };
            match pdf_raw {
                Some(r) => {
                    self.raw_pdf.insert(id.clone(), r);
                }
                None => {
                    self.raw_pdf.remove(&*id);
                }
            }
            self.rows[slot as usize] = Some(Row { shard: keep_shard, seq: keep_seq, id, case, pdf_name, tail, combo, instance, result, ctype, pdf_size: raw.pdf_size, pid });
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
        let tail = if *name_folded == *raw.pdf_name { pdf_name } else { self.text.push(&name_folded) };
        let row = Row { shard, seq, id: id.clone(), case, pdf_name, tail, combo, instance, result, ctype, pdf_size: raw.pdf_size, pid };
        let slot = if let Some(s) = self.free.pop() {
            self.rows[s as usize] = Some(row);
            s
        } else {
            self.rows.push(Some(row));
            (self.rows.len() - 1) as u32
        };
        if let Some(r) = pdf_raw {
            self.raw_pdf.insert(id.clone(), r);
        }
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
            self.text.garbage += (r.case.1 + r.pdf_name.1 + if r.tail == r.pdf_name { 0 } else { r.tail.1 }) as usize;
            self.raw_pdf.remove(&*r.id);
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
            court: self.strs.get(self.combos[r.combo as usize].court),
            judge: self.strs.get(self.combos[r.combo as usize].judge),
            category: self.strs.get(self.combos[r.combo as usize].category),
            pdf_id: if r.pid == NONE {
                Cow::Borrowed("")
            } else {
                // the id as the court wrote it, when that is not the canonical lower-case form
                match self.raw_pdf.get(&*r.id) {
                    Some(raw) => Cow::Borrowed(&**raw),
                    None => Cow::Owned(self.key_text(r.pid)),
                }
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
        let pid = self.find_pid(pdf_lower)?;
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
        let Some(p) = self.find_pid(pdf_lower) else { return false };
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
        let present: HashSet<Key> = names.iter().map(|n| parse_key(n)).collect();
        for pid in 0..self.pdfs.len() {
            if self.pdfs[pid].has(F_SAVED) && !present.contains(&self.pid_keys[pid]) {
                self.pdfs[pid].set(F_SAVED, false);
                self.files -= 1;
            }
        }
        let mut need = Vec::new();
        for n in names {
            let known = self.find_pid(n).is_some_and(|p| self.pdfs[p as usize].has(F_SAVED));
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
        if let Some(p) = self.find_pid(id_lower) {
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
                out.push(FileOut { id: self.key_text(p as u32), size: d.size as f64, saved_at: d.saved_at });
            }
            seen += 1;
        }
        serde_json::to_string(&out).unwrap_or_else(|_| "[]".into())
    }

    /// files on disk the download log does not know
    pub fn files_unseen(&self) -> String {
        let out: Vec<FileOut> = self.pdfs.iter().enumerate().filter(|(_, d)| d.has(F_SAVED) && !d.has(F_HIST)).map(|(p, d)| FileOut { id: self.key_text(p as u32), size: d.size as f64, saved_at: d.saved_at }).collect();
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
                out.push(HistOut { pdf_id: self.key_text(p as u32), size: d.h_size as f64, saved_at: d.h_at, name: self.names.get(d.h_name), via: VIA[d.h_via as usize] });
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
        let file_bytes = self.pdfs.iter().filter(|d| d.has(F_SAVED)).map(|d| d.size as f64).sum();
        Stats { orders: self.live, files: self.files, history: self.hist, hidden: self.hidden, purged: self.purged, pdf_ids: self.pdfs.len(), file_bytes, text_bytes: self.text.buf.len(), text_garbage: self.text.garbage }
    }

    // ---- whole-archive readers, answered without handing every order to the app ----

    /// one order by its id (not purged)
    pub fn by_id(&self, id: &str) -> Option<String> {
        let &slot = self.by_id.get(id)?;
        let r = self.rows[slot as usize].as_ref()?;
        if self.is_purged(r) {
            return None;
        }
        serde_json::to_string(&self.order_out(r)).ok()
    }

    /// every order (not purged) whose file id is one of `ids` (lower case)
    pub fn by_pdfs(&mut self, ids: &HashSet<&str>) -> String {
        let slots = self.ordered();
        let keys: HashSet<Key> = ids.iter().map(|i| parse_key(i)).collect();
        let mut out: Vec<OrderOut> = Vec::new();
        for slot in slots.iter() {
            let r = self.rows[*slot as usize].as_ref().expect("live");
            if r.pid != NONE && !self.is_purged(r) && keys.contains(&self.pid_keys[r.pid as usize]) {
                out.push(self.order_out(r));
            }
        }
        serde_json::to_string(&out).unwrap_or_else(|_| "[]".into())
    }

    /// the distinct cases of the orders in list order: [case number, court type, has a downloaded file] (a case is «downloaded» when ANY of its orders is)
    pub fn cases_list(&mut self) -> String {
        let slots = self.ordered();
        let mut idx: HashMap<&str, usize> = HashMap::default();
        let mut out: Vec<(&str, &str, bool)> = Vec::new();
        for slot in slots.iter() {
            let r = self.rows[*slot as usize].as_ref().expect("live");
            if self.is_purged(r) {
                continue;
            }
            let downloaded = r.pid != NONE && self.pdfs[r.pid as usize].has(F_SAVED);
            let case = self.text.get(r.case);
            match idx.get(case) {
                Some(&i) => out[i].2 |= downloaded,
                None => {
                    idx.insert(case, out.len());
                    out.push((case, self.strs.get(r.ctype), downloaded));
                }
            }
        }
        serde_json::to_string(&out).unwrap_or_else(|_| "[]".into())
    }

    /// which of these cases have an order with a file id (the ones the backup lists)
    pub fn cases_with_orders(&self, cases: &HashSet<&str>) -> Vec<String> {
        let mut found: HashSet<&str> = HashSet::default();
        for r in self.rows.iter().flatten() {
            if r.pid == NONE || self.is_purged(r) {
                continue;
            }
            let c = self.text.get(r.case);
            if cases.contains(c) {
                found.insert(c);
            }
        }
        found.into_iter().map(|s| s.to_string()).collect()
    }

    // ---- the backup's `orders:<yy>` buckets ----

    /// [year, number of order lines] for every registration year, ascending; only orders with a file id are listed (as the backup lists them)
    pub fn order_years(&self) -> String {
        let mut by: std::collections::BTreeMap<u32, usize> = std::collections::BTreeMap::new();
        for r in self.rows.iter().flatten() {
            if r.pid != NONE && !self.is_purged(r) {
                *by.entry(year_of(self.text.get(r.case))).or_default() += 1;
            }
        }
        serde_json::to_string(&by.into_iter().collect::<Vec<_>>()).unwrap_or_else(|_| "[]".into())
    }

    /// The text of one `orders:<yy>` bucket, byte for byte what `orderBuckets` of the app writes: one JSON array per order, then the lines the app passes (`extra`: [key, line]
    /// for the «checked, nothing published» and the tombstones), all in the order of their keys (UTF-16 code units, as JS `<` compares), a newline after each.
    pub fn render_year(&self, year: u32, extra: Vec<(String, String)>) -> Vec<u8> {
        let mut lines: Vec<(&str, String)> = Vec::new();
        for r in self.rows.iter().flatten() {
            if r.pid == NONE || self.is_purged(r) || year_of(self.text.get(r.case)) != year {
                continue;
            }
            let d = &self.pdfs[r.pid as usize];
            let saved_at = if d.has(F_SAVED) { d.saved_at } else { 0.0 };
            lines.push((&r.id, order_line(self, r, saved_at)));
        }
        let mut all: Vec<(&str, &str)> = lines.iter().map(|(k, l)| (*k, l.as_str())).collect();
        for (k, l) in &extra {
            all.push((k.as_str(), l.as_str()));
        }
        all.sort_by(|a, b| a.0.encode_utf16().cmp(b.0.encode_utf16()));
        let mut out = Vec::with_capacity(all.iter().map(|(_, l)| l.len() + 1).sum());
        for (_, l) in all {
            out.extend_from_slice(l.as_bytes());
            out.push(b'\n');
        }
        out
    }

    /// the file ids (lower case) that are on disk AND carried by an order of the list: the PDFs the backup holds, sorted
    pub fn linked_pdfs(&mut self) -> Vec<String> {
        let mut v: Vec<String> = Vec::new();
        let mut seen: HashSet<u32> = HashSet::default();
        for r in self.rows.iter().flatten() {
            if r.pid != NONE && !self.is_purged(r) && self.pdfs[r.pid as usize].has(F_SAVED) && seen.insert(r.pid) {
                v.push(self.key_text(r.pid));
            }
        }
        v.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
        v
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
        // does a combination of court, judge and category (the long part of the haystack) hold the query? decided once per combination, not once per order
        let mut combo_hit: Vec<u8> = vec![0; self.combos.len()];
        for (slot, r) in self.rows.iter().enumerate() {
            let Some(r) = r else { continue };
            if self.is_purged(r) {
                continue;
            }
            stored += 1;
            if ct.is_some_and(|c| r.ctype != c) || inst.is_some_and(|i| r.instance != i) {
                continue;
            }
            if !q.qn.is_empty() && !text.get(r.case).contains(q.qn.as_str()) {
                let by_words = !q.ql.is_empty() && {
                    let c = r.combo as usize;
                    let prefix = text.get(self.combos[c].prefix);
                    if combo_hit[c] == 0 {
                        combo_hit[c] = if prefix.contains(q.ql.as_str()) { 1 } else { 2 };
                    }
                    // the combination holds the words: no need to look at the file name; otherwise the file name alone, or across the joining space
                    combo_hit[c] == 1 || tail_has(prefix, text.get(r.tail), q.ql.as_str())
                };
                if !by_words && !party.as_ref().is_some_and(|p| p.contains(text.get(r.case))) {
                    continue;
                }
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
        // (two selections, not a sort of everything: the items before the window are only separated out, then the window is put in order)
        if start < end {
            if start > 0 {
                out.select_nth_unstable_by(start, cmp);
            }
            let window = &mut out[start..];
            if end - start < window.len() {
                window.select_nth_unstable_by(end - start - 1, cmp);
            }
            window[..end - start].sort_unstable_by(cmp);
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

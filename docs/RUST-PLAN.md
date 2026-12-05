# RUST-PLAN — where Rust pays off in the app, measured

Written Dec 2026 after measuring the real code (`scripts/bench/`). Rule for this file: **a function goes to Rust only with a number in this table**; re-run the bench before and after, and put both numbers in the commit message.

## 0. Status (5 Dec 2026): done, measured, and what is next

| # | Job | State | Result |
|---|---|---|---|
| 1 | Captcha proof-of-work | **done** (`native/pow`, `src/lib/native/pow.ts`, used by `solvePow` in `lib/billing.ts`) | the SAME nonce as the JS loop (tested on 18 challenge/difficulty pairs), ≈ 20–30 ms instead of ≈ 125 ms at the site's difficulty 16; checked with `crypto` before it is used; JS loop is the fallback |
| 2 | Orders in memory + the Qarorlar page (`allOrders`, `searchLibrary`, `listPdfs`, `downloads.jsonl`) | **done** (`native/orders`, `src/lib/native/orders-index.ts`, `public-orders/{store,pdf-store,library-index}.ts`) | at 200 000 orders: page 6–50 ms (JS 50–470 ms), ≈ 450 bytes an order (JS ≈ 1.8 KB); during a download run, a page after each saved PDF: **6 ms median vs 208 ms** (100 k orders, 50 k files) and no longer growing with the archive; production server RSS 171 MB vs 244 MB at 60 k orders; answers identical on 7 real HTTP queries |
| 2b | The readers that want the whole archive: the backup's `orders:<yy>` buckets, the party job's case list, the download schedule's pick, purge, restore, HAR import, the filter crawl's known ids, the data map | **done** (same module; `orders-buckets.ts`, `party-job-real.ts`, `download-schedule-real.ts`, `purge-hidden.ts`, `orders-restore.ts`, `import-har/route.ts`, `data-map.ts`) | no copy of the archive as JS objects any more: Rust renders each year's bucket (byte for byte what the TypeScript renders: tested on text with quotes, escapes, emoji, U+2028, capitals, fractional file times, tombstones) when the backup asks for it; the others ask the index a question (by id, by file ids, the distinct cases, which cases have an order…) |
| 2c | Index speed and size | **done** | text borrowed from each line instead of copied, FxHash for the id maps, one-pass ASCII fold, **file ids stored as 16 raw bytes**, **court + judge + category interned together** (a few hundred combinations; their folded text is searched once per combination, not once per order; the file name is searched on its own and across the joining space, tested against the folded whole), the rare «id as written» moved out of the row, a deep page taken with two selections instead of a sort of everything: **200 000 orders: 384 bytes an order (was 527), ingest 310–350 ms native / ≈ 650 ms WASM; 1 000 000 orders: 394 bytes an order = 375 MB (was ≈ 630), first page 45–90 ms (the machine's timings vary by half between runs), deep page ≈ 120 ms (was 320)** (`native/orders/examples/ingest.rs`) |
| 3 | Backup bucket gzip / gunzip on the event loop | **done, no Rust needed** (`zlib` is native C already; it was the SYNC calls that froze every lane for a second) | `backup.ts` / `telegram-index.ts` use the thread pool (`zlib.gzip` / `gunzip`); `scryptSync` (≈ 100 ms once per backup or restore) is left |
| 3b | The bot's own memory (Render, 512 MB): locator, derived tables, bucket opening | **done, committed, not deployed** (`bot/src/{index,derived,orders,backup,state}.rs`, measured by `bot/src/membench.rs`) | locator 255 → 36 MB per 1 M rows, Derived 267-350 → 154 MB per 200 k orders, first page 85 → 46 ms; list of cuts in design-notes 26 |
| 4 | Party name matching | not done | irrelevant (network-bound) |
| 5 | Reading the order PDFs (parties from the decision text) | **owner said: not wanted** | – |

What is still linear in the archive (known, measured, acceptable): `allOrders()` / `listPdfs()` remain as compatibility (nothing on a hot path or in a job calls them with the module on; they build a copy on demand and drop it 30 s later); a whole read of the PDF folder happens once a minute at most while downloads run (`REVALIDATE_MS`), and at start; the first request after a start ingests every shard (≈ 0.7 s per 200 k orders). The next levers past 1 M orders (≈ 390 bytes an order live now): the id → row map keeps a second copy of each order id (≈ −30 B with a table that points into the row), a struct-of-arrays row for faster scans (a scan of 1 M rows is memory-bound, 45–90 ms), and a saved snapshot of the index so a start does not re-read every shard (≈ 2 s per million). The party table (`order_parties`, SQL) could move next to the index.

## 1. Where Rust lives

`bot/` (Render): the Telegram bot and Mini App, 12 900 lines, own crate, `cargo test` (228 tests). Layout: [MAP.md](./MAP.md) §7. `native/` (the owner's PC): two WebAssembly modules, `pow` and `orders`, see §7 below. The app (Next.js, Bun/Node) is TypeScript; the captcha reader is `onnxruntime-node` (already native).

## 2. The honest picture: what limits the app (analysis that preceded the work; §0 has the outcome)

* **Throughput of downloads / searches is NOT CPU.** It is the pacing on purpose (10 s per search, 4 s rest per file per route), the captcha, and Cloudflare's request quota. A faster language does not make 200 000 files arrive sooner; more routes and fewer captcha calls do (done: lanes, reader first).
* What a faster language CAN fix: (a) the **event loop blocked** by CPU work while 10 lanes wait (PoW, sync gzip, scrypt), (b) **memory that grows with the archive** (all orders in the JS heap), (c) **work repeated on every page turn** that is linear in the archive (log re-parse, folder listing, full scan).
* Several of those could also be fixed by a plain algorithm change in TypeScript (incremental log, SQLite, `async` zlib, a worker thread). The owner's decision: go to Rust for the archive-sized jobs, because 200 000 orders is only the bar of one week and the archive will go beyond what TypeScript can hold.

## 3. Measurements (this sandbox, Bun 1.4, x86-64; owner's PC is Windows, expect the same ratios)

| # | Job | JS today | Rust | Gain | Evidence |
|---|---|---|---|---|---|
| 1 | **Captcha proof-of-work** (`solvePow`, difficulty **16** read from the live site) | 126 ms avg (88 k hashes, 1.8 µs each), blocks the event loop; ≈ 2.2 pictures per file | native 4 ms; **WASM 20–30 ms** | 4–6× (WASM), ≈ 30× (native); blocking per file 0.3 s → 0.05 s | `scripts/bench/pow.ts`, `pow-wasm.ts` |
| 2 | **Orders in memory** (`allOrders` + `searchLibrary`) at **200 000** orders | +370 MB RSS (150 MB heap), 250 ms to parse, 60–400 ms per request | compact columnar index ≈ 40–60 MB (interned strings), < 20 ms per request (estimate, not built) | memory ≈ 6×, time ≈ 10× | `scripts/bench/orders.ts 200000` |
| 3 | same at **33 283** (today) | +70 MB RSS, 5–50 ms | – | not worth it today | `scripts/bench/orders.ts 33283` |
| 4 | `downloads.jsonl` re-parse after each saved file | whole file, every request while downloading (owner's log 399 ms at 23 k lines; ≈ 3.5 s at 200 k by linear growth) | tail-only read | linear → constant | code: `pdf-store.loadDownloads` |
| 5 | `listPdfs` after each saved file | `readdir` of the whole folder (owner's log 359 ms at 23 k) | `read_dir` + metadata from the directory entry (no `stat` per file on Windows) | ≈ 3–10× on Windows (unmeasured here) | code: `pdf-store.listPdfs` |
| 6 | Backup bucket `gzipSync` / `scryptSync` | sync on the event loop (≤ 19 MB per piece; scrypt N=2^15 ≈ 100 ms) | – | async zlib in TS is enough | `lib/backup.ts`, `lib/backup-crypto.ts` |
| 7 | Party name matching (`matchOrginfo`, 30 hits) | 1.6 ms per call; 38 k parties ≈ 1 min CPU in total | 0.05–0.1 ms | irrelevant (network-bound) | `scripts/bench/names.ts` |
| 8 | Captcha reader (decode PNG, resize, ONNX) | ≈ 10 ms, ONNX already native | – | none | `lib/captcha-ocr` |

## 4. The order that was recommended (historic: the owner chose «Rust, not TypeScript fixes, because the archive will outgrow them»; §0 says what was done)

1. **Incremental logs and listings in TypeScript (rows 4 and 5, no Rust).** Remember the byte offset of `downloads.jsonl` and parse only the new tail; keep the PDF list in memory and update it from the app's own writes (`noteFile` already exists); full re-read only on the 60 s revalidation. Cost: small; removes the linear-per-request cost that grows with every download. Test: extend `pdf-store` tests.
2. **PoW → Rust/WASM (row 1).** A 30 KB `.wasm` built from a 40-line crate (`scripts/bench/pow-wasm/`), committed with its SHA-256 pinned in the loader, exactly like `models/captcha` (nothing downloaded at run time, **no Rust toolchain needed on the owner's PC**; the build step is documented and runs here/CI). Fallback: if the module fails to load, the current JS solver runs (same answer: the nonce is verified with `crypto` before it is sent). Then optionally move it to a worker thread so even 30 ms never blocks. Test: nonce verified for difficulties 1..22 against the JS function; timing in the bench.
3. **Orders index (rows 2–3): decide by archive size.** At today's 33 k nothing hurts. Toward 200 k the heap is the problem. Two ways: (a) **SQLite** (`orders` + `downloads` tables, filter/sort/paging in SQL, FTS or indexed columns; the file is already the app's database; AGENTS.md says «nothing in a route may read all rows of a big table into memory» and the orders store breaks that rule); (b) a Rust index in WASM/addon. (a) is less code and no new moving part; (b) only wins if the query is more than paging (substring search over court/judge/category on 200 k rows is the one case: SQLite `LIKE '%x%'` scans too). Do (a) when the archive passes ≈ 80 k, re-measure, and only then consider (b).
4. **Read the order PDFs themselves (new capability, the strategic Rust job).** Today the app never opens a PDF: parties are GUESSED by searching orginfo by name (38 k parties, ambiguity, slow, wrong at times). A decision's text names its parties (and may carry their STIR). Extracting text from 200 000 PDFs (≈ 20 GB) and indexing it is CPU- and memory-bound and is where Rust (`pdf` crates, `tantivy`) beats JS by a wide margin, and would also give full-text search inside decisions. **Unverified:** whether the civil/economic PDFs have a text layer (the notes say criminal ones are scans). **Owner check, 2 minutes:** open one downloaded PDF in a browser and try to select a line of text; or run `pdftotext file.pdf -` on it. If the text comes out, this becomes item 1 of real value; if they are scans it needs OCR and the plan changes.
5. Not worth porting: party name matching, the reader, snapshot/JSON handling, docx filling, report building.

## 5. How Rust reaches the owner's PC (the constraint that decides the design)

The owner runs `bun run dev` on Windows and does not build Rust; the bot is built by Render's Dockerfile. So:

| Option | Toolchain on the PC | Speed | Fit |
|---|---|---|---|
| **WASM module, committed + SHA pinned** (like `models/captcha`) | none | 4–6× JS for hashing; near-native for index code | **best default**: same delivery as the ONNX model, same «nothing downloaded» rule, runs in Bun and Node |
| Native addon (napi-rs) | needs Rust + MSVC build tools, or committed prebuilt `.node` per OS | native | only if WASM proves too slow; prebuilts per platform are a maintenance burden |
| Sidecar executable (`sud-native.exe` over stdin/stdout) | none if committed | native | for the PDF text job (long-running, own memory, crash-isolated), not for a 4 ms call |
| More code in `bot/` | – | – | wrong place: the bot has no access to the files on the PC |

Layout when the first module lands: `native/<module>/` (own crate, `Cargo.toml`, tests), build output copied to `native/dist/<module>.wasm` with its hash in `native/README.md` and a checking loader `src/lib/native/<module>.ts` (hash check, JS fallback, one test that both agree). `bun run map` lists the new env/storage; add the crate to MAP.md §4 and to AGENTS.md §3.

## 6. Rules when you add Rust here

1. A number first (`scripts/bench/`), the same number after. No port without a measured gain in §3.
2. Pure functions only at the boundary (bytes in, bytes out); no I/O, no network, no secrets in a module.
3. Always a JS fallback and a test that proves both give the same answer; the app must start with the module missing.
4. Pin the artifact by SHA-256; never download code at run time; never turn off any certificate check.
5. `cargo test` for the crate must be in the gates list (AGENTS.md §2) once one exists.
6. Keep `bot/` (Render) and `native/` (PC) separate crates; share nothing by path, only by documented formats.

## 7. The `native/` modules (how they are built, loaded, fed and checked)

```
native/Cargo.toml            workspace (pow, orders); release profile: opt-level 3, lto, panic=abort, strip
native/pow/src/lib.rs        pow_solve(len, difficulty, max_tries) -> nonce | -1       (C ABI, challenge in a fixed input buffer)
native/orders/src/
  fold.rs                    `fold` of core/public-orders (Cyrillic -> Latin, lower case, one apostrophe, one space): the haystack is folded HERE, once, per order
  index.rs                   the index: rows (text of all rows in ONE buffer, repeated strings interned), per-PDF state (32 bytes: saved / in the download log / cleared / purged),
                             search + counts + order + window (= `searchLibrary`), dump, by_pdf, by_cases, files table diff, download-log ingest
  lib.rs                     the ABI: ox_* functions, JSON in / JSON out in an output buffer; every export is prefixed (a bare `free` clashes with libc in the host tests)
  tests.rs, fold tests       cd native && cargo test   (18 tests)
native/dist/{pow,orders}.wasm   the COMMITTED artifacts (26 KB, 230 KB)
src/lib/native/pins.ts       GENERATED SHA-256 of each .wasm (scripts/native.mjs); load.ts refuses a file that does not match
src/lib/native/load.ts       loadNative(name): read, check the pin, instantiate; null on any problem; SUD_NATIVE=0 = off
src/lib/native/pow.ts        solvePowNative: nonce or null (verified with crypto before it is returned)
src/lib/native/orders-index.ts   OrdersIndex: typed wrapper; every export guarded (a trap sets `broken`, `ordersIndex()` answers null from then on);
                                 process-wide singleton on globalThis; `slot` (what the feeders remember), `rev` (changes), `generation` (resets)
```
**Feeding** (the app owns the files): `store.syncNative` (shards: the same stat/revalidate/touched rules as before; a changed shard is read whole and handed over; the purge list) · `pdf-store.syncFilesIndex` (the PDF folder: folder time + the app's own writes; whole read at most once a minute while downloading) · `pdf-store.syncLogNative` (`downloads.jsonl` from the last whole line, the bytes before the offset compared first; a replaced, shrunk or deleted log is read again) · `library-index.libraryNative` (hidden ids + the three syncs + the search). **Asking:** the library route (`libraryNative`), `orderByPdfId`, `ordersOfCases`, `cacheStats`. The old paths stay, untouched, as the fallback.

**Order of equal rows** is the app's: saved first (newest first), then gone, then never; ties by case number (byte order, which is what `localeCompare` gives for digits, capitals, `-` and `/`; only Cyrillic letters inside a case number could sort differently), instance, then list order (shard, then line).

**Known, accepted differences from the TypeScript:** (1) `\p{L}` is Rust's `is_alphabetic` minus numerics (only the mixed-script look-alike rule uses it); (2) a field that is not a string in a stored line becomes empty (JS would keep it); (3) a copy of an order id in an EARLIER shard never replaces one in a later shard (same as the sorted-shard read; the loser is not brought back if the later shard goes); (4) file sizes are kept in 32 bits.

**Checks that stand guard:** `cargo test` (native), `orders-index.test.ts` (5 random archives × 75 query combinations compared item by item with `searchLibrary`, the whole list, lookups, 400 fold strings), `library-native.test.ts` (the ROUTE answered both ways from nothing and after an appended order / saved PDF / hand deletion / clearing / purge, the own-write path reads no folder), `log-native.test.ts` (log offsets, half lines, replaced / shrunk / deleted logs, a trapping module), `pow.test.ts` (same nonce as JS, wrong pin refused, switched off), `scripts/bench/*` (numbers), and a real standalone server run on a seeded folder with the module on and off (7 queries, identical but for the file times of the two copies).

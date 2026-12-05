# RUST-PLAN — where Rust pays off in the app, measured

Written Dec 2026 after measuring the real code (`scripts/bench/`). Rule for this file: **a function goes to Rust only with a number in this table**; re-run the bench before and after, and put both numbers in the commit message.

## 1. What already is Rust

`bot/` (Render): the Telegram bot and Mini App, 12 900 lines, own crate, `cargo test` (230 tests). Layout: [MAP.md](./MAP.md) §4 «Rust bot». The app (Next.js, Bun) is TypeScript; the captcha reader is `onnxruntime-node` (already native).

## 2. The honest picture: what limits the app

* **Throughput of downloads / searches is NOT CPU.** It is the pacing on purpose (10 s per search, 4 s rest per file per route), the captcha, and Cloudflare's request quota. A faster language does not make 200 000 files arrive sooner; more routes and fewer captcha calls do (done: lanes, reader first).
* What a faster language CAN fix: (a) the **event loop blocked** by CPU work while 10 lanes wait (PoW, sync gzip, scrypt), (b) **memory that grows with the archive** (all orders in the JS heap), (c) **work repeated on every page turn** that is linear in the archive (log re-parse, folder listing, full scan).
* Several of those are fixed better by a **plain algorithm change in TypeScript** (incremental log, SQLite instead of an in-memory array, `async` zlib, a worker thread). Rust is listed only where it beats those.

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

## 4. Recommended order (biggest win per effort first)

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

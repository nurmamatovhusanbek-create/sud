# FLOWS — what happens at run time, step by step

[MAP.md](./MAP.md) says WHERE code lives; this file says WHAT RUNS WHEN, in what order, with which limits, and which test pins it.
Read the flow you are changing, then the files it names. Numbers are the defaults in the code (Dec 2026); the constant's name is given so you can grep it.

Legend: `lib/x` = `src/lib/x.ts`, `core/x` = `src/core/x.ts` (pure), `bot/x.rs` = `bot/src/x.rs`.

---

## 0. The three programs and who talks to whom

```
 owner's PC (Windows, `Sud.bat` → `bun run dev`)                     Render (Rust, `bot/`)                Telegram
 ┌──────────────────────────────────────────────┐   signed doors    ┌───────────────────────┐            ┌────────────┐
 │ Next.js app (browser UI + /api/*)            │ ───────────────▶  │ sud-bot               │ ◀────────▶ │ channel    │
 │  scrapes sud sites (directly or through the  │  lib/bot-link ⇄   │  reads the ENCRYPTED  │  webhook   │ (backup +  │
 │  10 Cloudflare workers), keeps ONE SQLite    │  bot/link.rs      │  backup, Mini App +   │            │  pdf files)│
 │  file + the orders folder, writes the backup │ ◀───────────────  │  chat, reminders      │            │            │
 └──────────────────────────────────────────────┘  jobs/commands     └───────────────────────┘            └────────────┘
            │ HTTPS                       │ upload (lib/backup)
            ▼                             ▼
   public.sud.uz / adolatapi1 / billing.sud.uz / recaptcha.sud.uz / orginfo.uz / admin.chamber.uz / jadvalapi.sud.uz
```
* The app starts NOTHING by itself except the four opt-in timers (Kuzatuv, auto-backup, bot link, download schedule): AGENTS.md §1 «Perimeter».
* The bot never reaches the sites; the app never accepts calls from the internet (127.0.0.1 only). The two meet through Telegram (backup) and two signed doors (`link`).

---

## 1. Captcha token — `getCaptchaToken` (`lib/billing.ts`)

Used by BOTH the bills search (billing.sud.uz) and every order-file download (adolatapi1). One token = one solved picture.

1. `pow/challenge` → **`solvePow`** (the Rust module `native/pow` first, ≈ 20 ms, nonce re-checked with `crypto`; the JS SHA-256 loop, ≈ 0.13 s of blocked event loop at the site's difficulty 16, is the fallback; `solveTimeMs` sent to the site is the measured time, so it is now ≈ 20 ms) → `analyze`. The site never answers without a picture today (0 % «rasmsiz token» on every route in the owner's stats).
2. Picture: **memory** (`lib/captcha-memory` `recall`, exact picture hash; repeats are rare) →
3. **local reader** (`lib/captcha-ocr` ONNX `models/captcha`, ≈ 10 ms; gate `lib/captcha-reader`): SHADOW (only compared with accepted answers; `MIN_SHADOW` 40, `GO_LIVE` 0.55) → LIVE.
4. **READER FIRST** (`lib/captcha-policy`, Settings › Captcha, default `READER_FIRST_DEFAULT` 5): while the reader is LIVE, a picture it cannot read, or read wrongly (site refused), gets a NEW picture for the reader (2 cheap calls) — the model is asked only after `tries` pictures. A reader that is not live gets no turns.
5. **VLM pool** (`lib/vlm-pool`, several Gemini keys, round robin, per-key `rest`, daily quota `frozen` + `backAt()`): reads the picture. A model answer that arrives after the challenge expired and > 10 s late is dropped (`core/captcha-notes` `challengeExpired`).
6. `solve` → token. Only an answer the SITE accepted is remembered (`remember`, ≤ `MAX_PICTURES` 30 000 pictures in `captcha_solved`).
7. **Brakes** (`lib/captcha-reader`): refusals per hour ≤ `HOURLY_CAP` 20 (unproven) or `max(80, 20 % of the hour's answers)` (proven ≥ 80 %); 5 refusals in a row → pause 30 min; < 40 % of the last 20+ live answers accepted → back to SHADOW.
8. Models out (`vlmPool.backAt()`): reader may answer even unproven (`mayAnswerWithoutModel`), up to 6 pictures, then `READER_MISSED` (the order is skipped, not waited for).
* One captcha session (PoW → analyze → solve) is pinned to ONE worker (`opts.worker`), never hedged (a single-use token): `net/__tests__/worker-fetch-pin.test.ts`.
* Tests: `lib/__tests__/captcha-memory.test.ts` (flow, reader first, quota), `captcha-reader.test.ts` (gate, caps), `core/__tests__/captcha-notes.test.ts`. UI: Settings › Captcha = `views/vlm-settings`, route `/api/settings/vlm` (+ `captcha-policy`, `captcha-test`, `captcha-export`).

## 2. Published orders: finding them — `lib/public-orders/*` (details: [orders.md](./orders.md))

Two ways in, both through `source.ts` `fetchUpstream` (paced by `pace.ts` `ordersPace`: **one SEARCH starts every 10 s**, `PUBLIC_ORDERS_MIN_GAP_MS`; the WAF breaker `waf.ts` pauses everything 15 min after the first block):

* **By company** (`company-job.ts`): the company's cases → per case number 4 instance searches + the pre-2024 search; known/ongoing cases skipped by policy (`checked.jsonl`, `core/public-orders` `planCases`).
* **By filter** («Filtr bilan qidirish», `filter-job(.real)`): pages of the site's own list (≈ 100 rows per 10 s page); the place reached is saved per filter (`SavedPlace`, `complete`); **«Yangilarini olish»** (`newOnly`) reads only pages from the start until 2 quiet pages in a row (nothing new) after a search that already reached the end.
* Results → `store.ts` `appendOrders` (512 JSONL shards under `~/.sud-tizimi/public-orders/shards`, `allOrders()` = ALL orders in memory, memo per shard) and `checked.jsonl`.
* The page «Qarorlar»: `/api/public-orders/library` → **`library-index.libraryNative`** → the Rust index (`native/orders`, see RUST-PLAN §7): `store.syncNative` (shards: only the changed ones are read and handed over), `pdf-store.syncFilesIndex` (the PDF folder), `syncHistoryIndex` (`downloads.jsonl` from the last whole line; files on disk the log does not know get a `seen` line), cleared ids, then `search` (filters, counts, order, window) → the route adds the parties of the page's cases (`party-store`). With `SUD_NATIVE=0`, or if the module is missing or traps, the old path answers: `allOrders()` + `listPdfs()` + `syncDownloads()` + `searchLibrary` (TypeScript, the specification the index is tested against).

## 3. Published orders: downloading the files — «Barchasini yuklash»

`orders-view` → `hooks/use-download-job` → `/api/public-orders/download-job` → **`download-job.ts`** (state machine; the pure part) + `download-job-real.ts` (wiring).

1. The job takes the list (the current filter or all not-yet-downloaded), optionally a batch / the timed schedule (`download-schedule(-real)`: run N orders, rest M minutes; waits for a click after each app start unless «Ilova ochilganda ham…» is ticked).
2. Reads ahead: with `lanes` (1..10, `download-settings.json`, `DOWNLOAD_LANES`) orders i+1…i+lanes−1 are already downloading while order i is judged; RESULTS are used in order (counts, refusal / outage / quota rules read as with one lane).
3. One order = `pdf-load.ts` → **`order-pdf.ts`** (deadline `ORDER_DEADLINE_MS` 4 min, semaphore `inLane`, reserved start slots 2 s apart) → **`order-file.ts`** (`fetchOrderFileWith`): the FIRST route rotates over this machine AND every worker (`list` + `rotate`; a route that is «not allowed» / cannot mint a token rests 1 h) → `getCaptchaToken` (flow 1, pinned to that route) → `GET` the PDF through `chainFetch` (certificate chain repair) or the worker.
4. **File gate per route** (`pace.ts` `ordersFileSlot(route)`): ONE download per route at a time, next starts 4 s after the previous one is DONE (`PUBLIC_ORDERS_FILE_GAP_MS`). So the site sees each address as slow as before; N routes ≈ N× throughput (≈ 8.6 s per file per route).
5. `pdf-store.writePdf` (tmp + rename, size check) → `noteFile` (the index looks at that ONE file next time, not the whole folder) → `downloads.jsonl` line → `scheduleMetaBackup` (the protected 2nd copy of the metadata). `orderByPdfId` (used per order) is a lookup in the index.
6. Stops/waits: models out + reader paused → waits for `readerRestUntil` (minutes), not the model's day; firewall refusal → ONE lane for the rest of the run; a stalled order never hangs the queue; the journal («Jurnal») says why (`DownloadLogLine`).
* Tests: `download-job.test.ts`, `order-pdf.test.ts`, `order-file.test.ts`, `pace.test.ts`, `serial-gate.test.ts`.
* Throughput limits (not CPU): the per-route gate, Cloudflare ≈ 100 000 requests/day/account (≈ 5–7 requests per file), the captcha.

## 4. Parties («Tomonlar») — `party-job(.real)`, `party-store`, `core/order-parties`

1. Scope: downloaded orders / all / only the unconfirmed («Aniqlanmaganlarni qayta tekshirish»). Optional chain after a download run (off by default).
2. Per case: the case's parties (from the cached full case, `partiesOfDetail`) → per party a TIN from the case, from what the app already knows (`sureStirOfFold`), or an **orginfo name search** (`searchTerms` → up to 3 terms × 3 pages, `MAX_SEARCHES` 5; paced `PARTY_ORGINFO_GAP_MS` 4 s) → `matchOrginfo` / `matchHead` / `sameNameGroup` → `ResolvedParty` with a confidence (`exact`, `given`, `known`, `manual` = sure; `partial`, `brand`, `liquidated`, `ambiguous`, `none` = unconfirmed).
3. Stored in SQL (`party-store`: `saveCase`, `writeName`), judged by hand in the app (`party-judge`); `party-why` explains «Nega aniqlanmadi» (a local read, no site is asked).
4. Lanes `PARTY_LANES` 1..6 (default 3). Tests: `order-parties.test.ts`, `party-lookup.test.ts`, `party-why.test.ts`, `party-store.test.ts`.

## 5. Companies: stats, cases, bills, profile

`/api/{stats,court-cases,bills,company-info,company,upcoming-hearings}` → `sources/index.ts` (timing + zod shape) → `lib/{stats,court-case,billing,orginfo,chamber}` → `lib/net/worker-fetch` (hedged GETs over workers; **not** for token-consuming calls) → daily snapshots (`snapshot-store`, 24 h) → SQLite `case-store`/`bills-store` (TIN lists as gz feeds with ETag; found cases, tried numbers, full cases; a case ended > 183 d ago is frozen). The background job that walks a company's bills and asks the courts by number: `lib/bill-cases`. Details and the «one concept, several places» table: MAP.md §3.

## 6. Backup → bot → phone

1. **Backup** (`lib/backup`, auto: `lib/auto-backup`): the database is cut into deterministic BUCKETS (`lib/db-buckets`, orders as `orders:<yy>` by `lib/orders-buckets`, `pdf:<id>` = the file once, `index:<tin>` the locator); an unchanged bucket has the same hash and is not uploaded again; each bucket is gzipped (`gzipSync`), cut into 19 MiB pieces, sealed AES-256-GCM (key = scrypt of the passphrase, `lib/backup-crypto`) and sent to the owner's Telegram channel (+ mirrors); a sealed manifest is pinned.
2. **Bot** (`bot/`, Rust): `sync.rs` looks at the pinned manifest every few minutes, downloads a new backup only when it changed (`backup.rs`, `crypto.rs` byte-compatible with the app), builds `index.rs` (locator, prefix search) and `derived.rs` (once per backup id); `service.rs` answers typed questions; `http/` = Mini App JSON API + static files; `chat.rs`/`admin.rs`/`order_menu.rs` = chat; `digest.rs` morning/evening reminders; `watchdog.rs` tells the owner when something is wrong.
3. **Link** (`lib/bot-link` ⇄ `bot/link.rs`, two signed doors + a queue): the app pings (instant «bor»/status), the bot queues `/refresh STIR`, watch requests (admin approves in the Mini App), and **remote commands** (`lib/remote-control` ⇄ `bot/remote.rs`: start/stop the downloads and the parties job, recheck; admin id + fresh initData + biometric/password proof, 10-min grant, lockout, audit; the app must opt in «Masofaviy boshqaruv»).
4. **Kuzatuv** (`core/watch`, `lib/watch`, `lib/watch-store`, `src/instrumentation.ts`): scheduled court-list watch; a message says what changed; existing companies are put on the Telegram list once (`seedTelegramWatchOnce`).
* Deploy of the bot is a separate act (Render); the app is updated by `git pull` + restart on the owner's PC. A change in `bot/` does nothing for the owner until deployed.

## 7. Start-up and life cycle

`Sud.bat` → `scripts/sud-start.sh` → `scripts/supervisor.mjs` (restarts on crash, `bun install` only when `bun.lock` changed, warms the first page, stops itself when no browser window has been open for 60 s and no job runs) → `next dev|start` → `src/instrumentation.ts` (the four opt-in timers). Presence: `POST /api/presence` every 30 s (`shell/presence-beat`). Updates: Settings › Yangilash (`/api/settings/update`, asks before cutting off a running job, `?force=1`).

## 8. Where the time and memory go (measured, Dec 2026 — `scripts/bench/`)

| What | Before (JS) | Now |
|---|---|---|
| `solvePow` | ≈ 125 ms of blocked event loop per picture (difficulty 16); ≈ 2.2 pictures per file | ≈ 20 ms (Rust/WASM, `native/pow`) |
| All orders + the library page, 200 000 orders | +370 MB RSS, 60–400 ms per request | ≈ 450 bytes an order in the module (≈ 90 MB), 6–50 ms (`orders-native.test.ts`) |
| A page after each saved PDF during a download run (100 k orders, 50 k files) | median 208 ms, growing with the archive (whole PDF folder read, whole log parsed, whole list scanned) | median 6 ms, flat (`downloads-native.test.ts`) |
| Whole-list readers (backup buckets, schedule pick, party cases, purge, restore, HAR, filter «known», data map) | arrays of every order kept for ever | asked of the index (Rust renders each year's backup bucket on request; the others get answers, not the archive); `allOrders()` is only a compatibility copy |
| `matchOrginfo` (30 hits) | ≈ 1.6 ms | unchanged: 38 k parties ≈ 1 min CPU in total, not a problem |
| network pacing | 10 s per search, 4 s rest per file per route | unchanged: THE throughput limit of everything above |

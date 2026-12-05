# MAP — where things live, and what else you must touch

Read this file **first**, then open only the files it names. The generated companion
[`MAP.generated.md`](./MAP.generated.md) is the reverse index («who imports this file?»), route/env/storage/event
tables — `grep` it instead of reading source. Regenerate it with `bun run map` (CI-style check: `bun run map:check`).

Workflow for any change: **(1)** find the feature in §2 → **(2)** check §3 for duplicated logic you must change in
lockstep → **(3)** `grep "<file>" docs/MAP.generated.md` for the blast radius → **(4)** edit → **(5)** run the tests
named in §2 → **(6)** update the docs named in §6 → `bun run typecheck && bun run lint && bun test src/core src/lib src/server`.

## 1. Layers (imports only point downward)

```
components/  views · sections · shell · proto(UI kit) · company        ← React, 'use client'
   │  use
lib/ client half: api-client · registry · enrich · use-registry · cache · store/app-store
   │  fetch('/api/*')  — the ONLY way client code reaches data (same-origin, CSP)
app/api/**/route.ts   every route = guard(handler, opts)   ← src/server/{middleware,security,config,envelope}.ts
   │
sources/index.ts      adapters (stats, company-info, court cases, upcoming hearings) — timing + zod shape check
   │
lib/ server half: stats · court-case · orginfo · chamber · billing · jadval… · public-orders/* · documents/* · report/*
   │  network
lib/net/worker-fetch.ts (scheduler: hedge, lanes, pins) · cf-worker-pool.ts (round-robin URLs) · health-registry.ts
   │
core/                 PURE functions (no I/O, no React): classify · rates · status · dates · billing-format · pretenzia ·
                      public-orders · translit · trend · envelope · schemas   ← unit-tested in core/__tests__
```
`core/` imports nothing from lib/components. `lib/*` server files never import components. Client files never import
`server/*` or server-only libs (`'server-only'` guards several).

## 2. Feature index — feature → files → tests → docs

| Feature | UI | Client lib | API route(s) | Server / core | Tests |
|---|---|---|---|---|---|
| **Shell / navigation / ⌘K** | `shell/app-shell`, `shell/command-palette` | `store/app-store` (`WORKSPACE_NAV`, `SectionKey`, `GlobalSurface`) | – | – | – |
| **Launcher (home)** | `views/launcher` | `registry`, `enrich` | `stats`, `upcoming-hearings`, `company-info` | – | `lib/__tests__/registry-hearings` |
| **Company header + report («Hisobot» PDF)** | `company/context-bar` | `report/generate` → `report/{model,render,doc,fonts}` | `stats`, `company-info` | `core/{rates,status,trend,dates}` | `report/__tests__`, `core/__tests__` |
| **Logo / brand mark** | `proto/brand-mark`, `shell/app-shell`, `proto/drawer` | – | – | `core/brand-mark` (also `lib/print`, `report/render`, `public/logo.svg`) | `core/__tests__/brand-mark` |
| **Gauges (rating, worker/overall health)** | `proto/primitives` (`Dial`, `WORKER_ZONES`, `HEALTH_ZONES`), `sections/profile`, `views/settings-view` | – | – | `proto/dial-geometry` (also used by `report/render`) | `core/__tests__/dial`, `report/__tests__` |
| **Overview / Statistika (pizza)** | `sections/overview`, `proto/primitives` (Pizza…), `proto/pizza-geometry` | – | `stats` | `lib/stats`, `core/classify`, `core/rates` | `core/__tests__/{classify,rates,pizza}` |
| **Sud ishlari (cases list + drawer)** | `sections/cases`, `proto/drawer`, `proto/case-orders` | `api-client` | `court-cases`, `court-cases/export` | `lib/court-case*`, `sources` | – |
| **Majlislar (hearings)** | `sections/hearings`, `views/watchlist` (alerts) | `registry` (`hearingMetaPatch`, `futureUpcoming`, `upcomingOf`) | `upcoming-hearings`(+export) | `sources` (upcoming) | `lib/__tests__/registry-hearings` |
| **To'lovlar (bills)** | `sections/bills`, `bills-helpers` | `bills-cache`, `hooks/use-stream` | `bills`(+export) | `lib/billing`, `core/billing-format` | `lib/__tests__/billing-search`, `net/__tests__` |
| **Kompaniya profili (orginfo + chamber)** | `sections/profile` | `api-client` | `company-info`, `company` | `lib/orginfo`, `lib/chamber` | `lib/__tests__/orginfo-fetch` |
| **Kuzatuv (watchlist)** | `views/watchlist` | `registry` | – | – | – |
| **Published court orders (Qarorlar)** | `proto/case-orders`, `proto/order-handover`, `views/orders-settings` (cache + backup numbers only), `views/orders-view` (sidebar page «Qarorlar», surface `orders`) | `api-client` | `public-orders/{fetch,status,orders,file,cache}` | `lib/public-orders/*`, `core/public-orders` | `core/__tests__/public-orders`, `lib/public-orders/__tests__/*` — **details: [orders.md](./orders.md)** |
| **Orders: download all, lanes, journal, schedule** | `views/orders-view`, `proto/{download-log,order-schedule}` | `hooks/use-download-job` | `public-orders/{download-job,download-settings,download-schedule}` | `lib/public-orders/{download-job,download-job-real,order-pdf,order-file,pdf-load,pace,download-settings,download-schedule(-real)}`, `core/public-orders` (`DOWNLOAD_LANES`, `DownloadLogLine`) | `lib/public-orders/__tests__/{download-job,order-pdf,order-file,pace}`, `net/__tests__/serial-gate` — FLOWS §3 |
| **Orders: filter search, «Yangilarini olish»** | `proto/order-filter-search`, `proto/ofs-parts` | `api-client` (`startFilterSearch`) | `public-orders/filter-search` | `lib/public-orders/{filter-job,filter-job-real,filter-cache}` | `public-orders/__tests__/filter-job` |
| **Orders: parties («Tomonlar»)** | `proto/{order-parties,party-judge}` | `api-client` | `public-orders/{parties-job,parties-plan,parties-why,party-judge,party-history}` | `lib/public-orders/{party-job,party-job-real,party-store,party-judge,party-why,party-settings}`, `core/order-parties`, `lib/orginfo` | `core/__tests__/order-parties`, `public-orders/__tests__/{party-lookup,party-why,party-store}` — FLOWS §4 |
| **Captcha: reader first, memory, VLM keys** | `views/vlm-settings` | – | `settings/{vlm,captcha-policy,captcha-test,captcha-export}` | `lib/{billing (getCaptchaToken, solvePow),captcha-reader,captcha-policy,captcha-memory,captcha-ocr,captcha-png,vlm-pool,vlm-config,vlm-client}`, `core/captcha-notes` | `lib/__tests__/{captcha-memory,captcha-reader,captcha-test}`, `core/__tests__/captcha-notes` — FLOWS §1 |
| **Remote control from the phone** | `views/telegram-settings` (opt-in) · bot `static/js/screens/remote.js` | – | `settings/bot-link` | `lib/{remote-control,bot-link}`, `bot/src/{remote,link}.rs` | `lib/__tests__/bot-link`, `bot/src/tests.rs` (`remote_control_*`) — FLOWS §6 |
| **Rust modules in the app (proof-of-work, orders index)** | – | – | – | `native/{pow,orders}` (Rust → `native/dist/*.wasm`), `lib/native/{load,pins,pow,orders-index}`, `lib/public-orders/{library-index,store,pdf-store}` (feeders) | `native/` `cargo test`, `lib/native/__tests__/*`, `public-orders/__tests__/{library-native,log-native}` — RUST-PLAN §7 |
| **Documents (visa/IIO/court .docx)** | `views/documents-view`, `views/doc-editor`, `proto/doc-preview`, `proto/letterhead` | `api-client` | `documents/{generate,template}` | `lib/documents/{registry,fill.shared,fill.server,banner,derive,from-case,script,script-pref}`, `core/{translit,uz-alphabet}` (old ⇄ new 2026 Latin alphabet ⇄ Cyrillic: «Yozuv» switch) | `lib/documents/__tests__`, `core/__tests__/{uz-alphabet,translit}` |
| **Talabnoma (demand letters)** | `views/pretenzia-view` | `lib/pretenzia/{parse,render}` | `pretenzia/generate` | `lib/pretenzia/fill.server`, `core/pretenzia` | `core/__tests__/pretenzia` |
| **Settings (update, workers, health, orders panel)** | `views/settings-view`, `views/orders-settings` | `api-client` (`privilegedHeaders`) | `settings/*`, `tor-status` | `workers-config`, `health-registry`, `tor`, `version-server`, `update-check`, `update-wait` | `server/__tests__/security`, `lib/__tests__/update-check`, `lib/__tests__/update-wait` |
| **Themed PDF export** | – | `print` (`buildPrintDoc`) | – | – | – |
| **Security (host/CSRF/privileged)** | – | `api-client` headers | all | `server/{security,middleware,config}` | `server/__tests__/{security,routes}` — **[SECURITY.md](./SECURITY.md)** |

Style/tokens: `app/globals.css` (tokens, dark) + `app/prototype.css` (all component CSS: `.drawer*/.dw-*`, `.ccard`, `.kpis`,
`.dedit*/.dprev*`, `.cband/.cnum`…). Never hardcode hex in components.

## 3. One concept, several places — change ALL of them

| Concept | Where it lives (every copy) | Rule |
|---|---|---|
| **Company status (active/liquidated)** | read: `stats.ts`(orginfo) → `enrich.ts` / `views/watchlist.tsx` `enrichCompany` / `sections/overview.tsx` / `sections/profile.tsx` → `registry` `meta.status`. Interpreted (regex) in `views/launcher.tsx` (`isKnownActive/Inactive`), `shell/command-palette.tsx` (`isKnownActive`), `company/context-bar.tsx` (`statusLabel`), `core/status.ts` (`companyStatusFamily`) | 4 interpreters: change wording in all. A missing status = «not read yet», never «inactive». Writers must not clobber a known value with undefined. |
| **Company enrichment (stats+hearings → registry meta)** | `lib/enrich.ts` (launcher refresh) **and** a local copy `enrichCompany` inside `views/watchlist.tsx` (throws, forced runs sequential) **and** `sections/overview.tsx` (~line 678) and `sections/hearings.tsx` (hearings only) | What they write: the company FACTS (`name`, `status`, `rating`, `score`: `companyFactsPatch` + `patchRecord` in `registry.ts`, from EVERY answer, also a partial one, also `sections/profile.tsx`) and, only from a COMPLETE stats answer, `cases`, `orderCases`, `winRate`; plus `upcoming`+`nextHearing*`. The rating also has its OWN fast path: `/api/rating` → `lib/rating-service` (chamber only, ~1 s, 30-min memory cache, failures never cached) → `lib/enrich` `refreshRating`, started in parallel with the stats by the enrichment copies and by `company/context-bar` on open, so it never waits for the court searches. The rating carries `meta.ratingAt` (when chamber was read): `patchRecord` refuses an OLDER reading (stats served from a day-old snapshot, `meta.fetchedAt`) over a newer one, and the header takes the rating the registry HOLDS, never an answer's own. A chamber failure is `ratingFailed` (`getCompanyRatingDetailed`): such a stats/info answer is never snapshotted for the day. Keep field sets identical; use `hearingMetaPatch` / `orderCasesPatch` from `registry.ts`. |
| **Upcoming hearings** | write: `hearingMetaPatch` (registry) from enrich/watchlist/hearings; read: `futureUpcoming`/`upcomingOf`/`daysUntilIso` in launcher KPI + card, `shell/app-shell` bell, `views/watchlist` alerts/list | Only hearings ≥ today count. An EMPTY server answer is never written (server swallows failures). One hearing per company was the old bug: always use the list. |
| **Win rate / outcome** | `core/rates.ts` (`winRate`), `core/classify.ts` (`classifyOutcome`) — imported by stats, overview, watchlist, enrich, report, pizza | Never re-inline. |
| **Order job case shape + signature** | `core/public-orders.ts` `orderJobCase` / `caseSignature` — used by the case drawer's check (`proto/case-orders`) and `sections/cases.tsx` | ONE shape or screens ping-pong «changed». |
| **Ongoing-first-instance rule** | `core/public-orders.ts` `isOngoingFirstInstance` — used by `company-job.ts` (`planCases`) and `sections/cases.tsx` (drawer note) | – |
| **Hard refresh + data age** | button/R key: `company/context-bar` + `app/page.tsx` → `lib/hard-refresh` (`hardRefreshWithToast` → `lib/enrich` `enrichCompanyDetailed(force)`); age label: sections call `lib/data-age` `reportAge` with `meta.fetchedAt` (via `hooks/use-resource` `meta`), header shows the oldest (`core/age`) | The event `sud:company-refreshed` makes the active section `reload()` (read, NOT force: the scrape already happened). `sud:force-section` = a section-level retry (forces). Snapshot resources use `persist:false` (no browser copy). A PARTIAL stats answer must never be written to registry meta or counted as a refresh. |
| **Hearing date `dd.mm.yyyy` ordering** | `sections/cases.tsx` (`hearingKey`, `pickUpcoming`), `core/dates.ts`, `sources/index.ts` (upcoming iso) | Never compare as strings. |
| **Court-type names** | `lib/court-case-types.ts` (`CourtType`), `lib/stats.ts` (`COURT_TYPE_MAP`, `StatsCourtType`), `core/public-orders.ts` (`PUBLIC_COURT_OF` → ECONOMIC/CIVIL/ADMINISTRATIVE) | lowercase in the app, UPPERCASE for the public library. |
| **Money / Uzbek formatting** | `core/billing-format.ts` (tiyin math, words), `core/dates.ts`; UI `sections/bills-helpers.ts` | Not `toLocaleString`. |
| **Auth / privileged headers** | `lib/api-client.ts` `authHeaders()` / `privilegedHeaders()`; server `server/middleware.ts` `guard` | Every client fetch to `/api` sends `authHeaders()`; dangerous doors add `x-sud-action`. |
| **Worker routing (3 paths)** | (a) `lib/net/worker-fetch.ts` scheduler (hedged, lanes, pinned captcha) — billing, chamber, court-case; (b) `cf-worker-pool.ts` `createWorkerPool().nextProxyUrl` round-robin — orginfo (worker first, then direct fallback); (c) `court-case.ts` races workers itself via `OriginHealthPool`. Public orders: direct by default (`PUBLIC_ORDERS_VIA_WORKERS=1` → (a)) | Don't hedge token-consuming calls (billing search). `cloudflare-worker/proxy.js` must allow every host. |
| **localStorage registry** | `lib/registry.ts` (`sud-registry-v1`); event `sud:registry-changed`; hook `use-registry.ts` | All meta writes go through `patchMeta`. |
| **Server status of the orders queue** | `lib/public-orders/company-job.ts` (globalThis holder) → `/status` → `lib/use-orders-job.ts` (ONE shared poll) → pill / Kuzatuv / Settings / case list | Add consumers via the hook, never a new poll. |

## 4. State & pools — where data lives

| Store | Lifetime | Key / holder | Who writes |
|---|---|---|---|
| Browser `localStorage` | permanent | `sud-registry-v1` (companies+meta), `sb-cache-v169:*` (5-min response cache, `lib/cache.ts`; partial answers are not cached) | registry / use-resource |
| Zustand `app-store` | page | active company, section, surface, `docPrefill` | components |
| Server memory (`globalThis`) | process | `__sudOrdersIndex` (the Rust orders index: orders, PDF files, download-log view, cleared/purged flags; fed by `store`/`pdf-store`), `__publicOrdersJob` (queue), health pools (`__sudHealthPools`, live cooldowns only), `__sudHealthStore` (request history, mirrored to disk), metrics | company-job / cf-worker-pool / health-store |
| Worker health history (disk) | `~/.sud-tizimi/worker-health.json` (0600; `WORKER_HEALTH_FILE`) | hourly buckets 35 d → daily buckets forever + last 300 raw records per worker×origin; flushed every 15 s and on exit | `lib/health-store` (server) · `lib/health-span` (pure, also read by Settings) · `/api/settings/health` |
| Daily snapshots (disk) | `~/.sud-tizimi/snapshots/<STIR>.json` (0600; `SNAPSHOT_DIR`), parts `stats`·`info`·`court:<type>`·`bills`, each with its own fetch time; served without scraping for `SNAPSHOT_TTL_MS` (24 h); a failed refresh keeps the old one; unrefreshed 7 d (`SNAPSHOT_KEEP_MS`) → deleted | `lib/snapshot-store` (server) via `viaSnapshot` in `/api/{stats,company-info,court-cases}`. Upcoming hearings are NOT snapshotted |
| Rust bot (Telegram chat + Mini App over the backup) | `bot/` (own crate, 12 900 lines, 230 tests; Dockerfile for Render): see the module table in §7; design-notes › «Telegram bot (Rust)» | `cargo test` in `bot/`, fixture from `bot/tests/make-fixture.ts` |
| Telegram bot + encrypted backup | Settings › Telegram: `core/telegram`, `lib/telegram-{config,client,request}`, `/api/settings/telegram*`, `views/telegram-settings`, `hooks/use-{telegram,backup}`; backup job `lib/backup` + `lib/backup-crypto` + `lib/db-buckets` + `lib/telegram-catalog` + `lib/telegram-index` (locator, search) (`/api/settings/backup`, `/restore`, `/catalog`, `/load`, `/search`; «already in Telegram» card `sections/telegram-copy-card`), see design-notes › «Telegram backup» | tests `lib/__tests__/{telegram,backup}.test.ts` |
| First-time setup guide (Uzbek) | `core/setup-guide` (the text, ONE source) → the reader `HelpCard` in `views/telegram-settings` and `docs/QOLLANMA.md` (`bun run guide`) | `core/__tests__/setup-guide.test.ts` |
| Kuzatuv (auto court-list watch + Telegram messages) | `core/watch` (diff, sides, message), `lib/watch` (runner, scheduler), `lib/watch-store` (`watch_seen`, config), `src/instrumentation.ts`, `/api/settings/watch`, `hooks/use-watch`, card in `views/telegram-settings`; design-notes › «Kuzatuv» | tests `core/__tests__/watch.test.ts`, `lib/__tests__/watch.test.ts` |
| Court-case memory (SQLite `~/.sud-tizimi/sud.db` + feed files) | `lib/db` (adapter), `lib/db-schema`, `lib/db-import` (copy of the old `cases/` files), `lib/db-admin` + `/api/settings/db*` + `views/db-settings` + `hooks/use-db-admin` (Settings › Baza: status, DOWNLOAD backup, compact, forget a company); `~/.sud-tizimi/cases/<STIR>.json.gz` = list feeds (rows + ETag, partial answers merged, dead court → disk); found cases, tried numbers and full cases (`case_details`) are SQL rows, found cases paged by `/api/found-cases` (`hooks/use-found-cases`, `sections/found-cases`); a case that ended > 183 d (6 months) ago is frozen (not asked again); the drawer's «Yangilash» = `?detail=…&refresh=1&tin=…` fetches that one case, failure keeps the old copy; never expires | `lib/case-store`, `lib/served-case`, `core/case-freeze`, list path in `lib/court-case`; cases the capped list hides: `core/bill-cases`, `lib/bill-cases` (the background JOB: load all bills in passes, then ask the court by number, paced, back-off), `/api/bill-cases`, `hooks/use-bill-cases`, `sections/bill-cases-panel` (watches the job; found cases join the open list live via `sud:cases-found`); all bills on disk: `core/bill-rows`, `core/bill-passes`, `lib/bills-store`, `/api/bills/query`, `hooks/use-stored-bills`, `sections/bills` |
| Server module caches | TTL | stats 60 s (`stats.ts`), court cases 10 min (`court-case.ts`), orginfo TIN 24 h (`orginfo.ts`; `forgetCompany` on a hard refresh) — all UNDER the disk snapshots, bill status 3 min, `middleware.coalesce` (in-flight only), rate-limit buckets | libs |
| Disk (outside repo) | permanent, **never deleted by the app** | `~/.sud-tizimi/public-orders/{shards,checked.jsonl}` (`PUBLIC_ORDERS_DIR`) | `public-orders/store.ts` |
| Disk (repo) | – | `workers.json` (worker URLs, via settings), `.sud-restart` sentinel, `dev.log` | workers-config / update route |

Custom events, storage keys, env vars, holders: full tables in `MAP.generated.md`.

## 5. Change recipes

| You are asked to… | Touch | Also |
|---|---|---|
| Add an API route | copy a sibling; wrap in `guard()`; `runtime='nodejs'`, `dynamic='force-dynamic'`; client function in `api-client.ts` (send `authHeaders()`) | `bun run map`; `routes.test.ts` fails if unguarded. Dangerous action → `{privileged:true}` + `privilegedHeaders()` + add to `PRIVILEGED` in `routes.test.ts`. |
| Show a new company field on cards | write it in ALL enrichment copies (§3) + `CompanyMeta` in `registry.ts` | launcher `CompanyCard`, watchlist card |
| Change a status/outcome rule | `core/*` + its test | check the 4 status interpreters (§3) |
| Add a new persistent client value | `registry.ts` meta (per company) or a `sud-*` localStorage key (per browser) | list in MAP.generated (auto) |
| Add a background job | never start on load/refresh: DETECT is free (`plan`), SCRAPE only from a click or the opt-in idle check; pill only while running | [orders.md](./orders.md) rules |
| Add an env var | read via `server/config.ts` (typed) | `.env.example`; `bun run map` |
| Add/rename a `.docx` template | `documents/registry.ts` fields ⇄ `{{key}}`s; `next.config.ts` `outputFileTracingIncludes` | `scripts/doc-templates/verify-templates.mjs` |
| Uzbek UI text | native phrasing, `ʻ/ʼ`, «», no em dash | – |
| Move/rename files | fix imports | `bun run map` (index goes stale otherwise) |

## 6. Docs to keep in sync

`AGENTS.md` (rules, short) · `STATE.md` (what is shipped / confirmed / open) · `FLOWS.md` (what runs when) · `RUST-PLAN.md` (measured Rust candidates) · this file (structure, §3 duplication table) · `MAP.generated.md` (`bun run map`) ·
`orders.md` (orders feature) · `SECURITY.md` (threat model) · `public-sud-api.md` (upstream API facts) · `README.md` (product).

## 7. Rust bot: module map (`bot/src/`)

Layers (imports point down): `telegram` → `backup`/`crypto` → `state` → `index`/`derived` → `service` → `http/` + `chat`/`admin`/`order_menu`. Mini App = `bot/static/` (ES modules, no framework; `core/api.js` mirrors `domain.rs`).

| File | What it does |
|---|---|
| `main.rs`, `config.rs`, `state.rs` | start-up, settings from the environment (never logged), shared state |
| `telegram.rs`, `pacing.rs`, `http/webhook.rs` | Bot API in two halves; Telegram's own send limits kept before it says `429`; the webhook (secret in path + header) |
| `backup.rs`, `crypto.rs`, `sync.rs` | read the pinned manifest and buckets (byte-compatible with `lib/backup-crypto.ts`), keep the locator fresh |
| `index.rs`, `derived.rs`, `date.rs`, `translit.rs`, `party.rs` | locator by prefix (per company one string + small records, `Shard::build` / `Index::insert`), per-backup derived tables (`RowIx` = `CaseIx` + `ComboIx` shared; memory numbers: `membench.rs`, test build only), Uzbek-time dates, Cyrillic→Latin (= `core/translit.ts`), who is plaintiff/defendant |
| `export.rs` | the Qarorlar list as a CSV file (`POST /api/orders/export`, the Mini App's «CSV yuborish»): BOM, `;`, formula-safe cells |
| `profile.rs` | judge / court profile (`GET /api/orders/profile`, Mini App `screens/profile.js`, opened by tapping the judge or the court on an order) and a company's «opponent file» (`GET /api/orders/opponent`, card `screens/opponent.js` on both company overviews): results from its own side as plaintiff / defendant, whom it sued, who sued it |
| `service.rs`, `orders.rs`, `domain.rs`, `format.rs`, `error.rs` | typed answers (the Mini App's schema), court orders, Telegram-HTML messages |
| `http/{mod,api,assets,link}.rs`, `auth.rs`, `ratelimit.rs` | Mini App JSON API, embedded static files (touch `http/assets.rs` before `cargo build` after changing `static/`), signed `initData`, per-person limiter, the two signed doors for the app |
| `chat.rs`, `admin.rs`, `access.rs`, `order_menu.rs`, `notices.rs`, `prefs.rs`, `digest.rs` | chat commands/buttons, admin panel and requests, who may do what, notification inbox, reminder settings, morning/evening messages |
| `link.rs`, `remote.rs`, `watchdog.rs` | bot ⇄ app queue (watch requests, `/refresh`), remote control with proof + lock + audit, owner alerts |
| `testkit.rs`, `tests.rs` | builds a whole encrypted backup in memory; end-to-end tests |

Local run: `BOT_TOKEN=123:AAfake SUD_CHANNEL=-100 SUD_PASSPHRASE=x WEBHOOK_SECRET=s WEBHOOK=0 PORT=4173 TG_API_BASE=http://127.0.0.1:9 ./target/debug/sud-bot`.

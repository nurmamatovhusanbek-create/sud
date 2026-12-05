# AGENTS.md — start here

**Sud tizimi**: a private, localhost, single-operator Next.js app that looks up Uzbek companies, court cases, bills,
published court orders and fills legal documents. This file is the *rules*; the *map* is `docs/`.

## 0. Work fast: read the map, not the code

0. **Three short files tell you the whole situation:** `docs/STATE.md` (what is shipped, what is confirmed in the field, open problems, what the owner still has to do), `docs/FLOWS.md` (what runs when: captcha, order search, parallel downloads, parties, backup → bot → phone, start-up, and where the time/memory goes), `docs/RUST-PLAN.md` (measured table: which job would gain from Rust and which would not). Read STATE first; keep it true when you ship or learn something.
1. Open **`docs/MAP.md`** (≈10 KB): layers, feature → files → tests, «one concept in several places», state/pools, change recipes.
2. `grep` **`docs/MAP.generated.md`** for the file you will change → who imports it (blast radius), tests that cover it, routes, env vars, storage keys, events.
3. Open only the files those name (use `Read` with `offset`/`limit`; don't read whole big files: `sections/cases.tsx`, `settings-view.tsx`, `court-case.ts`, `billing.ts` are large).
4. Area-specific *why*: `docs/design-notes.md` (pizza, report, drawer, documents, scraping…), `docs/orders.md` (published orders), `docs/SECURITY.md`, `docs/public-sud-api.md`.
5. After moving/adding files, routes, env vars, storage keys or events: **`bun run map`** and commit `docs/MAP.generated.md`.

## 1. First principles (don't fight these)

- **Localhost-first, single operator.** Private power tool with sensitive scraped data: dense and useful for one expert over friendly for the public.
- **Same-origin client.** All data via `/api/*`; fonts self-hosted; **no external scripts/CDNs/trackers**. The tight CSP in `next.config.ts` depends on it — bring an external asset same-origin, never loosen the CSP.
- **Perimeter (background jobs exist now).** Listens on `127.0.0.1` only; every API route is `guard()`-wrapped (Host check → cross-site check on EVERY method, GET included, because GETs scrape → token → rate limit; refusals and privileged calls are recorded for Settings › Xavfsizlik); dangerous doors (`settings/update`, worker list, Tor) are `privileged` (header `x-sud-action`). **Nothing starts by itself:** loading, refreshing or switching pages/tabs never queues or scrapes; work starts from a click or an opt-in setting (the four timers are Kuzatuv, `lib/watch`, the automatic backup, `lib/auto-backup`, the bot link, `lib/bot-link`, and the download schedule, `lib/public-orders/download-schedule`, all started by `src/instrumentation.ts` and inert unless switched on in Settings › Telegram (the schedule: Qarorlar › «Avtomatik yuklash jadvali», `docs/orders.md`; even switched on, it waits for a click after each app start unless «Ilova ochilganda ham oʻzi davom etsin» is ticked); `docs/design-notes.md` › «Kuzatuv», «Avtomatik zaxira», «Bot bilan ulanish»). One more opt-in chain, not a timer: Qarorlar › «Tomonlar» › «Yuklagandan keyin tomonlarni ham aniqlash» (off by default) settles a downloaded order's parties from what the app holds and starts the parties job when a download run ends, `docs/orders.md`). Details/threat model: `docs/SECURITY.md`. A test fails if a route forgets `guard()`.
- **One local SQLite file, no database server.** `~/.sud-tizimi/sud.db` (`lib/db`, `bun:sqlite` under Bun, `node:sqlite` under Node ≥ 22.13; the owner's PC runs Bun) holds ALL of a company's bills, the cases found from them by number, the numbers already asked and the full cases (`lib/{db,db-schema,db-import,db-admin,bills-store,case-store}`; schema by `PRAGMA user_version` migrations; WAL; a damaged file is set aside, never deleted; the old `cases/` files are copied in once and left alone; see `docs/design-notes.md` › «SQLite»). Backup = Settings › Baza › a DOWNLOAD of a consistent snapshot, never a copy to another folder. Other server state is in-memory plus the deliberate on-disk stores under `~/.sud-tizimi`: published orders, the order PDFs under `public-orders/files/` and their download log `public-orders/downloads.jsonl`, with a protected SECOND copy of that metadata (not the PDFs) in the OS app-data folder, `%LOCALAPPDATA%\SudTizimi\orders-backup` on Windows — see `docs/orders.md` rule 15; worker health history `worker-health.json`; daily company snapshots `snapshots/<STIR>.json` (expire after 24 h, swept after 7 days); the TIN-list feeds `cases/<STIR>.json.gz` with their ETag; plus the operator's own files: `vlm.json` (captcha reader keys, 0600) and `templates/` (own .docx templates). The orders cache, the health history and the database are never deleted by the app. What must persist across loads in the browser (watchlist registry keyed by STIR) lives in `localStorage`. Don't add another database or a server DB unless the owner asks. Nothing in a route may read all rows of a big table into memory: query pages in SQL.
- **Types are enforced** (`ignoreBuildErrors: false`). Red `bun run typecheck` = broken build; fix the file, don't suppress.
- **Uzbek UI.** Native phrasing; `oʻ`/`gʻ` use `ʻ`/`ʼ` (not straight apostrophes), guillemets `«»`, no em dash. Money/dates via the app's formatters, not `toLocaleString`.
- **Three ways to write Uzbek.** The app and its templates are written in the OLD Uzbek Latin alphabet; documents can be produced in the new (2026) one (`Gʻ Oʻ Sh Ch → Ğ Ö Ş Ç`, nothing else changes) or, for the documents that opt in (`DocDef.cyrillic`: the four court petitions and the Uzbek talabnoma), in Cyrillic. ONE converter, `core/uz-alphabet`, and one docx step, `lib/documents/script` (Word splits words across runs: never replace text per run or with a regex in a component). English documents are never converted. Details and the bugs behind each rule: `docs/design-notes.md` › «Yozuv».
- **Animations follow the system unless the operator overrides them.** Windows with «Show animations» off, remote desktop and battery saver make Chrome report `prefers-reduced-motion: reduce`, which silences every animation and count-up («none of the animations work»). The sidebar button «Animatsiya» (`lib/motion`: auto → on → off, saved in `localStorage['motion']`, put on `<html data-motion>` before paint by `MOTION_BOOT_SCRIPT`) overrides it. Any new reduced-motion CSS must be `:root:not([data-motion='on'])`-gated (and honour `[data-motion='off']`), and script-driven motion must ask `motionReduced()`, never `matchMedia` directly. Tests: `lib/__tests__/motion.test.ts`. **Premium's motion lives in ONE file, `app/motion-premium.css`** (page entrance, sliding indicators via `lib/use-thumb`, strips and bars that draw themselves, overlays, the loading card; count-ups through `CountUp`): keyframes animate only `transform` / `opacity` / `clip-path`, transitions name their properties and never touch layout, easing and time come from the tokens, only live things loop, entrances end in the natural state (`backwards` fill), and its last block is the motion gate. A new Premium animation goes there and must pass `lib/__tests__/motion-css.test.ts`; see `docs/design-notes.md` › «Motion in the black edition».
- **Two owner UI rules:** no «choosing glow» / inset glow (crisp focus only); «less info is useful info» — compact cards, match existing tile sizes.
- **Two looks, one set of screens.** Settings › Koʻrinish picks the look (`lib/look`, `localStorage['look']`, `<html data-look>` set before paint by `LOOK_BOOT_SCRIPT`): **«Premium» (the default)** is `app/look-premium.css`: a precise, technical identity for a legal/registry tool: solid INK sidebar and primary buttons, crisp cool-white surfaces on a faintly tinted canvas (never a pure-white page), **TWO colours only, near-white and ink, in both themes: no blue and no accent hue** (selection, the active-page marker, links, focus rings and tab underlines are ink, white in dark; statuses are an ink dot and a word), IBM Plex Sans for the interface and Plex Mono for identifiers and figures, always tabular. **Not allowed in this look (each was tried and rejected by the owner): a blue or any accent hue, a serif, a warm ivory/brass «hospitality» palette, ornaments, and a rotating palette of decorative hues** (KPI tiles, nav chips, coloured monograms: «more colours is not premium»). **«Moviy» (navy)** is the ORIGINAL app of commit `db29c3d`, restored in full: `app/look-navy.css` is that commit's whole `globals.css` + `prototype.css` scoped under `:root[data-look='navy']` (generated once with postcss, see its header and `docs/design-notes.md` › «Moviy»), and the places where the original MARKUP differed from today's (KPI icon cards and the ink tile, hero eyebrow and gradient words, the pizza and the needle gauge, case rows with badge and amount, the Kompaniya rating card, date blocks, the 7-day alert, slide-over drawers) are rendered again through `useLook()` / `getLook()` branches (`proto/classic.tsx` holds the pizza and gauge). «Tinch», the graphite look, was removed: a stored `'calm'` falls back to Premium. A look is tokens plus a CSS layer scoped by `[data-look='…']`; a branch in a component is allowed only to bring back what the OWNER'S original look had (the «Yangi»/«Yashil» forks, invented looks with their own screens, were reverted for exactly that): a new component must read tokens and work in both, and a change to a screen that Moviy still renders the original way needs the matching branch (or a deliberate decision to let it differ). Light/dark (`data-theme`) and animations (`data-motion`) are independent of the look. The reference for «Moviy» is `db29c3d` (check out into a worktree to compare: `git worktree add .orig-navy db29c3d`, give it `turbopack.root`).
- **Uzbek `ʻ` / `ʼ` (U+02BB-02BC) must come from Plus Jakarta Sans, not IBM Plex Sans**: Plex's own glyph is twice as wide («To ʻlovlar», «ro ʻyxati»), so those two code points are deliberately NOT in the Plex `@font-face` unicode-range (`fonts.css`). Check any new UI font by measuring `oʻ` against `o`, not by eye on a short word.
- **The base layer (Nov 2026 «unslop» pass)** is what both looks stand on; with no `data-look` the app falls back to it.  Graphite surfaces and text from ONE neutral ramp (`--ramp-*`, hairline borders at 8% alpha), the brand blue as the only accent (selection, links, focus), colour only where it MEANS something: green won/paid, rose lost/overdue, amber pending/due soon (`--status-warning-*`), blue info. No gradients, glows or coloured shadows; no tracked all-caps labels; weights 400/500/600 (never 700+); sentence case; radii on the scale (controls 8-10, cards 12-16); hover = a surface or border step, never a lift; one easing curve; KPI tiles are a label, a figure and what it compares to (no icons, no fills). A copy line must be true: the sidebar status says what the workers are doing now (`.sysstat[data-state]`), never «sogʻlom» by default. Method and rules: `docs/design-notes.md` › «Koʻrinish».
- **UI changes are checked with `bun run ui:shots`** (docs/ui-split-plan.md M0): it shoots every screen at 3 widths × light/dark from MOCKED API data with motion off and a fixed clock, compares with the accepted run (`-- --accept`) and exits 1 on any change; a split or refactor commit must print «0 piksel farq». **A component may not import data or domain modules** (`src/lib/ui-boundary.rules.json`): ESLint flags it, the ratchet test lists today's exceptions and they may only shrink.
- **Tokens, not hex.** Colors are CSS variables (`globals.css`); theme via `data-theme` (own `lib/theme`, set before first paint by the inline script in `lib/theme-boot`; default light; do not bring back next-themes: its inline <script> makes React 19 log an error on every load).

## 1b. Rust here (two places) and the rule for adding more

- **`bot/`** (Telegram bot + Mini App on Render; own crate, `cd bot && cargo test`, module map in `docs/MAP.md` §7) and **`native/`** (the owner's PC: Rust compiled to WebAssembly, loaded by the Next app). The captcha reader is `onnxruntime-node` (native already).
- **`native/`** = a workspace of two modules: `pow` (the captcha proof-of-work, ≈ 125 ms of blocked event loop → ≈ 20 ms) and `orders` (the INDEX of published orders: parse of the shards, per-PDF state, search, counts, order and paging in compact memory; ≈ 250–450 bytes an order against ≈ 1.8 KB in the JS heap, a Qarorlar page after a saved file 6 ms instead of 200 ms at 100 k orders / 50 k files). Read `docs/RUST-PLAN.md` before touching it; the TypeScript side is `src/lib/native/*` (loader, wrappers) and `src/lib/public-orders/{store,pdf-store,library-index}.ts`.
- **The committed `native/dist/*.wasm` is what runs; its SHA-256 is pinned in `src/lib/native/pins.ts`.** After ANY change in `native/`: `bun run native:build` (needs Rust + the `wasm32-unknown-unknown` target; rewrites dist and the pins), `cd native && cargo test`, `bun run native:check`, commit the `.wasm` AND `pins.ts` together. The owner's PC never builds Rust and nothing is downloaded at run time.
- **Every module has the plain TypeScript way as its fallback and the app works with the module missing, wrong or trapped** (`SUD_NATIVE=0` switches them all off; a trap retires the module for the rest of the run). The TypeScript the module replaces (`searchLibrary`, the JS `solvePow`, the `allOrders`/`listPdfs` paths) STAYS as the specification: `src/lib/native/__tests__/orders-index.test.ts` (random archives, every query) and `public-orders/__tests__/library-native.test.ts` (the route, from nothing and after changes) fail when the two disagree. A change to `searchLibrary` or to the fold rules needs the same change in `native/orders` (and the other way round).
- **The index is fed, not read from disk by Rust:** the app owns every file; `store.ts` (shards), `pdf-store.ts` (the PDF folder and `downloads.jsonl`, read from an offset) and `hidden-store` push what changed into the index; `ix.slot` holds what they remember, `ix.rev` moves with every change, `ix.generation` with every reset. Everything asks the index (the library page, `orderByPdfId`, `ordersOfCases`, `orderById`, `ordersOfPdfs`, `hasOrderOfPdf`, `knownOrderIds`, `pdfTotals`, `cacheStats`, the backup's `orderBuckets`, the party job's case list, the download schedule's pick); `allOrders()` / `listPdfs()` are a compatibility copy (built on demand, dropped 30 s after the last ask) and the fallback path. **Do not add a new reader of `allOrders()` or `listPdfs()`: add a question to `native/orders` instead** (with the plain TypeScript as its fallback and a parity test).
- **To prove the modules on the owner's real archive** (read-only, a temporary copy): `bun test scripts/check-my-orders.test.ts` (`SRC=` another folder).
- **Measure first.** A function goes to Rust only with a number in `docs/RUST-PLAN.md` (re-run `scripts/bench/*` before and after; both numbers in the commit message). Throughput of searches/downloads is limited by pacing, captcha and Cloudflare quota, not CPU: don't port to «go faster».
- **Deploy of the bot is a separate act:** a change in `bot/` reaches nobody until the owner says «deploy» (Render MCP, see `docs/STATE.md`); never deploy on your own.

## 2. Always verify before you finish

```bash
bun run typecheck                        # must be clean
bun run lint                             # must be 0 problems
bun test src/core src/lib src/server     # pure logic, scrapers (network mocked), security, route guards
bun run map:check                        # docs/MAP.generated.md is current (else: bun run map)
(cd bot && cargo test)                   # only when bot/ changed
(cd native && cargo test) && bun run native:check   # only when native/ changed (the .wasm and its pin must match)
```
Never pipe these through `| tail` inside an `&&` chain before committing — `tail` hides the exit code (it hid a failing test twice: run each gate on its own and read `echo $?`).

**Live scraping mostly does not work in a sandbox** (public.sud.uz, jadval.sud.uz, billing.sud.uz, my.sud.uz are blocked, workers not configured). `jadvalapi.sud.uz`, `sud.uz`, `orginfo.uz` and `admin.chamber.uz` answered plain GETs in Nov 2026: a read-only probe (e.g. `…/online-monitoring/ECONOMIC/findByTin/000000000`) shows the REAL response shape; never send the operator's own STIRs or case numbers to a site from here. Verify UI/flows by seeding
`localStorage` (`page.addInitScript`), mocking `/api/*` (`page.route(...).fulfill()`), or pointing a service at a local mock
(`PUBLIC_ORDERS_API=http://localhost:PORT`). A failed live fetch here proves nothing. Playwright + Chromium are preinstalled
(`/opt/pw-browsers/...`); never run `playwright install`. Document editor: run `next dev`, open Hujjatlar, fill `[data-fk]`, click `.dprev .slot`, compare the download with the preview.
Sandbox dev server: `bun run dev:once`; free the port with `fuser -k 3000/tcp` (never `pkill -f`).

## 3. Where things are (one line each — the full table is `docs/MAP.md` §2)

| Concern | Start at |
|---|---|
| Won/lost/pending, win rate, pizza | `core/classify`, `core/rates`, `core/status`, `proto/pizza-geometry` |
| Money, dates, number-to-words, penalty math | `core/billing-format`, `core/dates`, `core/pretenzia` |
| API envelope / validation | `core/envelope`, `core/schemas`, `lib/api-types` |
| Client state, watchlist registry, enrichment | `lib/store/app-store`, `lib/registry`, `lib/enrich` |
| Shell, nav, ⌘K | `shell/app-shell`, `shell/command-palette` |
| Company report PDF («Hisobot») | `lib/report/*` (model tested; render only draws) |
| Slide-over drawer | `proto/drawer` + `.drawer*/.dw-*` in `prototype.css` |
| `.docx` forms, live preview, templates | `lib/documents/*`, `views/doc-editor`, `proto/doc-preview`, `scripts/doc-templates` |
| Talabnoma (demand letters) | `lib/pretenzia/*`, `views/pretenzia-view` |
| Scrapers, worker routing | `lib/{billing,court-case,orginfo,chamber,stats}`, `lib/net/worker-fetch`, `cf-worker-pool` |
| Published court orders | `lib/public-orders/*`, `core/public-orders` → `docs/orders.md` |
| API routes, middleware, security | `app/api/**`, `server/{middleware,security,config}` → `docs/SECURITY.md` |
| Petition prefill from a case | `lib/documents/from-case`, `core/translit` |
| Captcha: reader first, model second; PoW; memory | `lib/billing` `getCaptchaToken`, `lib/{captcha-reader,captcha-policy,captcha-memory,captcha-ocr,vlm-pool}`, `core/captcha-notes` → FLOWS §1 |
| Parallel downloads, journal, schedule | `lib/public-orders/{download-job,order-pdf,order-file,pace,download-settings}` → FLOWS §3, design-notes 20 |
| Parties («Tomonlar») | `lib/public-orders/{party-job,party-job-real,party-store,party-judge,party-why}`, `core/order-parties`, `lib/orginfo` → FLOWS §4 |
| Bot ⇄ app link, remote control | `lib/{bot-link,remote-control,telegram-watch}`, `bot/src/{link,remote,watchdog}.rs` → FLOWS §6 |

Both document APIs need their templates traced into the standalone build (`outputFileTracingIncludes` in `next.config.ts`) — add new templates there too.

## 4. Gotchas that will bite you

- **Lint — React Compiler advisory rules are intentionally off** (`eslint.config.mjs`:
  `set-state-in-effect`, `refs`, `use-memo`, `exhaustive-deps`, `purity`,
  `react-compiler`). They flag *correct* patterns here (hydration guards like
  `useEffect(() => setHydrated(true), [])`, and `useRef(fn).current` memoization). Don't
  "fix" those patterns to appease a rule; don't re-enable the rules.
- **`useSyncExternalStore` snapshots must be stable** — never return a fresh object per
  call (it spins into an infinite re-render). See `useTabCountsSafe` in `app-shell.tsx`
  for the cached-snapshot pattern.
- **Hydration:** `reactStrictMode` is off on purpose (double-invoke would double real
  scrapes). Re-enable only after request de-duplication exists.
- **The sidebar's column and its drawer share ONE breakpoint (1080px, `prototype.css`).**
  `.app-frame` drops to a single column and `.side` becomes an off-canvas drawer (hamburger
  + click-away `.side-scrim` + Escape) in the same `@media` block. They were once split
  across 1080/820, so between those widths the sidebar had no column *and* no drawer and
  landed on top of the page — the "breaks at half screen" bug (half of 1920 = 960). If you
  touch either rule, keep them together, and test 1080 / 960 / 820 / 700, not just phone
  and desktop.
- **Performance rules (each one was measured, not guessed).**
  - **Never put `backdrop-filter` (or any blur) over a page that has a running animation.** The drawer
    scrim had `backdrop-filter: blur(2px)` on top of the sidebar's always-running status pulse: the
    browser re-blurred the whole viewport every frame and the app fell from 60 → ~25 fps whenever a
    panel was open (worst frame 83 ms). Use a plain semi-opaque scrim.
  - **Anything that runs forever may animate only `transform` and `opacity`.** The pulse used to animate
    `box-shadow`, which can't be composited, so the sidebar repainted every frame for the life of the
    tab (4.3% of the main thread + 60 restyles/s while *idle*; now 0.2%). Same rule for spinners and shimmers.
  - **Every `setInterval`/listener needs a cleanup on every exit path** (`use-resource.ts` skipped
    `clearInterval` on its abort branch → a 500 ms timer re-rendering the owning list forever).
  - `bun run dev` runs the dev build of React, roughly 2× slower on interactions than `bun run start`;
    judge performance on a production build. (Fonts are self-hosted: `src/app/fonts.css` + `src/app/fonts/*.woff2`,
    so `next build`/`next dev` need no network. Never go back to `next/font/google`: it downloads at compile time
    and a failed download breaks the whole dev server with «next/font/google queries have exactly one entry».)
  - Measure with Playwright + CDP `Performance.getMetrics` (TaskDuration, RecalcStyleCount, LayoutCount)
    and a frame-gap sampler, A/B-ing CSS with `page.addStyleTag`. Beware: a `requestAnimationFrame`
    sampler makes the browser tick every animation each frame — compare like with like.
- **Hearing dates from sud.uz are `dd.mm.yyyy` — never compare them as strings** (`'10.01.2023' < '15.12.2022'`).
  Use `hearingKey` / `byHearingDate` / `pickUpcoming` in `sections/cases.tsx`; «next hearing» must also be
  in the future (a past hearing still marked scheduled is not «next»).
- **Never hedge (duplicate) a request that consumes a single-use token — pin it.** `fetchViaWorkers`
  re-sends any call slower than `hedgeMs` (900 ms for billing) through a second worker and takes the
  first answer. That is right for read-only lookups and wrong for billing's search, which spends the
  captcha token: the duplicate burns it, and its instant «Failed captcha check» can beat the original.
  Every failing search in the field took 1.1–1.7 s (over the hedge); every captcha call that worked took
  under it. A captcha session (PoW → analyze → search) therefore runs on ONE worker via
  `opts.worker` (`pickWorker(triedWorkers)`), unhedged, and a rejected token retries on a different
  worker. Court-case/jadval calls are idempotent GETs and are fine to hedge. (`net/__tests__/worker-fetch-pin.test.ts`)
- **The captcha is solved reader-first** (`docs/FLOWS.md` §1): memory → local ONNX reader → (after `readerTries` unreadable pictures, default 5) the VLM. Never call the VLM directly from a new code path; go through `getCaptchaToken`, or ten download lanes burn the models' daily quota. The reader's hourly refusal cap scales with its answers (`PROVEN_REFUSAL_SHARE`); a model answer that came after the challenge expired is dropped, not counted as a refusal.
- **The VLM (math-captcha reader) is configured by env**: `VLM_API_KEY` + `VLM_BASE_URL` (+ optional
  `VLM_TOKEN`), falling back to the SDK's `.z-ai-config` file. It only runs when recaptcha.sud.uz
  *demands* a math challenge; when the service issues a token directly the VLM is never involved.
- **A scraper must never return an upstream error body as if it were data.** billing.sud.uz answers
  rejected searches with HTTP 400/422 and a JSON body (`{ requestStatus: … }`, no `content`).
  `searchBillsByInn` once returned that body, so `getFullBillData` did `[...search.content]` and crashed
  with «Spread syntax requires ...iterable not be null or undefined», hiding the real reason. Validate
  the shape (`isSearchResponse`), keep the upstream's message (`rejectionReason`), and fail loudly with it.
  Scraper tests mock `fetchViaWorkers` (`src/lib/__tests__/billing-search.test.ts`) — copy that pattern.
- **Validate the shape of every raw `fetch()` response before storing it.** An error body (401 with
  `APP_API_TOKEN` set, 429, 500) is valid JSON with no data fields; `settings-view` once did
  `setData(json)` and then `data.workers.length`, which white-screened the whole Settings page.
- **«unable to verify the first certificate» on a DIRECT sud.uz request** = the host sends only its own certificate, not the intermediate (Chrome downloads the missing one itself; Node does not). Direct calls (orders list/PDF, billing/captcha direct route) go through `lib/net/chainFetch`: only after that exact error it reads the leaf's AIA «CA Issuers» URL (public hosts only, size/time capped), accepts an issuer only if it really signed the certificate below, and retries with Node's roots plus those intermediates. Trust is never widened and certificate checking is never turned off — never «fix» this with `NODE_TLS_REJECT_UNAUTHORIZED=0` or `rejectUnauthorized: false`. Test: `net/__tests__/chain-fetch.test.ts` (builds a real broken chain with openssl). A new direct `fetch` to a sud.uz host should use `chainFetch` too.
- **«HTTP 500» from adolatapi1.sud.uz with a body `"Web Page Blocked!" … "attack_ID"` is the site's firewall (WAF) refusing us**, not a server error and not a missing case (it blocked every instance and the pre-2024 search at once). `lib/public-orders/waf` recognises it, the error says so (IP and attack_ID), and the FIRST block pauses all direct requests for 15 min (a circuit breaker: each further request can only lengthen the block). The repaired TLS request (`chain-fetch`) sends the same header set as Node's own fetch (accept-encoding/-language, sec-fetch-mode) and decodes gzip/deflate/br, because a firewall judges a bare `https.request` by what it lacks. Tests: `public-orders/__tests__/{waf,source-waf}.test.ts`.
- **Every request to the court-orders API is paced. SEARCHES: ONE starts every 10 s; PDF DOWNLOADS: one at a time PER ROUTE (this machine, and each Cloudflare worker), the next of that route starts 4 s after the previous one is DONE (`lib/net/serial-gate`, `ordersFileSlot(route)`, `PUBLIC_ORDERS_FILE_GAP_MS`, `0` = no rest; tested in `net/__tests__/serial-gate.test.ts`, `pace.test.ts`); with `DOWNLOAD_LANES` > 1 several routes download at once, each address as slowly as before (`docs/FLOWS.md` §3).** The rest of this rule is about the searches: **ONE starts every 10 s** (`lib/public-orders/pace` → `lib/net/pacer`, in `source.ts` `fetchUpstream`; direct and worker routes alike; `PUBLIC_ORDERS_MIN_GAP_MS`, `0` = off). The site's firewall blocks bursts and one case check used to fire five searches at once (4 instances + the pre-2024 system). So a check of N cases takes about 5·N·10 s; «Barchasini yuklash» takes about N·(captcha + download + 4 s) (the person's own PDF no longer queues behind a crawl's 10 s slots): that is intended; the confirm dialog says so. A new SEARCH request to that API must go through `ordersPace`, a new FILE request through `ordersFileSlot`. Tests: `net/__tests__/pacer.test.ts`, `public-orders/__tests__/pace.test.ts`.
- **public.sud.uz shows some orders only in a pop-up (no download button) and refuses scripts (WAF) — the hand-over is a HAR, not a request.** The person opens the order in their own browser with DevTools › Network open, uses Network › «Export HAR (sanitized)» (or «with sensitive data» if the file contents are missing; the older menu said «Save all as HAR with content»), and picks that one file in Qarorlar › «HAR fayldan yuklash» (`POST /api/public-orders/import-har`, `lib/public-orders/har-import`). Each order file in it is stored by the id in its own request path, and the order RECORDS the browser's own search answers in the same HAR (`/publications/list`, the pre-2024 search) are added to the order store, so the file lands on a card (record `pdfId` = the file's id); a file with no record is reported to the person and in dev.log (`[orders-har]`); the manual import (`/import`, one PDF) still exists. Strictly LOCAL: no request to any site, cookies/tokens in the HAR are never read or kept (the URL's `?recaptcha_token=` is not even parsed: only the path). Do not turn this into a replay of the request or of its token. Tests: `public-orders/__tests__/har-import.test.ts`.
- **Qarorlar «Tozalash» clears orders from the lists, never from the store.** In «Yuklanmagan» / «Mavjud emas» the person ticks orders and can download the ticked ones, clear the ticked, or clear the rest (all pages). Cleared ids live in `hidden.json` next to the order store (`lib/public-orders/hidden-store`, `POST /api/public-orders/hidden`); the order RECORDS stay in the shards and the protected copy. `searchLibrary` hides a cleared, not-downloaded order from the lists and counts unless the person SEARCHES (then it shows with a «Tozalangan» badge, «Qaytarish» and «Yuklab olish») or opens the «Tozalangan» view; a downloaded order is never hidden. `hidden.json` is interface state (losing it only brings the orders back), so it is not in the metadata backup. Tests: `public-orders/__tests__/{library,hidden-store}.test.ts`.
- **Form controls share one look.** A dropdown in a filter row is `ui-custom/select-field` (`.f-select`: inset like the search field, same radius, the app's own chevron; `size="tall"` beside a 40 px button, `sm` beside page numbers): never a raw `<select>` with inline styles (the old court select had a different radius, height and a native arrow that crowded its text). Heights: `.btn` 40, `.btn-sm` 34, `.btn-xs` 28, `.f-search` 38. **One row, one height (owner rule): a button beside a field is exactly as tall as the field, and the ROW sets it, not the button's own class**: hero search 48 (`.hero-search .btn`), filter rows 38 (`.filterbar .btn`, `.fb-row .btn`, `.f-search`, `.f-select`, `.sortsel`), company header actions 42 (`.ctx-actions .btn`, the round `.circ`); list-row kebab 34 like the `.btn-sm` beside it. A new row of controls gets a line at the end of `prototype.css` («ONE ROW, ONE HEIGHT»); a `.btn-xs` is for text, never beside a field. Audit by measuring in Playwright: every `.btn`/`.circ` against any field on the same line (a wrapper hides siblings: compare by position, and measure the OUTER box of a `<label>` select, not its inner `<select>`). A row of buttons inside a card gets `flexWrap: 'wrap'`. The company-card hover tools (`.ccard-tools`) are absolutely positioned in the corner, never in the header's flow (in flow they stole 58 px and wrapped the STIR). Long lists show pagination ABOVE the list as well (`<ListPagination top …>`), so nobody scrolls just to turn a page.
- **Stale `.next` types** can break `typecheck` after you delete a page/route. Clear with
  `rm -rf .next/dev/types .next/types` and re-run.
- **Never commit secrets.** Network captures the owner pastes may contain live cookies
  or keys — read them, act on them, but never store or commit them.
- **Print windows (report, themed PDF).** The window is written with `document.open/write`, which
  **removes event listeners** — check for CSP/network problems from outside (Playwright popup
  `console`/`requestfailed`), not with a listener inside the popup. Fonts: `@font-face` URLs are relative to
  the **stylesheet**, not the page (dev emits `../media/…`), so `report/fonts.ts` resolves each rule against its
  own `sheet.href`; resolving against the page 404s, keeps `document.fonts.ready` pending forever and the print
  dialog never opened. `printIntoWindow` therefore caps the font wait (`FONT_WAIT_MS`). Keep
  `@page { background }` set or the margin band stays white in dark mode; `@bottom-right` page counters are
  Chrome/Edge 131+ only. In e2e tests block `window.close` in the popup (it closes itself after printing).
- **`bun run dev` runs under a supervisor** (`scripts/supervisor.mjs`) that restarts on
  crash; `dev:once` / `start:once` run the raw server if you need clean logs. The supervisor starts
  `next dev` with the **same Node that runs it** (`process.execPath`), not `bun x next`: under Bun's
  runtime on Windows Next's HMR WebSocket fails with «Error handling upgrade request … upgrade requires
  a Request object» (spammed by every open tab after an update restart). `bun` still does install/build.
  **Start-up speed** (`scripts/boot-helpers.mjs`, tested): the supervisor runs `bun install` only when `package.json`/`bun.lock` changed since the last good install (stamp `node_modules/.sud-install-stamp`) — a needless install rewrites `node_modules` and Turbopack then «waits for the filesystem to settle» on every start. After Next is listening it also requests `/` and the two local API calls itself (never a scraping route), so the first page is compiled before the browser asks (35 s on Windows, tab stuck on the spinner) and it prints `[supervisor] tayyor: …`. Open the browser after that line.
  **Windows launcher:** ONE file, `Sud.bat` (double-click, or the Desktop shortcut it can create). App not running: it starts `bun run dev` through Git Bash when installed (that is where the owner has bun/node on PATH; else plain cmd) HIDDEN (no window; `scripts/sud-start.sh`; `Sud.bat window` shows a minimized «Sud tizimi server» window instead), waits until the page answers, then opens the browser at `http://localhost:3000` (NOT 127.0.0.1: the browser keeps the watchlist/settings per origin, so another address shows an empty app). App running: a 4-second menu, Open (default) / Stop / Log (`dev.log`, written by the supervisor, overwritten per start) / make a Desktop shortcut with the app icon (`scripts/sud.ico`; a shortcut, unlike a bare .bat, can be pinned to the taskbar). `Sud.bat stop|shortcut|log` skip the menu. **It stops by itself:** Sud.bat sets `SUD_AUTO_EXIT=1`; every open page pings `POST /api/presence` every 30 s and says «bye» on `pagehide` (`shell/presence-beat`, `server/presence`); the supervisor polls `GET /api/presence` every 15 s and, once no window has been open for 60 s (20 min if a window vanished without a bye; 10 min if it was never opened) and no background order job is running, kills the tree and exits (`shouldStop` in `boot-helpers`; a computer that slept is given a minute). `Sud.bat keep` or a plain `bun run dev` never does this. A second `bun run dev` while one runs just says so and exits (it used to retry on a busy port and print a false «tayyor».) Stop finds the supervisor by its command line (`supervisor.mjs`), so it works with no window. Plain ASCII with CRLF (`.gitattributes`; `lib/__tests__/windows-launcher.test.ts` guards that) — cmd.exe garbles anything else.
  If Next dies at once with `EEXIST … mkdir …\.next\dev` (Windows, usually a OneDrive-synced folder), the supervisor deletes `.next/dev` (dev cache only) and retries twice, then stops and says to move the project out of OneDrive (`scripts/next-cache.mjs`); never loop on it.

---

## 5. Git workflow

- Develop on the branch the owner names for the task (currently
  `claude/gifted-volta-d1wpww` on `nurmamatovhusanbek-create/sud`). Create it from the
  latest default branch if it doesn't exist.
- Commit with clear, scoped Conventional-Commit messages
  (`feat(pretenzia): …`, `fix(launcher): …`, `chore(lint): …`).
- Push with `git push -u origin <branch>`. **Don't open a PR unless asked.** The owner
  runs locally (`bun run dev` on Windows). For the SQLite work the owner asked to push `main` as well as the branch (`git push origin <branch>:main`) after each green stage; revert point `5c55a14`.
- If the branch's PR was already merged, restart the branch from the latest default
  branch for follow-up work — don't stack new commits on merged history.

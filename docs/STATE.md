# STATE — what the app is and what is true right now (5 Dec 2026)

Update this file when a feature ships, a field result changes the picture, or a decision is taken. Keep it short: STRUCTURE is in [MAP.md](./MAP.md), RUN-TIME STEPS in [FLOWS.md](./FLOWS.md), WHY in [design-notes.md](./design-notes.md), the Rust question in [RUST-PLAN.md](./RUST-PLAN.md).

## 1. What it is, and the owner's scale

Private localhost tool of ONE operator on Windows (`Sud.bat` → `bun run dev`): looks up Uzbek companies, their court cases and bills, collects the court's PUBLISHED decisions («Qarorlar») with their PDF files, finds the parties of each decision, fills legal documents, and mirrors everything encrypted into the operator's own Telegram channel, from which the Rust bot (Render) serves a Mini App and chat to the operator's team.

Field numbers (owner's logs, Dec 2026): ≈ 33 300 orders stored, ≈ 23 000 PDFs on disk, ≈ 38 700 parties found, one court type has ≈ 200 000 orders still to read; the captcha base held ≈ 21 000 solved pictures when only 4 000 were kept (limit now 30 000); 10 Cloudflare workers on 5 accounts; Gemini keys ×4–5 for the picture reader.

## 2. Shipped features and how far each is confirmed

| Area | State | Confirmed how |
|---|---|---|
| Company lookup, cases, bills, profile, report PDF, documents (.docx), talabnoma | stable | in daily use |
| Kuzatuv, auto backup, Telegram bot + Mini App, reminders, watchdog | stable | in daily use; bot deployed |
| Remote control of downloads/parties from the phone (admin, biometric or password) | shipped and deployed | the password path works; the fingerprint path needs Telegram's biometry permission for the bot (the screen says how); not confirmed on the owner's phone |
| Orders: company job, filter search, **«Yangilarini olish»** (new pages only) | shipped | tests; not yet seen on a 200 k court |
| Orders: download all, journal («Jurnal»), stall guard, batch + schedule | shipped | owner ran 682 downloads in one run (2 problems) |
| **Parallel downloads** (`DOWNLOAD_LANES` 1..10, per-route file gates, read-ahead) | shipped 5 Dec, default 1 | tests only. **Next field step: set 3, watch the journal, then raise.** |
| **Captcha: reader first, model second** (Settings › Captcha, default 5 pictures) | shipped 5 Dec | tests only. First field log (before restart, old build) showed model 54 % of pictures; expect ≈ 5 % |
| **Reader hourly cap scales with answers; late model answers dropped** | shipped 5 Dec | tests; the owner's log showed the cap pausing the reader at «80/20» |
| **Rust modules in the app: proof-of-work and the orders index** (`native/`, `docs/RUST-PLAN.md` §7) | shipped 5 Dec, on by default (`SUD_NATIVE=0` = off) | cargo tests, differential tests against the TypeScript, a real standalone server on a seeded 60 k-order folder (answers identical), the dev server under Node 22. NOT yet seen on the owner's real archive and Windows disk: **first thing to check after the restart: Qarorlar opens, the numbers equal yesterday's, and the server log has no «[native] … plain way» line** |
| Parties: orginfo name matching (head office, same-name groups, exact-name page reading), «Nega aniqlanmadi» | shipped | owner's examples encoded as tests; real-data effect unverified |
| **Bot memory/speed pass** (locator 268 → 37 bytes a row, Derived 267-350 → 154 MB at 200 k orders, ≤ 2 buckets opened at once, 2 workers, LTO) | done 5 Dec, committed, **NOT deployed** (owner says «deploy») | `cargo test` 228, `membench` numbers in design-notes 26; not yet seen on Render |
| **Judge / court profile** (bot Mini App): outcome shares per instance, kind of claim, year; what appeal/cassation did with their decisions | built 5 Dec, tests + browser check with mocked API; not deployed. The web app has none: its orders live in the WASM index (a profile there = a new question in `native/orders`) | – |
| **Opponent file** (bot Mini App, on every company overview): results as plaintiff / defendant from the company's side, whom it sued, who sued it, which are companies the backup holds | built 5 Dec, tests + browser check with mocked API; not deployed | – |
| **Bills analysis** (web app, Toʻlovlar tab, closed card «Tahlil»): months, age of overdue bills, courts, kinds of payment, payers with what each still owes (this is also the «who is overdue» view: bills are court-fee receipts, so it says who has unpaid fees, not who owes the company money) | built 5 Dec; SQL tests; browser check with mocked API (light, dark, 1300/700 px); reads the local database only, and only when the card is opened | – |
| **Shared opponents** (web app, Kuzatuv page, closed card «Umumiy raqiblar»): confirmed-STIR companies on the other side of the cases of several of our companies, with cases per company | built 5 Dec; SQL tests; browser check with mocked API; local database only, only when opened. Needs the Tomonlar job to have run (the list is empty until parties are found) | – |
| **Case chain** (bot Mini App, order screen and orders-only case screen): the instances of a case in order with each result and what the last one did to the one below | built 5 Dec; browser check with mocked API; not deployed | – |
| **Inline mode** (`@bot text` in any chat → cards for cases, bills, companies; only members, only what their functions allow; the posted text is the one line) | built 5 Dec; test with a member, a stranger and a short text; NOT live until the owner (1) enables inline mode in @BotFather (`/setinline`, a placeholder like «Ish, kvitansiya yoki STIR») and (2) says «deploy» (the webhook then also asks Telegram for `inline_query`) | – |
| **Weekly summary** (bot): on MONDAY the morning message is followed by «Oʻtgan hafta»: the court orders the app downloaded in the last 7 days, in how many cases, how they ended (for the companies the person's reminders are about). No new setting: whoever has the morning message has this | built 5 Dec; tests (the summary, the counting, a Monday and a Tuesday tick); «downloaded» = the PDF's saved time (the site gives no decision date); not deployed | – |
| **Data gaps** (web app, Kuzatuv page, closed card «Yetishmayotgan maʼlumotlar»): per company the last refresh, a bills load that stopped half way, bills naming no case, cases whose parties were never looked at, parties without a STIR | built 5 Dec; SQL tests; browser check with mocked API; local database only, starts nothing | – |
| Telegram list seeded with existing companies; Mini App watch button follows real state | seeded: shipped. **Button fix (`8caffb8`) is NOT deployed** to Render; owner said skip unless he says «deploy» | – |

## 3. Known problems and open decisions

1. ~~Orders live in the JS heap…~~ **fixed 5 Dec** by the Rust orders index (RUST-PLAN §0). The whole-archive readers (backup buckets, schedule, party cases, purge, restore, HAR, filter, data map) now ask the index too. What is left linear: a whole read of the PDF folder once a minute while downloading; the first request after a start reads every shard (≈ 0.7 s per 200 k orders); memory ≈ 390 bytes an order (RUST-PLAN §0 lists the next cuts). The backup's compression runs on the thread pool, not on the event loop.
2. ~~Proof-of-work blocks the event loop~~ **fixed 5 Dec** (Rust/WASM ≈ 20 ms). Watch: the `solveTimeMs` the site is told is now ≈ 20 ms instead of ≈ 125 ms; if `challengeRequired` ever changes or tokens get refused after the update, set `SUD_NATIVE=0` and tell me.
3. **Gemini timeouts** appear in bursts (all keys at once, then answers together); each timeout rests that key 30 s. With reader first the models should be rare; if timeouts persist, add a per-key in-flight limit.
4. The order PDFs are never opened (parties are guessed from names). The owner decided: no PDF reading.
5. The captcha site never hands out a token without a picture (0 % on every route).
6. Cloudflare free plan ≈ 100 000 requests/day/account; a file costs ≈ 5–7 requests now (reader-first adds ≈ 2 per extra picture). 5 accounts ⇒ ≈ 500 k/day.
7. Live scraping cannot be tested from the sandbox (public.sud.uz, billing, my.sud.uz blocked); `recaptcha.sud.uz` answers a neutral PoW call (difficulty 16), `jadvalapi.sud.uz`, `sud.uz`, `orginfo.uz`, `admin.chamber.uz` answer plain GETs.

## 3b. «Will the Rust index change my existing archive?» No.

The index only READS: the shards (`shards/*.jsonl`), `downloads.jsonl`, `hidden.json`, `purged.jsonl`, the PDF folder and `sud.db` keep exactly the formats and contents they had; nothing is converted, migrated or rewritten, the index lives in memory and is rebuilt from those files at every start (≈ 0.2 s per 50 000 orders). The only line the app adds that it did not add before is the same `seen` line it always added for a PDF the log does not know. The backup's order buckets are byte for byte what the old code writes (nothing is uploaded again). `SUD_NATIVE=0` goes back to the old code at once. To see it on YOUR archive without touching it: `bun test scripts/check-my-orders.test.ts` (copies the metadata to a temporary folder, stands in for the PDFs with tiny files of the same names and times, then asks the Qarorlar page and renders the backup buckets both ways and compares).

## 4. What the owner still has to do (not in code)

* Restart the PC app after each update (the old build keeps running until then; the captcha numbers pasted on 5 Dec came from the old build).
* Set `ADMIN_PASSWORD` (Render) for remote control; tick «Masofaviy boshqaruv» in Settings › Telegram.
* Run «Aniqlanmaganlarni qayta tekshirish» once after the parties changes.
* Try parallel downloads at 3 lanes; compare «model:» in Settings › Captcha before/after a day.
* After the restart: open Qarorlar (search, page turns, a download run) and look at the server log for «[native]» lines (none = fine); if anything looks wrong set `SUD_NATIVE=0` in `.env.local` and restart.

## 5. Gates and workflow (short; AGENTS.md has the rules)

`bun run typecheck` · `bun run lint` · `bun test src/core src/lib src/server` · `bun run map` + `bun run map:check` · `cd bot && cargo test` (bot/) · `cd native && cargo test` + `bun run native:check` (native/) — run each separately and read the real exit code (twice a green-looking chain hid a failing test). Commit with the two trailers, push the branch AND `branch:main`; never open a PR; deploy the bot only when the owner says «deploy».

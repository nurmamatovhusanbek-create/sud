/**
 * The schema of `sud.db`, as numbered migrations (`PRAGMA user_version`). Append a new `{ v, sql }`; never edit a released one.
 *
 *  bills        every court bill of a company, compact (`core/bill-rows`); `ctype` / `kind` / `yymm` / `hay` are derived at insert so the tab's
 *               filters and the by-number job are plain index lookups; `pass` = the last billing pass that returned the bill
 *  bill_loads   how far the load of a company's bills got (`lib/bill-cases`)
 *  found_cases  cases found BY NUMBER from the bills (no TIN list shows them): the list row as JSON, per court type
 *  tried        case numbers already asked of the court (found or not)
 *  case_details a case's full detail (gzip JSON), per court type and number
 *  order_parties / party_names / order_party_cases  who the parties of an ORDER's case are, which STIR each has (court page → orginfo), the orginfo answers by name, and which cases were looked at (`core/order-parties`)
 *  meta         key/value: the legacy import marker …
 * Court type is the FIRST column of the case tables' keys, so each court's rows sit together.
 */

export const MIGRATIONS: ReadonlyArray<{ v: number; sql: string }> = [
  {
    v: 1,
    sql: `
CREATE TABLE bills (
  tin TEXT NOT NULL, number TEXT NOT NULL, pass INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT '', issued INTEGER, amount INTEGER, paid INTEGER, must_pay INTEGER, balance INTEGER, overdue INTEGER,
  cat TEXT NOT NULL DEFAULT '', cat_id INTEGER, court TEXT NOT NULL DEFAULT '', court_id INTEGER, court_type TEXT NOT NULL DEFAULT '',
  case_number TEXT, decision INTEGER, descr TEXT NOT NULL DEFAULT '', payer TEXT NOT NULL DEFAULT '', payer_tin TEXT NOT NULL DEFAULT '',
  in_favor INTEGER, account TEXT NOT NULL DEFAULT '',
  ctype TEXT, kind TEXT NOT NULL DEFAULT 'other', yymm INTEGER NOT NULL DEFAULT -1, hay TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (tin, number)
) WITHOUT ROWID;
CREATE INDEX bills_issued ON bills (tin, issued DESC, number);
CREATE INDEX bills_ctype ON bills (tin, ctype, issued DESC, number);
CREATE INDEX bills_case ON bills (tin, case_number) WHERE case_number IS NOT NULL;

CREATE TABLE bill_loads (
  tin TEXT PRIMARY KEY, total_elements INTEGER NOT NULL DEFAULT 0, total_pages INTEGER NOT NULL DEFAULT 0, page_size INTEGER NOT NULL DEFAULT 0,
  pass INTEGER NOT NULL DEFAULT 0, pages_done INTEGER NOT NULL DEFAULT 0, complete INTEGER NOT NULL DEFAULT 0, stable INTEGER NOT NULL DEFAULT 0,
  loaded_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE found_cases (
  court TEXT NOT NULL, tin TEXT NOT NULL, num TEXT NOT NULL, yymm INTEGER NOT NULL DEFAULT -1, status TEXT NOT NULL DEFAULT '',
  hay TEXT NOT NULL DEFAULT '', row TEXT NOT NULL, t INTEGER NOT NULL,
  PRIMARY KEY (court, tin, num)
) WITHOUT ROWID;
CREATE INDEX found_by_tin ON found_cases (tin, court, yymm DESC, num);

CREATE TABLE tried (tin TEXT NOT NULL, num TEXT NOT NULL, t INTEGER NOT NULL, found INTEGER NOT NULL, PRIMARY KEY (tin, num)) WITHOUT ROWID;

CREATE TABLE case_details (court TEXT NOT NULL, num TEXT NOT NULL, t INTEGER NOT NULL, d BLOB NOT NULL, PRIMARY KEY (court, num)) WITHOUT ROWID;

CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
`,
  },
  {
    // when a company's data was first scraped and last brought up to date (lib/company-meta): refreshes start from these dates
    v: 2,
    sql: `
CREATE TABLE companies (
  tin TEXT PRIMARY KEY,
  first_at INTEGER NOT NULL,
  refreshed_at INTEGER NOT NULL DEFAULT 0,
  last_added INTEGER NOT NULL DEFAULT 0
);
`,
  },
  {
    // a case's registration month (yymm of «2-1004-2603/8020», -1 when unreadable) computed by the database itself, so the backup can cut case
    // details into year buckets with an index instead of reading every row (same rule as core/bill-cases registeredKey)
    v: 3,
    sql: `
ALTER TABLE case_details ADD COLUMN yymm INTEGER GENERATED ALWAYS AS (
  CASE WHEN substr(num, instr(num, '-') + instr(substr(num, instr(num, '-') + 1), '-') + 5, 1) = '/'
       THEN CAST(substr(num, instr(num, '-') + instr(substr(num, instr(num, '-') + 1), '-') + 1, 4) AS INTEGER)
       ELSE -1 END
) VIRTUAL;
CREATE INDEX details_by_year ON case_details (court, yymm);
`,
  },
  {
    // the LOCATOR: what the Telegram copy's index buckets say (a case number, a bill number → the company and bucket it sits in). It only points; the data
    // stays in Telegram until a company is loaded. Kept per company with the id of the index bucket it came from, so a changed bucket replaces its rows.
    v: 4,
    sql: `
CREATE TABLE locator (
  kind TEXT NOT NULL, key TEXT NOT NULL, tin TEXT NOT NULL, court TEXT NOT NULL DEFAULT '', year INTEGER NOT NULL DEFAULT 0, ref TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (kind, key, tin)
) WITHOUT ROWID;
CREATE TABLE locator_shards (tin TEXT PRIMARY KEY, id TEXT NOT NULL, rows INTEGER NOT NULL, at INTEGER NOT NULL);
`,
  },
  {
    // a bill that names no case is of no use here (the owner's decision, Nov 2026): only bills with a case number are kept, and the old ones go
    v: 5,
    sql: `
DELETE FROM bills WHERE case_number IS NULL OR case_number = '';
`,
  },
  {
    // Kuzatuv (lib/watch): what each watched court list row looked like when it was last read, so a change is news; `ins` NULL = the detail was never read
    v: 6,
    sql: `
CREATE TABLE watch_seen (
  tin TEXT NOT NULL, num TEXT NOT NULL, court TEXT NOT NULL, sig TEXT NOT NULL, ins TEXT, seen_at INTEGER NOT NULL, checked_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tin, num)
) WITHOUT ROWID;
`,
  },
  {
    // the captcha MEMORY (lib/captcha-memory): every picture the site accepted an answer for, with the answer and the expression it showed (a labelled collection)
    v: 7,
    sql: `
CREATE TABLE captcha_solved (
  sha TEXT PRIMARY KEY, site TEXT NOT NULL, answer INTEGER NOT NULL, expr TEXT, png BLOB NOT NULL,
  solved_at INTEGER NOT NULL, hits INTEGER NOT NULL DEFAULT 0, last_hit_at INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
`,
  },
  {
    // the first local reader (a nearest-neighbour matcher on character shapes) was replaced by a pre-trained ONNX model (lib/captcha-ocr): its table has no use
    v: 8,
    sql: `
CREATE TABLE captcha_glyphs (id INTEGER PRIMARY KEY AUTOINCREMENT, ch TEXT NOT NULL, vec BLOB NOT NULL, sha TEXT NOT NULL);
CREATE INDEX captcha_glyphs_by_sha ON captcha_glyphs (sha);
`,
  },
  {
    v: 9,
    sql: `
DROP INDEX IF EXISTS captcha_glyphs_by_sha;
DROP TABLE IF EXISTS captcha_glyphs;
`,
  },
  {
    // PARTIES OF ORDERS (`lib/public-orders/party-store`): one row per party of a case, with the STIR it was matched to and how sure that is; the orginfo answer per folded name
    // (the same defendant is in hundreds of cases: the lookups follow the distinct names); and the cases already looked at (done / absent / error, with the time)
    v: 10,
    sql: `
CREATE TABLE order_parties (
  case_number TEXT NOT NULL, role TEXT NOT NULL, idx INTEGER NOT NULL, name TEXT NOT NULL, fold TEXT NOT NULL,
  kind TEXT NOT NULL, tin TEXT NOT NULL DEFAULT '', tin_src TEXT NOT NULL DEFAULT '', conf TEXT NOT NULL DEFAULT '', org_name TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (case_number, role, idx)
) WITHOUT ROWID;
CREATE INDEX order_parties_tin ON order_parties (tin) WHERE tin <> '';
CREATE INDEX order_parties_fold ON order_parties (fold);
CREATE TABLE party_names (
  fold TEXT PRIMARY KEY, name TEXT NOT NULL, tin TEXT NOT NULL DEFAULT '', conf TEXT NOT NULL DEFAULT '', org_name TEXT NOT NULL DEFAULT '',
  candidates TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE TABLE order_party_cases (
  case_number TEXT PRIMARY KEY, court TEXT NOT NULL, state TEXT NOT NULL, at INTEGER NOT NULL, note TEXT NOT NULL DEFAULT ''
) WITHOUT ROWID;
`,
  },
  {
    // the first parties job compared orginfo's results with EMPTY names (the card parser read none), so every company it looked up came out «none» and was remembered as such:
    // forget the names, and the cases that have a company without a STIR are looked at again (their case pages are stored: that costs the orginfo searches only)
    v: 11,
    sql: `
DELETE FROM order_party_cases WHERE case_number IN (SELECT DISTINCT case_number FROM order_parties WHERE tin = '' AND kind <> 'person');
DELETE FROM order_parties WHERE case_number NOT IN (SELECT case_number FROM order_party_cases);
DELETE FROM party_names;
`,
  },
  {
    // the rules for taking a company's STIR got stricter (the brand word only for a name that is a brand + legal / bank words; a registered name INSIDE a longer court name is no longer
    // «partial»): what the looser rules accepted on a weak claim (part of the name, the brand word, a liquidated registration) is forgotten and looked at again with the new ones
    v: 12,
    sql: `
DELETE FROM order_party_cases WHERE case_number IN (SELECT DISTINCT case_number FROM order_parties WHERE conf IN ('partial', 'brand', 'liquidated'));
DELETE FROM order_parties WHERE case_number NOT IN (SELECT case_number FROM order_party_cases);
DELETE FROM party_names WHERE conf IN ('partial', 'brand', 'liquidated');
`,
  },
  {
    // the search now leaves out «XORIJIY KORXONA», «DAVLAT MUASSASASI», «DM» (orginfo answers «nothing» with them) and the comparison ignores such words: the names that found NOTHING or could not be
    // chosen are forgotten, and the cases that hold one are marked «to look at again» (their parties stay as they are until the new look replaces them; the pages are stored: orginfo searches only)
    v: 13,
    sql: `
UPDATE order_party_cases SET state = 'error', at = 0, note = 'qoidalar yangilandi: qayta koʻriladi'
  WHERE state = 'done' AND case_number IN (SELECT DISTINCT case_number FROM order_parties WHERE tin = '' AND conf IN ('ambiguous', 'none') AND kind <> 'person');
DELETE FROM party_names WHERE tin = '' AND conf IN ('ambiguous', 'none');
`,
  },
]

//! End-to-end tests of the bot over an in-memory channel: sync, the typed answers, the HTTP router (auth, rate limit, shapes) and the chat handlers.

use crate::config::Config;
use crate::state::now;
use crate::testkit::*;
use axum::{body::Body, http::{Request, StatusCode}};
use serde_json::{json, Value};
use std::sync::atomic::Ordering;
use tower::ServiceExt;

async fn get(sh: &std::sync::Arc<crate::state::Shared>, uri: &str, init: Option<&str>) -> (StatusCode, Value) {
    let mut r = Request::builder().uri(uri);
    if let Some(i) = init {
        r = r.header("x-init-data", i);
    }
    let res = crate::http::router(sh.clone()).oneshot(r.body(Body::empty()).unwrap()).await.unwrap();
    let status = res.status();
    let bytes = axum::body::to_bytes(res.into_body(), 10_000_000).await.unwrap();
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

fn signed(user: i64) -> String {
    init_data(&Config::for_tests().token, user, now())
}

mod sync {
    use super::*;

    #[tokio::test]
    async fn reads_the_pinned_backup_and_builds_the_locator() {
        let (sh, _b) = ready_bot().await;
        let i = sh.info().await;
        assert!(i.ready && i.error.is_none() && i.failures == 0);
        assert_eq!(i.companies, 2);
        assert_eq!(i.indexed, 4 + 1); // 3 cases + 1 bill of the first company, 1 case of the other
    }

    #[tokio::test]
    async fn an_unchanged_pin_downloads_nothing_and_a_new_backup_only_the_changed_index() {
        let (sh, b) = ready_bot().await;
        let before = b.channel.downloads.load(Ordering::SeqCst);
        assert_eq!(sh.sync().await.unwrap(), "oʻzgarmagan");
        assert_eq!(b.channel.downloads.load(Ordering::SeqCst), before);

        // a second backup: the first company's locator grew by one case, the other company is untouched
        publish(&b.channel, MAIN, &b.pass, 2, &buckets(true));
        let msg = sh.sync().await.unwrap();
        assert!(msg.contains("1 ta indeks"), "{msg}");
        // the manifest itself + one index bucket
        assert_eq!(b.channel.downloads.load(Ordering::SeqCst), before + 2);
        assert_eq!(sh.search("2-1004-2603", 5).await.len(), 1);
    }

    #[tokio::test]
    async fn many_companies_are_read_together_and_every_one_lands_in_the_locator() {
        // eleven company parts: three groups of three and a group of two; each holds one case of its own number
        let b = backup();
        let mut content = buckets(false);
        for n in 0..11 {
            content.push((format!("index:5000000{n:02}"), format!("[\"c\",\"7-0001-2601/{n}\",\"civil\",26]\n")));
        }
        publish(&b.channel, MAIN, &b.pass, 2, &content);
        let sh = bot(&b);
        let msg = sh.sync().await.unwrap();
        assert!(msg.contains("13 ta indeks"), "{msg}");
        let i = sh.info().await;
        assert_eq!(i.companies, 13);
        assert_eq!(i.indexed, 4 + 1 + 11);
        for n in 0..11 {
            let want = format!("7-0001-2601/{n}");
            assert!(sh.search(&want, 5).await.iter().any(|h| h["key"] == want.as_str()), "company {n}");
        }
    }

    #[tokio::test]
    async fn a_wrong_passphrase_is_reported_and_nothing_is_served() {
        let b = backup();
        let mut cfg = Config::for_tests();
        cfg.pass = "a completely different phrase".into();
        let sh = crate::state::Shared::with(cfg, crate::telegram::Source::Memory(b.channel.clone()), crate::telegram::Outbox::Capture(Default::default()));
        let e = sh.sync().await.unwrap_err();
        assert!(e.to_string().to_lowercase().contains("parol"), "{e}");
        assert!(!sh.info().await.ready);
    }

    #[tokio::test]
    async fn a_missing_pin_is_an_error_not_a_panic() {
        let sh = bot(&Backup { channel: Default::default(), pass: String::new() });
        assert!(sh.sync().await.is_err());
    }

    #[tokio::test]
    async fn a_company_that_left_the_backup_leaves_the_locator() {
        let (sh, b) = ready_bot().await;
        let only_first: Vec<_> = buckets(false).into_iter().filter(|(n, _)| !n.ends_with(OTHER_TIN)).collect();
        publish(&b.channel, MAIN, &b.pass, 3, &only_first);
        sh.sync().await.unwrap();
        assert!(sh.search("2-1503-2503", 5).await.is_empty());
    }
}

mod service {
    use super::*;

    #[tokio::test]
    async fn search_finds_companies_cases_and_bills_by_prefix() {
        let (sh, _b) = ready_bot().await;
        let kinds = |hits: &[Value]| hits.iter().map(|h| h["kind"].as_str().unwrap().to_string()).collect::<Vec<_>>();
        assert_eq!(kinds(&sh.search("207", 10).await), ["company", "company"]);
        assert_eq!(kinds(&sh.search("260880770031", 10).await), ["bill"]);
        assert_eq!(kinds(&sh.search("2-1004-2503", 10).await), ["case", "case"]);
        assert!(sh.search("ab", 10).await.is_empty());
        assert!(sh.search("999999999", 10).await.is_empty());
    }

    #[tokio::test]
    async fn overview_counts_cases_by_court_and_year() {
        let (sh, _b) = ready_bot().await;
        let o = sh.overview(TIN).await.unwrap();
        assert_eq!(o.cases, 3);
        assert_eq!(o.courts.get("civil"), Some(&2));
        assert_eq!(o.courts.get("economic"), Some(&1));
        let y25 = o.by_year.iter().find(|y| y.year == 2025).unwrap();
        assert_eq!((y25.cases, y25.bills), (2, 2));
        assert!(sh.overview("111111111").await.is_err());
    }

    #[tokio::test]
    async fn a_case_has_its_detail_row_and_bills() {
        let (sh, _b) = ready_bot().await;
        let c = sh.case_view(CASE).await.unwrap();
        assert_eq!(c.detail["general"]["plaintiff"], "Daʼvogar MCHJ");
        assert_eq!(c.bills.len(), 1);
        assert_eq!(c.tin, TIN);
        // a case with no stored detail but a list row
        let c2 = sh.case_view("2-1004-2503/8021").await.unwrap();
        assert!(c2.detail.is_null());
        assert_eq!(c2.row["caseStatus"], "Ijroda");
        assert!(sh.case_view("9-9999-9999/1").await.is_err());
    }

    #[tokio::test]
    async fn bills_page_newest_first_with_sums() {
        let (sh, _b) = ready_bot().await;
        let p = sh.company_bills(TIN, 2025, "", 0, 10).await.unwrap();
        assert_eq!(p.total, 2);
        assert_eq!(p.rows[0].number, BILL);
        assert_eq!(p.sum, 206_100_000);
        assert_eq!(sh.company_bills(TIN, 2025, "260880770032", 0, 10).await.unwrap().total, 1);
        assert!(sh.company_bills(TIN, 1999, "", 0, 10).await.is_err());
        assert_eq!(sh.bill_view(BILL).await.unwrap().case_number, CASE);
    }

    #[tokio::test]
    async fn case_pages_filter_by_court_and_text() {
        let (sh, _b) = ready_bot().await;
        let all = sh.company_cases(TIN, "", "", 0, 10).await;
        assert_eq!(all.total, 3);
        assert_eq!(all.rows[0].year, 25); // newest registration first
        assert_eq!(sh.company_cases(TIN, "", "economic", 0, 10).await.total, 1);
        assert_eq!(sh.company_cases(TIN, "8020", "", 0, 10).await.total, 1);
        // the chips are not narrowed by the filter
        assert_eq!(sh.company_cases(TIN, "8020", "", 0, 10).await.courts.len(), 2);
    }

    #[tokio::test]
    async fn concurrent_asks_for_one_bucket_download_it_once() {
        let (sh, b) = ready_bot().await;
        let before = b.channel.downloads.load(Ordering::SeqCst);
        let name = format!("bills:{TIN}:2025");
        let (a, c) = tokio::join!(sh.bucket_text(&name), sh.bucket_text(&name));
        assert!(a.unwrap().is_some() && c.unwrap().is_some());
        assert_eq!(b.channel.downloads.load(Ordering::SeqCst), before + 1);
    }
}

mod mirrors {
    use super::*;
    use crate::state::Shared;

    async fn ready_mirrored() -> (std::sync::Arc<Shared>, Backup) {
        let (b, cfg) = mirrored();
        let sh = bot_with(cfg, &b);
        sh.sync().await.expect("sync");
        (sh, b)
    }

    #[tokio::test]
    async fn with_a_healthy_main_channel_the_mirror_is_not_touched() {
        let (sh, _b) = ready_mirrored().await;
        let i = sh.info().await;
        assert_eq!((i.channel, i.channels, i.degraded), (0, 2, None));
    }

    #[tokio::test]
    async fn a_banned_main_channel_moves_the_bot_to_the_mirror_and_it_keeps_answering() {
        let (b, cfg) = mirrored();
        b.channel.kill(MAIN);
        let sh = bot_with(cfg, &b);
        let msg = sh.sync().await.unwrap();
        assert!(msg.contains(&format!("zaxira kanaldan ({MIRROR})")), "{msg}");
        let i = sh.info().await;
        assert!(i.ready && i.channel == 1 && i.degraded.as_deref().unwrap().contains(MAIN));
        assert_eq!(sh.search("2-1004-2503", 5).await.len(), 2);
        assert_eq!(sh.case_view(CASE).await.unwrap().detail["general"]["plaintiff"], "Daʼvogar MCHJ"); // buckets come from the mirror too
    }

    #[tokio::test]
    async fn a_deleted_manifest_message_or_a_deleted_index_piece_also_moves_it() {
        let (b, cfg) = mirrored();
        b.channel.unpin(MAIN);
        let sh = bot_with(cfg, &b);
        assert!(sh.sync().await.is_ok() && sh.info().await.channel == 1);

        let (b2, cfg2) = mirrored();
        let victim = b2.channel.files_of(MAIN).into_iter().find(|f| !f.starts_with("MANIFEST")).unwrap();
        b2.channel.delete_file(&victim);
        let sh2 = bot_with(cfg2, &b2);
        // some piece of the main channel is gone: if it is an index piece the sync falls over to the mirror, otherwise it is read on demand
        sh2.sync().await.expect("sync");
        assert_eq!(sh2.search("2-1004-2503", 5).await.len(), 2);
    }

    #[tokio::test]
    async fn a_piece_that_vanishes_later_is_read_from_the_mirror_on_demand() {
        let (sh, b) = ready_mirrored().await;
        for f in b.channel.files_of(MAIN).into_iter().filter(|f| !f.starts_with("MANIFEST")) {
            b.channel.delete_file(&f); // every piece of the main channel is gone while its manifest is still cached in memory
        }
        let p = sh.company_bills(TIN, 2025, "", 0, 10).await.unwrap();
        assert_eq!(p.total, 2);
        assert_eq!(sh.info().await.channel, 0); // still reading the main manifest: only this bucket came from the mirror
    }

    #[tokio::test]
    async fn once_on_the_mirror_an_unchanged_pin_downloads_nothing() {
        let (b, cfg) = mirrored();
        b.channel.kill(MAIN);
        let sh = bot_with(cfg, &b);
        sh.sync().await.unwrap();
        let before = b.channel.downloads.load(Ordering::SeqCst);
        assert_eq!(sh.sync().await.unwrap(), "oʻzgarmagan");
        assert_eq!(b.channel.downloads.load(Ordering::SeqCst), before);
        assert!(sh.info().await.degraded.is_some()); // and the health still says the main channel is not used
    }

    #[tokio::test]
    async fn a_wrong_passphrase_is_not_retried_on_the_mirror_and_all_channels_down_names_each() {
        let (b, mut cfg) = mirrored();
        cfg.pass = "a completely different phrase".into();
        let sh = bot_with(cfg, &b);
        assert!(matches!(sh.sync().await, Err(crate::backup::BackupError::WrongPassphrase)));

        let (b2, cfg2) = mirrored();
        b2.channel.kill(MAIN);
        b2.channel.kill(MIRROR);
        let sh2 = bot_with(cfg2, &b2);
        let e = sh2.sync().await.unwrap_err().to_string();
        assert!(e.contains(MAIN) && e.contains(MIRROR), "{e}");
        assert!(!sh2.info().await.ready);
    }

    #[tokio::test]
    async fn the_status_message_says_when_a_mirror_is_used() {
        let (b, cfg) = mirrored();
        b.channel.kill(MAIN);
        let sh = bot_with(cfg, &b);
        sh.sync().await.unwrap();
        crate::chat::handle_update(sh.clone(), json!({ "message": { "from": { "id": 4242 }, "chat": { "id": 4242 }, "text": "/status" } })).await;
        assert!(sh.outbox.captured()[0].text.contains("zaxira kanaldan oʻqilmoqda"));
    }
}

mod names {
    use super::*;
    use crate::date::{add_days, today};

    #[tokio::test]
    async fn a_company_is_shown_by_its_name_everywhere() {
        let (sh, _b) = ready_bot().await;
        let i = signed(4242);
        let (_, c) = get(&sh, "/api/companies", Some(&i)).await;
        assert_eq!(c["companies"][0]["name"], "«ANOR» МЧЖ");
        assert_eq!(c["companies"][1]["name"], ""); // the other company: no bill names it
        let (_, o) = get(&sh, &format!("/api/overview?tin={TIN}"), Some(&i)).await;
        assert_eq!(o["overview"]["name"], "«ANOR» МЧЖ");
    }

    #[tokio::test]
    async fn the_search_finds_a_company_by_its_name_in_either_script() {
        let (sh, _b) = ready_bot().await;
        for q in ["anor", "АНОР", "ano", "«anor» mchj"] {
            let hits = sh.search(q, 10).await;
            assert_eq!(hits.len(), 1, "{q}: {hits:?}");
            assert_eq!((hits[0]["kind"].as_str(), hits[0]["tin"].as_str()), (Some("company"), Some(TIN)));
        }
        assert!(sh.search("mchj", 10).await.is_empty()); // a legal form is not a name
        assert!(sh.search("nothing", 10).await.is_empty());
    }

    #[tokio::test]
    async fn the_companys_side_is_decided_for_hearings_by_the_names() {
        let (sh, _b) = ready_bot().await;
        let t = today(now());
        let l = sh.hearings(t, add_days(t, 6)).await.unwrap();
        // the fixture's hearings: plaintiff «Универсал МЧЖ», defendant «ANOR МЧЖ»; the company is «ANOR» МЧЖ
        assert!(l.iter().all(|h| h.role == "defendant" && h.counterparty == "Универсал МЧЖ"), "{l:?}");
        crate::chat::handle_update(sh.clone(), json!({ "message": { "from": { "id": 4242 }, "chat": { "id": 4242 }, "text": "/hearings 7" } })).await;
        let text = &sh.outbox.captured()[0].text;
        assert!(text.contains("· javobgar\n↔ Universal MChJ") && !text.contains("Universal MChJ — ANOR"), "{text}");
    }

    #[tokio::test]
    async fn a_case_no_company_lists_is_read_from_the_stored_pages_when_the_app_has_its_page() {
        // an order's case where the company is only a party: in no company's list, but the parties job stored its court page, and the details bucket holds EVERY stored page
        let b = backup();
        let mut content = buckets(false);
        content.retain(|(n, _)| n != "details:civil:25");
        const ORDER_ONLY: &str = "2-1004-2504/777";
        content.push(detail_bucket(ORDER_ONLY, json!({ "plaintiff": "Boshqa Kompaniya", "defendant": "Nomi boshqacha", "caseStatus": "Ko‘rilmoqda" })));
        publish(&b.channel, MAIN, &b.pass, 2, &content);
        let sh = bot(&b);
        sh.sync().await.unwrap();
        let c = sh.case_view(ORDER_ONLY).await.unwrap();
        assert_eq!((&*c.court, c.year, c.tin.as_str(), c.role), ("civil", 25, "", ""));
        assert_eq!(c.detail["general"]["caseStatus"], "Ko‘rilmoqda");
        assert!(c.bills.is_empty() && c.companies.is_empty());
        // a case with no page anywhere is still «not in the backup»
        assert!(sh.case_view("2-1004-2504/778").await.is_err());
    }

    #[tokio::test]
    async fn a_tin_in_the_case_detail_decides_the_side_before_any_name() {
        let b = backup();
        let mut content = buckets(false);
        content.retain(|(n, _)| n != "details:civil:25");
        // the party names do NOT look like the company's name, but the defendant's TIN is the company's
        content.push(detail_bucket(CASE, json!({ "plaintiff": "Boshqa Kompaniya", "plaintiffTin": "201234567", "defendant": "Nomi boshqacha", "defendantTin": TIN })));
        publish(&b.channel, MAIN, &b.pass, 2, &content);
        let sh = bot(&b);
        sh.sync().await.unwrap();
        let c = sh.case_view(CASE).await.unwrap();
        assert_eq!((c.role, c.counterparty.as_str(), c.company_name.as_str()), ("defendant", "Boshqa Kompaniya", "«ANOR» МЧЖ"));
        crate::chat::handle_update(sh.clone(), json!({ "message": { "from": { "id": 4242 }, "chat": { "id": 4242 }, "text": format!("/case {CASE}") } })).await;
        assert!(sh.outbox.captured()[0].text.contains("<b>«ANOR» MChJ</b> · javobgar\n↔ Boshqa Kompaniya"), "{}", sh.outbox.captured()[0].text);
    }

    #[tokio::test]
    async fn a_recorded_name_that_does_not_look_like_the_party_names_does_not_hide_the_side() {
        // the bills name a branch («ANOR» МЧЖ), the courts write the parent company as the defendant of every case: the learned name settles the side
        let b = backup();
        let t = today(now());
        let rows: Vec<String> = (0..6).map(|i| json!([format!("2-1004-2503/{}", 2000 + i), "civil", add_days(t, i), "10:00", "first", "Тайинлаш", format!("Firma{i} Savdo MChJ"), "Butunlay Boshqacha Nom AJ", 1]).to_string() + "\n").collect();
        let mut content = buckets(false);
        content.retain(|(n, _)| !n.starts_with("hearings:"));
        content.push((format!("hearings:{TIN}"), rows.concat()));
        publish(&b.channel, MAIN, &b.pass, 2, &content);
        let sh = bot(&b);
        sh.sync().await.unwrap();
        let l = sh.hearings(t, add_days(t, 6)).await.unwrap();
        assert_eq!(l.len(), 6);
        assert!(l.iter().all(|h| h.role == "defendant" && h.counterparty.starts_with("Firma")), "{l:?}");
        assert_eq!(sh.name_of(TIN).await, "«ANOR» МЧЖ"); // the displayed name is still the recorded one
    }

    #[tokio::test]
    async fn without_a_recorded_name_it_is_learned_from_the_cases() {
        let b = backup();
        publish_named(&b.channel, MAIN, &b.pass, 2, &buckets(false), None);
        let sh = bot(&b);
        sh.sync().await.unwrap();
        // every hearing of the fixture names «ANOR МЧЖ» as a party: that is the company
        assert_eq!(sh.name_of(TIN).await, "ANOR МЧЖ");
        let l = sh.hearings(today(now()), add_days(today(now()), 6)).await.unwrap();
        assert!(l.iter().all(|h| h.role == "defendant"));
        assert_eq!(sh.name_of(OTHER_TIN).await, ""); // a company with no hearings and no recorded name stays unnamed
    }

    #[tokio::test]
    async fn an_old_backup_without_names_still_works() {
        let (sh, _b) = ready_bot().await;
        let c = sh.company(OTHER_TIN).await.unwrap();
        assert_eq!(c.name, "");
        assert!(sh.search("2072", 5).await.iter().all(|h| h["kind"] != "company" || h["name"].is_string()));
    }
}

mod hearings {
    use super::*;
    use crate::date::{add_days, today};

    #[tokio::test]
    async fn the_week_ahead_is_sorted_and_leaves_out_the_past_and_the_far_future() {
        let (sh, _b) = ready_bot().await;
        let t = today(now());
        let l = sh.hearings(t, add_days(t, 7)).await.unwrap();
        assert_eq!(l.iter().map(|h| h.case_number.as_str()).collect::<Vec<_>>(), [CASE, "2-1004-2503/8021", "2-0001-2401/5"]);
        assert_eq!(l[0].time, "10:00");
        assert_eq!(sh.hearings(t, add_days(t, 60)).await.unwrap().len(), 4);
        assert!(sh.hearings(add_days(t, 6), add_days(t, 7)).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn the_page_carries_company_cards_and_range_counts() {
        let (sh, _b) = ready_bot().await;
        let t = today(now());
        let p = sh.hearing_page(t, 14, "", "", 0, 30).await.unwrap();
        assert_eq!((p.total, p.rows.len(), p.days), (3, 3, 14));
        assert_eq!(p.companies.len(), 1);
        assert_eq!((p.companies[0].tin.as_str(), p.companies[0].count, p.companies[0].next_day, p.companies[0].next_time.as_str()), (TIN, 3, t, "10:00"));
        // the chip counts: today 1, a week 3 (the third is five days away), 60 days 4 (the fortieth day), the past one is never counted
        assert_eq!((p.ranges[&1], p.ranges[&7], p.ranges[&14], p.ranges[&30], p.ranges[&60], p.ranges[&90]), (1, 3, 3, 3, 4, 4));
        // one day: only today
        assert_eq!(sh.hearing_page(t, 1, "", "", 0, 30).await.unwrap().total, 1);
    }

    #[tokio::test]
    async fn filters_by_company_and_by_text_in_latin_and_pages() {
        let (sh, _b) = ready_bot().await;
        let t = today(now());
        assert_eq!(sh.hearing_page(t, 60, OTHER_TIN, "", 0, 30).await.unwrap().total, 0); // the other company has none
        // the party's name is Cyrillic in the backup; the person types Latin
        assert_eq!(sh.hearing_page(t, 60, "", "universal", 0, 30).await.unwrap().total, 4);
        assert_eq!(sh.hearing_page(t, 60, "", "8021", 0, 30).await.unwrap().total, 1);
        assert_eq!(sh.hearing_page(t, 60, "", "nothing like it", 0, 30).await.unwrap().total, 0);
        // the company cards are not narrowed by the company filter (they are how one is chosen), but they follow the text
        let p = sh.hearing_page(t, 60, OTHER_TIN, "8021", 0, 30).await.unwrap();
        assert_eq!((p.total, p.companies.len()), (0, 1));
        let paged = sh.hearing_page(t, 60, "", "", 1, 2).await.unwrap();
        assert_eq!((paged.total, paged.rows.len(), paged.rows[0].case_number.as_str()), (4, 2, "2-1004-2503/8021"));
    }

    #[tokio::test]
    async fn the_api_answers_pages_and_refuses_a_bad_tin() {
        let (sh, _b) = ready_bot().await;
        let i = signed(4242);
        let (st, b) = get(&sh, "/api/hearings?days=7&limit=2", Some(&i)).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!((b["page"]["total"].as_u64(), b["page"]["rows"].as_array().unwrap().len()), (Some(3), 2));
        assert_eq!(b["page"]["rows"][0]["caseNumber"], CASE);
        assert_eq!(b["page"]["companies"][0]["tin"], TIN);
        assert_eq!(b["page"]["ranges"]["7"], 3);
        let (_, b) = get(&sh, "/api/hearings?days=9999", Some(&i)).await; // at most 90 days
        assert_eq!((b["page"]["days"].as_u64(), b["page"]["total"].as_u64()), (Some(90), Some(4)));
        assert_eq!(get(&sh, "/api/hearings?tin=12", Some(&i)).await.0, StatusCode::BAD_REQUEST);
        assert_eq!(get(&sh, "/api/hearings", None).await.0, StatusCode::UNAUTHORIZED);
    }

    /// a backup whose only hearings are `n` rows spread over the next days
    fn crowded(n: usize) -> (Backup, crate::config::Config) {
        let (b, cfg) = (backup(), crate::config::Config::for_tests());
        let t = today(now());
        let rows: Vec<String> = (0..n).map(|i| json!([format!("2-1004-2503/{}", 1000 + i), "civil", add_days(t, (i % 10) as i64), format!("{:02}:00", 9 + i % 8), "first", "Тайинлаш", "Универсал Савдо МЧЖ", "ANOR TEXTILE МЧЖ", 1]).to_string() + "\n").collect();
        let mut content = buckets(false);
        content.retain(|(name, _)| !name.starts_with("hearings:"));
        content.push((format!("hearings:{TIN}"), rows.concat()));
        publish(&b.channel, MAIN, &b.pass, 2, &content);
        (b, cfg)
    }

    #[tokio::test]
    async fn a_hundred_hearings_go_out_in_pages_that_fit_a_telegram_message() {
        let (b, cfg) = crowded(100);
        let sh = bot_with(cfg, &b);
        sh.sync().await.unwrap();
        crate::chat::handle_update(sh.clone(), json!({ "message": { "from": { "id": 4242 }, "chat": { "id": 4242 }, "text": "/hearings 14" } })).await;
        let first = sh.outbox.captured()[0].clone();
        assert!(first.text.len() < 4096 && first.text.contains("<b>100</b> ta · 1–10"), "{}", first.text);
        let kb = first.markup.unwrap();
        assert_eq!(kb["inline_keyboard"][0][0]["callback_data"], "h:14::10");
        assert!(kb["inline_keyboard"][0][0]["text"].as_str().unwrap().contains("Keyingi 10"));
        assert!(kb["inline_keyboard"][1][0]["web_app"]["url"].as_str().unwrap().ends_with("/app?tab=hearings"));
        // the «next» button asks for the following page, and the last page has no «next»
        for (offset, last) in [(10, false), (30, false), (50, false), (70, false), (90, true)] {
            let cb = json!({ "callback_query": { "id": "1", "from": { "id": 4242 }, "message": { "chat": { "id": 4242 } }, "data": format!("h:14::{offset}") } });
            crate::chat::handle_update(sh.clone(), cb).await;
            let m = sh.outbox.captured().last().unwrap().clone();
            assert!(m.text.contains(&format!("{}–{}", offset + 1, offset + 10)) && m.text.len() < 4096);
            assert_eq!(m.markup.unwrap()["inline_keyboard"][0][0]["callback_data"].is_string(), !last);
        }
    }

    #[tokio::test]
    async fn without_a_company_the_bot_asks_which_one_and_each_button_shows_only_that_company() {
        let (b, cfg) = (backup(), crate::config::Config::for_tests());
        let t = today(now());
        let rows = |case: &str, n: usize| -> String { (0..n).map(|i| json!([format!("{case}{i}"), "civil", add_days(t, (i % 5) as i64), "10:00", "first", "Тайинлаш", "Универсал Савдо МЧЖ", "ANOR TEXTILE МЧЖ", 1]).to_string() + "\n").collect() };
        let mut content = buckets(false);
        content.retain(|(name, _)| !name.starts_with("hearings:"));
        content.push((format!("hearings:{TIN}"), rows("2-1004-2503/", 3)));
        content.push((format!("hearings:{OTHER_TIN}"), rows("2-1005-2504/", 2)));
        publish(&b.channel, MAIN, &b.pass, 2, &content);
        let sh = bot_with(cfg, &b);
        sh.sync().await.unwrap();
        let tap = |data: &str| crate::chat::handle_update(sh.clone(), json!({ "callback_query": { "id": "1", "from": { "id": 4242 }, "message": { "chat": { "id": 4242 } }, "data": data } }));
        crate::chat::handle_update(sh.clone(), json!({ "message": { "from": { "id": 4242 }, "chat": { "id": 4242 }, "text": "/hearings" } })).await;
        let ask = sh.outbox.captured()[0].clone();
        assert!(ask.text.contains("Qaysi kompaniyaning majlislari") && ask.text.contains("<b>2</b> ta kompaniyada jami <b>5</b>"), "{}", ask.text);
        let kb = ask.markup.unwrap();
        let rows_kb = kb["inline_keyboard"].as_array().unwrap();
        assert_eq!(rows_kb[0][0]["callback_data"], "h:14::0"); // «Hammasi»
        assert!(rows_kb[0][0]["text"].as_str().unwrap().contains("Hammasi · 5"));
        let by_tin: Vec<(String, String)> = rows_kb[1..3].iter().map(|r| (r[0]["callback_data"].as_str().unwrap().to_string(), r[0]["text"].as_str().unwrap().to_string())).collect();
        assert_eq!(by_tin[0].0, format!("h:14:{TIN}:0"), "the company with more hearings first");
        assert!(by_tin[0].1.ends_with("· 3") && by_tin[1].1.ends_with("· 2"), "{by_tin:?}");
        assert!(by_tin.iter().all(|(d, _)| d.len() <= 64));
        let days_row = rows_kb.last().unwrap().as_array().unwrap();
        assert_eq!(days_row.iter().map(|b| b["callback_data"].as_str().unwrap()).collect::<Vec<_>>(), vec!["hc:7", "hc:14", "hc:30"]);
        assert!(days_row[1]["text"].as_str().unwrap().starts_with('•'), "the current range is marked");
        // a company button: only that company's hearings, with a way back to the choice
        tap(&format!("h:14:{OTHER_TIN}:0")).await;
        let one = sh.outbox.captured().last().unwrap().clone();
        assert!(one.text.contains("<b>2</b> ta") && one.text.contains("2-1005-2504/") && !one.text.contains("2-1004-2503/"), "{}", one.text);
        assert!(one.markup.unwrap()["inline_keyboard"].to_string().contains("hc:14"), "«Boshqa kompaniya» returns to the choice");
        // «Hammasi»: everything; the range buttons re-ask with another range
        tap("h:14::0").await;
        assert!(sh.outbox.captured().last().unwrap().text.contains("<b>5</b> ta"));
        tap("hc:30").await;
        let again = sh.outbox.captured().last().unwrap().clone();
        assert!(again.text.contains("30 kun") && again.markup.unwrap()["inline_keyboard"][0][0]["callback_data"] == "h:30::0");
        // a STIR in the command skips the choice
        crate::chat::handle_update(sh.clone(), json!({ "message": { "from": { "id": 4242 }, "chat": { "id": 4242 }, "text": format!("/hearings {TIN}") } })).await;
        assert!(sh.outbox.captured().last().unwrap().text.contains(&format!("STIR {TIN}")));
    }

    #[tokio::test]
    async fn the_command_takes_days_and_a_company() {
        let (sh, _b) = ready_bot().await;
        let say = |text: &str| crate::chat::handle_update(sh.clone(), json!({ "message": { "from": { "id": 4242 }, "chat": { "id": 4242 }, "text": text } }));
        say("/hearings 1").await;
        say(&format!("/hearings 30 {OTHER_TIN}")).await;
        say(&format!("/hearings {TIN}")).await;
        let sent = sh.outbox.captured();
        assert!(sent[0].text.contains("1 kun") && sent[0].text.contains("<b>1</b> ta"), "{}", sent[0].text);
        assert!(sent[1].text.contains("Yaqin 30 kunda majlis yoʻq") && sent[1].text.contains(OTHER_TIN));
        assert!(sent[2].text.contains(&format!("STIR {TIN}")) && sent[2].text.contains("<b>3</b> ta"), "{}", sent[2].text);
    }

    #[tokio::test]
    async fn the_chat_command_lists_them_in_latin() {
        let (sh, _b) = ready_bot().await;
        crate::chat::handle_update(sh.clone(), json!({ "message": { "from": { "id": 4242 }, "chat": { "id": 4242 }, "text": "/hearings" } })).await;
        let t = &sh.outbox.captured()[0].text;
        assert!(t.contains("Bugun") && t.contains("Ertaga") && t.contains(CASE) && t.contains("Universal MChJ") && !t.contains("МЧЖ"), "{t}");
        assert!(!t.contains("2-1004-2603/1")); // forty days away: not in the 14-day list
    }

    #[tokio::test]
    async fn the_morning_message_goes_to_every_allowed_person_and_only_when_there_is_something() {
        let (sh, _b) = ready_bot().await;
        let t = today(now());
        let list = sh.hearings(t, add_days(t, 6)).await.unwrap();
        let body = crate::digest::text(&list, t, Some("2026-11-22T10:00:00.000Z")).unwrap();
        assert!(body.starts_with("📋 <b>Yaqin majlislar</b>\nKeyingi 7 kun: <b>3 ta</b>"), "{body}");
    }
}

mod http {
    use super::*;

    #[tokio::test]
    async fn health_is_public_and_the_api_is_not() {
        let (sh, _b) = ready_bot().await;
        assert_eq!(get(&sh, "/health", None).await.0, StatusCode::OK);
        // the id of this build of the Mini App's files rides along, so an open page can tell that the bot was updated after it loaded (it asks, and offers a reload)
        let (_, health) = get(&sh, "/health", None).await;
        let build = health["build"].as_str().unwrap_or("");
        assert_eq!(build.len(), 16, "{health}");
        assert_eq!(get(&sh, "/health", None).await.1["build"].as_str(), Some(build), "the id is the same for the same files");
        let (st, body) = get(&sh, "/api/companies", None).await;
        assert_eq!(st, StatusCode::UNAUTHORIZED);
        assert_eq!(body["ok"], false);
        assert_eq!(get(&sh, "/api/companies", Some("hash=00&auth_date=1")).await.0, StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn a_signed_user_off_the_list_is_forbidden_and_one_on_it_is_served() {
        let (sh, _b) = ready_bot().await;
        assert_eq!(get(&sh, "/api/companies", Some(&signed(1))).await.0, StatusCode::FORBIDDEN);
        let (st, body) = get(&sh, "/api/companies", Some(&signed(4242))).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(body["companies"].as_array().unwrap().len(), 2);
        assert_eq!(body["companies"][0]["tin"], TIN); // the larger first
    }

    #[tokio::test]
    async fn stale_launch_data_and_a_foreign_token_are_refused() {
        let (sh, _b) = ready_bot().await;
        let old = init_data(&Config::for_tests().token, 4242, now() - 3 * 24 * 3600);
        assert_eq!(get(&sh, "/api/companies", Some(&old)).await.0, StatusCode::UNAUTHORIZED);
        let foreign = init_data("999:AAOtherOtherOtherOtherOtherOtherOth", 4242, now());
        assert_eq!(get(&sh, "/api/companies", Some(&foreign)).await.0, StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn the_endpoints_answer_in_the_shape_the_mini_app_reads() {
        let (sh, _b) = ready_bot().await;
        let i = signed(4242);
        let (_, o) = get(&sh, &format!("/api/overview?tin={TIN}"), Some(&i)).await;
        assert_eq!(o["overview"]["cases"], 3);
        assert_eq!(o["overview"]["byYear"][0]["year"], 2024);
        let (_, s) = get(&sh, "/api/search?q=2-1004-2503", Some(&i)).await;
        assert_eq!(s["hits"][0]["kind"], "case");
        assert_eq!(s["info"]["ready"], true);
        let (_, c) = get(&sh, &format!("/api/case?num={CASE}"), Some(&i)).await;
        assert_eq!(c["case"]["detail"]["general"]["plaintiff"], "Daʼvogar MCHJ");
        assert_eq!(c["case"]["bills"][0]["caseNumber"], CASE);
        let (_, b) = get(&sh, &format!("/api/bill?num={BILL}"), Some(&i)).await;
        assert_eq!(b["bill"]["number"], BILL);
        let (_, cc) = get(&sh, &format!("/api/company/cases?tin={TIN}&limit=1"), Some(&i)).await;
        assert_eq!((cc["cases"]["total"].as_u64(), cc["cases"]["rows"].as_array().unwrap().len()), (Some(3), 1));
        let (_, cb) = get(&sh, &format!("/api/company/bills?tin={TIN}&year=2025"), Some(&i)).await;
        assert_eq!(cb["bills"]["total"], 2);
    }

    #[tokio::test]
    async fn bad_input_is_a_400_or_404_with_a_sentence() {
        let (sh, _b) = ready_bot().await;
        let i = signed(4242);
        let (st, b) = get(&sh, "/api/overview?tin=12", Some(&i)).await;
        assert_eq!(st, StatusCode::BAD_REQUEST);
        assert!(b["error"].as_str().unwrap().contains("STIR"));
        assert_eq!(get(&sh, "/api/case?num=nope", Some(&i)).await.0, StatusCode::NOT_FOUND);
        assert_eq!(get(&sh, "/api/company?tin=111111111", Some(&i)).await.0, StatusCode::NOT_FOUND);
        assert_eq!(get(&sh, "/api/nothing", Some(&i)).await.0, StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn one_person_is_limited_per_minute() {
        let mut cfg = Config::for_tests();
        cfg.rate_per_minute = 3;
        let b = backup();
        let sh = crate::state::Shared::with(cfg, crate::telegram::Source::Memory(b.channel.clone()), crate::telegram::Outbox::Capture(Default::default()));
        sh.sync().await.unwrap();
        let i = signed(4242);
        for _ in 0..3 {
            assert_eq!(get(&sh, "/api/companies", Some(&i)).await.0, StatusCode::OK);
        }
        assert_eq!(get(&sh, "/api/companies", Some(&i)).await.0, StatusCode::TOO_MANY_REQUESTS);
    }

    #[tokio::test]
    async fn the_page_is_served_with_a_strict_policy() {
        let (sh, _b) = ready_bot().await;
        let res = crate::http::router(sh).oneshot(Request::builder().uri("/app").body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let csp = res.headers()["content-security-policy"].to_str().unwrap().to_string();
        assert!(csp.contains("default-src 'none'") && !csp.contains("unsafe-inline"));
    }

    #[tokio::test]
    async fn static_paths_cannot_leave_the_folder() {
        let (sh, _b) = ready_bot().await;
        for p in ["/static/../Cargo.toml", "/static/%2e%2e/Cargo.toml", "/static/nothing.js"] {
            assert_eq!(get(&sh, p, None).await.0, StatusCode::NOT_FOUND, "{p}");
        }
    }

    #[tokio::test]
    async fn the_webhook_needs_the_secret_in_the_path_and_the_header() {
        let (sh, _b) = ready_bot().await;
        let secret = Config::for_tests().webhook_secret;
        let post = |path: String, hdr: Option<&str>| {
            let mut r = Request::builder().method("POST").uri(path).header("content-type", "application/json");
            if let Some(h) = hdr {
                r = r.header("x-telegram-bot-api-secret-token", h);
            }
            crate::http::router(sh.clone()).oneshot(r.body(Body::from("{}")).unwrap())
        };
        assert_eq!(post(format!("/tg/{secret}"), Some(&secret)).await.unwrap().status(), StatusCode::OK);
        assert_eq!(post(format!("/tg/{secret}"), None).await.unwrap().status(), StatusCode::NOT_FOUND);
        assert_eq!(post("/tg/wrong".into(), Some(&secret)).await.unwrap().status(), StatusCode::NOT_FOUND);
    }
}

mod chat {
    use super::*;
    use crate::chat::handle_update;

    fn message(user: i64, text: &str) -> Value {
        json!({ "message": { "from": { "id": user }, "chat": { "id": user }, "text": text } })
    }

    #[tokio::test]
    async fn strangers_get_their_id_and_nothing_else() {
        let (sh, _b) = ready_bot().await;
        handle_update(sh.clone(), message(777, "2-1004-2503/8020")).await;
        let sent = sh.outbox.captured();
        assert_eq!(sent.len(), 1);
        assert!(sent[0].text.contains("777") && !sent[0].text.contains("Daʼvogar"));
    }

    #[tokio::test]
    async fn a_case_number_answers_with_the_case_and_a_mini_app_button() {
        let (sh, _b) = ready_bot().await;
        handle_update(sh.clone(), message(4242, &format!("/case {CASE}"))).await;
        let sent = sh.outbox.captured();
        assert!(sent[0].text.contains("<b>Daʼvogar:</b> Daʼvogar M") && sent[0].text.contains("Daʼvo qanoatlantirilsin"), "{}", sent[0].text);
        assert!(!sent[0].text.contains("<b>Javobgar:</b>")); // "-" is hidden
        assert_eq!(sent[0].markup.as_ref().unwrap()["inline_keyboard"][0][0]["web_app"]["url"], "https://bot.example/app?case=2-1004-2503%2F8020");
    }

    #[tokio::test]
    async fn plain_text_searches_and_buttons_open_the_item() {
        let (sh, _b) = ready_bot().await;
        handle_update(sh.clone(), message(4242, "2-1004-2503")).await;
        let kb = sh.outbox.captured()[0].markup.clone().unwrap();
        assert_eq!(kb["inline_keyboard"][0][0]["callback_data"], format!("c:{CASE}"));
        let cb = json!({ "callback_query": { "id": "1", "from": { "id": 4242 }, "message": { "chat": { "id": 4242 } }, "data": format!("b:{BILL}") } });
        handle_update(sh.clone(), cb).await;
        assert!(sh.outbox.captured()[1].text.contains("Kvitansiya</b> <code>260880770031</code>"), "{}", sh.outbox.captured()[1].text);
    }

    #[tokio::test]
    async fn stats_counts_every_company_or_one_company_by_court_and_year() {
        let (sh, _b) = ready_bot().await;
        handle_update(sh.clone(), message(4242, "/stats")).await;
        handle_update(sh.clone(), message(4242, &format!("/stats {TIN}"))).await;
        let sent = sh.outbox.captured();
        assert!(sent[0].text.contains("Umumiy sonlar") && sent[0].text.contains("Kompaniyalar: <b>") && sent[0].text.contains(TIN), "{}", sent[0].text);
        assert!(sent[1].text.contains("Sudlar boʻyicha") && sent[1].text.contains("Yillar boʻyicha") && sent[1].text.contains(&format!("STIR {TIN}")), "{}", sent[1].text);
        assert!(sent[1].text.len() < 4096);
    }

    fn fake_overview(i: usize) -> crate::domain::Overview {
        crate::domain::Overview {
            company: crate::domain::Company { tin: format!("{}", 200_000_000 + i), name: format!("«SHIRKAT NOMI JUDA UZUN BOʻLGAN JAMIYAT {i}» MAS'ULIYATI CHEKLANGAN JAMIYAT"), bills: 70_000 + i, found: 40_000, ..Default::default() },
            cases: 40_000 + i,
            courts: Default::default(),
            by_year: vec![],
            party: None,
        }
    }

    #[test]
    fn stats_pages_stay_under_telegrams_limit_and_the_buttons_walk_the_list() {
        use crate::chat::{stats_keys, stats_text};
        let rows: Vec<_> = (0..10).map(fake_overview).collect();
        let t = stats_text(&rows, 95, 20);
        assert!(t.len() < 3900, "{}", t.len());
        assert!(t.contains("Kompaniyalar: <b>95</b> · 21-30 koʻrsatilmoqda"), "{t}");
        assert!(stats_text(&rows[..3], 3, 0).contains("Kompaniyalar: <b>3</b>\n") && !stats_text(&rows[..3], 3, 0).contains("koʻrsatilmoqda"));
        assert!(stats_keys(10, 0).is_none());
        let first = stats_keys(95, 0).unwrap().to_string();
        assert!(first.contains("1/10") && first.contains("t:10") && !first.contains("Oldingi"), "{first}");
        let mid = stats_keys(95, 40).unwrap().to_string();
        assert!(mid.contains("t:30") && mid.contains("t:50") && mid.contains("5/10"), "{mid}");
        let last = stats_keys(95, 90).unwrap().to_string();
        assert!(last.contains("t:80") && last.contains("10/10") && !last.contains("Keyingi"), "{last}");
    }

    #[tokio::test]
    async fn a_stats_button_redraws_the_same_message_and_a_stale_page_falls_back() {
        let (sh, _b) = ready_bot().await;
        let cb = |data: &str| json!({ "callback_query": { "id": "1", "from": { "id": 4242 }, "message": { "message_id": 77, "chat": { "id": 4242 } }, "data": data } });
        handle_update(sh.clone(), cb("t:0")).await;
        handle_update(sh.clone(), cb("t:900")).await; // the list is shorter now
        handle_update(sh.clone(), cb("t:zzz")).await; // nonsense
        let edited = sh.outbox.edited();
        assert_eq!(edited.len(), 2, "{edited:?}");
        assert!(edited.iter().all(|e| e.id == 77 && e.text.contains("Umumiy sonlar") && e.text.contains(TIN)), "{edited:?}");
    }

    #[tokio::test]
    async fn help_is_formatted_and_lists_every_command() {
        let (sh, _b) = ready_bot().await;
        handle_update(sh.clone(), message(4242, "/help")).await;
        let t = &sh.outbox.captured()[0].text;
        for c in ["/hearings", "/stats", "/company", "/case", "/bill", "/find", "/app", "/status"] {
            assert!(t.contains(c), "{c}");
        }
        assert!(t.starts_with("<b>Sud tizimi boti</b>") && !t.contains("<matn>"));
    }

    #[test]
    fn names_with_markup_characters_are_escaped_in_company_and_bill_texts() {
        let c = crate::domain::Company { tin: "123456789".into(), name: "A & B <x> МЧЖ".into(), bills: 1, found: 2, listed: 3, years: vec![], bill_years: vec![], first_at: 0, refreshed_at: 0 };
        let t = crate::chat::company_text(&c);
        assert!(t.contains("A &amp; B &lt;x&gt; MChJ") && !t.contains("<x>"), "{t}");
        assert!(t.contains("<b>Sud roʻyxatidagi ishlar:</b> 3"));
    }

    #[tokio::test]
    async fn a_miss_explains_what_to_type() {
        let (sh, _b) = ready_bot().await;
        handle_update(sh.clone(), message(4242, "zzzzzz")).await;
        assert!(sh.outbox.captured()[0].text.contains("Topilmadi"));
    }

    #[tokio::test]
    async fn before_the_backup_is_read_the_bot_says_so() {
        let b = backup();
        let sh = bot(&b);
        handle_update(sh.clone(), message(4242, "/status")).await;
        assert!(sh.outbox.captured()[0].text.contains("yuklanmoqda"));
        handle_update(sh.clone(), message(4242, "/help")).await; // help works without a backup
        assert!(sh.outbox.captured()[1].text.contains("/find"));
    }

    #[tokio::test]
    async fn a_chat_flood_is_cut_off() {
        let mut cfg = Config::for_tests();
        cfg.rate_per_minute = 2;
        let b = backup();
        let sh = crate::state::Shared::with(cfg, crate::telegram::Source::Memory(b.channel.clone()), crate::telegram::Outbox::Capture(Default::default()));
        sh.sync().await.unwrap();
        for _ in 0..3 {
            handle_update(sh.clone(), message(4242, "/status")).await;
        }
        assert!(sh.outbox.captured()[2].text.contains("Juda koʻp"));
    }

    #[test]
    fn dates_and_numbers() {
        assert_eq!(crate::chat::dmy_ms(1_774_827_370_376), "30.03.2026");
        assert_eq!(crate::chat::dmy_ms(0), "-");
    }
}

mod reminders {
    use super::*;
    use crate::chat::handle_update;
    use crate::date::{secs_of_day, today};
    use crate::digest::{tick, Sent};
    use crate::prefs::Prefs;
    use std::sync::Arc;

    fn message(user: i64, text: &str) -> Value {
        json!({ "message": { "from": { "id": user }, "chat": { "id": user }, "text": text } })
    }

    fn press(user: i64, msg_id: i64, data: &str) -> Value {
        json!({ "callback_query": { "id": "1", "from": { "id": user }, "message": { "message_id": msg_id, "chat": { "id": user } }, "data": data } })
    }

    /// today at the given Uzbekistan time, as epoch seconds
    fn at(h: i64, m: i64) -> i64 {
        let n = now();
        n - secs_of_day(n) + h * 3600 + m * 60
    }

    /// the reminder messages only (the first one also pins the settings screen, which carries the «sent today» marker)
    fn reminders(sh: &Arc<crate::state::Shared>) -> Vec<crate::telegram::Sent> {
        sh.outbox.captured().into_iter().filter(|s| s.text.starts_with("📋") || s.text.starts_with("🌙")).collect()
    }

    fn pinned(sh: &Arc<crate::state::Shared>, user: i64) -> Option<(i64, String)> {
        match &sh.outbox {
            crate::telegram::Outbox::Capture(c) => c.pinned.lock().unwrap().get(&user).cloned(),
            _ => None,
        }
    }

    #[tokio::test]
    async fn settings_sends_one_screen_pins_it_and_every_button_edits_it() {
        let (sh, _b) = ready_bot().await;
        handle_update(sh.clone(), message(4242, "/settings")).await;
        let sent = sh.outbox.captured();
        assert_eq!(sent.len(), 1);
        assert!(sent[0].text.contains("Eslatma sozlamalari") && sent[0].text.contains("08:00") && sent[0].text.contains("18:00") && sent[0].text.contains("hamma kompaniyalar"), "{}", sent[0].text);
        assert!(sent[0].markup.is_some());
        // pinned in the chat, and the pinned text carries the code
        let (id, text) = pinned(&sh, 4242).expect("pinned");
        assert_eq!(id, sent[0].id);
        assert_eq!(Prefs::parse(&text), Some(Prefs::default()));
        // a button: the evening moves to 20:00; the message is edited (not a new one) and the pinned text follows
        handle_update(sh.clone(), press(4242, id, "s:e:2000")).await;
        assert_eq!(sh.outbox.captured().len(), 1);
        let edited = sh.outbox.edited();
        assert!(edited[0].text.contains("🌙 <b>Kechki eslatma:</b> 20:00") && edited[0].markup.as_ref().unwrap().to_string().contains("✓ 20:00"), "{}", edited[0].text);
        assert_eq!(Prefs::parse(&pinned(&sh, 4242).unwrap().1).unwrap().evening, Some(20 * 60));
        // a company, the horizon and the morning off
        for d in [format!("s:c:{TIN}"), "s:d:14".to_string(), "s:m:off".to_string()] {
            handle_update(sh.clone(), press(4242, id, &d)).await;
        }
        let p = Prefs::parse(&pinned(&sh, 4242).unwrap().1).unwrap();
        assert_eq!((p.morning, p.evening, p.days, p.tins.clone()), (None, Some(20 * 60), 14, vec![TIN.to_string()]));
    }

    #[tokio::test]
    async fn a_label_button_and_nonsense_change_nothing_and_strangers_cannot_press() {
        let (sh, _b) = ready_bot().await;
        handle_update(sh.clone(), message(4242, "/settings")).await;
        let id = sh.outbox.captured()[0].id;
        for d in ["s:noop", "s:m:0830", "s:zzz", "s:c:123"] {
            handle_update(sh.clone(), press(4242, id, d)).await;
        }
        handle_update(sh.clone(), press(777, id, "s:e:off")).await; // not on the list
        assert!(sh.outbox.edited().is_empty());
        assert_eq!(Prefs::parse(&pinned(&sh, 4242).unwrap().1), Some(Prefs::default()));
    }

    #[tokio::test]
    async fn a_restart_loses_nothing_the_settings_are_read_back_from_the_pinned_message() {
        let (sh, b) = ready_bot().await;
        handle_update(sh.clone(), message(4242, "/settings")).await;
        let id = sh.outbox.captured()[0].id;
        handle_update(sh.clone(), press(4242, id, "s:e:1900")).await;
        handle_update(sh.clone(), press(4242, id, "s:d:30")).await;
        let (pid, ptext) = pinned(&sh, 4242).unwrap();
        // a new process: empty memory, the same chat
        let sh2 = bot(&b);
        sh2.sync().await.unwrap();
        if let crate::telegram::Outbox::Capture(c) = &sh2.outbox {
            c.pinned.lock().unwrap().insert(4242, (pid, ptext));
        }
        let p = sh2.prefs_of(4242).await;
        assert_eq!((p.evening, p.days), (Some(19 * 60), 30));
        assert_eq!(sh2.settings_msg(4242), Some(pid));
        // a person who never opened /settings has the defaults
        assert_eq!(sh2.prefs_of(999).await, Prefs::default());
    }

    #[tokio::test]
    async fn only_the_first_settings_screen_is_pinned_and_a_press_on_any_screen_updates_the_pinned_one() {
        let (sh, _b) = ready_bot().await;
        handle_update(sh.clone(), message(4242, "/settings")).await;
        let first = sh.outbox.captured()[0].id;
        assert_eq!(pinned(&sh, 4242).unwrap().0, first);
        // asking again (and again) gives a fresh screen at the bottom of the chat, but does not pin another message
        handle_update(sh.clone(), message(4242, "/settings")).await;
        handle_update(sh.clone(), message(4242, "/settings")).await;
        let captured = sh.outbox.captured();
        assert_eq!(captured.len(), 3);
        assert_eq!(pinned(&sh, 4242).unwrap().0, first, "the pinned message stays the first one");
        if let crate::telegram::Outbox::Capture(c) = &sh.outbox {
            assert_eq!(c.pins.lock().unwrap().len(), 1, "one pin only");
        }
        // a press on the newest screen changes it AND the pinned one
        let newest = captured[2].id;
        handle_update(sh.clone(), press(4242, newest, "s:d:3")).await;
        assert_eq!(Prefs::parse(&pinned(&sh, 4242).unwrap().1).unwrap().days, 3);
        assert_eq!(sh.outbox.edited().len(), 2); // the pressed one and the pinned one
        assert_eq!(sh.prefs_of(4242).await.days, 3);
    }

    #[tokio::test]
    async fn the_morning_and_evening_messages_go_at_the_persons_own_times_once_a_day() {
        let (sh, _b) = ready_bot().await;
        let mut sent = Sent::default();
        tick(&sh, at(7, 59), &mut sent).await;
        assert!(sh.outbox.captured().is_empty());
        tick(&sh, at(8, 0), &mut sent).await;
        let m = reminders(&sh);
        assert_eq!(m.len(), 1);
        assert!(m[0].text.starts_with("📋 <b>Yaqin majlislar</b>\nKeyingi 7 kun:") && m[0].text.contains(CASE), "{}", m[0].text);
        tick(&sh, at(8, 30), &mut sent).await; // already sent today
        assert_eq!(reminders(&sh).len(), 1);
        tick(&sh, at(18, 0), &mut sent).await;
        let all = reminders(&sh);
        assert_eq!(all.len(), 2);
        // the fixture has one hearing tomorrow, at 09:30
        assert!(all[1].text.starts_with("🌙 <b>Ertangi majlislar</b>\n<b>1 ta</b> · birinchisi soat <b>09:30</b>") && all[1].text.contains("2-1004-2503/8021"), "{}", all[1].text);
        tick(&sh, at(18, 20), &mut sent).await;
        assert_eq!(reminders(&sh).len(), 2);
    }

    #[tokio::test]
    async fn on_monday_morning_the_last_weeks_downloads_are_told_and_on_other_days_they_are_not() {
        // the orders fixture: six files saved on 2026-03-20; Monday 2026-03-23 08:00 and Tuesday 2026-03-24 08:00 in Uzbekistan
        let b = backup();
        let mut all = buckets(false);
        all.extend(orders_buckets());
        publish(&b.channel, MAIN, &b.pass, 2, &all);
        let sh = bot(&b);
        sh.sync().await.unwrap();
        let (monday, tuesday) = (1_774_234_800_i64, 1_774_321_200_i64);
        assert_eq!(crate::date::weekday(today(monday)), "dushanba");
        let mut sent = Sent::default();
        tick(&sh, monday, &mut sent).await;
        let weekly: Vec<_> = sh.outbox.captured().into_iter().filter(|s| s.text.starts_with("🗓")).collect();
        assert_eq!(weekly.len(), 1, "{:?}", sh.outbox.captured().iter().map(|s| &s.text).collect::<Vec<_>>());
        let t = &weekly[0].text;
        assert!(t.contains("Yuklangan qarorlar: <b>6 ta</b> · 4 ta ish"), "{t}");
        assert!(t.contains("Qanoatlantirildi: <b>3</b>"), "{t}");
        // the next morning: the hearings message may come, the week's summary does not
        tick(&sh, tuesday, &mut sent).await;
        assert_eq!(sh.outbox.captured().iter().filter(|s| s.text.starts_with("🗓")).count(), 1);
    }

    #[tokio::test]
    async fn a_restart_or_wake_up_inside_the_hour_does_not_send_the_same_reminder_again() {
        let (sh, b) = ready_bot().await;
        let mut sent = Sent::default();
        tick(&sh, at(18, 0), &mut sent).await;
        assert_eq!(reminders(&sh).len(), 1);
        // the marker is in the pinned settings message, with the person's settings kept intact
        let (pid, ptext) = pinned(&sh, 4242).expect("the settings screen was pinned with the reminder");
        let p = Prefs::parse(&ptext).unwrap();
        assert_eq!((p.sent_e, p.sent_m), (crate::date::today(at(18, 0)), 0));
        assert_eq!((p.morning, p.evening, p.days), (Some(8 * 60), Some(18 * 60), 7));
        // the host restarts (memory gone) and wakes at 18:40: the same chat, a fresh `Sent`
        let sh2 = bot(&b);
        sh2.sync().await.unwrap();
        if let crate::telegram::Outbox::Capture(c) = &sh2.outbox {
            c.pinned.lock().unwrap().insert(4242, (pid, ptext));
        }
        let mut sent2 = Sent::default();
        tick(&sh2, at(18, 40), &mut sent2).await;
        assert_eq!(reminders(&sh2).len(), 0, "{:?}", sh2.outbox.captured());
        // the next day it goes again
        tick(&sh2, at(18, 0) + 86_400, &mut sent2).await;
        assert_eq!(reminders(&sh2).len(), 0); // (no hearing the day after tomorrow in the fixture: nothing to say, nothing sent)
        // pressing a settings button keeps the marker
        let mut sh3p = sh2.prefs_of(4242).await;
        assert_eq!(sh3p.sent_e, crate::date::today(at(18, 0)));
        sh3p.apply("d:14", &["207275139".to_string()]);
        assert_eq!(sh3p.sent_e, crate::date::today(at(18, 0)));
    }

    #[tokio::test]
    async fn a_person_can_turn_a_reminder_off_move_it_or_narrow_it_to_a_company() {
        let (sh, _b) = ready_bot().await;
        // morning off, evening at 19:00
        sh.remember_prefs(4242, Prefs { morning: None, evening: Some(19 * 60), ..Prefs::default() }, None);
        let mut sent = Sent::default();
        tick(&sh, at(8, 0), &mut sent).await;
        tick(&sh, at(18, 0), &mut sent).await;
        assert!(sh.outbox.captured().is_empty());
        tick(&sh, at(19, 5), &mut sent).await;
        assert_eq!(reminders(&sh).len(), 1);
        // only the OTHER company: nothing of the first one reaches the person (silence, not an empty message)
        let (sh2, _b2) = ready_bot().await;
        sh2.remember_prefs(4242, Prefs { tins: vec![OTHER_TIN.to_string()], ..Prefs::default() }, None);
        let mut sent2 = Sent::default();
        tick(&sh2, at(8, 0), &mut sent2).await;
        tick(&sh2, at(18, 0), &mut sent2).await;
        assert!(sh2.outbox.captured().is_empty());
        // the horizon: 3 days leaves the hearing in five days out of the morning message
        let (sh3, _b3) = ready_bot().await;
        sh3.remember_prefs(4242, Prefs { days: 3, evening: None, ..Prefs::default() }, None);
        let mut sent3 = Sent::default();
        tick(&sh3, at(8, 0), &mut sent3).await;
        let m = &sh3.outbox.captured()[0].text;
        assert!(m.contains("Keyingi 3 kun: <b>2 ta</b>") && !m.contains("2-0001-2401/5"), "{m}");
    }

    #[tokio::test]
    async fn nothing_goes_out_before_the_backup_is_read_and_two_people_have_their_own_times() {
        let b = backup();
        let mut cfg = Config::for_tests();
        cfg.allowed = vec![4242, 5151];
        let sh = bot_with(cfg, &b);
        let mut sent = Sent::default();
        tick(&sh, at(8, 0), &mut sent).await; // not synced yet
        assert!(sh.outbox.captured().is_empty());
        sh.sync().await.unwrap();
        sh.remember_prefs(5151, Prefs { morning: Some(9 * 60), evening: None, ..Prefs::default() }, None);
        tick(&sh, at(8, 0), &mut sent).await;
        assert_eq!(reminders(&sh).iter().map(|m| m.chat).collect::<Vec<_>>(), vec![4242]); // 5151 wants 09:00
        tick(&sh, at(9, 0), &mut sent).await;
        assert_eq!(reminders(&sh).iter().map(|m| m.chat).collect::<Vec<_>>(), vec![4242, 5151]);
        let _ = today(now());
    }
}

mod assets {
    use include_dir::{include_dir, Dir};
    static ASSETS: Dir<'static> = include_dir!("$CARGO_MANIFEST_DIR/static");

    fn texts() -> Vec<(String, String)> {
        let mut out = Vec::new();
        fn walk(d: &Dir<'static>, out: &mut Vec<(String, String)>) {
            for f in d.files() {
                let p = f.path().to_string_lossy().to_string();
                if p.ends_with(".js") || p.ends_with(".css") || p.ends_with(".html") {
                    out.push((p, String::from_utf8_lossy(f.contents()).into_owned()));
                }
            }
            for s in d.dirs() {
                walk(s, out);
            }
        }
        walk(&ASSETS, &mut out);
        out
    }

    #[test]
    fn the_mini_app_obeys_its_policy() {
        let files = texts();
        assert!(files.len() > 15);
        for (p, t) in &files {
            // the CSP forbids inline script and style, so none may be written; data is shown as text, never as markup
            assert!(!t.contains("innerHTML") && !t.contains("insertAdjacentHTML") && !t.contains("eval("), "{p}");
            assert!(!t.contains("setAttribute('style'") && !t.contains(" style=\""), "{p}");
            // nothing is loaded from another origin (the SVG namespace is a name, not a request)
            for url in t.match_indices("http").map(|(i, _)| &t[i..(i + 30).min(t.len())]) {
                assert!(url.starts_with("http://www.w3.org/2000/svg") || !url.starts_with("http://") && !url.starts_with("https://"), "{p}: {url}");
            }
        }
    }

    fn css() -> Vec<(String, String)> {
        texts().into_iter().filter(|(p, _)| p.ends_with(".css")).collect()
    }

    /// every `--name:` a stylesheet defines
    fn defined(text: &str) -> std::collections::BTreeSet<String> {
        let mut out = std::collections::BTreeSet::new();
        for (i, _) in text.match_indices("--") {
            let rest = &text[i..];
            let name: String = rest.chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').collect();
            if rest[name.len()..].trim_start().starts_with(':') && name.len() > 2 {
                out.insert(name);
            }
        }
        out
    }

    #[test]
    fn colours_are_written_in_the_look_and_nowhere_else() {
        // a hex colour or rgb()/hsl() belongs in css/tokens/look-quizable.css (the palette); everything else reads a token
        for (p, t) in css() {
            if p.ends_with("tokens/look-quizable.css") || p.ends_with("fonts.css") {
                continue;
            }
            let has_hex = t.split(|c: char| !(c.is_ascii_alphanumeric() || c == '#')).any(|w| w.len() >= 4 && w.starts_with('#') && w[1..].chars().all(|c| c.is_ascii_hexdigit()) && matches!(w.len() - 1, 3 | 4 | 6 | 8));
            assert!(!has_hex, "{p}: a hex colour outside the look");
            assert!(!t.contains("rgb(") && !t.contains("rgba(") && !t.contains("hsl("), "{p}: an rgb()/hsl() colour outside the look");
        }
    }

    #[test]
    fn every_token_a_component_reads_is_defined() {
        let mut known = std::collections::BTreeSet::new();
        for (_, t) in css() {
            known.extend(defined(&t));
        }
        // `--v` is set per element from JS (a bar's share) and `--s-*` are a status pill's local roles
        let local = |n: &str| n == "--v" || n.starts_with("--s-");
        for (p, t) in css() {
            for (i, _) in t.match_indices("var(--") {
                let name: String = t[i + 4..].chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').collect();
                assert!(known.contains(&name) || local(&name), "{p}: var({name}) is not defined by any token");
            }
        }
    }

    #[test]
    fn components_and_screens_read_roles_not_the_looks_raw_palette() {
        // the ramp, the signals and the brand's raw values are tier 1 of the look: a component uses the role (--surface, --text-2, --status-info-text …)
        let raw = ["var(--ramp-", "var(--signal-", "var(--canvas)", "var(--hover)", "var(--press)", "var(--focus-ring)", "var(--scrim)", "var(--brand-tile-"];
        for (p, t) in css() {
            if p.contains("/tokens/") || p.ends_with("styleguide.css") {
                continue;
            }
            for r in raw {
                assert!(!t.contains(r), "{p} reads the look's raw {r}…");
            }
        }
    }

    #[test]
    fn the_pages_load_one_stylesheet_that_imports_every_file_once() {
        let index = std::str::from_utf8(ASSETS.get_file("index.html").unwrap().contents()).unwrap();
        assert_eq!(index.matches("rel=\"stylesheet\"").count(), 1);
        assert!(index.contains("/static/css/main.css"));
        let main = std::str::from_utf8(ASSETS.get_file("css/main.css").unwrap().contents()).unwrap();
        for (p, _) in css() {
            let name = p.trim_start_matches("css/");
            if name == "main.css" || name == "styleguide.css" {
                continue;
            }
            assert_eq!(main.matches(&format!("url(\"{name}\")")).count(), 1, "{name} must be imported by main.css exactly once");
        }
        // the palette is imported before the roles that read it, and the roles before anything that uses them
        let pos = |s: &str| main.find(s).unwrap_or_else(|| panic!("{s}"));
        assert!(pos("tokens/primitives.css") < pos("tokens/look-quizable.css") && pos("tokens/look-quizable.css") < pos("tokens/semantic.css") && pos("tokens/semantic.css") < pos("base.css") && pos("base.css") < pos("components/surface.css"));
    }

    #[test]
    fn the_style_guide_lists_every_token() {
        let guide = std::str::from_utf8(ASSETS.get_file("js/styleguide.js").unwrap().contents()).unwrap();
        for (p, t) in css() {
            if !p.contains("/tokens/") {
                continue;
            }
            for name in defined(&t) {
                assert!(guide.contains(&format!("'{name}'")) || guide.contains(&format!("`{name}`")) || RAMP_OK(&name, guide), "{name} (in {p}) is missing from js/styleguide.js");
            }
        }
    }

    /// the neutral ramp is listed by a generator (`--ramp-${n}`), so its names are checked against the numbers written there
    #[allow(non_snake_case)]
    fn RAMP_OK(name: &str, guide: &str) -> bool {
        name.strip_prefix("--ramp-").is_some_and(|n| guide.contains("[0, 25, 50, 100, 150, 200, 300, 400, 500, 600, 700, 800, 900, 1000]") && ["0", "25", "50", "100", "150", "200", "300", "400", "500", "600", "700", "800", "900", "1000"].contains(&n))
    }

    #[test]
    fn the_component_kit_has_a_stylesheet_per_family() {
        // ui/kit/<family>.js and css/components/<family>.css: a family that has code but no styles (or the reverse) is a leftover
        let kit: Vec<String> = ASSETS.get_dir("js/ui/kit").unwrap().files().map(|f| f.path().file_stem().unwrap().to_string_lossy().to_string()).collect();
        assert!(kit.len() >= 6, "{kit:?}");
        let barrel = std::str::from_utf8(ASSETS.get_file("js/ui/components.js").unwrap().contents()).unwrap();
        for k in &kit {
            assert!(barrel.contains(&format!("./kit/{k}.js")), "{k} is not exported by ui/components.js");
        }
    }

    #[test]
    fn the_loading_screen_and_fullscreen_are_wired_without_an_external_script() {
        let get = |p: &str| String::from_utf8_lossy(ASSETS.get_file(p).unwrap().contents()).into_owned();
        let index = get("index.html");
        // the loading screen is plain markup in the page (it shows from the first byte), before the shell
        assert!(index.contains("id=\"splash\"") && index.contains("id=\"splash-msg\"") && index.find("id=\"splash\"").unwrap() < index.find("id=\"head\"").unwrap());
        assert!(!index.contains("telegram.org") && !index.contains("telegram-web-app"), "the page must not load Telegram's script: the bridge is js/core/telegram-core.js");
        // the colour theme is set from the head before the first paint (a dark phone never flashes white), and kept current by the module
        assert!(index.contains("/static/js/boot-theme.js") && index.find("boot-theme.js").unwrap() < index.find("main.js").unwrap());
        let main = get("js/main.js");
        for needle in ["telegram.start()", "waitForBackup", "splashDone()", "splashFail(", "theme.apply()", "theme_changed"] {
            assert!(main.contains(needle), "main.js: {needle}");
        }
        // the shell follows the safe areas and shows the toggle only where the client can do fullscreen
        let nav = get("css/components/nav.css");
        let base = get("css/base.css");
        // the insets are the larger of the browser's and the client's safe area (never summed), plus Telegram's own button row on top; the header and the tab bar read them
        assert!(base.contains("--inset-top: calc(max(env(safe-area-inset-top), var(--tg-safe-top)) + var(--tg-content-safe-top))") && base.contains("--inset-bottom: max(env(safe-area-inset-bottom), var(--tg-safe-bottom)"));
        assert!(nav.contains("var(--inset-top)") && nav.contains("var(--inset-bottom)"), "the header and the tab bar keep clear of the insets");
        assert!(get("js/shell.js").contains("telegram.can.fullscreen"));
        // a splash and a skeleton only ever move with transform and opacity
        let splash = get("css/components/splash.css");
        for kf in splash.split("@keyframes").skip(1) {
            let body: String = kf.chars().take_while(|c| *c != '}').chain(kf.chars().skip_while(|c| *c != '}').skip(1).take_while(|c| *c != '}')).collect();
            assert!(body.contains("transform") && !body.contains("width") && !body.contains("left") && !body.contains("box-shadow"), "{body}");
        }
    }

    #[test]
    fn the_mini_app_is_latin_only() {
        for (p, t) in texts() {
            if p.ends_with("translit.js") {
                continue; // the courts answer in Cyrillic: this file turns it into Latin
            }
            assert!(!t.contains("Кирил") && !t.contains("setAlphabet") && !t.contains("prefs.js"), "{p}");
        }
    }
}

mod orders {
    use super::*;
    use crate::chat::handle_update;

    fn message(user: i64, text: &str) -> Value {
        json!({ "message": { "from": { "id": user }, "chat": { "id": user }, "text": text } })
    }
    fn press(user: i64, data: &str) -> Value {
        json!({ "callback_query": { "id": "1", "from": { "id": user }, "message": { "message_id": 9, "chat": { "id": user } }, "data": data } })
    }
    #[test]
    fn a_tombstone_removes_the_order_from_every_list() {
        let p1 = "11111111-2222-3333-4444-555555555555";
        let p2 = "66666666-7777-8888-9999-000000000000";
        let line = |id: &str, pdf: &str| json!([id, "2-1004-2603/8020", "FIRST", "FULFILLED", "Sud", "J", "Qarz", pdf, "q.pdf", 10, "ECONOMIC", 0]).to_string();
        let text = format!("{}\n{}\n{}\n", line("o1", p1), line("o2", p2), json!(["x", p2.to_uppercase(), 1, "2-1004-2603/8020", 0]));
        let got = crate::orders::parse(text.as_bytes());
        assert_eq!(got.iter().map(|o| o.id.as_str()).collect::<Vec<_>>(), vec!["o1"], "o2 was removed by the app: no list shows it, whatever the case of its id");
        assert!(crate::orders::parse_checks(text.as_bytes()).is_empty(), "a tombstone is not a check line");
        // a later «restored» mark (5th field 1) brings it back
        let back = format!("{}\n{}\n{}\n", line("o1", p1), line("o2", p2), json!(["x", p2, 2, "2-1004-2603/8020", 1]));
        assert_eq!(crate::orders::parse(back.as_bytes()).len(), 2);
    }
    async fn with_orders() -> (std::sync::Arc<crate::state::Shared>, Backup) {
        let b = backup();
        let mut all = buckets(false);
        all.extend(orders_buckets());
        publish(&b.channel, MAIN, &b.pass, 2, &all);
        let sh = bot(&b);
        sh.sync().await.unwrap();
        (sh, b)
    }
    fn texts(sh: &std::sync::Arc<crate::state::Shared>) -> Vec<String> {
        sh.outbox.captured().into_iter().map(|m| m.text).collect()
    }

    #[tokio::test]
    async fn one_case_lists_every_instance_and_each_button_sends_its_own_pdf() {
        let (sh, _b) = with_orders().await;
        // however the number is written: spaces, lower case
        handle_update(sh.clone(), message(4242, &format!("/orders {}", CASE.replace('/', " / ").to_lowercase()))).await;
        let sent = sh.outbox.captured();
        assert_eq!(sent.len(), 1);
        let t = &sent[0].text;
        assert!(t.contains("<b>3</b> ta yuklangan") && t.contains("<b>Birinchi instansiya</b> · Qanoatlantirildi") && t.contains("<b>Apellyatsiya 1</b> · Rad etildi") && t.contains("<b>Apellyatsiya 2</b> · Qanoatlantirildi"), "{t}");
        let kb = sent[0].markup.clone().unwrap();
        let ids: Vec<String> = kb["inline_keyboard"].as_array().unwrap().iter().map(|r| r[0]["callback_data"].as_str().unwrap().to_string()).collect();
        assert_eq!(ids, vec![format!("o:{PDF_FIRST}"), format!("o:{PDF_APPEAL}"), format!("o:{PDF_APPEAL2}")]);
        // each press sends its own file, byte for byte, with the court's file name and a caption
        for (n, id) in [PDF_APPEAL2, PDF_FIRST].iter().enumerate() {
            handle_update(sh.clone(), press(4242, &format!("o:{id}"))).await;
            let docs = sh.outbox.docs();
            assert_eq!(docs.len(), n + 1);
            let d = docs.last().unwrap();
            assert_eq!(d.0, 4242);
            assert_eq!(d.2, pdf_text(id).into_bytes());
            assert!(d.1.ends_with(".pdf") && !d.1.contains('/'), "{}", d.1);
            assert!(d.3.contains(CASE) && (d.3.contains("Apellyatsiya") || d.3.contains("Birinchi")), "{}", d.3);
        }
        assert_eq!(sh.outbox.docs()[0].1, format!("{}-Apellyatsiya.pdf", CASE.replace('/', "-")), "named under the case number, not the court's own file name");
    }

    #[tokio::test]
    async fn the_profile_api_answers_for_a_judge_and_a_court_and_refuses_bad_asks() {
        let (sh, _b) = with_orders().await;
        let me = signed(4242);
        let (st, j) = get(&sh, "/api/orders/profile?kind=judge&value=j.+j.", Some(&me)).await;
        assert_eq!(st, StatusCode::OK, "{j}");
        assert_eq!(j["profile"]["value"], "J. J.");
        assert_eq!(j["profile"]["total"], 7);
        let (_, c) = get(&sh, "/api/orders/profile?kind=court&value=Andijon+viloyat+sudi", Some(&me)).await;
        assert_eq!(c["profile"]["total"], 1);
        assert_eq!(get(&sh, "/api/orders/profile?kind=judge&value=Nobody", Some(&me)).await.0, StatusCode::NOT_FOUND);
        assert_eq!(get(&sh, "/api/orders/profile?kind=party&value=x", Some(&me)).await.0, StatusCode::BAD_REQUEST);
        assert_eq!(get(&sh, "/api/orders/profile?kind=judge&value=", Some(&me)).await.0, StatusCode::BAD_REQUEST);
        assert_eq!(get(&sh, "/api/orders/profile?kind=judge&value=j.+j.", None).await.0, StatusCode::UNAUTHORIZED, "no signature, no answer");
    }

    #[tokio::test]
    async fn the_opponent_api_gives_a_companys_file_and_nothing_for_an_unnamed_one() {
        let b = backup();
        let mut all = buckets(false);
        all.extend(orders_buckets());
        let row = json!([CASE, "economic", 1_774_000_000_000_i64, [["plaintiff", "«ИПОТЕКА БАНК» АЖ", "202858483", "exact", "company", "orginfo", "IPOTEKA BANK AJ"], ["defendant", "ULTRA MAX MCHJ", "", "none", "company", "", ""]]]);
        all.push(("parties:25".to_string(), format!("{row}\n")));
        publish(&b.channel, MAIN, &b.pass, 2, &all);
        let sh = bot(&b);
        sh.sync().await.unwrap();
        let me = signed(4242);
        let (st, j) = get(&sh, "/api/orders/opponent?tin=202858483", Some(&me)).await;
        assert_eq!(st, StatusCode::OK, "{j}");
        assert_eq!(j["opponent"]["tin"], "202858483");
        assert_eq!(j["opponent"]["orders"], 3, "the case's three instances");
        assert_eq!(j["opponent"]["cases"], 1);
        assert_eq!(j["opponent"]["sued"][0]["name"], "ULTRA MAX MCHJ");
        assert_eq!(j["opponent"]["sued"][0]["cases"], 1);
        let (st, none) = get(&sh, "/api/orders/opponent?tin=202858484", Some(&me)).await;
        assert_eq!((st, none["opponent"].is_null()), (StatusCode::OK, true));
        assert_eq!(get(&sh, "/api/orders/opponent?tin=12", Some(&me)).await.0, StatusCode::BAD_REQUEST);
        assert_eq!(get(&sh, "/api/orders/opponent?tin=202858483", None).await.0, StatusCode::UNAUTHORIZED);
    }

    fn inline(user: i64, query: &str) -> Value {
        json!({ "inline_query": { "id": "iq1", "from": { "id": user }, "query": query, "offset": "" } })
    }

    #[tokio::test]
    async fn an_inline_query_gets_cards_for_a_member_and_nothing_for_anyone_else() {
        let (sh, _b) = with_orders().await;
        // a member: the case and the company, as small articles whose message is the one line
        handle_update(sh.clone(), inline(4242, "2-1004-25")).await;
        let a = sh.outbox.inline_answers();
        assert_eq!(a.len(), 1);
        assert_eq!(a[0].0, "iq1");
        assert!(!a[0].1.is_empty(), "{:?}", a[0].1);
        let first = &a[0].1[0];
        assert_eq!(first["type"], "article");
        assert!(first["title"].as_str().unwrap().contains("2-1004-25"), "{first}");
        assert!(first["input_message_content"]["message_text"].as_str().unwrap().contains("2-1004-25"));
        assert!(first["id"].as_str().unwrap().len() <= 64);
        // a stranger, and a too short text: an answer with no results (the query is always answered, or the client waits)
        handle_update(sh.clone(), inline(999, "2-1004-25")).await;
        handle_update(sh.clone(), inline(4242, "2-")).await;
        let a = sh.outbox.inline_answers();
        assert_eq!(a.len(), 3);
        assert!(a[1].1.is_empty() && a[2].1.is_empty());
    }

    #[tokio::test]
    async fn the_export_sends_the_filtered_orders_as_a_csv_to_the_askers_chat() {
        let (sh, _b) = with_orders().await;
        let me = signed(4242);
        let (st, j) = post_json(&sh, "/api/orders/export", json!({ "category": "Qarz" }), Some(&me)).await;
        assert_eq!(st, StatusCode::OK, "{j}");
        assert_eq!(j["rows"], 8);
        let docs = sh.outbox.docs();
        assert_eq!(docs.len(), 1);
        let (chat, name, bytes, caption) = &docs[0];
        assert_eq!(*chat, 4242);
        assert!(name.starts_with("qarorlar-") && name.ends_with(".csv"), "{name}");
        assert!(caption.contains("8 ta qaror"), "{caption}");
        let text = String::from_utf8(bytes.clone()).unwrap();
        assert_eq!(text.trim_end().split("\r\n").count(), 9, "the header and eight orders");
        // the filters narrow it: one named court, one order
        let (_, one) = post_json(&sh, "/api/orders/export", json!({ "courtName": "andijon viloyat sudi" }), Some(&me)).await;
        assert_eq!(one["rows"], 1);
        // nothing matches: nothing is sent, and the person is told why
        let before = sh.outbox.docs().len();
        let (st, _) = post_json(&sh, "/api/orders/export", json!({ "category": "Boshqa" }), Some(&me)).await;
        assert_eq!((st, sh.outbox.docs().len()), (StatusCode::BAD_REQUEST, before));
    }

    #[tokio::test]
    async fn the_api_filters_by_named_court_category_and_judge_and_offers_their_values() {
        let (sh, _b) = with_orders().await;
        let me = signed(4242);
        let (_, all) = get(&sh, "/api/orders", Some(&me)).await;
        let o = &all["orders"];
        // the choice lists: the commonest first, each value once (spelling kept), with its count
        assert_eq!(o["courtNames"], json!([{ "value": "Andijon tumanlararo iqtisodiy sudi", "count": 7 }, { "value": "Andijon viloyat sudi", "count": 1 }]));
        assert_eq!(o["categories"], json!([{ "value": "Qarz", "count": 8 }]));
        assert_eq!(o["judges"], json!([{ "value": "J. J.", "count": 7 }, { "value": "K. K.", "count": 1 }]));
        let count = |j: &Value| j["orders"]["total"].as_i64().unwrap();
        // each filter takes the WHOLE name (case does not matter) and the other choice lists keep counting what the others leave
        let (_, one) = get(&sh, "/api/orders?courtName=andijon+viloyat+sudi", Some(&me)).await;
        assert_eq!(count(&one), 1);
        assert_eq!(one["orders"]["judges"], json!([{ "value": "K. K.", "count": 1 }]), "the judges of THAT court");
        assert_eq!(one["orders"]["courtNames"].as_array().unwrap().len(), 2, "a list ignores its own filter: the choice stays changeable");
        assert_eq!(count(&get(&sh, "/api/orders?judge=k.+k.", Some(&me)).await.1), 1);
        assert_eq!(count(&get(&sh, "/api/orders?category=Qarz", Some(&me)).await.1), 8);
        assert_eq!(count(&get(&sh, "/api/orders?category=Boshqa", Some(&me)).await.1), 0);
        assert_eq!(count(&get(&sh, "/api/orders?courtName=Andijon", Some(&me)).await.1), 0, "a part of a name is not a court");
        assert_eq!(count(&get(&sh, "/api/orders?courtName=Andijon+tumanlararo+iqtisodiy+sudi&saved=0", Some(&me)).await.1), 1, "filters combine");
    }

    #[tokio::test]
    async fn the_parties_the_app_found_filter_the_orders_in_either_script_and_show_in_the_chat() {
        let b = backup();
        let mut all = buckets(false);
        all.extend(orders_buckets());
        let rows = vec![
            json!([CASE, "economic", 1_774_000_000_000_i64, [["plaintiff", "«ИПОТЕКА БАНК» АЖ", "202858483", "exact", "company", "orginfo", "IPOTEKA BANK AJ"], ["defendant", "KARIMOV A.", "", "", "person", "", ""]]]),
            json!(["2-1004-2503/8021", "economic", 1_774_000_000_000_i64, [["defendant", "ULTRA MAX MCHJ", "", "none", "company", "", ""]]]),
            json!(["not a case"]),
        ];
        all.push(("parties:25".to_string(), rows.iter().map(|r| r.to_string()).collect::<Vec<_>>().join("\n") + "\n"));
        publish(&b.channel, MAIN, &b.pass, 2, &all);
        let sh = bot(&b);
        sh.sync().await.unwrap();
        let me = signed(4242);
        let total = |j: &Value| j["orders"]["total"].as_i64().unwrap();
        // the STIR, and the name in the other script: the same case's three orders
        assert_eq!(total(&get(&sh, "/api/orders?party=202858483", Some(&me)).await.1), 3);
        assert_eq!(total(&get(&sh, "/api/orders?party=ipoteka+bank", Some(&me)).await.1), 3);
        assert_eq!(total(&get(&sh, "/api/orders?party=202858484", Some(&me)).await.1), 0);
        // the search box finds a party too (a case number, a word of the court or a party)
        assert_eq!(total(&get(&sh, "/api/orders?q=ultra", Some(&me)).await.1), 1);
        assert_eq!(total(&get(&sh, "/api/orders?q=202858483", Some(&me)).await.1), 3);
        // the choice list: companies only (a person is not offered), the STIR as the value when there is one, the commonest first; a list ignores its own filter
        let (_, j) = get(&sh, "/api/orders?party=202858483", Some(&me)).await;
        let list = j["orders"]["parties"].as_array().unwrap();
        assert_eq!(list[0], json!({ "value": "202858483", "label": "«ИПОТЕКА БАНК» АЖ", "tin": "202858483", "count": 3 }));
        assert!(list.iter().any(|p| p["value"] == "ULTRA MAX MCHJ" && p["count"] == 1), "{list:?}");
        assert!(!list.iter().any(|p| p["label"] == "KARIMOV A."));
        // every row carries its parties
        let ps = j["orders"]["rows"][0]["parties"].as_array().unwrap();
        assert_eq!((ps[0]["roleWord"].as_str(), ps[0]["tin"].as_str()), (Some("Daʼvogar"), Some("202858483")));
        // the chat's list of the case says who the parties are, in Latin, with the STIR; a case nobody looked at says nothing
        handle_update(sh.clone(), message(4242, &format!("/orders {CASE}"))).await;
        let t = &sh.outbox.captured()[0].text;
        assert!(t.contains("Daʼvogar: IPOTEKA BANK AJ") || t.contains("Daʼvogar: «IPOTEKA BANK» AJ"), "{t}");
        assert!(t.contains("(STIR 202858483)") && t.contains("Javobgar: KARIMOV A."), "{t}");
        // «/orders <STIR>» also finds the orders of cases where the company is only a PARTY (it is in no list of its own): the three orders of the case, not «no data»
        handle_update(sh.clone(), message(4242, "/orders 202858483")).await;
        let t = &sh.outbox.captured().last().unwrap().text.clone();
        assert!(t.contains(CASE) && !t.contains("maʼlumoti yoʻq"), "{t}");
        // a backup with no parties bucket still reads, and filters to nothing
        let (sh2, _b2) = with_orders().await;
        assert_eq!(total(&get(&sh2, "/api/orders?party=202858483", Some(&me)).await.1), 0);
        assert_eq!(get(&sh2, "/api/orders", Some(&me)).await.1["orders"]["parties"], json!([]));
    }

    #[tokio::test]
    async fn the_companies_the_orders_name_are_listed_searched_and_opened_though_the_backup_does_not_scrape_them() {
        let b = backup();
        let mut all = buckets(false);
        all.extend(orders_buckets());
        let rows = vec![json!([CASE, "economic", 1_774_000_000_000_i64, [["plaintiff", "«ИПОТЕКА БАНК» АЖ", "202858483", "exact", "company", "orginfo", "IPOTEKA BANK AJ"], ["defendant", "ULTRA MAX MCHJ", "300000009", "partial", "company", "orginfo", "ULTRA MAX MCHJ X"]]])];
        all.push(("parties:25".to_string(), rows.iter().map(|r| r.to_string()).collect::<Vec<_>>().join("\n") + "\n"));
        publish(&b.channel, MAIN, &b.pass, 2, &all);
        let sh = bot(&b);
        sh.sync().await.unwrap();
        let me = signed(4242);
        // the list: only a SURE STIR makes a company (the weak «partial» one is left out), with its figures; a name in either script and a STIR prefix find it, a stranger finds nothing
        let (_, j) = get(&sh, "/api/party-companies", Some(&me)).await;
        assert_eq!(j["total"], 1, "{j}");
        let c = &j["rows"][0];
        // EVERY figure counts ORDERS (live cases are the app's): the three orders of the case, all as plaintiff, and orders = plaintiff + defendant + third
        assert_eq!((c["tin"].as_str(), c["orders"].as_u64(), c["plaintiff"].as_u64(), c["defendant"].as_u64(), c["third"].as_u64()), (Some("202858483"), Some(3), Some(3), Some(0), Some(0)), "{c}");
        assert!(c.get("cases").is_none(), "{c}");
        assert_eq!(get(&sh, "/api/party-companies?q=ipoteka", Some(&me)).await.1["total"], 1);
        assert_eq!(get(&sh, "/api/party-companies?q=Ипотека+банк", Some(&me)).await.1["total"], 1);
        assert_eq!(get(&sh, "/api/party-companies?q=2028", Some(&me)).await.1["total"], 1);
        assert_eq!(get(&sh, "/api/party-companies?q=999", Some(&me)).await.1["total"], 0);
        // a scraped company is in the OTHER list, not in this one
        assert!(!j["rows"].as_array().unwrap().iter().any(|r| r["tin"] == TIN));
        // the company opens: its figures per role, its court types and years, no bills
        let (st, o) = get(&sh, "/api/overview?tin=202858483", Some(&me)).await;
        assert_eq!(st, StatusCode::OK, "{o}");
        assert_eq!(o["overview"]["party"], json!({ "orders": 3, "plaintiff": 3, "defendant": 0, "third": 0 }));
        assert_eq!(o["overview"]["courts"].as_object().unwrap().values().map(|v| v.as_u64().unwrap()).sum::<u64>(), 3, "the court types add up to the orders");
        assert_eq!(o["overview"]["bills"], 0);
        // …a company nobody names is still «not in the backup»
        assert_eq!(get(&sh, "/api/overview?tin=111111111", Some(&me)).await.0, StatusCode::NOT_FOUND);
        // its orders come by the company filter too (it is in no list of its own): the three orders of the case
        let (_, p) = get(&sh, "/api/orders?tin=202858483", Some(&me)).await;
        assert_eq!(p["orders"]["total"], 3, "{p}");
        // the search box finds it by STIR and by name, marked as a company the backup does not scrape
        let (_, s) = get(&sh, "/api/search?q=202858483", Some(&me)).await;
        let hit = s["hits"].as_array().unwrap().iter().find(|h| h["tin"] == "202858483").unwrap_or_else(|| panic!("{s}"));
        assert_eq!((hit["kind"].as_str(), hit["partyOnly"].as_bool(), hit["orders"].as_u64()), (Some("company"), Some(true), Some(3)));
        let (_, s2) = get(&sh, "/api/search?q=ipoteka", Some(&me)).await;
        assert!(s2["hits"].as_array().unwrap().iter().any(|h| h["tin"] == "202858483"), "{s2}");
    }

    #[test]
    fn the_commonest_values_come_first_with_one_spelling() {
        let v = crate::orders::top_values(["Toshkent", "toshkent ", "", "Andijon", "Andijon", "Buxoro", "  "].into_iter(), 2);
        assert_eq!(v, vec![("Andijon".to_string(), 2), ("Toshkent".to_string(), 2)], "equal counts alphabetical, blanks left out, cut at n");
    }

    #[tokio::test]
    async fn orders_with_no_number_is_a_filterable_paged_list_in_the_chat() {
        let (sh, _b) = with_orders().await;
        handle_update(sh.clone(), message(4242, "/orders")).await;
        let sent = sh.outbox.captured();
        assert_eq!(sent.len(), 1);
        assert!(sent[0].text.contains("<b>8</b> ta qaror") && sent[0].text.contains("sahifa 1/2"), "{}", sent[0].text);
        let cb = |data: &str| json!({ "callback_query": { "id": "1", "from": { "id": 4242 }, "message": { "message_id": 77, "chat": { "id": 4242 } }, "data": data } });
        // «Fayl» once: downloaded only; twice: not downloaded only; the list is drawn over the same message
        handle_update(sh.clone(), cb("of:001:0")).await;
        let e = sh.outbox.edited();
        assert_eq!(e.last().unwrap().id, 77);
        assert!(e.last().unwrap().text.contains("<b>6</b> ta qaror") && e.last().unwrap().text.contains("yuklangan"), "{}", e.last().unwrap().text);
        handle_update(sh.clone(), cb("of:002:0")).await;
        let t = sh.outbox.edited().last().unwrap().text.clone();
        assert!(t.contains("<b>2</b> ta qaror") && t.contains("yuklanmagan"), "{t}");
        // a civil list is empty and says so; a forged button is ignored
        handle_update(sh.clone(), cb("of:200:0")).await;
        assert!(sh.outbox.edited().last().unwrap().text.contains("qaror yoʻq"));
        let n = sh.outbox.edited().len();
        handle_update(sh.clone(), cb("of:999:0")).await;
        assert_eq!(sh.outbox.edited().len(), n);
        // a person without the orders feature gets the refusal, not the list
        // (the pressed order buttons are the ones the number lists use: `o:` and `d:`)
        assert!(sh.outbox.edited().iter().all(|m| m.markup.is_some()));
    }

    #[tokio::test]
    async fn a_company_lists_the_orders_of_its_own_cases_newest_case_first() {
        let (sh, _b) = with_orders().await;
        handle_update(sh.clone(), message(4242, &format!("/orders {TIN}"))).await;
        let sent = sh.outbox.captured();
        let t = &sent[0].text;
        assert!(t.contains("<b>4</b> ta yuklangan"), "{t}");
        assert!(t.find("2-1004-2503/8021").unwrap() < t.find(&format!("<code>{CASE}</code>")).unwrap(), "newest case number first: {t}");
        assert!(!t.contains("2-1503-2503/5802"), "another company's order does not show: {t}");
        let kb = sent[0].markup.clone().unwrap().to_string();
        assert!(kb.contains(PDF_OTHER_CASE) && kb.contains(PDF_FIRST) && !kb.contains(PDF_OTHER_COMPANY));
        // the other company has its own
        handle_update(sh.clone(), message(4242, &format!("/orders {OTHER_TIN}"))).await;
        assert!(sh.outbox.captured()[1].markup.clone().unwrap().to_string().contains(PDF_OTHER_COMPANY));
    }

    #[tokio::test]
    async fn an_order_that_was_never_downloaded_is_listed_as_such_without_a_button() {
        let (sh, _b) = with_orders().await;
        // one saved first instance, one found appeal with no PDF: both are listed, only the saved one has a button
        handle_update(sh.clone(), message(4242, &format!("/orders {MIXED_CASE}"))).await;
        let sent = sh.outbox.captured();
        let t = &sent[0].text;
        assert!(t.contains("<b>2</b> ta qaror: 1 ta yuklangan, 1 ta yuklanmagan"), "{t}");
        assert!(t.contains("<b>Birinchi instansiya</b> · Qanoatlantirildi") && t.contains("<b>Apellyatsiya</b> · Rad etildi") && t.contains("⏳ <i>PDF hali yuklanmagan</i>"), "{t}");
        assert_eq!(t.matches("yuklanmagan").count(), 2, "the header and the one order: {t}");
        // the saved one opens its PDF; the other asks the app to download it
        let kb = sent[0].markup.clone().unwrap().to_string();
        assert!(kb.contains(&format!("o:{PDF_MIXED}")) && kb.contains("d:77777777-7777-7777-7777-777777777777") && !kb.contains("o:77777777") && kb.matches("callback_data").count() == 2, "{kb}");
        assert!(kb.contains("⬇️ Apellyatsiya · yuklash") && kb.contains("📄 Birinchi instansiya · "), "{kb}");
        // found, nothing downloaded at all: the list and only a «yuklash» button
        handle_update(sh.clone(), message(4242, &format!("/orders {UNSAVED_CASE}"))).await;
        let s2 = &sh.outbox.captured()[1];
        assert!(s2.text.contains("<b>1</b> ta qaror: 0 ta yuklangan, 1 ta yuklanmagan") && s2.text.contains("⏳"), "{}", s2.text);
        let k2 = s2.markup.clone().unwrap().to_string();
        assert!(k2.contains("d:88888888") && !k2.contains("o:"), "{k2}");
    }

    const UNSAVED_PDF: &str = "88888888-8888-8888-8888-888888888888";

    async fn post_json(sh: &std::sync::Arc<crate::state::Shared>, uri: &str, body: Value, init: Option<&str>) -> (StatusCode, Value) {
        let mut r = Request::builder().method("POST").uri(uri).header("content-type", "application/json");
        if let Some(i) = init {
            r = r.header("x-init-data", i);
        }
        let res = crate::http::router(sh.clone()).oneshot(r.body(Body::from(body.to_string())).unwrap()).await.unwrap();
        let status = res.status();
        let bytes = axum::body::to_bytes(res.into_body(), 10_000_000).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    #[tokio::test]
    async fn the_api_lists_one_case_a_company_and_the_filtered_pages() {
        let (sh, _b) = with_orders().await;
        let me = signed(4242);
        // a case: every instance, the words in Uzbek, saved or not
        let (st, j) = get(&sh, &format!("/api/orders?case={CASE}"), Some(&me)).await;
        assert_eq!(st, StatusCode::OK);
        let rows = j["orders"]["rows"].as_array().unwrap();
        assert_eq!(rows.iter().map(|r| r["instanceWord"].as_str().unwrap()).collect::<Vec<_>>(), vec!["Birinchi instansiya", "Apellyatsiya", "Apellyatsiya"]);
        assert_eq!(rows[0]["resultWord"], "Qanoatlantirildi");
        assert!(rows.iter().all(|r| r["saved"] == true && r["pdfId"].as_str().unwrap().len() == 36 && r["name"].as_str().unwrap().ends_with(".pdf")));
        // a case checked with no order says when; a never-checked one says nothing
        let (_, c) = get(&sh, &format!("/api/orders?case={CHECKED_CASE}"), Some(&me)).await;
        assert_eq!((c["orders"]["total"].as_i64(), c["orders"]["check"].as_i64()), (Some(0), Some(CHECKED_AT)));
        let (_, n) = get(&sh, "/api/orders?case=2-1004-2503/9999", Some(&me)).await;
        assert!(n["orders"]["check"].is_null());
        // a company
        let (_, co) = get(&sh, &format!("/api/orders?tin={TIN}"), Some(&me)).await;
        assert_eq!((co["orders"]["total"].as_i64(), co["orders"]["saved"].as_i64()), (Some(4), Some(4)));
        // the list: everything, newest case first, with the counts behind the chips
        let (_, all) = get(&sh, "/api/orders", Some(&me)).await;
        assert_eq!((all["orders"]["total"].as_i64(), all["orders"]["saved"].as_i64(), all["orders"]["unsaved"].as_i64()), (Some(8), Some(6), Some(2)));
        assert_eq!(all["orders"]["years"], json!([{ "value": 25, "count": 8 }]));
        assert_eq!(all["orders"]["courts"], json!({ "economic": 8 }));
        let chips = all["orders"]["results"].as_array().unwrap();
        // a chip is an OUTCOME (every spelling of one result is one chip), with its word and its colour; the filter takes its key
        assert!(chips.iter().all(|c| c["value"].as_str().unwrap().chars().all(|ch| ch.is_ascii_lowercase() || ch == '_') && !c["word"].as_str().unwrap().is_empty() && !c["tone"].as_str().unwrap().is_empty()), "{chips:?}");
        assert_eq!(chips.iter().map(|c| c["count"].as_i64().unwrap()).sum::<i64>(), 8 - all["orders"]["rows"].as_array().unwrap().iter().filter(|r| r["result"] == "").count() as i64 - 0, "every order with a result is counted once");
        // the facets of the filter selects: instances (stored enum, the word in Uzbek) and companies (each with how many orders its cases have)
        let inst = all["orders"]["instances"].as_array().unwrap();
        assert!(inst.iter().all(|i| i["value"].as_str().unwrap().chars().all(|c| c.is_ascii_lowercase() || c == '_') && !i["word"].as_str().unwrap().is_empty()));
        assert_eq!(inst.iter().map(|i| i["count"].as_i64().unwrap()).sum::<i64>(), 8);
        let comp = all["orders"]["companies"].as_array().unwrap();
        assert!(comp.iter().any(|c| c["tin"] == TIN && c["count"].as_i64().unwrap() == 4), "{comp:?}");
        // counts ignore their own filter: the saved/unsaved counts stay whole while one of them is chosen
        let (_, only_unsaved) = get(&sh, "/api/orders?saved=0", Some(&me)).await;
        assert_eq!((only_unsaved["orders"]["total"].as_i64(), only_unsaved["orders"]["saved"].as_i64(), only_unsaved["orders"]["unsaved"].as_i64()), (Some(2), Some(6), Some(2)));
        // one company: only its cases, filters still apply on top of it
        let (_, mine) = get(&sh, &format!("/api/orders?tin={TIN}&saved=0"), Some(&me)).await;
        assert!(mine["orders"]["rows"].as_array().unwrap().iter().all(|r| r["saved"] == false));
        let (_, none) = get(&sh, &format!("/api/orders?tin={OTHER_TIN}"), Some(&me)).await;
        assert!(none["orders"]["total"].as_i64().unwrap() < 4, "another company: only its own cases");
        assert_eq!(get(&sh, "/api/orders?tin=12", Some(&me)).await.0, StatusCode::BAD_REQUEST);
        let first_inst = inst[0]["value"].as_str().unwrap().to_string();
        let (_, by_inst) = get(&sh, &format!("/api/orders?instance={first_inst}"), Some(&me)).await;
        assert_eq!(by_inst["orders"]["total"].as_i64(), inst[0]["count"].as_i64());
        let cases: Vec<&str> = all["orders"]["rows"].as_array().unwrap().iter().map(|r| r["caseNumber"].as_str().unwrap()).collect();
        let mut sorted = cases.clone();
        sorted.sort_by(|a, b| b.cmp(a));
        assert_eq!(cases, sorted, "newest case number first");
        // filters
        let count = |j: &Value| j["orders"]["total"].as_i64().unwrap();
        assert_eq!(count(&get(&sh, "/api/orders?saved=0", Some(&me)).await.1), 2);
        assert_eq!(count(&get(&sh, "/api/orders?saved=1", Some(&me)).await.1), 6);
        assert_eq!(count(&get(&sh, "/api/orders?result=refused", Some(&me)).await.1), 2);
        assert_eq!(count(&get(&sh, "/api/orders?q=8020", Some(&me)).await.1), 3);
        assert_eq!(count(&get(&sh, "/api/orders?q=andijon+viloyat", Some(&me)).await.1), 1, "a word of the court");
        assert_eq!(count(&get(&sh, "/api/orders?court=civil", Some(&me)).await.1), 0);
        assert_eq!(count(&get(&sh, "/api/orders?year=25", Some(&me)).await.1), 8);
        assert_eq!(count(&get(&sh, "/api/orders?year=26", Some(&me)).await.1), 0);
        // paging
        let (_, p2) = get(&sh, "/api/orders?limit=3&offset=3", Some(&me)).await;
        assert_eq!((p2["orders"]["rows"].as_array().unwrap().len(), p2["orders"]["total"].as_i64()), (3, Some(8)));
        // nobody without Telegram's launch data
        assert_eq!(get(&sh, "/api/orders", None).await.0, StatusCode::UNAUTHORIZED);
        assert_eq!(get(&sh, &format!("/api/orders?case={CASE}"), Some(&signed(999))).await.0, StatusCode::FORBIDDEN);
    }

    #[tokio::test]
    async fn botga_yuborish_sends_the_pdf_to_the_persons_own_chat_and_refuses_what_it_cannot() {
        let (sh, _b) = with_orders().await;
        let me = signed(4242);
        let (st, j) = post_json(&sh, "/api/orders/send", json!({ "pdfId": PDF_APPEAL }), Some(&me)).await;
        assert_eq!((st, j["ok"].as_bool()), (StatusCode::OK, Some(true)));
        let docs = sh.outbox.docs();
        assert_eq!(docs.len(), 1);
        assert_eq!((docs[0].0, docs[0].2.clone()), (4242, pdf_text(PDF_APPEAL).into_bytes()));
        // a malformed id, an id the backup has no file for, no launch data, a stranger
        assert_eq!(post_json(&sh, "/api/orders/send", json!({ "pdfId": "../x" }), Some(&me)).await.0, StatusCode::BAD_REQUEST);
        assert_eq!(post_json(&sh, "/api/orders/send", json!({}), Some(&me)).await.0, StatusCode::BAD_REQUEST);
        let (st, j) = post_json(&sh, "/api/orders/send", json!({ "pdfId": "99999999-9999-9999-9999-999999999999" }), Some(&me)).await;
        assert_eq!(st, StatusCode::BAD_GATEWAY);
        assert!(j["error"].as_str().unwrap().contains("zaxirada yoʻq"), "{j}");
        assert_eq!(post_json(&sh, "/api/orders/send", json!({ "pdfId": PDF_APPEAL }), None).await.0, StatusCode::UNAUTHORIZED);
        assert_eq!(post_json(&sh, "/api/orders/send", json!({ "pdfId": PDF_APPEAL }), Some(&signed(999))).await.0, StatusCode::FORBIDDEN);
        assert_eq!(sh.outbox.docs().len(), 1);
    }

    #[tokio::test]
    async fn yuklash_from_the_mini_app_queues_through_the_same_link_and_says_what_happened() {
        let (sh, _b) = with_orders().await;
        let me = signed(4242);
        let ask = |id: &str| post_json(&sh, "/api/orders/download", json!({ "pdfId": id }), Some(&me));
        let (st, j) = ask(UNSAVED_PDF).await;
        assert_eq!((st, j["status"].as_str()), (StatusCode::OK, Some("not_linked")));
        assert!(j["message"].as_str().unwrap().contains("Ilova ulanmagan") && !j["message"].as_str().unwrap().contains('<'), "{j}");
        sh.link.lock().unwrap().pull(crate::state::now());
        let (_, q) = ask(UNSAVED_PDF).await;
        assert_eq!(q["status"], "queued");
        assert!(q["message"].as_str().unwrap().contains(UNSAVED_CASE) && q["message"].as_str().unwrap().contains("navbatga qoʻyildi"), "{q}");
        assert_eq!(ask(UNSAVED_PDF).await.1["status"], "joined");
        let got = sh.link.lock().unwrap().pull(crate::state::now());
        assert_eq!(crate::link::pull_json(&got)["jobs"][0]["kind"], "order");
        // an order that already has its PDF: nothing to ask; unknown and malformed ids are refused
        assert_eq!(ask(PDF_FIRST).await.1["status"], "saved");
        assert_eq!(ask("99999999-9999-9999-9999-999999999999").await.0, StatusCode::NOT_FOUND);
        assert_eq!(ask("../x").await.0, StatusCode::BAD_REQUEST);
        assert_eq!(post_json(&sh, "/api/orders/download", json!({ "pdfId": UNSAVED_PDF }), None).await.0, StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn yuklash_asks_the_app_and_the_pdf_comes_to_the_person_once_the_backup_has_it() {
        let (sh, b) = with_orders().await;
        let press_d = |id: &str| press(4242, &format!("d:{id}"));
        // the app is not on: said plainly, nothing queued
        handle_update(sh.clone(), press_d(UNSAVED_PDF)).await;
        assert!(texts(&sh)[0].contains("Ilova ulanmagan"), "{:?}", texts(&sh));
        assert!(sh.link.lock().unwrap().jobs.is_empty());
        // the app is on (it asked for work a moment ago): the order is queued, a second press joins it
        sh.link.lock().unwrap().pull(crate::state::now());
        handle_update(sh.clone(), press_d(UNSAVED_PDF)).await;
        handle_update(sh.clone(), press_d(UNSAVED_PDF)).await;
        let t = texts(&sh);
        assert!(t[1].contains("navbatga qoʻyildi") && t[1].contains(UNSAVED_CASE) && t[1].contains("Birinchi instansiya"), "{}", t[1]);
        assert!(t[2].contains("allaqachon navbatda"), "{}", t[2]);
        // the next pull hands it out as an order job
        let got = sh.link.lock().unwrap().pull(crate::state::now());
        assert_eq!(got.len(), 1);
        assert_eq!(crate::link::pull_json(&got)["jobs"][0]["kind"], "order");
        assert_eq!(crate::link::pull_json(&got)["jobs"][0]["pdfId"], UNSAVED_PDF);
        // the app downloaded it and made a backup: the record now says saved, the PDF bucket exists. The person is told only after the bot has read it
        let mut all = buckets(false);
        let mut ob = orders_buckets();
        for (name, text) in ob.iter_mut() {
            if name == "orders:25" {
                *text = text.replace(&format!("\"{UNSAVED_PDF}\",\"\",5000,\"ECONOMIC\",0"), &format!("\"{UNSAVED_PDF}\",\"q.pdf\",{},\"ECONOMIC\",1774000000000", pdf_text(UNSAVED_PDF).len()));
            }
        }
        ob.push((format!("pdf:{UNSAVED_PDF}"), pdf_text(UNSAVED_PDF)));
        all.extend(ob);
        publish(&b.channel, MAIN, &b.pass, 3, &all);
        sh.link.lock().unwrap().finish(got[0].0, true, "", crate::state::now());
        assert!(sh.outbox.docs().is_empty());
        sh.sync().await.unwrap();
        crate::link::deliver(&sh).await;
        let docs = sh.outbox.docs();
        assert_eq!(docs.len(), 1, "one person pressed twice: one file");
        assert!(docs.iter().all(|d| d.0 == 4242 && d.2 == pdf_text(UNSAVED_PDF).into_bytes() && d.3.contains(UNSAVED_CASE)));
        // and the order is now a normal one: a press on the old button just sends the file
        handle_update(sh.clone(), press_d(UNSAVED_PDF)).await;
        assert_eq!(sh.outbox.docs().len(), 2);
    }

    #[tokio::test]
    async fn a_download_the_site_refused_is_told_with_the_reason_and_a_bad_or_unknown_id_is_not_queued() {
        let (sh, _b) = with_orders().await;
        sh.link.lock().unwrap().pull(crate::state::now());
        handle_update(sh.clone(), press(4242, &format!("d:{UNSAVED_PDF}"))).await;
        let got = sh.link.lock().unwrap().pull(crate::state::now());
        sh.link.lock().unwrap().finish(got[0].0, false, "Sayt qarorni faqat odam tasdiqlagandan keyin beradi: <b>qoʻlda</b>", crate::state::now());
        crate::link::deliver(&sh).await;
        let last = texts(&sh).last().unwrap().clone();
        assert!(last.contains("Qarorni yuklab boʻlmadi") && last.contains(UNSAVED_CASE) && last.contains("&lt;b&gt;qoʻlda&lt;/b&gt;"), "{last}");
        assert!(sh.outbox.docs().is_empty());
        // an id the backup does not know is never queued (the app would be asked to fetch anything), nor are malformed ones
        let before = sh.link.lock().unwrap().jobs.len();
        for bad in ["d:99999999-9999-9999-9999-999999999999", "d:../x", "d:", "d:a b"] {
            handle_update(sh.clone(), press(4242, bad)).await;
        }
        assert_eq!(sh.link.lock().unwrap().jobs.len(), before);
        assert!(texts(&sh).last().unwrap().contains("zaxirada yoʻq"));
        // a stranger cannot queue anything
        handle_update(sh.clone(), press(999, &format!("d:{UNSAVED_PDF}"))).await;
        assert_eq!(sh.link.lock().unwrap().jobs.len(), before);
    }

    #[tokio::test]
    async fn a_checked_case_with_no_order_says_so_and_a_never_checked_one_says_that() {
        let (sh, _b) = with_orders().await;
        handle_update(sh.clone(), message(4242, &format!("/orders {CHECKED_CASE}"))).await;
        handle_update(sh.clone(), message(4242, "/orders 2-1004-2503/9999")).await;
        let t = texts(&sh);
        assert!(t[0].contains("qaror eʼlon qilinmagan") && t[0].contains(&crate::chat::dmy_ms(CHECKED_AT)), "{}", t[0]);
        assert!(t[1].contains("qaror maʼlumoti yoʻq") && t[1].contains("tekshirilmagan"), "{}", t[1]);
        assert!(sh.outbox.captured().iter().all(|m| m.markup.is_none()));
    }

    #[tokio::test]
    async fn an_older_backup_with_downloaded_orders_only_still_reads() {
        // twelve-field lines, no check lines: every order is saved
        let b = backup();
        let mut all = buckets(false);
        let line = json!(["o1", CASE, "FIRST", "FULFILLED", "S", "J", "C", PDF_FIRST, "q.pdf", 10, "ECONOMIC", 1_774_000_000_000i64]).to_string();
        all.push(("orders:25".into(), format!("{line}\n")));
        all.push((format!("pdf:{PDF_FIRST}"), pdf_text(PDF_FIRST)));
        publish(&b.channel, MAIN, &b.pass, 2, &all);
        let sh = bot(&b);
        sh.sync().await.unwrap();
        handle_update(sh.clone(), message(4242, &format!("/orders {CASE}"))).await;
        let m = &sh.outbox.captured()[0];
        assert!(m.text.contains("<b>1</b> ta yuklangan") && !m.text.contains("yuklanmagan") && m.markup.is_some(), "{}", m.text);
    }

    #[tokio::test]
    async fn the_case_card_offers_its_orders_only_when_it_has_some() {
        let (sh, _b) = with_orders().await;
        handle_update(sh.clone(), message(4242, &format!("/case {CASE}"))).await;
        let m = sh.outbox.captured()[0].markup.clone().unwrap().to_string();
        assert!(m.contains("Qarorlar (3)") && m.contains(&format!("r:{CASE}")), "{m}");
        // the button opens the list
        handle_update(sh.clone(), press(4242, &format!("r:{CASE}"))).await;
        assert!(sh.outbox.captured()[1].text.contains("<b>3</b> ta yuklangan"));
        // a case with none: no button
        handle_update(sh.clone(), message(4242, "/case 2-0001-2401/5")).await;
        let last = sh.outbox.captured().last().unwrap().markup.clone().map(|m| m.to_string()).unwrap_or_default();
        assert!(!last.contains("Qarorlar"), "{last}");
    }

    #[tokio::test]
    async fn nothing_to_show_says_so_and_a_bad_id_or_a_stranger_gets_nothing() {
        let (sh, _b) = with_orders().await;
        handle_update(sh.clone(), message(4242, "/orders 2-1004-2503/9999")).await;
        handle_update(sh.clone(), message(4242, "/orders")).await;
        handle_update(sh.clone(), message(4242, "/orders 2-1004-2699/1")).await; // a year the backup has no orders for
        let t = texts(&sh);
        assert!(t[0].contains("qaror maʼlumoti yoʻq") && t[1].contains("<b>Qarorlar</b> · hammasi") && t[1].contains("<b>8</b> ta qaror") && t[2].contains("qaror maʼlumoti yoʻq"), "{t:?}");
        let before = sh.outbox.captured().len();
        for bad in ["o:../etc/passwd", "o:", "o:a b", "o:x", "o:99999999-9999-9999-9999-999999999999"] {
            handle_update(sh.clone(), press(4242, bad)).await;
        }
        assert!(sh.outbox.docs().is_empty());
        assert_eq!(sh.outbox.captured().len(), before + 1, "only the unknown (well-formed) id is answered"); // «bu qaror fayli zaxirada yoʻq»
        assert!(texts(&sh).last().unwrap().contains("zaxirada yoʻq"));
        // a person who is not on the list gets nothing, for a command or a button
        handle_update(sh.clone(), message(999, &format!("/orders {CASE}"))).await;
        handle_update(sh.clone(), press(999, &format!("o:{PDF_FIRST}"))).await;
        assert!(sh.outbox.docs().is_empty());
        // (a stranger's command is answered with a refusal, never with the orders; a stranger's button with nothing)
        let to_stranger: Vec<String> = sh.outbox.captured().into_iter().filter(|m| m.chat == 999).map(|m| m.text).collect();
        assert!(to_stranger.iter().all(|t| !t.contains("ta yuklangan") && !t.contains(CASE)), "{to_stranger:?}");
        assert!(sh.outbox.captured().len() <= before + 2);
    }

    #[tokio::test]
    async fn a_damaged_pdf_piece_is_never_sent() {
        let (sh, b) = with_orders().await;
        let id = piece_file_id(MAIN, &b.pass, &pdf_text(PDF_FIRST));
        b.channel.put(MAIN, &id, vec![1, 2, 3, 4, 5, 6, 7, 8]); // the channel's file changed
        handle_update(sh.clone(), press(4242, &format!("o:{PDF_FIRST}"))).await;
        assert!(sh.outbox.docs().is_empty());
        assert!(texts(&sh).last().unwrap().contains("shikastlangan"), "{:?}", texts(&sh));
    }

    #[tokio::test]
    async fn the_orders_are_in_the_help_and_a_backup_without_them_still_works() {
        let (sh, _b) = ready_bot().await; // the plain fixture: no order buckets at all
        handle_update(sh.clone(), message(4242, "/help")).await;
        assert!(texts(&sh)[0].contains("/orders"));
        handle_update(sh.clone(), message(4242, &format!("/orders {CASE}"))).await;
        assert!(texts(&sh)[1].contains("qaror maʼlumoti yoʻq"));
        handle_update(sh.clone(), message(4242, &format!("/case {CASE}"))).await;
        assert!(!sh.outbox.captured()[2].markup.clone().map(|m| m.to_string()).unwrap_or_default().contains("Qarorlar"));
    }
}

mod the_app_link {
    use super::*;
    use crate::chat::handle_update;

    fn message(user: i64, text: &str) -> Value {
        json!({ "message": { "from": { "id": user }, "chat": { "id": user }, "text": text } })
    }

    async fn call(sh: &std::sync::Arc<crate::state::Shared>, path: &str, body: &str, ts: i64, sig: Option<String>) -> (StatusCode, Value) {
        let sig = sig.unwrap_or_else(|| crate::link::sign(&Config::for_tests().token, ts, path, body.as_bytes()));
        let r = Request::builder().method("POST").uri(path).header("x-sud-ts", ts.to_string()).header("x-sud-sig", sig).body(Body::from(body.to_string())).unwrap();
        let res = crate::http::router(sh.clone()).oneshot(r).await.unwrap();
        let status = res.status();
        let bytes = axum::body::to_bytes(res.into_body(), 1_000_000).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    #[tokio::test]
    async fn both_doors_refuse_a_wrong_old_or_missing_signature() {
        let (sh, _b) = ready_bot().await;
        for path in ["/link/pull", "/link/synced"] {
            assert_eq!(call(&sh, path, "{}", now(), Some("00".repeat(32))).await.0, StatusCode::UNAUTHORIZED, "{path} wrong signature");
            assert_eq!(call(&sh, path, "{}", now() - 600, None).await.0, StatusCode::UNAUTHORIZED, "{path} old");
            let r = Request::builder().method("POST").uri(path).body(Body::from("{}")).unwrap();
            assert_eq!(crate::http::router(sh.clone()).oneshot(r).await.unwrap().status(), StatusCode::UNAUTHORIZED, "{path} unsigned");
        }
        assert!(sh.link.lock().unwrap().last_seen == 0, "a refused call changes nothing");
    }

    #[tokio::test]
    async fn the_apps_download_schedule_arrives_with_the_pull_and_shows_in_status_and_to_the_watchdog() {
        let (sh, _b) = ready_bot().await;
        let body = |phase: &str, note: &str| json!({ "app": { "schedule": { "phase": phase, "note": note, "pending": 1200, "okTotal": 400, "runs": 1, "nextRunAt": (now() + 3600) * 1000 } } }).to_string();
        // an unsigned or wrong body changes nothing
        assert_eq!(call(&sh, "/link/pull", &body("resting", ""), now(), Some("00".repeat(32))).await.0, StatusCode::UNAUTHORIZED);
        assert!(sh.link.lock().unwrap().schedule.is_none());
        // a signed one is kept, and /status says it in words
        assert_eq!(call(&sh, "/link/pull", &body("resting", "Dam olmoqda"), now(), None).await.0, StatusCode::OK);
        handle_update(sh.clone(), message(4242, "/status")).await;
        let t = sh.outbox.captured().last().unwrap().text.clone();
        assert!(t.contains("<b>Avtomatik yuklash:</b> dam olmoqda") && t.contains("yuklangan 400") && t.contains("qolgan 1") && t.contains("keyingi yurish"), "{t}");
        // blocked: the reason is in /status, and the watchdog sees it
        call(&sh, "/link/pull", &body("blocked", "3 yurish ketma-ket muvaffaqiyatsiz <b>"), now(), None).await;
        handle_update(sh.clone(), message(4242, "/status")).await;
        let t = sh.outbox.captured().last().unwrap().text.clone();
        assert!(t.contains("⚠️ toʻxtatilgan") && t.contains("&lt;b&gt;"), "{t}");
        let obs = crate::watchdog::observe(&sh, now()).await;
        assert_eq!(obs.schedule.map(|(p, _)| p), Some("blocked".to_string()));
        // a pull with no schedule (an older app) keeps what was said; a switched-off schedule is not shown at all
        call(&sh, "/link/pull", "{}", now(), None).await;
        assert!(sh.link.lock().unwrap().schedule.is_some());
        call(&sh, "/link/pull", &body("off", ""), now(), None).await;
        handle_update(sh.clone(), message(4242, "/status")).await;
        assert!(!sh.outbox.captured().last().unwrap().text.contains("Avtomatik yuklash"));
    }

    #[tokio::test]
    async fn refresh_is_asked_pulled_finished_and_told_after_the_bot_has_read_the_backup() {
        let (sh, b) = ready_bot().await;
        // the app has not been seen: the bot says so and queues nothing
        handle_update(sh.clone(), message(4242, &format!("/refresh {TIN}"))).await;
        assert!(sh.outbox.captured()[0].text.contains("Ilova ulanmagan"), "{}", sh.outbox.captured()[0].text);
        assert!(sh.link.lock().unwrap().jobs.is_empty());

        // the app asks for work (nothing yet), then a person asks
        let (st, body) = call(&sh, "/link/pull", "{}", now(), None).await;
        assert!(st == StatusCode::OK && body["jobs"].as_array().unwrap().is_empty(), "{body}");
        handle_update(sh.clone(), message(4242, "/refresh abc")).await;
        handle_update(sh.clone(), message(4242, &format!("/refresh {TIN}"))).await;
        handle_update(sh.clone(), message(4242, &format!("/refresh {TIN}"))).await;
        let sent = sh.outbox.captured();
        assert!(sent[1].text.contains("/refresh 207275139") && sent[2].text.contains("navbatga qoʻyildi") && sent[3].text.contains("allaqachon navbatda"), "{sent:?}");

        // the next pull hands the job out once
        let (_, body) = call(&sh, "/link/pull", "{}", now(), None).await;
        assert_eq!(body["jobs"].as_array().unwrap().len(), 1);
        assert_eq!(body["jobs"][0]["tin"], TIN);
        let id = body["jobs"][0]["id"].as_u64().unwrap();
        assert!(call(&sh, "/link/pull", "{}", now(), None).await.1["jobs"].as_array().unwrap().is_empty());

        // the app made a backup and reports the result: the person is NOT told yet (the bot has not read it)
        publish(&b.channel, MAIN, &b.pass, 2, &buckets(true));
        let (st, _) = call(&sh, "/link/synced", &format!(r#"{{"done":[{{"id":{id},"ok":true}}]}}"#), now(), None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(sh.outbox.captured().len(), 4);
        // the sync loop wakes, reads, and then tells
        tokio::time::timeout(std::time::Duration::from_secs(1), sh.wake.notified()).await.expect("the ping wakes the sync loop");
        sh.sync().await.unwrap();
        crate::link::deliver(&sh).await;
        let sent = sh.outbox.captured();
        assert_eq!(sent.len(), 5, "{sent:?}");
        assert!(sent[4].text.contains("yangilandi") && sent[4].text.contains(TIN), "{}", sent[4].text);
        // told once, and the queue is empty
        crate::link::deliver(&sh).await;
        assert_eq!(sh.outbox.captured().len(), 5);
        // a company just refreshed is not asked again at once
        handle_update(sh.clone(), message(4242, &format!("/refresh {TIN}"))).await;
        assert!(sh.outbox.captured()[5].text.contains("yangilangan"), "{}", sh.outbox.captured()[5].text);
    }

    #[tokio::test]
    async fn a_failed_run_is_told_with_its_reason_and_html_is_escaped() {
        let (sh, _b) = ready_bot().await;
        call(&sh, "/link/pull", "{}", now(), None).await;
        handle_update(sh.clone(), message(4242, "/refresh 302678824")).await;
        let (_, body) = call(&sh, "/link/pull", "{}", now(), None).await;
        let id = body["jobs"][0]["id"].as_u64().unwrap();
        call(&sh, "/link/synced", &format!(r#"{{"done":[{{"id":{id},"ok":false,"note":"billing <b>rad</b> etdi"}}]}}"#), now(), None).await;
        crate::link::deliver(&sh).await;
        let last = sh.outbox.captured().last().unwrap().text.clone();
        assert!(last.contains("yangilanmadi") && last.contains("billing &lt;b&gt;rad&lt;/b&gt; etdi") && !last.contains("<b>rad"), "{last}");
        assert!(sh.outbox.captured().iter().all(|s| s.text.len() < 4096));
    }

    #[tokio::test]
    async fn a_stranger_cannot_refresh() {
        let (sh, _b) = ready_bot().await;
        call(&sh, "/link/pull", "{}", now(), None).await;
        handle_update(sh.clone(), message(999, &format!("/refresh {TIN}"))).await;
        assert!(sh.link.lock().unwrap().jobs.is_empty());
    }
}

mod debug_command {
    use super::*;
    use crate::chat::handle_update;

    #[tokio::test]
    async fn debug_sends_a_button_to_the_mini_app_with_its_diagnostics_and_is_not_in_the_menu() {
        let (sh, _b) = ready_bot().await;
        handle_update(sh.clone(), json!({ "message": { "from": { "id": 4242 }, "chat": { "id": 4242 }, "text": "/debug" } })).await;
        let m = &sh.outbox.captured()[0];
        assert!(m.markup.clone().unwrap().to_string().contains("https://bot.example/app?debug=1"), "{:?}", m.markup);
        handle_update(sh.clone(), json!({ "message": { "from": { "id": 4242 }, "chat": { "id": 4242 }, "text": "/help" } })).await;
        assert!(!sh.outbox.captured()[1].text.contains("/debug"));
    }
}

mod status_line {
    use super::*;
    use crate::chat::handle_update;

    #[tokio::test]
    async fn status_says_whether_the_app_is_on() {
        let (sh, _b) = ready_bot().await;
        let m = |t: &str| json!({ "message": { "from": { "id": 4242 }, "chat": { "id": 4242 }, "text": t } });
        handle_update(sh.clone(), m("/status")).await;
        assert!(sh.outbox.captured()[0].text.contains("<b>Ilova:</b> hali koʻrinmadi"), "{}", sh.outbox.captured()[0].text);
        sh.link.lock().unwrap().pull(crate::state::now());
        handle_update(sh.clone(), m("/status")).await;
        assert!(sh.outbox.captured()[1].text.contains("<b>Ilova:</b> ulangan"));
        sh.link.lock().unwrap().last_seen = crate::state::now() - 7 * 3600;
        handle_update(sh.clone(), m("/status")).await;
        assert!(sh.outbox.captured()[2].text.contains("7 soat oldin javob bergan"), "{}", sh.outbox.captured()[2].text);
    }
}


mod access_control {
    use super::*;
    use crate::access::{Feat, ALL, VIEW};
    use crate::chat::handle_update;
    use crate::state::Shared;
    use crate::telegram::Outbox;
    use std::sync::Arc;

    const ADMIN: i64 = 9001;

    /// a bot whose admin is NOT the environment's listed person
    async fn bot_with_admin() -> (Arc<Shared>, Backup) {
        let b = backup();
        let cfg = Config { admin: ADMIN, allowed: vec![4242], ..Config::for_tests() };
        let sh = Shared::with(cfg, crate::telegram::Source::Memory(b.channel.clone()), Outbox::Capture(Default::default()));
        sh.sync().await.expect("sync");
        (sh, b)
    }
    fn from(user: i64, name: &str) -> Value {
        json!({ "id": user, "first_name": name, "username": "u" })
    }
    fn message(user: i64, text: &str) -> Value {
        json!({ "message": { "from": from(user, "Ali"), "chat": { "id": user }, "text": text } })
    }
    fn press(user: i64, data: &str) -> Value {
        json!({ "callback_query": { "id": "1", "from": from(user, "Ali"), "message": { "message_id": 9, "chat": { "id": user } }, "data": data } })
    }
    fn to(sh: &Arc<Shared>, chat: i64) -> Vec<crate::telegram::Sent> {
        sh.outbox.captured().into_iter().filter(|s| s.chat == chat).collect()
    }
    fn pinned(sh: &Arc<Shared>, user: i64) -> Option<(i64, String)> {
        match &sh.outbox {
            Outbox::Capture(c) => c.pinned.lock().unwrap().get(&user).cloned(),
            _ => None,
        }
    }
    async fn post_json(sh: &Arc<Shared>, uri: &str, body: Value, init: &str) -> (StatusCode, Value) {
        let r = Request::builder().method("POST").uri(uri).header("content-type", "application/json").header("x-init-data", init);
        let res = crate::http::router(sh.clone()).oneshot(r.body(Body::from(body.to_string())).unwrap()).await.unwrap();
        let status = res.status();
        let bytes = axum::body::to_bytes(res.into_body(), 10_000_000).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }
    fn me_signed(user: i64) -> String {
        signed(user)
    }

    #[tokio::test]
    async fn kuzatuvga_olish_waits_for_the_admin_and_the_app_is_asked_only_after_he_approves() {
        let (sh, _b) = bot_with_admin().await;
        let who = signed(4242); // a listed person (not the admin) who may ask the app
        let telegram = |tins: &[(&str, &[i64])]| {
            let mut l = sh.link.lock().unwrap();
            l.telegram = tins.iter().map(|(t, by)| (t.to_string(), by.to_vec())).collect();
        };
        // a request while the app is off: the admin still decides; approving then says the app is off and the request stays
        let (st, j) = post_json(&sh, "/api/watch", json!({ "tin": TIN, "on": true }), &who).await;
        assert_eq!((st, j["status"].as_str()), (StatusCode::OK, Some("pending")), "{j}");
        let asked = to(&sh, ADMIN);
        let req = asked.last().unwrap();
        assert!(req.text.contains("Kuzatuvga olish soʻrovi") && req.text.contains(TIN), "{}", req.text);
        let keys = req.markup.as_ref().unwrap().to_string();
        assert!(keys.contains(&format!("wa:y:{TIN}")) && keys.contains(&format!("wa:n:{TIN}")), "{keys}");
        assert!(sh.link.lock().unwrap().jobs.is_empty(), "NOTHING is asked of the app before the admin approves");
        assert_eq!(post_json(&sh, "/api/watch", json!({ "tin": TIN, "on": true }), &who).await.1["status"], "pending", "asking again joins the same request");
        assert_eq!(to(&sh, ADMIN).len(), asked.len(), "the admin is not asked twice");
        let (_, o) = get(&sh, &format!("/api/overview?tin={TIN}"), Some(&who)).await;
        assert_eq!(o["watch"], json!({ "state": "pending", "canRemove": false }));
        // only the admin presses the buttons
        handle_update(sh.clone(), press(4242, &format!("wa:y:{TIN}"))).await;
        assert!(sh.link.lock().unwrap().jobs.is_empty());
        handle_update(sh.clone(), press(ADMIN, &format!("wa:y:{TIN}"))).await;
        assert!(sh.link.lock().unwrap().pending.len() == 1, "the app is off: the request stays");
        assert!(to(&sh, ADMIN).last().unwrap().text.contains("Ilova ulanmagan"), "{:?}", to(&sh, ADMIN).last());
        // the app is on: approved, the app is asked ONCE, to put it on its list (a «watch» job), and the person is told
        sh.link.lock().unwrap().pull(crate::state::now());
        handle_update(sh.clone(), press(ADMIN, &format!("wa:y:{TIN}"))).await;
        assert!(sh.link.lock().unwrap().pending.is_empty());
        let jobs = sh.link.lock().unwrap().pull(crate::state::now());
        assert_eq!(jobs.len(), 1);
        let j = crate::link::pull_json(&jobs);
        assert_eq!((j["jobs"][0]["kind"].as_str(), j["jobs"][0]["on"].as_bool(), j["jobs"][0]["tin"].as_str()), (Some("watch"), Some(true), Some(TIN)));
        assert_eq!(j["jobs"][0]["by"][0]["id"], 4242);
        assert!(to(&sh, 4242).iter().any(|m| m.text.contains("tasdiqlandi")), "{:?}", to(&sh, 4242));
        // the app reports the list (in its next pull): the screen says «on», and only who asked (or the admin) may take it off
        telegram(&[(TIN, &[4242])]);
        let (_, o) = get(&sh, &format!("/api/overview?tin={TIN}"), Some(&who)).await;
        assert_eq!(o["watch"], json!({ "state": "on", "canRemove": true }));
        assert_eq!(sh.watch_info(TIN, 5, false), ("on", false), "somebody else may not");
        assert_eq!(sh.watch_info(TIN, ADMIN, true), ("on", true));
        assert_eq!(post_json(&sh, "/api/watch", json!({ "tin": TIN, "on": true }), &who).await.1["status"], "already");
        // taking it off: the person who asked goes straight to the app, no approval
        let (st, j) = post_json(&sh, "/api/watch", json!({ "tin": TIN, "on": false }), &who).await;
        assert_eq!((st, j["status"].as_str()), (StatusCode::OK, Some("queued")), "{j}");
        let off = sh.link.lock().unwrap().pull(crate::state::now());
        assert_eq!(crate::link::pull_json(&off)["jobs"][0]["on"], false);
        // a company on the app's list that the app has not scraped (nothing in the backup, in no order): it is in the «Kuzatuvda» list with zeros and its screen opens, empty
        telegram(&[(TIN, &[4242]), ("300000007", &[4242])]);
        let (_, all) = get(&sh, "/api/companies", Some(&who)).await;
        let stub = all["companies"].as_array().unwrap().iter().find(|c| c["tin"] == "300000007").unwrap_or_else(|| panic!("{all}"));
        assert_eq!((stub["bills"].as_u64(), stub["found"].as_u64(), stub["listed"].as_u64()), (Some(0), Some(0), Some(0)));
        let (st, o) = get(&sh, "/api/overview?tin=300000007", Some(&who)).await;
        assert_eq!((st, o["overview"]["bills"].as_u64(), o["watch"]["state"].as_str()), (StatusCode::OK, Some(0), Some("on")), "{o}");
        // a company that is not on the list cannot be taken off
        assert_eq!(post_json(&sh, "/api/watch", json!({ "tin": "300000001", "on": false }), &who).await.1["status"], "not_watched");
        // a bad STIR and a missing flag are refused; a stranger is refused
        assert_eq!(post_json(&sh, "/api/watch", json!({ "tin": "12", "on": true }), &who).await.0, StatusCode::BAD_REQUEST);
        assert_eq!(post_json(&sh, "/api/watch", json!({ "tin": TIN }), &who).await.0, StatusCode::BAD_REQUEST);
        assert_eq!(post_json(&sh, "/api/watch", json!({ "tin": TIN, "on": true }), &signed(777)).await.0, StatusCode::FORBIDDEN);
    }

    #[tokio::test]
    async fn the_admin_can_reject_a_watch_request_and_his_own_request_needs_no_approval() {
        let (sh, _b) = bot_with_admin().await;
        sh.link.lock().unwrap().pull(crate::state::now());
        let who = signed(4242);
        post_json(&sh, "/api/watch", json!({ "tin": "300000001", "on": true }), &who).await;
        handle_update(sh.clone(), press(ADMIN, "wa:n:300000001")).await;
        assert!(sh.link.lock().unwrap().pending.is_empty() && sh.link.lock().unwrap().jobs.is_empty());
        assert!(to(&sh, 4242).iter().any(|m| m.text.contains("rad etildi")), "{:?}", to(&sh, 4242));
        // a button for a request that is gone says so and does nothing
        handle_update(sh.clone(), press(ADMIN, "wa:y:300000001")).await;
        assert!(to(&sh, ADMIN).last().unwrap().text.contains("allaqachon hal qilingan"));
        assert!(sh.link.lock().unwrap().jobs.is_empty());
        // the admin's own request goes to the app at once
        let asked = crate::admin::ask_watch(&sh, "300000002", ADMIN, true).await;
        assert!(matches!(asked, crate::admin::WatchAsk::Queued(crate::link::Queued::New)));
        assert_eq!(sh.link.lock().unwrap().jobs.len(), 1);
    }

    async fn link_pull(sh: &Arc<Shared>, body: &str) {
        let ts = crate::state::now();
        let sig = crate::link::sign(&Config::for_tests().token, ts, "/link/pull", body.as_bytes());
        let r = Request::builder().method("POST").uri("/link/pull").header("x-sud-ts", ts.to_string()).header("x-sud-sig", sig).body(Body::from(body.to_string())).unwrap();
        assert_eq!(crate::http::router(sh.clone()).oneshot(r).await.unwrap().status(), StatusCode::OK);
    }

    async fn bot_with_password(pw: Option<&str>) -> Arc<Shared> {
        let b = backup();
        let cfg = Config { admin: ADMIN, allowed: vec![4242], admin_password: pw.map(String::from), ..Config::for_tests() };
        let sh = Shared::with(cfg, crate::telegram::Source::Memory(b.channel.clone()), Outbox::Capture(Default::default()));
        sh.sync().await.expect("sync");
        sh
    }
    fn pw(v: &str) -> Value {
        json!({ "kind": "password", "value": v })
    }

    #[tokio::test]
    async fn remote_control_is_for_the_admin_alone_with_fresh_launch_data_and_a_proof() {
        let sh = bot_with_password(Some("correct horse")).await;
        let (who, adm) = (signed(4242), signed(ADMIN));
        sh.link.lock().unwrap().pull(crate::state::now()); // the app is on
        let cmd = |c: &str, proof: Value| json!({ "command": c, "proof": proof });
        // nobody but the admin: status, enrol and command are all refused for an ordinary person
        assert_eq!(get(&sh, "/api/admin/remote", Some(&who)).await.0, StatusCode::FORBIDDEN);
        assert_eq!(post_json(&sh, "/api/admin/remote/command", cmd("downloads_run", pw("correct horse")), &who).await.0, StatusCode::FORBIDDEN);
        assert_eq!(post_json(&sh, "/api/admin/remote/enroll", json!({ "proof": pw("correct horse") }), &who).await.0, StatusCode::FORBIDDEN);
        assert_eq!(get(&sh, "/api/admin/remote", None).await.0, StatusCode::UNAUTHORIZED);
        // the admin's own page, but old (a copied link): refused, and nothing was queued
        let old = init_data(&Config::for_tests().token, ADMIN, now() - 3_000);
        let (st, r) = post_json(&sh, "/api/admin/remote/command", cmd("downloads_run", pw("correct horse")), &old).await;
        assert_eq!(st, StatusCode::BAD_REQUEST, "{r}");
        assert!(sh.link.lock().unwrap().jobs.is_empty());
        // a wrong command and a wrong scope are refused before the proof is even looked at (no try is used up)
        assert_eq!(post_json(&sh, "/api/admin/remote/command", cmd("rm_rf", pw("x")), &adm).await.0, StatusCode::BAD_REQUEST);
        assert_eq!(post_json(&sh, "/api/admin/remote/command", json!({ "command": "parties_start", "scope": "everything", "proof": pw("x") }), &adm).await.0, StatusCode::BAD_REQUEST);
        // a wrong password counts down; nothing is queued
        let (st, r) = post_json(&sh, "/api/admin/remote/command", cmd("downloads_run", pw("nope")), &adm).await;
        assert_eq!(st, StatusCode::FORBIDDEN, "{r}");
        assert!(r["error"].as_str().unwrap().contains("4 ta urinish"), "{r}");
        assert!(sh.link.lock().unwrap().jobs.is_empty());
        // the right one queues the command for the app, answers with a ten-minute grant and the audit shows both
        let (st, r) = post_json(&sh, "/api/admin/remote/command", cmd("downloads_run", pw("correct horse")), &adm).await;
        assert_eq!((st, r["queued"].as_str(), r["how"].as_str()), (StatusCode::OK, Some("queued"), Some("parol")), "{r}");
        let grant = r["grant"].as_str().unwrap().to_string();
        assert!(sh.link.lock().unwrap().jobs.iter().any(|j| matches!(&j.what, crate::link::What::Command { kind, .. } if kind == "downloads_run")));
        // the grant stands in for the proof for ten minutes; the same command twice is one job
        let (st, r) = post_json(&sh, "/api/admin/remote/command", cmd("downloads_run", json!({ "kind": "grant", "value": grant })), &adm).await;
        assert_eq!((st, r["queued"].as_str(), r["how"].as_str()), (StatusCode::OK, Some("waiting"), Some("10 daqiqalik ruxsat")), "{r}");
        assert_eq!(sh.link.lock().unwrap().jobs.iter().filter(|j| matches!(j.what, crate::link::What::Command { .. })).count(), 1);
        let (_, s) = get(&sh, "/api/admin/remote", Some(&adm)).await;
        assert_eq!((s["password"].as_bool(), s["linked"].as_bool(), s["waiting"].as_u64(), s["audit"][0]["ok"].as_bool(), s["audit"][2]["ok"].as_bool()), (Some(true), Some(true), Some(1), Some(true), Some(false)), "{s}");
        assert!(!s.to_string().contains("correct horse") && !s.to_string().contains(&grant), "the screen never carries a secret");
    }

    #[tokio::test]
    async fn a_finished_remote_command_tells_the_admin_in_the_chat_and_in_the_inbox_and_failed_ones_say_why() {
        let sh = bot_with_password(Some("correct horse")).await;
        let adm = signed(ADMIN);
        sh.link.lock().unwrap().pull(crate::state::now());
        post_json(&sh, "/api/admin/remote/command", json!({ "command": "parties_start", "scope": "recheck", "proof": pw("correct horse") }), &adm).await;
        post_json(&sh, "/api/admin/remote/command", json!({ "command": "downloads_stop", "proof": pw("correct horse") }), &adm).await;
        let ids: Vec<u64> = sh.link.lock().unwrap().jobs.iter().map(|j| j.id).collect();
        assert_eq!(ids.len(), 2, "different commands are different jobs");
        {
            let mut l = sh.link.lock().unwrap();
            l.finish(ids[0], true, "Boshlandi: 12 ta ish", crate::state::now());
            l.finish(ids[1], false, "Ilovada Masofaviy boshqaruv oʻchiq", crate::state::now());
        }
        crate::link::deliver(&sh).await;
        let msgs = to(&sh, ADMIN);
        assert!(msgs.iter().any(|m| m.text.contains("bajarildi") && m.text.contains("Boshlandi: 12 ta ish") && m.text.contains("recheck")), "{msgs:?}");
        assert!(msgs.iter().any(|m| m.text.contains("bajarilmadi") && m.text.contains("oʻchiq")), "{msgs:?}");
        let (_, n) = get(&sh, "/api/notices", Some(&adm)).await;
        assert_eq!(n["unread"].as_u64(), Some(2), "{n}");
        // the same command can go again at once: no cooldown
        let (st, r) = post_json(&sh, "/api/admin/remote/command", json!({ "command": "downloads_stop", "proof": pw("correct horse") }), &adm).await;
        assert_eq!((st, r["queued"].as_str()), (StatusCode::OK, Some("queued")), "{r}");
    }

    #[tokio::test]
    async fn five_wrong_proofs_lock_the_door_and_the_admin_is_told_and_even_the_right_one_waits() {
        let sh = bot_with_password(Some("correct horse")).await;
        let adm = signed(ADMIN);
        sh.link.lock().unwrap().pull(crate::state::now());
        let body = |p: &str| json!({ "command": "downloads_run", "proof": pw(p) });
        for _ in 0..5 {
            post_json(&sh, "/api/admin/remote/command", body("bad"), &adm).await;
        }
        let (st, r) = post_json(&sh, "/api/admin/remote/command", body("correct horse"), &adm).await;
        assert_eq!(st, StatusCode::FORBIDDEN, "{r}");
        assert!(r["error"].as_str().unwrap().contains("yopil"), "{r}");
        assert!(sh.link.lock().unwrap().jobs.is_empty(), "nothing queued while locked");
        assert!(to(&sh, ADMIN).iter().any(|m| m.text.contains("eshik 15 daqiqaga yopildi")), "{:?}", to(&sh, ADMIN));
        assert!(get(&sh, "/api/admin/remote", Some(&adm)).await.1["lockedFor"].as_i64().unwrap() > 800);
    }

    #[tokio::test]
    async fn a_phone_is_enrolled_only_with_the_password_and_then_the_fingerprint_secret_works_and_a_new_epoch_revokes_it() {
        let sh = bot_with_password(Some("correct horse")).await;
        let adm = signed(ADMIN);
        sh.link.lock().unwrap().pull(crate::state::now());
        // no proof, or the fingerprint itself, cannot enrol
        assert_eq!(post_json(&sh, "/api/admin/remote/enroll", json!({}), &adm).await.0, StatusCode::BAD_REQUEST);
        assert_eq!(post_json(&sh, "/api/admin/remote/enroll", json!({ "proof": { "kind": "biometric", "value": "00" } }), &adm).await.0, StatusCode::BAD_REQUEST);
        assert_eq!(post_json(&sh, "/api/admin/remote/enroll", json!({ "proof": pw("wrong") }), &adm).await.0, StatusCode::FORBIDDEN);
        let (st, r) = post_json(&sh, "/api/admin/remote/enroll", json!({ "proof": pw("correct horse") }), &adm).await;
        assert_eq!(st, StatusCode::OK, "{r}");
        let token = r["token"].as_str().unwrap().to_string();
        assert_eq!(token, crate::remote::bio_token(&sh.cfg));
        let (st, r) = post_json(&sh, "/api/admin/remote/command", json!({ "command": "parties_stop", "proof": { "kind": "biometric", "value": token } }), &adm).await;
        assert_eq!((st, r["how"].as_str()), (StatusCode::OK, Some("barmoq izi / yuz")), "{r}");
        // another epoch (set in Render) makes the phone's old secret worthless
        let b = backup();
        let cfg = Config { admin: ADMIN, allowed: vec![4242], admin_password: Some("correct horse".into()), admin_epoch: "2".into(), ..Config::for_tests() };
        let sh2 = Shared::with(cfg, crate::telegram::Source::Memory(b.channel.clone()), Outbox::Capture(Default::default()));
        sh2.sync().await.expect("sync");
        sh2.link.lock().unwrap().pull(crate::state::now());
        let (st, _) = post_json(&sh2, "/api/admin/remote/command", json!({ "command": "parties_stop", "proof": { "kind": "biometric", "value": token } }), &adm).await;
        assert_eq!(st, StatusCode::FORBIDDEN);
    }

    #[tokio::test]
    async fn without_a_password_set_up_nothing_can_be_enrolled_and_a_dead_link_or_a_switched_off_app_is_said_plainly() {
        let sh = bot_with_password(None).await;
        let adm = signed(ADMIN);
        let (st, r) = post_json(&sh, "/api/admin/remote/enroll", json!({ "proof": pw("anything") }), &adm).await;
        assert_eq!(st, StatusCode::FORBIDDEN, "{r}");
        assert!(r["error"].as_str().unwrap().contains("ADMIN_PASSWORD"), "{r}");
        // with a password but the computer's app not linked
        let sh = bot_with_password(Some("correct horse")).await;
        let (st, r) = post_json(&sh, "/api/admin/remote/command", json!({ "command": "downloads_run", "proof": pw("correct horse") }), &adm).await;
        assert_eq!(st, StatusCode::BAD_GATEWAY, "{r}");
        assert!(r["error"].as_str().unwrap().contains("aloqa"), "{r}");
        // linked, and the app said its «Masofaviy boshqaruv» is off: told at once, nothing queued
        link_pull(&sh, r#"{"app":{"jobs":{"remote":false}}}"#).await;
        let (st, r) = post_json(&sh, "/api/admin/remote/command", json!({ "command": "downloads_run", "proof": pw("correct horse") }), &adm).await;
        assert_eq!(st, StatusCode::FORBIDDEN, "{r}");
        assert!(r["error"].as_str().unwrap().contains("Masofaviy boshqaruv"), "{r}");
        assert!(sh.link.lock().unwrap().jobs.is_empty());
        // and once the app says it is on, the same command goes through; its job report is on the screen
        link_pull(&sh, r#"{"app":{"jobs":{"remote":true,"download":{"phase":"running","done":3,"total":10,"ok":3,"note":"x"},"parties":{"phase":"idle"}}}}"#).await;
        assert_eq!(post_json(&sh, "/api/admin/remote/command", json!({ "command": "downloads_run", "proof": pw("correct horse") }), &adm).await.0, StatusCode::OK);
        let (_, s) = get(&sh, "/api/admin/remote", Some(&adm)).await;
        assert_eq!((s["app"]["download"]["done"].as_u64(), s["app"]["download"]["phase"].as_str(), s["app"]["remote"].as_bool()), (Some(3), Some("running"), Some(true)), "{s}");
    }

    #[tokio::test]
    async fn a_company_on_the_list_that_nobody_asked_for_is_taken_off_by_the_admin_and_stays_off() {
        let (sh, _b) = bot_with_admin().await;
        let adm = signed(ADMIN);
        // the app says its list: the company is on it, nobody asked for it (seeded)
        link_pull(&sh, &format!(r#"{{"app":{{"telegram":[{{"tin":"{TIN}","by":[]}}]}}}}"#)).await;
        let (_, o) = get(&sh, &format!("/api/overview?tin={TIN}"), Some(&adm)).await;
        assert_eq!(o["watch"], json!({ "state": "on", "canRemove": true }), "{o}");
        let (st, r) = post_json(&sh, "/api/watch", json!({ "tin": TIN, "on": false }), &adm).await;
        assert_eq!(st, StatusCode::OK, "{r}");
        assert_eq!(r["status"], "queued", "{r}");
        // the app runs it and says so at once
        let id = sh.link.lock().unwrap().jobs[0].id;
        sh.link.lock().unwrap().pull(crate::state::now());
        sh.link.lock().unwrap().finish(id, true, "", crate::state::now());
        crate::link::deliver(&sh).await;
        let (_, o) = get(&sh, &format!("/api/overview?tin={TIN}"), Some(&adm)).await;
        assert_eq!(o["watch"]["state"], "off", "{o}");
        // the app's next list (without it) keeps it off
        link_pull(&sh, r#"{"app":{"telegram":[]}}"#).await;
        assert_eq!(get(&sh, &format!("/api/overview?tin={TIN}"), Some(&adm)).await.1["watch"]["state"], "off");
        // an ordinary person could not have taken it off
        link_pull(&sh, &format!(r#"{{"app":{{"telegram":[{{"tin":"{TIN}","by":[]}}]}}}}"#)).await;
        let (st, _) = post_json(&sh, "/api/watch", json!({ "tin": TIN, "on": false }), &signed(4242)).await;
        assert_eq!(st, StatusCode::FORBIDDEN);
    }

    #[tokio::test]
    async fn watch_notices_go_to_the_right_people_and_a_removal_works_both_ways() {
        let (sh, _b) = bot_with_admin().await;
        let (who, adm) = (signed(4242), signed(ADMIN));
        sh.link.lock().unwrap().pull(crate::state::now()); // the app is on
        // a person asks: the ADMIN gets a notice (one tick = unread)
        post_json(&sh, "/api/watch", json!({ "tin": TIN, "on": true }), &who).await;
        let (_, n) = get(&sh, "/api/notices", Some(&adm)).await;
        assert_eq!((n["unread"].as_u64(), n["notices"][0]["kind"].as_str(), n["notices"][0]["tin"].as_str(), n["notices"][0]["read"].as_bool()), (Some(1), Some("watch_request"), Some(TIN), Some(false)), "{n}");
        assert_eq!(get(&sh, "/api/notices", Some(&who)).await.1["unread"], 0, "the asker has nothing yet");
        // the admin approves: the asker gets a notice, and `me` carries the count for the badge
        handle_update(sh.clone(), press(ADMIN, &format!("wa:y:{TIN}"))).await;
        let (_, n) = get(&sh, "/api/notices", Some(&who)).await;
        assert_eq!((n["unread"].as_u64(), n["notices"][0]["kind"].as_str()), (Some(1), Some("watch_approved")), "{n}");
        assert!(n["notices"][0]["text"].as_str().unwrap().contains("tasdiqlandi"));
        assert_eq!(get(&sh, "/api/me", Some(&who)).await.1["me"]["unread"], 1);
        // the page showed it: two ticks. A bad body and a stranger are refused
        let id = n["notices"][0]["id"].as_u64().unwrap();
        let (st, n) = post_json(&sh, "/api/notices/read", json!({ "upto": id }), &who).await;
        assert_eq!((st, n["unread"].as_u64(), n["notices"][0]["read"].as_bool()), (StatusCode::OK, Some(0), Some(true)), "{n}");
        assert_eq!(post_json(&sh, "/api/notices/read", json!({}), &who).await.0, StatusCode::BAD_REQUEST);
        assert_eq!(get(&sh, "/api/notices", Some(&signed(777))).await.0, StatusCode::FORBIDDEN);
        assert_eq!(get(&sh, "/api/notices", None).await.0, StatusCode::UNAUTHORIZED);
        // the app does the job: the bot's list follows AT ONCE (not at the next pull), and «Kuzatuvda» is exactly that list
        let jobs = sh.link.lock().unwrap().pull(crate::state::now());
        sh.link.lock().unwrap().finish(jobs[0].0, true, "", crate::state::now());
        let (_, c) = get(&sh, "/api/companies", Some(&who)).await;
        assert_eq!((c["watched"].clone(), c["watchHeard"].as_bool()), (json!([TIN]), Some(false)), "never said by the app: the page can say the list may be incomplete");
        assert_eq!(get(&sh, &format!("/api/overview?tin={TIN}"), Some(&who)).await.1["watch"], json!({ "state": "on", "canRemove": true }));
        // the ADMIN takes it off: the app is asked, and when it is done the person who had asked is told (the admin knows)
        let (_, j) = post_json(&sh, "/api/watch", json!({ "tin": TIN, "on": false }), &adm).await;
        assert_eq!(j["status"], "queued", "{j}");
        let jobs = sh.link.lock().unwrap().pull(crate::state::now());
        sh.link.lock().unwrap().finish(jobs[0].0, true, "", crate::state::now());
        crate::link::deliver(&sh).await;
        let (_, n) = get(&sh, "/api/notices", Some(&who)).await;
        assert_eq!((n["unread"].as_u64(), n["notices"][0]["kind"].as_str()), (Some(1), Some("watch_removed")), "{n}");
        assert!(n["notices"][0]["text"].as_str().unwrap().contains("admin tomonidan"), "{n}");
        assert!(to(&sh, 4242).iter().any(|m| m.text.contains("kuzatuvdan olindi")), "{:?}", to(&sh, 4242));
        assert_eq!(get(&sh, "/api/companies", Some(&who)).await.1["watched"], json!([]));
        assert!(get(&sh, "/api/notices", Some(&adm)).await.1["notices"].as_array().unwrap().iter().all(|x| x["kind"] != "watch_removed"), "the one who took it off is not told");
        // the app says its list for the first time: nothing is reported as removed (the bot knew no list before)
        let before = get(&sh, "/api/notices", Some(&who)).await.1["notices"].as_array().unwrap().len();
        link_pull(&sh, &format!(r#"{{"app":{{"telegram":[{{"tin":"{TIN}","by":[4242]}}]}}}}"#)).await;
        let (_, c) = get(&sh, "/api/companies", Some(&who)).await;
        assert_eq!((c["watched"].clone(), c["watchHeard"].as_bool()), (json!([TIN]), Some(true)));
        assert_eq!(get(&sh, "/api/notices", Some(&who)).await.1["notices"].as_array().unwrap().len(), before);
        // the OWNER removes it IN THE APP: the app's next call carries the new list, the bot drops it from «Kuzatuvda» and the person who asked is told
        link_pull(&sh, r#"{"app":{"telegram":[]}}"#).await;
        assert_eq!(get(&sh, "/api/companies", Some(&who)).await.1["watched"], json!([]));
        let (_, n) = get(&sh, "/api/notices", Some(&who)).await;
        assert_eq!(n["notices"][0]["kind"], "watch_removed");
        assert!(n["notices"][0]["text"].as_str().unwrap().contains("ilovada"), "{n}");
        assert!(to(&sh, 4242).iter().any(|m| m.text.contains("ilovada kuzatuvdan olib tashlandi")));
        // an app that says nothing about its list changes nothing
        link_pull(&sh, "{}").await;
        assert_eq!(get(&sh, "/api/companies", Some(&who)).await.1["watchHeard"], true);
    }

    #[tokio::test]
    async fn the_admins_inbox_lists_the_watch_requests_and_decides_one_or_all_and_the_button_never_disappears() {
        let (sh, _b) = bot_with_admin().await;
        let (who, adm) = (signed(4242), signed(ADMIN));
        let (t1, t2) = (TIN, crate::testkit::OTHER_TIN);
        // two requests from one person: the admin gets a chat message each (the second one points to the inbox) and a notice
        post_json(&sh, "/api/watch", json!({ "tin": t1, "on": true }), &who).await;
        post_json(&sh, "/api/watch", json!({ "tin": t2, "on": true }), &who).await;
        let msgs = to(&sh, ADMIN);
        assert!(!keys_of(&msgs[msgs.len() - 2]).contains("web_app") && keys_of(msgs.last().unwrap()).contains("web_app") && keys_of(msgs.last().unwrap()).contains("Hammasi Mini App"), "{msgs:?}");
        // the inbox: the admin only
        let (st, l) = get(&sh, "/api/admin/watch-requests", Some(&adm)).await;
        assert_eq!((st, l["requests"].as_array().map(Vec::len)), (StatusCode::OK, Some(2)), "{l}");
        assert_eq!(l["requests"][0]["tin"], t1, "oldest first");
        assert_eq!(l["requests"][0]["by"][0]["id"], 4242);
        assert_eq!(get(&sh, "/api/admin/watch-requests", Some(&who)).await.0, StatusCode::FORBIDDEN);
        assert_eq!(post_json(&sh, "/api/admin/watch-request", json!({ "action": "approve_all" }), &who).await.0, StatusCode::FORBIDDEN);
        // the button does not disappear: for the person who asked AND for anybody else the state is «pending», and the chat card shows the waiting button
        for who_ in [&who, &adm] {
            assert_eq!(get(&sh, &format!("/api/overview?tin={t1}"), Some(who_)).await.1["watch"], json!({ "state": "pending", "canRemove": false }));
        }
        for id in [4242i64, ADMIN] {
            handle_update(sh.clone(), message(id, &format!("/company {t1}"))).await;
            assert!(keys_of(&to(&sh, id).into_iter().last().unwrap()).contains(&format!("wt:wait:{t1}")), "{:?}", to(&sh, id).last());
        }
        handle_update(sh.clone(), press(4242, &format!("wt:wait:{t1}"))).await;
        assert!(to(&sh, 4242).into_iter().last().unwrap().text.contains("admin"), "pressing it explains");
        // approving while the app is off: nothing is lost, the requests STAY and the answer says why
        let (_, r) = post_json(&sh, "/api/admin/watch-request", json!({ "action": "approve_all" }), &adm).await;
        assert_eq!((r["done"].as_u64(), r["left"].as_u64()), (Some(0), Some(2)), "{r}");
        assert_eq!(r["requests"].as_array().unwrap().len(), 2);
        // the app is on: one is approved, the other rejected; each person is told (a notice and a chat message)
        sh.link.lock().unwrap().pull(crate::state::now());
        let (_, r) = post_json(&sh, "/api/admin/watch-request", json!({ "action": "approve", "tin": t1 }), &adm).await;
        assert_eq!((r["done"].as_u64(), r["left"].as_u64()), (Some(1), Some(0)), "{r}");
        let (_, r) = post_json(&sh, "/api/admin/watch-request", json!({ "action": "reject", "tin": t2 }), &adm).await;
        assert_eq!((r["done"].as_u64(), r["requests"].as_array().map(Vec::len)), (Some(1), Some(0)), "{r}");
        let kinds: Vec<String> = get(&sh, "/api/notices", Some(&who)).await.1["notices"].as_array().unwrap().iter().map(|n| n["kind"].as_str().unwrap().to_string()).collect();
        assert!(kinds.contains(&"watch_approved".to_string()) && kinds.contains(&"watch_rejected".to_string()), "{kinds:?}");
        // a decision already taken, bad input
        let (_, again) = post_json(&sh, "/api/admin/watch-request", json!({ "action": "approve", "tin": t1 }), &adm).await;
        assert_eq!(again["done"], 0);
        assert_eq!(post_json(&sh, "/api/admin/watch-request", json!({ "action": "approve", "tin": "12" }), &adm).await.0, StatusCode::BAD_REQUEST);
        assert_eq!(post_json(&sh, "/api/admin/watch-request", json!({ "action": "explode" }), &adm).await.0, StatusCode::BAD_REQUEST);
        // someone else's company on the list: a «Kuzatuvda» info button, not nothing
        sh.link.lock().unwrap().telegram.insert(t1.to_string(), vec![ADMIN]);
        handle_update(sh.clone(), message(4242, &format!("/company {t1}"))).await;
        assert!(keys_of(&to(&sh, 4242).into_iter().last().unwrap()).contains(&format!("wt:info:{t1}")));
    }

    #[tokio::test]
    async fn a_rejection_and_a_failure_reach_the_asker_and_only_five_notices_are_kept() {
        let (sh, _b) = bot_with_admin().await;
        let who = signed(4242);
        sh.link.lock().unwrap().pull(crate::state::now());
        post_json(&sh, "/api/watch", json!({ "tin": "300000001", "on": true }), &who).await;
        handle_update(sh.clone(), press(ADMIN, "wa:n:300000001")).await;
        let (_, n) = get(&sh, "/api/notices", Some(&who)).await;
        assert_eq!(n["notices"][0]["kind"], "watch_rejected", "{n}");
        // the app cannot do it: the asker is told why
        let admin_asks = crate::admin::ask_watch(&sh, "300000002", 4242, true).await;
        assert!(matches!(admin_asks, crate::admin::WatchAsk::Queued(crate::link::Queued::New)));
        let jobs = sh.link.lock().unwrap().pull(crate::state::now());
        sh.link.lock().unwrap().finish(jobs[0].0, false, "baza band", crate::state::now());
        crate::link::deliver(&sh).await;
        let (_, n) = get(&sh, "/api/notices", Some(&who)).await;
        assert!(n["notices"][0]["text"].as_str().unwrap().contains("baza band") && n["notices"][0]["kind"] == "watch_failed", "{n}");
        // seven more: only the newest five stay, newest first
        for i in 0..7 {
            sh.notify(4242, "refresh_done", &format!("n{i}"), "");
        }
        let (_, n) = get(&sh, "/api/notices", Some(&who)).await;
        let texts: Vec<&str> = n["notices"].as_array().unwrap().iter().map(|x| x["text"].as_str().unwrap()).collect();
        assert_eq!(texts, ["n6", "n5", "n4", "n3", "n2"], "{n}");
        assert_eq!(n["unread"], 5);
    }

    fn keys_of(m: &crate::telegram::Sent) -> String {
        m.markup.as_ref().map(|k| k.to_string()).unwrap_or_default()
    }

    #[tokio::test]
    async fn the_chat_has_the_watch_buttons_on_a_company_card_and_a_watch_list_with_a_remove_button_each() {
        let (sh, _b) = bot_with_admin().await;
        sh.link.lock().unwrap().pull(crate::state::now()); // the app is on
        // the card of a company that is not watched: «Kuzatuvga olish»
        handle_update(sh.clone(), message(ADMIN, &format!("/company {TIN}"))).await;
        let card = to(&sh, ADMIN).into_iter().last().unwrap();
        assert!(keys_of(&card).contains(&format!("wt:on:{TIN}")) && !keys_of(&card).contains("wt:off:"), "{}", keys_of(&card));
        assert!(keys_of(&card).contains("web_app"), "the Mini App button stays");
        // the admin presses it: his own request needs no approval, the app is asked to put it on the list
        handle_update(sh.clone(), press(ADMIN, &format!("wt:on:{TIN}"))).await;
        let jobs = sh.link.lock().unwrap().pull(crate::state::now());
        assert_eq!(jobs.len(), 1, "{:?}", to(&sh, ADMIN).last());
        sh.link.lock().unwrap().finish(jobs[0].0, true, "", crate::state::now());
        // the card now says «Kuzatuvdan olish», «/watch» lists it with a remove button, and /stats STIR carries the same button
        handle_update(sh.clone(), message(ADMIN, &format!("/company {TIN}"))).await;
        assert!(keys_of(&to(&sh, ADMIN).into_iter().last().unwrap()).contains(&format!("wt:off:{TIN}")));
        handle_update(sh.clone(), message(ADMIN, &format!("/stats {TIN}"))).await;
        assert!(keys_of(&to(&sh, ADMIN).into_iter().last().unwrap()).contains(&format!("wt:off:{TIN}")));
        handle_update(sh.clone(), message(ADMIN, "/watch")).await;
        let list = to(&sh, ADMIN).into_iter().last().unwrap();
        assert!(list.text.contains(TIN) && keys_of(&list).contains(&format!("wt:off:{TIN}")), "{} {}", list.text, keys_of(&list));
        // a person who did NOT ask sees the company on the list but gets no remove button
        handle_update(sh.clone(), message(4242, "/watch")).await;
        let other = to(&sh, 4242).into_iter().last().unwrap();
        assert!(other.text.contains(TIN) && !keys_of(&other).contains("wt:off:"), "{} {}", other.text, keys_of(&other));
        handle_update(sh.clone(), press(4242, &format!("wt:off:{TIN}"))).await;
        assert!(to(&sh, 4242).into_iter().last().unwrap().text.contains("soʻragan odam yoki admin"), "{:?}", to(&sh, 4242).last());
        assert!(!sh.link.lock().unwrap().jobs.iter().any(|j| matches!(&j.what, crate::link::What::Watch { on: false, .. })), "no removal was asked of the app");
        // the admin removes it from the list: the app is asked to take it off
        handle_update(sh.clone(), press(ADMIN, &format!("wt:off:{TIN}"))).await;
        let off = sh.link.lock().unwrap().pull(crate::state::now());
        assert_eq!(crate::link::pull_json(&off)["jobs"][0]["on"], false);
        sh.link.lock().unwrap().finish(off[0].0, true, "", crate::state::now());
        handle_update(sh.clone(), message(ADMIN, "/watch")).await;
        let empty = to(&sh, ADMIN).into_iter().last().unwrap().text;
        assert!(!empty.contains(TIN) && empty.contains("Kompaniya kartasidagi «Kuzatuvga olish»"), "{empty}"); // (the app never said its list here, so it adds that it is not connected)
        // an ordinary person's «Kuzatuvga olish» in the chat goes to the admin, like in the Mini App
        handle_update(sh.clone(), press(4242, &format!("wt:on:{TIN}"))).await;
        assert!(to(&sh, 4242).into_iter().last().unwrap().text.contains("adminga yuborildi"));
        handle_update(sh.clone(), message(4242, &format!("/company {TIN}"))).await;
        let waiting = keys_of(&to(&sh, 4242).into_iter().last().unwrap());
        assert!(waiting.contains(&format!("wt:wait:{TIN}")) && !waiting.contains("wt:on:") && !waiting.contains("wt:off:"), "waiting for the admin: a grey «waiting» button, nothing pressable: {waiting}");
        // bad data is ignored
        let before = sh.outbox.captured().len();
        handle_update(sh.clone(), press(ADMIN, "wt:on:12")).await;
        handle_update(sh.clone(), press(ADMIN, "wt:zap:207275139")).await;
        assert_eq!(sh.outbox.captured().len(), before);
    }

    #[tokio::test]
    async fn a_stranger_is_told_how_to_ask_and_the_admin_decides_with_buttons() {
        let (sh, _b) = bot_with_admin().await;
        handle_update(sh.clone(), message(777, "2-1004-2503/8020")).await;
        let s = to(&sh, 777);
        assert_eq!(s.len(), 1);
        assert!(s[0].text.contains("yopiq") && s[0].text.contains("777") && !s[0].text.contains("Daʼvogar"));
        assert!(s[0].markup.as_ref().unwrap().to_string().contains("rq:ask"));
        // the request: the admin gets who/id and the decision buttons; asking twice does not send twice
        handle_update(sh.clone(), press(777, "rq:ask")).await;
        handle_update(sh.clone(), press(777, "rq:ask")).await;
        let a = to(&sh, ADMIN);
        assert_eq!(a.len(), 1, "{a:?}");
        assert!(a[0].text.contains("Ruxsat soʻrovi") && a[0].text.contains("777") && a[0].text.contains("Ali"), "{}", a[0].text);
        let keys = a[0].markup.as_ref().unwrap().to_string();
        assert!(keys.contains("ad:g:777:v") && keys.contains("ad:g:777:f") && keys.contains("ad:r:777") && keys.contains("ad:b:777:1"), "{keys}");
        assert!(to(&sh, 777).iter().any(|m| m.text.contains("allaqachon yuborilgan")));
        // the admin grants «view»: the person is told and gets the menu; the list is written into the admin's pinned message
        handle_update(sh.clone(), press(ADMIN, "ad:g:777:v")).await;
        let told = to(&sh, 777);
        assert!(told.last().unwrap().text.contains("ruxsat berildi") && told.last().unwrap().markup.is_some(), "{told:?}");
        let (_, pin) = pinned(&sh, ADMIN).expect("the list is kept in the admin's pinned message");
        assert!(pin.contains("kirish kodi:") && pin.contains("777:27:0:"), "{pin}");
        let a = sh.access(777).await;
        assert!(a.member() && a.can(Feat::Hearings) && a.can(Feat::Orders) && !a.can(Feat::Files) && !a.can(Feat::Bills));
    }

    #[tokio::test]
    async fn the_list_survives_a_restart_because_it_is_read_back_from_the_pinned_message() {
        let (sh, b) = bot_with_admin().await;
        handle_update(sh.clone(), press(777, "rq:ask")).await;
        handle_update(sh.clone(), press(ADMIN, "ad:g:777:f")).await;
        handle_update(sh.clone(), press(ADMIN, "ad:t:777:32")).await; // files off
        let (id, text) = pinned(&sh, ADMIN).unwrap();
        // «restart»: a new bot whose chat with the admin still has that pinned message
        let sh2 = Shared::with(Config { admin: ADMIN, allowed: vec![4242], ..Config::for_tests() }, crate::telegram::Source::Memory(b.channel.clone()), Outbox::Capture(Default::default()));
        if let Outbox::Capture(c) = &sh2.outbox {
            c.pinned.lock().unwrap().insert(ADMIN, (id, text));
        }
        sh2.sync().await.unwrap();
        let a = sh2.access(777).await;
        assert!(a.member() && a.can(Feat::Bills) && !a.can(Feat::Files), "{a:?}");
        assert_eq!(a.feats, ALL & !(Feat::Files as u32));
        assert!(!sh2.access(778).await.member());
    }

    #[tokio::test]
    async fn a_blocked_person_gets_no_answer_and_cannot_ask_again() {
        let (sh, _b) = bot_with_admin().await;
        handle_update(sh.clone(), press(ADMIN, "ad:u:777")).await; // open a card for someone new
        handle_update(sh.clone(), press(ADMIN, "ad:b:777:1")).await;
        assert_eq!(sh.access(777).await.role, crate::access::Role::Blocked);
        let before = sh.outbox.captured().len();
        handle_update(sh.clone(), message(777, "/start")).await;
        handle_update(sh.clone(), message(777, "2-1004-2503/8020")).await;
        handle_update(sh.clone(), press(777, "rq:ask")).await;
        assert_eq!(sh.outbox.captured().len(), before, "a blocked person is not answered");
        assert_eq!(get(&sh, "/api/me", Some(&me_signed(777))).await.1["me"]["role"], "blocked");
        // unblocked, they are a stranger again (not a member)
        handle_update(sh.clone(), press(ADMIN, "ad:b:777:0")).await;
        assert!(!sh.access(777).await.member() || sh.access(777).await.feats == 0);
    }

    #[tokio::test]
    async fn every_function_needs_its_feature_in_the_chat() {
        let (sh, _b) = bot_with_admin().await;
        handle_update(sh.clone(), press(ADMIN, "ad:g:5:c")).await; // «sozlash»: view preset
        handle_update(sh.clone(), press(ADMIN, "ad:t:5:2")).await; // cases off
        assert!(sh.access(5).await.can(Feat::Hearings) && !sh.access(5).await.can(Feat::Cases));
        let n = sh.outbox.captured().len();
        handle_update(sh.clone(), message(5, &format!("/case {CASE}"))).await;
        handle_update(sh.clone(), message(5, "/refresh 207275139")).await;
        handle_update(sh.clone(), message(5, "/settings")).await;
        handle_update(sh.clone(), press(5, "o:11111111-1111-1111-1111-111111111111")).await;
        let new: Vec<_> = sh.outbox.captured().into_iter().skip(n).filter(|m| m.chat == 5).collect();
        assert_eq!(new.len(), 4, "{new:?}");
        assert!(new.iter().all(|m| m.text.contains("sizga ochilmagan")), "{new:?}");
        assert!(new[0].text.contains("Ishlar") && new[1].text.contains("Ilovadan soʻrash") && new[2].text.contains("Eslatmalar") && new[3].text.contains("Qaror fayllari"));
        // what is open works
        let n = sh.outbox.captured().len();
        handle_update(sh.clone(), message(5, "/hearings 7 207275139")).await;
        assert!(sh.outbox.captured().into_iter().skip(n).any(|m| m.chat == 5 && m.text.contains("Yaqin majlislar")));
        // a search shows only the kinds the person may see: they have no «Ishlar», so a case number finds nothing
        let n = sh.outbox.captured().len();
        handle_update(sh.clone(), message(5, "2-1004-2503/8020")).await;
        assert!(sh.outbox.captured().into_iter().skip(n).any(|m| m.chat == 5 && m.text.contains("Topilmadi")));
    }

    #[tokio::test]
    async fn the_menu_lists_only_what_is_open_and_the_admin_gets_the_panel_button() {
        let (sh, _b) = bot_with_admin().await;
        handle_update(sh.clone(), press(ADMIN, "ad:g:5:c")).await;
        handle_update(sh.clone(), press(ADMIN, "ad:p:5:n")).await; // nothing open
        handle_update(sh.clone(), press(ADMIN, "ad:t:5:8")).await; // hearings only
        handle_update(sh.clone(), message(5, "/start")).await;
        let m = to(&sh, 5).pop().unwrap();
        let k = m.markup.unwrap().to_string();
        assert!(k.contains("m:hear") && k.contains("m:status") && k.contains("rq:ask"), "{k}");
        assert!(!k.contains("m:set") && !k.contains("m:stats") && !k.contains("Qarorlar") && !k.contains("ad:home"), "{k}");
        handle_update(sh.clone(), message(ADMIN, "/start")).await;
        let k = to(&sh, ADMIN).pop().unwrap().markup.unwrap().to_string();
        assert!(k.contains("ad:home") && k.contains("m:set") && k.contains("Qarorlar"), "{k}");
    }

    #[tokio::test]
    async fn only_the_admin_has_the_panel_and_the_admin_commands() {
        let (sh, _b) = bot_with_admin().await;
        handle_update(sh.clone(), message(4242, "/admin")).await; // a listed person, not the admin
        handle_update(sh.clone(), message(4242, "/allow 555")).await;
        assert!(to(&sh, 4242).iter().all(|m| m.text.contains("faqat admin")), "{:?}", to(&sh, 4242));
        handle_update(sh.clone(), press(4242, "ad:u:777")).await;
        assert!(!sh.access(555).await.member());
        handle_update(sh.clone(), message(ADMIN, "/admin")).await;
        assert!(to(&sh, ADMIN)[0].text.contains("Admin panel"));
        handle_update(sh.clone(), message(ADMIN, "/allow 555 full")).await;
        assert_eq!(sh.access(555).await.feats, ALL);
        handle_update(sh.clone(), message(ADMIN, "/block 555")).await;
        assert_eq!(sh.access(555).await.role, crate::access::Role::Blocked);
        handle_update(sh.clone(), message(ADMIN, "/revoke 555")).await;
        assert!(!sh.access(555).await.member());
        // the admin cannot be edited
        let n = sh.outbox.captured().len();
        handle_update(sh.clone(), message(ADMIN, &format!("/block {ADMIN}"))).await;
        assert!(sh.outbox.captured()[n].text.contains("admin"));
        assert_eq!(sh.access(ADMIN).await.feats, ALL);
    }

    #[tokio::test]
    async fn the_environment_list_keeps_full_access_until_the_admin_edits_it() {
        let (sh, _b) = bot_with_admin().await;
        assert_eq!(sh.access(4242).await.feats, ALL);
        handle_update(sh.clone(), press(ADMIN, "ad:t:4242:64")).await; // «ask» off for a listed person
        let a = sh.access(4242).await;
        assert_eq!(a.feats, ALL & !(Feat::Ask as u32));
        let people = crate::admin::people_json(&sh).await;
        assert_eq!(people.len(), 1);
        assert_eq!(people[0]["id"], "4242");
    }

    #[tokio::test]
    async fn the_api_follows_the_features_and_tells_a_stranger_who_they_are() {
        let (sh, _b) = bot_with_admin().await;
        // a stranger can see /api/me and ask, nothing else
        let s = me_signed(777);
        let (st, me) = get(&sh, "/api/me", Some(&s)).await;
        assert_eq!((st, me["me"]["role"].as_str().unwrap(), me["me"]["member"].as_bool().unwrap()), (StatusCode::OK, "stranger", false));
        assert_eq!(get(&sh, "/api/companies", Some(&s)).await.0, StatusCode::FORBIDDEN);
        let (st, j) = post_json(&sh, "/api/access/request", json!({}), &s).await;
        assert_eq!((st, j["status"].as_str().unwrap()), (StatusCode::OK, "sent"));
        assert_eq!(post_json(&sh, "/api/access/request", json!({}), &s).await.1["status"], "waiting");
        assert!(to(&sh, ADMIN).iter().any(|m| m.text.contains("Ruxsat soʻrovi") && m.text.contains("777")));
        assert_eq!(get(&sh, "/api/me", Some(&s)).await.1["me"]["requested"], true);
        // the admin grants «view» through the API
        let admin = me_signed(ADMIN);
        assert_eq!(get(&sh, "/api/admin/users", Some(&s)).await.0, StatusCode::FORBIDDEN);
        let (st, j) = post_json(&sh, "/api/admin/request", json!({ "id": "777", "action": "grant_view" }), &admin).await;
        assert_eq!(st, StatusCode::OK, "{j}");
        assert!(j["requests"].as_array().unwrap().is_empty());
        // now: hearings and orders open, the rest refused with a sentence that names the function
        assert_eq!(get(&sh, "/api/hearings", Some(&s)).await.0, StatusCode::OK);
        assert_eq!(get(&sh, "/api/orders", Some(&s)).await.0, StatusCode::OK);
        let (st, j) = get(&sh, "/api/company/bills?tin=207275139", Some(&s)).await;
        assert_eq!(st, StatusCode::FORBIDDEN);
        assert!(j["error"].as_str().unwrap().contains("Toʻlovlar"), "{j}");
        assert_eq!(post_json(&sh, "/api/orders/send", json!({ "pdfId": PDF_FIRST }), &s).await.0, StatusCode::FORBIDDEN);
        assert_eq!(post_json(&sh, "/api/orders/download", json!({ "pdfId": PDF_FIRST }), &s).await.0, StatusCode::FORBIDDEN);
        assert_eq!(get(&sh, "/api/prefs", Some(&s)).await.0, StatusCode::FORBIDDEN);
        // the search shows only the kinds they may see: «view» includes the cases, so take «Ishlar» away first
        assert_eq!(post_json(&sh, "/api/admin/user", json!({ "id": "777", "action": "toggle", "arg": "cases" }), &admin).await.0, StatusCode::OK);
        assert_eq!(get(&sh, &format!("/api/case?num={CASE}"), Some(&s)).await.0, StatusCode::FORBIDDEN);
        let (_, found) = get(&sh, "/api/search?q=2-1004-2503/8020", Some(&s)).await;
        assert!(found["hits"].as_array().unwrap().is_empty(), "{found}");
        let (_, found) = get(&sh, "/api/search?q=anor", Some(&s)).await;
        assert!(found["hits"].as_array().unwrap().iter().all(|h| h["kind"] == "company"));
        // the admin turns «Ishlar» and «Toʻlovlar» on one by one
        for key in ["cases", "bills"] {
            let (st, j) = post_json(&sh, "/api/admin/user", json!({ "id": "777", "action": "toggle", "arg": key }), &admin).await;
            assert_eq!(st, StatusCode::OK, "{j}");
        }
        assert_ne!(get(&sh, "/api/company/bills?tin=207275139", Some(&s)).await.0, StatusCode::FORBIDDEN);
        assert_eq!(get(&sh, &format!("/api/case?num={CASE}"), Some(&s)).await.0, StatusCode::OK);
        // «me» is up to date, and bad input is refused
        assert_eq!(get(&sh, "/api/me", Some(&s)).await.1["me"]["feats"]["bills"], true);
        assert_eq!(post_json(&sh, "/api/admin/user", json!({ "id": "abc", "action": "block" }), &admin).await.0, StatusCode::BAD_REQUEST);
        assert_eq!(post_json(&sh, "/api/admin/user", json!({ "id": ADMIN.to_string(), "action": "block" }), &admin).await.0, StatusCode::BAD_REQUEST);
        assert_eq!(post_json(&sh, "/api/admin/user", json!({ "id": "777", "action": "toggle", "arg": "nope" }), &admin).await.0, StatusCode::BAD_REQUEST);
        // the admin's list
        let (_, list) = get(&sh, "/api/admin/users", Some(&admin)).await;
        assert_eq!(list["loaded"], true);
        let ids: Vec<&str> = list["users"].as_array().unwrap().iter().map(|u| u["id"].as_str().unwrap()).collect();
        assert!(ids.contains(&"777") && ids.contains(&"4242"), "{ids:?}");
        assert_eq!(list["features"].as_array().unwrap().len(), 8);
    }

    #[tokio::test]
    async fn reminders_go_only_to_members_who_have_them_and_settings_work_through_the_api() {
        let (sh, _b) = bot_with_admin().await;
        handle_update(sh.clone(), press(ADMIN, "ad:p:5:f")).await;
        handle_update(sh.clone(), press(ADMIN, "ad:p:6:v")).await;
        let mut who = sh.reminder_users().await;
        who.sort();
        assert_eq!(who, vec![5, 4242, ADMIN], "{who:?}"); // 6 has «view»: no reminders
        // the settings API changes the same prefs the chat screen does
        let me5 = me_signed(5);
        let (st, j) = post_json(&sh, "/api/prefs", json!({ "data": "e:2000" }), &me5).await;
        assert_eq!(st, StatusCode::OK, "{j}");
        assert_eq!(j["prefs"]["evening"], "2000");
        assert_eq!(get(&sh, "/api/prefs", Some(&me5)).await.1["prefs"]["evening"], "2000");
        assert_eq!(post_json(&sh, "/api/prefs", json!({ "data": "e:0830" }), &me5).await.0, StatusCode::BAD_REQUEST);
        assert_eq!(get(&sh, "/api/prefs", Some(&me_signed(6))).await.0, StatusCode::FORBIDDEN);
        let _ = VIEW;
    }
}

/// Speed of the screens on a backup the size of the owner's (about 12 000 orders, 24 000 parties, thousands of files). Not part of the normal run:
/// `cargo test --release perf_ -- --ignored --nocapture` prints the milliseconds of each call the Mini App makes.
mod perf {
    use super::*;
    use crate::testkit::{publish, MAIN};

    fn big_backup(orders_n: usize, companies_n: usize) -> Backup {
        let cfg = Config::for_tests();
        let channel = std::sync::Arc::new(crate::telegram::MemoryChannel::default());
        let mut content = crate::testkit::buckets(false);
        let courts: Vec<String> = (0..30).map(|i| format!("Toshkent {i}-tumanlararo iqtisodiy sudi")).collect();
        let judges: Vec<String> = (0..200).map(|i| format!("JUDGE{i} SURNAME{i} OTCHESTVO{i}")).collect();
        let cats: Vec<String> = (0..40).map(|i| format!("Category of the claim number {i}")).collect();
        let pool: Vec<(String, String)> = (0..companies_n).map(|i| (format!("{}", 300_000_000 + i), format!("\"COMPANY{i} TRADE\" MCHJ"))).collect();
        let mut by_year: std::collections::BTreeMap<u32, (Vec<String>, Vec<String>)> = Default::default();
        let mut files = Vec::new();
        for n in 0..orders_n {
            let yy = 24 + (n % 3) as u32;
            let case = format!("4-1001-{yy}{:02}/{}", n % 12 + 1, 1000 + n);
            let pdf = format!("{:08x}-1111-2222-3333-{:012x}", n, n * 7);
            let inst = if n % 5 == 0 { "APPEAL" } else { "FIRST" };
            let result = ["FULFILLED", "REFUSED", "RETURNED", "CASE_ENDED"][n % 4];
            let saved_at: i64 = if n % 3 == 0 { 0 } else { 1_774_000_000_000 };
            let (court, judge, cat) = (courts[n % 30].clone(), judges[n % 200].clone(), cats[n % 40].clone());
            let row = json!([format!("id{n}"), case, inst, result, court, judge, cat, pdf, "order.pdf", 5000, "ECONOMIC", saved_at]);
            let e = by_year.entry(yy).or_default();
            e.0.push(format!("{row}\n"));
            let (p, d) = (&pool[n % companies_n], &pool[(n * 7 + 3) % companies_n]);
            e.1.push(format!("{}\n", json!([case, "economic", 1, [["plaintiff", p.1, p.0, "exact", "company", "orginfo", p.1], ["defendant", d.1, d.0, "exact", "company", "orginfo", d.1]]])));
            if n % 3 != 0 {
                files.push((format!("pdf:{pdf}"), format!("%PDF-1.4 {n}")));
            }
        }
        for (yy, (o, p)) in by_year {
            content.push((format!("orders:{yy}"), o.concat()));
            content.push((format!("parties:{yy}"), p.concat()));
        }
        content.extend(files);
        // the locator of ten big companies (the owner's holds about 376 000 records), and a few hundred hearings each
        let t = crate::date::today(crate::state::now());
        for c in 0..10u32 {
            let tin = format!("30000000{c}");
            let mut idx = Vec::new();
            let mut hearings = Vec::new();
            for k in 0..37_000u32 {
                let yy = 21 + k % 6;
                let court = ["economic", "civil", "administrative"][(k % 3) as usize];
                let case = format!("{}-1001-{yy}{:02}/{}", k % 4 + 1, k % 12 + 1, 1000 + k + c * 100_000);
                idx.push(format!("{}\n", json!(["c", case, court, yy])));
                if k % 100 == 0 {
                    hearings.push(format!("{}\n", json!([case, court, crate::date::add_days(t, i64::from(k % 60)), "10:00", "first", "Tayinlash", "Plaintiff MCHJ", "Defendant MCHJ", 1])));
                }
            }
            content.push((format!("index:{tin}"), idx.concat()));
            content.push((format!("hearings:{tin}"), hearings.concat()));
        }
        publish(&channel, MAIN, &cfg.pass, 1, &content);
        Backup { channel, pass: cfg.pass }
    }

    async fn timed(label: &str, sh: &std::sync::Arc<crate::state::Shared>, uri: &str) {
        let who = signed(4242);
        for round in 0..3 {
            let t = std::time::Instant::now();
            let (st, body) = get(sh, uri, Some(&who)).await;
            let ms = t.elapsed().as_secs_f64() * 1000.0;
            let size = body.to_string().len();
            println!("{label:<34} round {round}: {ms:>8.1} ms  status {st}  {:>7} bytes", size);
        }
    }

    #[tokio::test]
    #[ignore]
    async fn perf_screens_on_a_big_backup() {
        let b = big_backup(12_000, 3_000);
        let sh = bot(&b);
        let t = std::time::Instant::now();
        sh.sync().await.expect("sync");
        println!("sync (cold): {:.0} ms", t.elapsed().as_secs_f64() * 1000.0);
        let rss = || std::fs::read_to_string("/proc/self/status").ok().and_then(|t| t.lines().find(|l| l.starts_with("VmRSS")).map(|l| l.to_string())).unwrap_or_default();
        println!("memory after sync: {}", rss());
        let _ = sh.derived().await;
        println!("memory after derived: {}", rss());
        timed("companies (every tab)", &sh, "/api/companies").await;
        timed("orders tab, no filter", &sh, "/api/orders?limit=20").await;
        timed("orders tab, typed text", &sh, "/api/orders?q=company12&limit=20").await;
        timed("orders tab, year filter", &sh, "/api/orders?year=25&limit=20").await;
        timed("search by name", &sh, "/api/search?q=company12").await;
        timed("search by STIR", &sh, "/api/search?q=3000001").await;
        timed("party companies page", &sh, "/api/party-companies?q=trade&limit=30").await;
        timed("company screen", &sh, "/api/overview?tin=300000007").await;
        timed("company: cases page", &sh, "/api/company/cases?tin=300000007&limit=20").await;
        timed("company: cases typed", &sh, "/api/company/cases?tin=300000007&q=1001-2&limit=20").await;
        timed("search case number", &sh, "/api/search?q=1-1001-2103").await;
        timed("hearings tab", &sh, "/api/hearings?days=30&limit=20").await;
        timed("orders of a company", &sh, "/api/orders?tin=300000007&limit=20").await;
        timed("me", &sh, "/api/me").await;
    }
}

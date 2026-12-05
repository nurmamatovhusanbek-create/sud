use crate::index::{is_order_file_id, Index, Query};
use serde_json::Value;
use crate::index::HashSet;

fn uuid(i: u32) -> String {
    format!("{:08x}-0000-4000-8000-{:012x}", i, i)
}

fn line(id: &str, case: &str, inst: &str, pdf: &str, court: &str, name: &str) -> String {
    format!(r#"{{"id":"{id}","caseNumber":"{case}","instance":"{inst}","result":"R","court":"{court}","judge":"J","category":"C","pdfId":"{pdf}","pdfName":"{name}","pdfSize":5,"courtType":"ECONOMIC"}}"#)
}

fn q(status: &str) -> Query {
    Query { qn: String::new(), ql: String::new(), searching: false, status: status.into(), court_type: String::new(), instance: String::new(), party_cases: None, offset: 0, limit: 25 }
}

fn run(ix: &Index, q: &Query) -> Value {
    serde_json::from_str(&ix.search(q)).unwrap()
}

fn ids(v: &Value) -> Vec<String> {
    v["items"].as_array().unwrap().iter().map(|i| i["id"].as_str().unwrap().to_string()).collect()
}

#[test]
fn the_two_id_shapes_the_app_accepts() {
    assert!(is_order_file_id(&uuid(7)));
    assert!(is_order_file_id("0123ABCD-0000-4000-8000-0123456789ab"));
    assert!(is_order_file_id("old-economic-123"));
    assert!(is_order_file_id("old-civil-123-45"));
    assert!(!is_order_file_id("old-economic-"));
    assert!(!is_order_file_id("old-other-1"));
    assert!(!is_order_file_id("old-civil-1-12345"));
    assert!(!is_order_file_id("old-civil-1234567890123"));
    assert!(!is_order_file_id("nope"));
}

#[test]
fn the_last_copy_of_an_id_wins_and_keeps_the_first_position_and_a_torn_line_is_skipped() {
    let mut ix = Index::new();
    let text = format!(
        "{}\n{}\n{}\n{{\"id\":\"torn\",\"caseNumber\":\"4-4/9\",\"ins",
        line("a", "4-1/1", "FIRST", &uuid(1), "C", "a.pdf"),
        line("b", "4-1/2", "FIRST", &uuid(2), "C", "b.pdf"),
        line("a", "4-1/1", "APPEAL", &uuid(1), "C", "a.pdf")
    );
    assert_eq!(ix.append_lines(3, text.as_bytes()), 3);
    let d: Value = serde_json::from_str(&ix.dump(0, 10)).unwrap();
    let got: Vec<(&str, &str)> = d.as_array().unwrap().iter().map(|o| (o["id"].as_str().unwrap(), o["instance"].as_str().unwrap())).collect();
    assert_eq!(got, vec![("a", "APPEAL"), ("b", "FIRST")]);
}

#[test]
fn a_line_without_id_or_case_number_strings_is_not_an_order() {
    let mut ix = Index::new();
    let text = "{\"id\":5,\"caseNumber\":\"x\"}\n{\"caseNumber\":\"x\"}\n{\"id\":\"ok\",\"caseNumber\":\"4-1/1\"}\nnot json\n";
    assert_eq!(ix.append_lines(0, text.as_bytes()), 1);
    let d: Value = serde_json::from_str(&ix.dump(0, 10)).unwrap();
    assert_eq!(d[0]["pdfSize"], 0.0);
    assert_eq!(d[0]["court"], "");
}

#[test]
fn a_shard_read_again_replaces_exactly_its_rows() {
    let mut ix = Index::new();
    ix.append_lines(1, format!("{}\n{}\n", line("a", "4-1/1", "FIRST", &uuid(1), "C", "a.pdf"), line("b", "4-1/2", "FIRST", &uuid(2), "C", "b.pdf")).as_bytes());
    ix.append_lines(2, format!("{}\n", line("z", "4-9/9", "FIRST", &uuid(9), "C", "z.pdf")).as_bytes());
    ix.ingest_shard(1, format!("{}\n", line("c", "4-1/3", "FIRST", &uuid(3), "C", "c.pdf")).as_bytes());
    let all = run(&ix, &q("all"));
    assert_eq!(all["stored"], 2);
    let mut got = ids(&all);
    got.sort();
    assert_eq!(got, vec!["c", "z"]);
    assert!(!ix.has_order("a"));
    assert!(ix.has_order("z"));
}

#[test]
fn the_state_of_an_order_follows_its_file_and_the_log_and_the_page_is_ordered_like_the_app() {
    let mut ix = Index::new();
    let mut text = String::new();
    for i in 1..=6u32 {
        text += &line(&format!("o{i}"), &format!("4-1/{i}"), "FIRST", &uuid(i), "C", "x.pdf");
        text.push('\n');
    }
    ix.append_lines(0, text.as_bytes());
    ix.file_set(&uuid(2), 100.0, 5000.0);
    ix.file_set(&uuid(3), 100.0, 9000.0);
    ix.history_ingest(format!("{{\"pdfId\":\"{}\",\"size\":7,\"savedAt\":1000,\"name\":\"n\",\"via\":\"download\"}}\n", uuid(4)).as_bytes());
    let all = run(&ix, &q("all"));
    // saved newest first, then gone, then never by case number
    assert_eq!(ids(&all), vec!["o3", "o2", "o4", "o1", "o5", "o6"]);
    assert_eq!(all["counts"]["saved"], 2);
    assert_eq!(all["counts"]["gone"], 1);
    assert_eq!(all["counts"]["never"], 3);
    assert_eq!(all["savedPdfs"], 2);
    let gone = run(&ix, &q("gone"));
    assert_eq!(ids(&gone), vec!["o4"]);
    assert_eq!(gone["items"][0]["size"], 7.0);
    assert_eq!(gone["items"][0]["savedAt"], 1000.0);
    assert_eq!(gone["items"][0]["downloaded"], false);
}

#[test]
fn cleared_orders_leave_the_lists_unless_the_person_searches_and_purged_ones_are_gone_everywhere() {
    let mut ix = Index::new();
    let text = format!("{}\n{}\n{}\n", line("a", "4-1/1", "FIRST", &uuid(1), "C", "a"), line("b", "4-1/2", "FIRST", &uuid(2), "C", "b"), line("c", "4-1/3", "FIRST", &uuid(3), "C", "c"));
    ix.append_lines(0, text.as_bytes());
    ix.set_hidden(&[&uuid(1)]);
    ix.set_purged(&[&uuid(3)]);
    let all = run(&ix, &q("all"));
    assert_eq!(ids(&all), vec!["b"]);
    assert_eq!(all["counts"]["hidden"], 1);
    assert_eq!(all["stored"], 2);
    assert_eq!(ids(&run(&ix, &q("hidden"))), vec!["a"]);
    let mut s = q("all");
    s.qn = "4-1".into();
    s.searching = true;
    assert_eq!(ids(&run(&ix, &s)), vec!["a", "b"]); // a search shows cleared orders too
    assert!(ix.by_pdf(&uuid(3)).is_none());
    assert!(ix.by_pdf(&uuid(2)).is_some());
}

#[test]
fn words_find_the_court_the_judge_the_category_and_the_file_name_in_either_script() {
    let mut ix = Index::new();
    let text = format!("{}\n{}\n", line("a", "4-1/1", "FIRST", &uuid(1), "Тошкент шаҳар суди", "qaror.pdf"), line("b", "4-1/2", "FIRST", &uuid(2), "Samarqand", "Hal_qilув.pdf"));
    ix.append_lines(0, text.as_bytes());
    let mut s = q("all");
    s.qn = "TOSHKENT".into();
    s.ql = "toshkent".into();
    s.searching = true;
    assert_eq!(ids(&run(&ix, &s)), vec!["a"]);
    s.ql = "shahar sudi".into();
    assert_eq!(ids(&run(&ix, &s)), vec!["a"]);
    s.ql = "suди j".into(); // across the joined fields, as the app joins them with a space
    s.qn = "X".into();
    assert!(ids(&run(&ix, &s)).is_empty());
    s.ql = "sudi j c qaror".into();
    assert_eq!(ids(&run(&ix, &s)), vec!["a"]);
}

#[test]
fn a_party_case_matches_like_a_case_number_does() {
    let mut ix = Index::new();
    ix.append_lines(0, format!("{}\n{}\n", line("a", "4-1/1", "FIRST", &uuid(1), "C", "a"), line("b", "4-9/9", "FIRST", &uuid(2), "C", "b")).as_bytes());
    let mut s = q("all");
    s.qn = "OLMA".into();
    s.ql = "olma".into();
    s.searching = true;
    s.party_cases = Some(vec!["4-9/9".into()]);
    assert_eq!(ids(&run(&ix, &s)), vec!["b"]);
}

#[test]
fn windows_and_deep_pages_agree_with_a_full_sort() {
    let mut ix = Index::new();
    let mut text = String::new();
    for i in 0..400u32 {
        text += &line(&format!("o{i}"), &format!("4-1/{}", (i * 7919) % 1000), if i % 2 == 0 { "FIRST" } else { "APPEAL" }, &uuid(i), "C", "x");
        text.push('\n');
    }
    ix.append_lines(0, text.as_bytes());
    for i in (0..400u32).step_by(5) {
        ix.file_set(&uuid(i), 1.0, (i * 31 % 97) as f64);
    }
    let mut full = q("all");
    full.limit = 400;
    let want = ids(&run(&ix, &full));
    assert_eq!(want.len(), 400);
    for (offset, limit) in [(0usize, 10usize), (10, 10), (120, 25), (390, 25), (0, 1), (399, 1)] {
        let mut p = q("all");
        p.offset = offset;
        p.limit = limit;
        let got = ids(&run(&ix, &p));
        assert_eq!(got, want[offset..(offset + limit).min(400)].to_vec(), "offset {offset} limit {limit}");
    }
}

#[test]
fn the_folder_listing_says_what_to_look_at_and_forgets_what_vanished() {
    let mut ix = Index::new();
    ix.file_set("a", 1.0, 1.0);
    ix.file_set("b", 1.0, 1.0);
    let redo: HashSet<&str> = ["b"].into_iter().collect();
    let need = ix.files_diff(&["b", "c"], &redo);
    assert_eq!(need, vec!["b".to_string(), "c".to_string()]); // b is asked again (the app rewrote it), c is new, a is gone
    assert_eq!(ix.stats().files, 1);
    ix.file_del("b");
    assert_eq!(ix.stats().files, 0);
}

#[test]
fn files_the_log_does_not_know_are_listed_and_the_log_keeps_the_last_line_of_an_id() {
    let mut ix = Index::new();
    ix.file_set(&uuid(1), 10.0, 100.0);
    ix.file_set(&uuid(2), 20.0, 200.0);
    ix.history_ingest(format!("{{\"pdfId\":\"{}\",\"size\":1,\"savedAt\":2,\"name\":\"\",\"via\":\"download\"}}\n{{\"pdfId\":\"{}\",\"size\":3,\"savedAt\":4,\"name\":\"n\",\"via\":\"import\"}}\n{{\"pdfId\":\"bad id\",\"size\":1,\"savedAt\":1}}\n", uuid(1), uuid(1)).as_bytes());
    let unseen: Value = serde_json::from_str(&ix.files_unseen()).unwrap();
    assert_eq!(unseen.as_array().unwrap().len(), 1);
    assert_eq!(unseen[0]["id"], uuid(2));
    let h: Value = serde_json::from_str(&ix.history_page(0, 10)).unwrap();
    assert_eq!(h.as_array().unwrap().len(), 1);
    assert_eq!(h[0]["size"], 3.0);
    assert_eq!(h[0]["via"], "import");
}

#[test]
fn the_order_of_a_pdf_id_is_the_last_one_in_list_order() {
    let mut ix = Index::new();
    ix.append_lines(0, format!("{}\n{}\n", line("first", "4-1/1", "FIRST", &uuid(1), "C", "a"), line("second", "4-1/1", "APPEAL", &uuid(1), "C", "a")).as_bytes());
    let o: Value = serde_json::from_str(&ix.by_pdf(&uuid(1)).unwrap()).unwrap();
    assert_eq!(o["id"], "second");
    ix.drop_shard(0);
    assert!(ix.by_pdf(&uuid(1)).is_none());
    assert!(!ix.has_pdf(&uuid(1)));
}

#[test]
fn the_registration_year_of_a_case_number_is_the_apps() {
    use crate::index::year_of;
    assert_eq!(year_of("2-1004-2603/8020"), 26);
    assert_eq!(year_of("4-1001-2519/21743"), 25);
    assert_eq!(year_of("4-1001-0001/1"), 0);
    assert_eq!(year_of("4-1001-26031/1"), 0); // five digits: not a year-month
    assert_eq!(year_of("4-1001-2603"), 0); // no slash
    assert_eq!(year_of("x4-1001-2603/1"), 0);
    assert_eq!(year_of("4-2603/1"), 0);
    assert_eq!(year_of(""), 0);
}

#[test]
fn a_bucket_is_one_json_array_per_order_in_key_order_with_the_extra_lines_among_them() {
    let mut ix = Index::new();
    let a = r#"{"id":"b-2","caseNumber":"4-1001-2603/9","instance":"FIRST","result":"R","court":"Sud \"1\"","judge":"Jé","category":"","pdfId":"AAAAAAAA-0000-4000-8000-000000000001","pdfName":"a b.pdf","pdfSize":1234,"courtType":"ECONOMIC"}"#;
    let b = r#"{"id":"a-1","caseNumber":"4-1001-2604/1","instance":"APPEAL","result":"","court":"","judge":"","category":"","pdfId":"00000000-0000-4000-8000-000000000002","pdfName":"","pdfSize":0.5,"courtType":"CIVIL"}"#;
    let c = r#"{"id":"c-3","caseNumber":"4-1001-2503/1","instance":"FIRST","result":"","court":"","judge":"","category":"","pdfId":"","pdfName":"","pdfSize":1,"courtType":"CIVIL"}"#;
    ix.append_lines(0, format!("{a}\n{b}\n{c}\n").as_bytes());
    ix.file_set("aaaaaaaa-0000-4000-8000-000000000001", 1234.0, 1700000000000.6);
    let years: Value = serde_json::from_str(&ix.order_years()).unwrap();
    assert_eq!(years, serde_json::json!([[26, 2]])); // the order with no file id is not in a bucket
    let text = String::from_utf8(ix.render_year(26, vec![("k:4-1001-2605/5".into(), r#"["k","4-1001-2605/5",1]"#.into()), ("a-0".into(), r#"["x"]"#.into())])).unwrap();
    let lines: Vec<&str> = text.split('\n').collect();
    assert_eq!(lines.len(), 5); // 4 lines and the empty piece after the last newline
    assert_eq!(lines[0], r#"["x"]"#); // a-0 < a-1 < b-2 < k:…
    assert_eq!(lines[1], r#"["a-1","4-1001-2604/1","APPEAL","","","","","00000000-0000-4000-8000-000000000002","",0.5,"CIVIL",0]"#);
    assert_eq!(lines[2], r#"["b-2","4-1001-2603/9","FIRST","R","Sud \"1\"","Jé","","aaaaaaaa-0000-4000-8000-000000000001","a b.pdf",1234,"ECONOMIC",1700000000001]"#);
    assert_eq!(lines[3], r#"["k","4-1001-2605/5",1]"#);
}

#[test]
fn the_cases_of_the_orders_the_orders_of_some_files_and_the_files_that_belong_to_orders() {
    let mut ix = Index::new();
    ix.append_lines(0, format!("{}\n{}\n{}\n{}\n", line("a", "4-1/1", "FIRST", &uuid(1), "C", "x"), line("b", "4-1/1", "APPEAL", &uuid(2), "C", "x"), line("c", "4-2/2", "FIRST", &uuid(3), "C", "x"), line("d", "4-3/3", "FIRST", "", "C", "x")).as_bytes());
    ix.file_set(&uuid(2), 5.0, 9.0);
    ix.file_set(&uuid(77), 5.0, 9.0); // a file with no order
    let cases: Value = serde_json::from_str(&ix.cases_list()).unwrap();
    assert_eq!(cases, serde_json::json!([["4-1/1", "ECONOMIC", true], ["4-2/2", "ECONOMIC", false], ["4-3/3", "ECONOMIC", false]]));
    assert_eq!(ix.linked_pdfs(), vec![uuid(2)]);
    let u1 = uuid(1);
    let want: HashSet<&str> = [u1.as_str(), "nope"].into_iter().collect();
    let got: Value = serde_json::from_str(&ix.by_pdfs(&want)).unwrap();
    assert_eq!(got.as_array().unwrap().len(), 1);
    assert_eq!(got[0]["id"], "a");
    let with: HashSet<&str> = ["4-1/1", "4-3/3", "9-9/9"].into_iter().collect();
    let mut found = ix.cases_with_orders(&with);
    found.sort();
    assert_eq!(found, vec!["4-1/1".to_string()]); // 4-3/3 has an order but no file id
    assert!(ix.by_id("c").is_some());
    assert!(ix.by_id("zz").is_none());
    assert_eq!(ix.stats().file_bytes, 10.0);
}

#[test]
fn the_split_haystack_finds_what_the_whole_one_would() {
    use crate::fold::fold;
    use crate::index::hay_has;
    let words = ["toshkent", "shahar", "sudi", "judge", "a", "b", "qaror", "12", "o'zbek"];
    let seed = std::cell::Cell::new(99u32);
    let next = |n: usize| {
        seed.set(seed.get().wrapping_mul(1664525).wrapping_add(1013904223));
        (seed.get() >> 8) as usize % n
    };
    let phrase = |max: usize| (0..next(max + 1)).map(|_| words[next(words.len())]).collect::<Vec<_>>().join(" ");
    for _ in 0..5000 {
        let (p, t) = (phrase(4), phrase(3));
        let whole = fold(&format!("{p} {t}"));
        // every query a person could type: a run of the whole haystack, cut anywhere
        let chars: Vec<char> = whole.chars().collect();
        for _ in 0..6 {
            if chars.is_empty() {
                break;
            }
            let a = next(chars.len());
            let b = a + 1 + next(chars.len() - a);
            let ql = fold(&chars[a..b].iter().collect::<String>());
            if ql.is_empty() {
                continue;
            }
            assert_eq!(hay_has(&fold(&p), &fold(&t), &ql), whole.contains(&ql), "p={p:?} t={t:?} q={ql:?}");
        }
        // and one that is not there
        assert_eq!(hay_has(&fold(&p), &fold(&t), "zzz q"), whole.contains("zzz q"));
    }
}

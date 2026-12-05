use crate::index::{is_order_file_id, Index, Query};
use serde_json::Value;
use std::collections::HashSet;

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

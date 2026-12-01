//! «/orders» with no argument: the downloaded and found court orders as a short list you narrow with three buttons (court type, instance, file) and page through,
//! all in the chat. The state lives in the buttons' own `callback_data` (`of:<court><instance><file>:<offset>`, a few digits), so nothing is kept on the server
//! and an old message still works. The same filters the Mini App's Qarorlar tab has (`orders::Query`).

use crate::orders::{self, Order, Query};
use crate::state::Shared;
use serde_json::{json, Value};
use std::sync::Arc;

/// how many orders one screen lists
pub const PAGE: usize = 6;
const COURTS: [&str; 5] = ["", "economic", "civil", "administrative", "criminal"];
const INSTANCES: [&str; 5] = ["", "first", "appeal", "cassation", "inspection"];
const FILES: [&str; 3] = ["", "saved", "unsaved"];

/// the choices of one screen, each an index into its list (0 = «Hammasi»)
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Pick {
    pub court: usize,
    pub instance: usize,
    pub file: usize,
    pub offset: usize,
}

impl Pick {
    /// `of:<court><instance><file>:<offset>`
    pub fn encode(&self) -> String {
        format!("of:{}{}{}:{}", self.court, self.instance, self.file, self.offset)
    }

    /// reads what `encode` wrote; anything else is `None` (a button from another version is ignored, never trusted)
    pub fn decode(data: &str) -> Option<Pick> {
        let rest = data.strip_prefix("of:")?;
        let (code, off) = rest.split_once(':')?;
        let d: Vec<usize> = code.chars().map(|c| c.to_digit(10).map(|n| n as usize)).collect::<Option<_>>()?;
        let [court, instance, file] = d[..] else { return None };
        if court >= COURTS.len() || instance >= INSTANCES.len() || file >= FILES.len() {
            return None;
        }
        Some(Pick { court, instance, file, offset: off.parse::<usize>().ok().filter(|o| *o < 1_000_000)? })
    }

    pub fn query(&self) -> Query {
        Query {
            court: COURTS[self.court].to_string(),
            instance: INSTANCES[self.instance].to_string(),
            saved: match FILES[self.file] {
                "saved" => Some(true),
                "unsaved" => Some(false),
                _ => None,
            },
            ..Query::default()
        }
    }

    /// a filter changes: the list starts again from its first page
    fn with(&self, court: usize, instance: usize, file: usize) -> Pick {
        Pick { court, instance, file, offset: 0 }
    }
    fn next_court(&self) -> Pick {
        self.with((self.court + 1) % COURTS.len(), self.instance, self.file)
    }
    fn next_instance(&self) -> Pick {
        self.with(self.court, (self.instance + 1) % INSTANCES.len(), self.file)
    }
    fn next_file(&self) -> Pick {
        self.with(self.court, self.instance, (self.file + 1) % FILES.len())
    }

    /// the choices in words, for the heading
    pub fn words(&self) -> String {
        let mut v: Vec<&str> = Vec::new();
        if self.court > 0 {
            v.push(crate::format::court_word(COURTS[self.court]));
        }
        if self.instance > 0 {
            v.push(orders::instance_word(INSTANCES[self.instance]));
        }
        match FILES[self.file] {
            "saved" => v.push("yuklangan"),
            "unsaved" => v.push("yuklanmagan"),
            _ => {}
        }
        if v.is_empty() { "hammasi".to_string() } else { v.join(" · ") }
    }
}

/// the page (`PAGE` orders from `offset`) of the orders this pick leaves, and how many it leaves; the offset is pulled back inside the list
pub fn page_of(all: &[Order], p: &Pick) -> (Vec<Order>, usize, usize) {
    let q = p.query();
    let rows: Vec<&Order> = all.iter().filter(|o| q.matches(o)).collect();
    let total = rows.len();
    let offset = if total == 0 { 0 } else { p.offset.min((total - 1) / PAGE * PAGE) };
    (rows.into_iter().skip(offset).take(PAGE).cloned().collect(), total, offset)
}

fn chip(label: &str, value: &str, data: String) -> Value {
    json!({ "text": format!("{label}: {value}"), "callback_data": data })
}

/// the text and the buttons of one screen
pub fn screen(all: &[Order], p: &Pick) -> (String, Value) {
    let (rows, total, offset) = page_of(all, p);
    let p = Pick { offset, ..*p };
    let pages = if total == 0 { 1 } else { total.div_ceil(PAGE) };
    let mut text = format!("📄 <b>Qarorlar</b> · {}\n<b>{total}</b> ta qaror · sahifa {}/{pages}\n", crate::format::esc(&p.words()), offset / PAGE + 1);
    if rows.is_empty() {
        text.push_str("\nBu filtr boʻyicha qaror yoʻq. Filtrni oʻzgartiring.");
    }
    for (i, o) in rows.iter().enumerate() {
        text.push_str(&format!("\n{}. <code>{}</code> · <b>{}</b>{}\n", offset + i + 1, crate::format::esc(&o.case), orders::instance_word(&o.instance), if o.saved { "" } else { " · ⏳ yuklanmagan" }));
        let who = [o.court.as_str(), o.category.as_str()].iter().filter(|s| !s.is_empty()).map(|s| crate::format::esc(s)).collect::<Vec<_>>().join(" · ");
        if !who.is_empty() {
            text.push_str(&format!("   {who}\n"));
        }
    }
    let mut kb: Vec<Value> = orders::keyboard(&rows, PAGE)["inline_keyboard"].as_array().cloned().unwrap_or_default();
    let mut nav: Vec<Value> = Vec::new();
    if offset > 0 {
        nav.push(json!({ "text": "◀ Oldingi", "callback_data": Pick { offset: offset.saturating_sub(PAGE), ..p }.encode() }));
    }
    if offset + PAGE < total {
        nav.push(json!({ "text": "Keyingi ▶", "callback_data": Pick { offset: offset + PAGE, ..p }.encode() }));
    }
    if !nav.is_empty() {
        kb.push(Value::Array(nav));
    }
    let court = if p.court == 0 { "hammasi" } else { crate::format::court_word(COURTS[p.court]) };
    let inst = if p.instance == 0 { "hammasi" } else { orders::instance_word(INSTANCES[p.instance]) };
    let file = match FILES[p.file] {
        "saved" => "yuklangan",
        "unsaved" => "yuklanmagan",
        _ => "hammasi",
    };
    kb.push(json!([chip("Sud", court, p.next_court().encode()), chip("Instansiya", inst, p.next_instance().encode())]));
    kb.push(json!([chip("Fayl", file, p.next_file().encode())]));
    (text, json!({ "inline_keyboard": kb }))
}

/// send (`edit` = None) or redraw (the message the button was on) the screen for this pick
pub async fn show(sh: &Arc<Shared>, chat: i64, edit: Option<i64>, p: Pick) {
    let all = match sh.orders_all().await {
        Ok(v) => v,
        Err(e) => return sh.outbox.send(chat, &e.message(), None).await,
    };
    let (text, kb) = screen(&all, &p);
    match edit {
        Some(id) => sh.outbox.edit_html(chat, id, &text, Some(kb)).await,
        None => sh.outbox.send_html(chat, &text, Some(kb)).await,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn o(n: usize, court: &str, inst: &str, saved: bool) -> Order {
        Order { id: format!("o{n}"), case: format!("2-1004-2603/{n}"), instance: inst.into(), result: "FULFILLED".into(), court: "Andijon iqtisodiy sudi".into(), judge: "J. J.".into(), category: "Qarz".into(), pdf_id: format!("pdf-{n}"), pdf_name: String::new(), size: 2048, saved, court_type: court.into(), saved_at: i64::from(saved), parties: Vec::new() }
    }

    #[test]
    fn a_pick_survives_its_button_and_a_foreign_one_is_ignored() {
        let p = Pick { court: 2, instance: 3, file: 1, offset: 12 };
        assert_eq!(p.encode(), "of:231:12");
        assert_eq!(Pick::decode(&p.encode()), Some(p));
        for bad in ["of:", "of:23:1", "of:921:0", "of:2a1:0", "of:231:-1", "x:231:0", "of:231:99999999", "of:2310:0"] {
            assert_eq!(Pick::decode(bad), None, "{bad}");
        }
        assert!(p.encode().len() <= 64, "Telegram's limit on callback data");
    }

    #[test]
    fn the_choices_narrow_the_list_and_change_of_filter_starts_from_the_first_page() {
        let all: Vec<Order> = (0..20).map(|n| o(n, if n % 2 == 0 { "ECONOMIC" } else { "CIVIL" }, if n % 3 == 0 { "FIRST" } else { "APPEAL" }, n % 5 != 0)).collect();
        let (_, total, _) = page_of(&all, &Pick::default());
        assert_eq!(total, 20);
        assert_eq!(page_of(&all, &Pick { court: 1, ..Pick::default() }).1, 10);
        assert_eq!(page_of(&all, &Pick { court: 1, instance: 1, ..Pick::default() }).1, 4); // economic and first: 0, 6, 12, 18
        assert_eq!(page_of(&all, &Pick { file: 2, ..Pick::default() }).1, 4); // not downloaded: 0, 5, 10, 15
        let p = Pick { offset: 12, ..Pick::default() };
        assert_eq!(p.next_court().offset, 0);
        assert_eq!(p.next_file().offset, 0);
        // an offset past the end is pulled back to the last page
        assert_eq!(page_of(&all, &Pick { offset: 500, ..Pick::default() }).2, 18);
    }

    #[test]
    fn the_screen_lists_a_page_with_a_button_per_order_paging_and_the_three_filter_buttons() {
        let all: Vec<Order> = (0..14).map(|n| o(n, "ECONOMIC", "FIRST", n != 3)).collect();
        let (text, kb) = screen(&all, &Pick::default());
        assert!(text.contains("<b>14</b> ta qaror") && text.contains("sahifa 1/3") && text.contains("1. <code>2-1004-2603/0</code>") && text.contains("yuklanmagan"), "{text}");
        assert!(!text.contains("2-1004-2603/6"), "only a page of six");
        let rows = kb["inline_keyboard"].as_array().unwrap();
        let data = |r: &Value| r.as_array().unwrap().iter().filter_map(|b| b["callback_data"].as_str().map(str::to_string)).collect::<Vec<_>>();
        assert!(data(&rows[0])[0].starts_with("o:") && data(&rows[3])[0].starts_with("d:"), "a PDF button for a downloaded order, «yuklash» for the other");
        let nav = data(&rows[6]);
        assert_eq!(nav, vec!["of:000:6".to_string()], "the first page has only «Keyingi»");
        let last = screen(&all, &Pick { offset: 12, ..Pick::default() }).1;
        assert!(last["inline_keyboard"].as_array().unwrap().iter().any(|r| data(r) == vec!["of:000:6".to_string()]), "the last page has only «Oldingi»");
        let chips: Vec<String> = rows[rows.len() - 2..].iter().flat_map(data).collect();
        assert_eq!(chips, vec!["of:100:0", "of:010:0", "of:001:0"]);
        for r in rows {
            for d in data(r) {
                assert!(d.len() <= 64, "{d}");
            }
        }
    }

    #[test]
    fn an_empty_choice_says_so_and_keeps_the_filter_buttons() {
        let (text, kb) = screen(&[], &Pick { court: 4, ..Pick::default() });
        assert!(text.contains("Jinoyat") && text.contains("qaror yoʻq") && text.contains("sahifa 1/1"), "{text}");
        assert_eq!(kb["inline_keyboard"].as_array().unwrap().len(), 2);
    }
}

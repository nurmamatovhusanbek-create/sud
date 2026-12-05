//! A list of orders as a CSV file Excel opens correctly: UTF-8 with a byte-order mark, `;` between cells (the list separator of Uzbek and Russian Windows), `"` around a
//! cell that needs it. A cell that would be read as a formula (`=`, `+`, `-` before a letter, `@`) gets a leading `'`, so a party name can never run in the sheet.

use crate::orders::{self, Order};

/// the most rows one file holds (a list longer than this is cut, and the person is told)
pub const MAX_ROWS: usize = 50_000;

const HEAD: [&str; 12] = ["Ish raqami", "Instansiya", "Natija", "Sud", "Sudya", "Turkum", "Daʼvogar", "Daʼvogar STIR", "Javobgar", "Javobgar STIR", "Fayl", "Hajmi"];

fn cell(s: &str) -> String {
    let t = s.trim();
    let risky = t.starts_with(['=', '+', '@', '\t', '\r']) || (t.starts_with('-') && !t.chars().nth(1).is_some_and(|c| c.is_ascii_digit()));
    let t = if risky { format!("'{t}") } else { t.to_string() };
    if t.contains([';', '"', '\n', '\r']) {
        format!("\"{}\"", t.replace('"', "\"\""))
    } else {
        t
    }
}

fn party_cells(o: &Order, role: &str) -> [String; 2] {
    let of: Vec<_> = o.parties.iter().filter(|p| p.role == role).collect();
    [
        of.iter().map(|p| p.name.trim()).filter(|n| !n.is_empty()).collect::<Vec<_>>().join(" | "),
        of.iter().filter(|p| !p.tin.is_empty() && orders::is_sure(&p.conf)).map(|p| p.tin.as_str()).collect::<Vec<_>>().join(" | "),
    ]
}

/// the file's bytes and how many rows it holds; `orders` past `MAX_ROWS` are left out
pub fn orders_csv<'a>(rows: impl Iterator<Item = &'a Order>) -> (Vec<u8>, usize) {
    let mut out = String::from('\u{feff}');
    out.push_str(&HEAD.iter().map(|h| cell(h)).collect::<Vec<_>>().join(";"));
    out.push_str("\r\n");
    let mut n = 0;
    for o in rows.take(MAX_ROWS) {
        let [p, ptin] = party_cells(o, "plaintiff");
        let [d, dtin] = party_cells(o, "defendant");
        let line = [
            cell(&o.case),
            cell(orders::instance_word(&o.instance)),
            cell(&orders::result_word(&o.result)),
            cell(&o.court),
            cell(&o.judge),
            cell(&o.category),
            cell(&p),
            cell(&ptin),
            cell(&d),
            cell(&dtin),
            cell(if o.saved { "yuklangan" } else { "yuklanmagan" }),
            cell(&if o.saved { orders::size_label(o.size) } else { String::new() }),
        ];
        out.push_str(&line.join(";"));
        out.push_str("\r\n");
        n += 1;
    }
    (out.into_bytes(), n)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::orders::Party;

    fn order(case: &str, name: &str, saved: bool) -> Order {
        Order {
            id: "i".into(),
            case: case.into(),
            instance: "FIRST".into(),
            result: "REFUSED".into(),
            court: "Toshkent sudi".into(),
            judge: "Karimov A.".into(),
            category: "Qarz; ijara".into(),
            pdf_id: "p".into(),
            pdf_name: String::new(),
            size: 2048,
            saved,
            court_type: "ECONOMIC".into(),
            saved_at: 0,
            parties: std::sync::Arc::new(vec![
                Party { role: "plaintiff".into(), name: name.into(), tin: "200000001".into(), conf: "exact".into(), kind: "company".into() },
                Party { role: "defendant".into(), name: "B \"MCHJ\"".into(), tin: "300000001".into(), conf: "partial".into(), kind: "company".into() },
            ]),
        }
    }

    #[test]
    fn a_file_has_a_mark_a_header_and_one_line_per_order_with_cells_quoted_where_needed() {
        let rows = [order("4-1001-2601/1", "A MCHJ", true), order("4-1001-2601/2", "A MCHJ", false)];
        let (bytes, n) = orders_csv(rows.iter());
        assert_eq!(n, 2);
        let text = String::from_utf8(bytes).unwrap();
        assert!(text.starts_with('\u{feff}'));
        let lines: Vec<&str> = text.trim_end().split("\r\n").collect();
        assert_eq!(lines.len(), 3);
        assert!(lines[0].contains("Ish raqami;Instansiya"));
        // the semicolon in the category and the quotes in the name are escaped; a weak STIR (a guess) is not given as one
        assert_eq!(lines[1], "4-1001-2601/1;Birinchi instansiya;Rad etildi;Toshkent sudi;Karimov A.;\"Qarz; ijara\";A MCHJ;200000001;\"B \"\"MCHJ\"\"\";;yuklangan;2 KB");
        assert!(lines[2].ends_with(";yuklanmagan;"));
    }

    #[test]
    fn a_cell_that_would_run_as_a_formula_is_defused_and_a_negative_number_is_left_alone() {
        assert_eq!(cell("=SUM(A1)"), "'=SUM(A1)");
        assert_eq!(cell("+998"), "'+998");
        assert_eq!(cell("@x"), "'@x");
        assert_eq!(cell("-cmd"), "'-cmd");
        assert_eq!(cell("-5"), "-5");
        assert_eq!(cell("4-1001-2601/1"), "4-1001-2601/1");
        assert_eq!(cell("  plain  "), "plain");
    }

    #[test]
    fn an_empty_list_is_just_the_header_and_a_long_one_is_cut() {
        assert_eq!(orders_csv([].iter()).1, 0);
        let one = order("4-1001-2601/1", "A", true);
        let (_, n) = orders_csv(std::iter::repeat(&one).take(MAX_ROWS + 5));
        assert_eq!(n, MAX_ROWS);
    }
}

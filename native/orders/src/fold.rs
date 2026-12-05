//! The text rules the search shares with the app: `fold` of `src/core/public-orders.ts` (`uzCyrToLat` of `src/core/translit.ts`, lower case, one kind of apostrophe, one
//! kind of space). The haystack of an order is folded HERE, once, when the order is read; the query is folded by the app and arrives ready.

fn is_cyr(c: char) -> bool {
    ('\u{0400}'..='\u{04FF}').contains(&c)
}

fn lookalike(c: char) -> Option<char> {
    Some(match c {
        'А' => 'A', 'В' => 'B', 'С' => 'C', 'Е' => 'E', 'Н' => 'H', 'К' => 'K', 'М' => 'M', 'О' => 'O', 'Р' => 'P', 'Т' => 'T', 'Х' => 'X', 'У' => 'Y', 'І' => 'I',
        'а' => 'a', 'с' => 'c', 'е' => 'e', 'о' => 'o', 'р' => 'p', 'х' => 'x', 'у' => 'y', 'і' => 'i',
        _ => return None,
    })
}

fn map(lo: char) -> Option<&'static str> {
    Some(match lo {
        'а' => "a", 'б' => "b", 'в' => "v", 'г' => "g", 'д' => "d", 'ж' => "j", 'з' => "z", 'и' => "i", 'й' => "y", 'к' => "k", 'л' => "l", 'м' => "m",
        'н' => "n", 'о' => "o", 'п' => "p", 'р' => "r", 'с' => "s", 'т' => "t", 'у' => "u", 'ф' => "f", 'х' => "x", 'ч' => "ch", 'ш' => "sh", 'э' => "e",
        'ў' => "oʻ", 'қ' => "q", 'ғ' => "gʻ", 'ҳ' => "h", 'ё' => "yo", 'ю' => "yu", 'я' => "ya", 'ц' => "ts", 'ъ' => "ʼ", 'ь' => "",
        _ => return None,
    })
}

/// JS `String.prototype.toLowerCase` of one character (the first char of the result, as the app's `low` is used only for lookups)
fn lower(c: char) -> char {
    let mut it = c.to_lowercase();
    match (it.next(), it.next()) {
        (Some(l), None) => l,
        _ => c, // a character whose lower case is several (İ): the app's table has no entry for it either
    }
}

fn upper_is_same(c: char) -> bool {
    let mut it = c.to_uppercase();
    matches!((it.next(), it.next()), (Some(u), None) if u == c)
}

/// the app's `isUpper`: its own upper case, and not its own lower case
fn is_upper(c: char) -> bool {
    upper_is_same(c) && lower(c) != c
}

/// the app's `isLetter`: lower case differs from upper case
fn is_letter(c: char) -> bool {
    let mut u = c.to_uppercase();
    let up = (u.next(), u.next());
    let uc = if let (Some(x), None) = up { x } else { c };
    lower(c) != uc
}

/// the app's `\p{L}`: a letter (the general category L); `is_alphabetic` is the closest the standard library has
fn is_l(c: char) -> bool {
    c.is_alphabetic() && !c.is_numeric()
}

fn fold_lookalikes(text: &str) -> String {
    let cs: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < cs.len() {
        if !is_l(cs[i]) {
            out.push(cs[i]);
            i += 1;
            continue;
        }
        let mut j = i;
        while j < cs.len() && is_l(cs[j]) {
            j += 1;
        }
        let word = &cs[i..j];
        let latin = word.iter().any(|c| c.is_ascii_alphabetic());
        let cyr = word.iter().any(|&c| is_cyr(c));
        for &c in word {
            out.push(if latin && cyr && is_cyr(c) { lookalike(c).unwrap_or(c) } else { c });
        }
        i = j;
    }
    out
}

fn transliterate(text: &str) -> String {
    let cs: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len() + text.len() / 4);
    for (i, &ch) in cs.iter().enumerate() {
        let lo = lower(ch);
        let mut lat: String = if lo == 'е' {
            let ye = if i == 0 {
                true
            } else {
                let p = lower(cs[i - 1]);
                !(is_cyr(p) || p.is_ascii_alphabetic()) || "аеёиоуэюяъь".contains(p)
            };
            (if ye { "ye" } else { "e" }).to_string()
        } else if let Some(m) = map(lo) {
            let mut m = m.to_string();
            if lo == 'с' && cs.get(i + 1).map(|c| lower(*c)) == Some('ҳ') {
                m.push('ʼ');
            }
            m
        } else {
            out.push(ch);
            continue;
        };
        if ch != lo {
            let next = cs.get(i + 1).copied();
            let prev = if i > 0 { Some(cs[i - 1]) } else { None };
            let word_upper = next.is_some_and(is_upper) || (prev.is_some_and(is_upper) && !next.is_some_and(is_letter));
            lat = if word_upper {
                lat.to_uppercase()
            } else {
                let mut it = lat.chars();
                it.next().map(|f| f.to_uppercase().collect::<String>() + it.as_str()).unwrap_or_default()
            };
        }
        out.push_str(&lat);
    }
    out
}

/// JS `\s` (and what `trim` removes)
pub fn is_js_space(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\u{0B}' | '\u{0C}' | '\r' | ' ' | '\u{A0}' | '\u{1680}' | '\u{2000}'..='\u{200A}' | '\u{2028}' | '\u{2029}' | '\u{202F}' | '\u{205F}' | '\u{3000}' | '\u{FEFF}')
}

/// `fold` of the app: Cyrillic → Latin, lower case, one kind of apostrophe, runs of white space → one space, trimmed.
/// (The app also writes `MCHJ` as `MChJ` after transliterating; that is lost in the lower case, so it is not done here.)
pub fn fold(s: &str) -> String {
    // the usual case (a Latin court, judge, category and file name): one pass, one allocation
    if s.is_ascii() {
        let mut out = String::with_capacity(s.len());
        let mut pending_space = false;
        for &b in s.as_bytes() {
            if matches!(b, b'\t' | b'\n' | 0x0B | 0x0C | b'\r' | b' ') {
                pending_space = true;
                continue;
            }
            if pending_space && !out.is_empty() {
                out.push(' ');
            }
            pending_space = false;
            out.push(match b {
                b'`' => '\'',
                b'A'..=b'Z' => (b + 32) as char,
                _ => b as char,
            });
        }
        return out;
    }
    fold_general(s)
}

/// the general path (any script); the ASCII path above must give the same for ASCII text
pub fn fold_general(s: &str) -> String {
    let latin = if s.chars().any(is_cyr) { transliterate(&fold_lookalikes(s)) } else { s.to_string() };
    let lowered = latin.to_lowercase();
    let mut out = String::with_capacity(lowered.len());
    let mut pending_space = false;
    for c in lowered.chars() {
        if is_js_space(c) {
            pending_space = true;
            continue;
        }
        if pending_space && !out.is_empty() {
            out.push(' ');
        }
        pending_space = false;
        out.push(match c {
            '\u{02BB}' | '\u{02BC}' | '\u{2019}' | '\u{2018}' | '`' | '\u{00B4}' => '\'',
            _ => c,
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_text_is_lower_cased_and_tidied() {
        assert_eq!(fold("  Toshkent   Shahar\tSUDI "), "toshkent shahar sudi");
        assert_eq!(fold("Oʻzbekiston Gʻafur"), "o'zbekiston g'afur");
        assert_eq!(fold("a\u{A0}b\u{FEFF}c"), "a b c");
    }

    #[test]
    fn the_ascii_path_and_the_general_path_agree() {
        let alphabet: Vec<char> = (0u8..128).map(|b| b as char).collect();
        let mut seed: u32 = 12345;
        let mut next = || {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            (seed >> 8) as usize
        };
        for _ in 0..20000 {
            let n = next() % 16;
            let s: String = (0..n).map(|_| alphabet[next() % alphabet.len()]).collect();
            assert_eq!(fold(&s), fold_general(&s), "{s:?}");
        }
    }

    #[test]
    fn cyrillic_meets_latin() {
        assert_eq!(fold("Тошкент шаҳар иқтисодий суди"), "toshkent shahar iqtisodiy sudi");
        assert_eq!(fold("ЎЗБЕКИСТОН"), "o'zbekiston");
        assert_eq!(fold("Евгений Ёлкин"), "yevgeniy yolkin");
    }

    #[test]
    fn a_word_that_mixes_the_scripts_keeps_its_latin_look_alikes() {
        assert_eq!(fold("Вiznesni Rivоjlantirish Bаnki"), "biznesni rivojlantirish banki");
    }
}

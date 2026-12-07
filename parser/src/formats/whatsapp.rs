//! WhatsApp "Export chat" (without media): .txt, or the .zip that wraps it.
//!
//! Android: `12/1/24, 9:02 PM - Name: text`
//! iOS:     `[01/12/2024, 21:02:11] Name: text`
//! Lines that don't start a message are continuations of the previous one.
//! System lines (no author, or iOS text starting with an invisible LRM) end the current message.

use std::io::Read;
use std::path::Path;
use std::sync::LazyLock;

use anyhow::{Context, Result};
use regex::Regex;

use crate::clean::{clean_text, normalise_newlines};
use crate::message::Message;

static ANDROID: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(\d{1,4}[./-]\d{1,2}[./-]\d{1,4}),? (\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?(?:[\s\u{202f}]?([AaPp])\.?\s?[Mm]\.?)? [-–] (.*)$").unwrap()
});
static IOS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^\[(\d{1,4}[./-]\d{1,2}[./-]\d{1,4}),? (\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?(?:[\s\u{202f}]?([AaPp])\.?\s?[Mm]\.?)?\] (.*)$").unwrap()
});

#[derive(Clone, Copy, PartialEq, Debug)]
enum Flavor {
    Android,
    Ios,
}

struct Entry {
    date: [u32; 3],
    date_digits: [usize; 3],
    hour: u32,
    min: u32,
    sec: u32,
    ampm: Option<char>,
    author: Option<String>,
    text: String,
}

fn strip_line_marks(line: &str) -> &str {
    line.trim_start_matches(['\u{200e}', '\u{200f}', '\u{feff}'])
}

/// True when the text looks like a WhatsApp export (one of the first lines starts a message).
pub fn looks_like(text: &str) -> bool {
    text.lines()
        .filter(|l| !l.trim().is_empty())
        .take(5)
        .any(|l| {
            let l = strip_line_marks(l);
            ANDROID.is_match(l) || IOS.is_match(l)
        })
}

fn split_date(s: &str) -> ([u32; 3], [usize; 3]) {
    let mut out = [0u32; 3];
    let mut digits = [0usize; 3];
    for (i, p) in s.split(['/', '.', '-']).take(3).enumerate() {
        out[i] = p.parse().unwrap_or(0);
        digits[i] = p.len();
    }
    (out, digits)
}

/// Parse the text of one exported chat.
pub fn parse_text(raw: &str, chat: &str) -> Vec<Message> {
    let text = normalise_newlines(raw);
    let mut entries: Vec<Entry> = Vec::new();
    let mut flavor_votes = (0usize, 0usize);
    // After a system line, continuation lines belong to nothing.
    let mut open = false;

    for line in text.lines() {
        let l = strip_line_marks(line);
        let caps = if let Some(c) = IOS.captures(l) {
            flavor_votes.1 += 1;
            Some((c, Flavor::Ios))
        } else if let Some(c) = ANDROID.captures(l) {
            flavor_votes.0 += 1;
            Some((c, Flavor::Android))
        } else {
            None
        };
        match caps {
            Some((c, flavor)) => {
                let (date, date_digits) = split_date(&c[1]);
                let body = c.get(6).map(|m| m.as_str()).unwrap_or("");
                let (author, msg) = split_author(body, flavor);
                open = author.is_some();
                entries.push(Entry {
                    date,
                    date_digits,
                    hour: c[2].parse().unwrap_or(0),
                    min: c[3].parse().unwrap_or(0),
                    sec: c.get(4).and_then(|m| m.as_str().parse().ok()).unwrap_or(0),
                    ampm: c.get(5).and_then(|m| m.as_str().chars().next()).map(|ch| ch.to_ascii_lowercase()),
                    author,
                    text: msg,
                });
            }
            None => {
                if open {
                    if let Some(last) = entries.last_mut() {
                        last.text.push('\n');
                        last.text.push_str(line);
                    }
                }
            }
        }
    }

    let flavor = if flavor_votes.1 > flavor_votes.0 { Flavor::Ios } else { Flavor::Android };
    let order = date_order(&entries, flavor);

    entries
        .into_iter()
        .filter_map(|e| {
            let author = e.author.clone()?;
            let text = clean_text(&e.text)?;
            let ts = to_iso(&e, order);
            Some(Message::export(ts, author.trim(), text, chat))
        })
        .collect()
}

/// Split "Name: text". Returns (None, body) for system lines.
fn split_author(body: &str, flavor: Flavor) -> (Option<String>, String) {
    let Some(idx) = body.find(": ") else {
        return (None, body.to_string());
    };
    let author = &body[..idx];
    let text = &body[idx + 2..];
    if author.is_empty() || author.chars().count() > 60 || author.contains('"') || author.contains('“') {
        return (None, body.to_string());
    }
    // iOS marks system notices and media placeholders with a leading LRM.
    if flavor == Flavor::Ios && text.starts_with('\u{200e}') {
        return (None, body.to_string());
    }
    (Some(author.to_string()), text.to_string())
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Order {
    Dmy,
    Mdy,
    Ymd,
}

fn date_order(entries: &[Entry], flavor: Flavor) -> Order {
    if entries.iter().any(|e| e.date_digits[0] == 4) {
        return Order::Ymd;
    }
    if entries.iter().any(|e| e.date[0] > 12) {
        return Order::Dmy;
    }
    if entries.iter().any(|e| e.date[1] > 12) {
        return Order::Mdy;
    }
    match flavor {
        Flavor::Android => Order::Mdy,
        Flavor::Ios => Order::Dmy,
    }
}

fn to_iso(e: &Entry, order: Order) -> Option<String> {
    let (y, m, d) = match order {
        Order::Dmy => (e.date[2], e.date[1], e.date[0]),
        Order::Mdy => (e.date[2], e.date[0], e.date[1]),
        Order::Ymd => (e.date[0], e.date[1], e.date[2]),
    };
    let y = if y < 100 { 2000 + y } else { y };
    let mut h = e.hour;
    match e.ampm {
        Some('p') if h < 12 => h += 12,
        Some('a') if h == 12 => h = 0,
        _ => {}
    }
    if m == 0 || m > 12 || d == 0 || d > 31 || h > 23 || e.min > 59 {
        return None;
    }
    Some(format!("{y:04}-{m:02}-{d:02}T{h:02}:{:02}:{:02}", e.min, e.sec))
}

/// Chat label from a file name: "WhatsApp Chat with Sam.txt" -> "Sam".
pub fn chat_name(path: &Path) -> String {
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("whatsapp");
    for prefix in ["WhatsApp Chat with ", "WhatsApp Chat - ", "WhatsApp Chat — "] {
        if let Some(rest) = stem.strip_prefix(prefix) {
            return rest.to_string();
        }
    }
    stem.to_string()
}

pub fn parse_file(path: &Path) -> Result<Vec<Message>> {
    let bytes = std::fs::read(path).with_context(|| format!("reading {}", path.display()))?;
    let text = String::from_utf8_lossy(&bytes);
    Ok(parse_text(&text, &chat_name(path)))
}

/// Read the chat .txt straight out of a WhatsApp .zip export, without unpacking it to disk.
pub fn parse_zip(path: &Path) -> Result<Option<Vec<Message>>> {
    let file = std::fs::File::open(path).with_context(|| format!("opening {}", path.display()))?;
    let mut zip = zip::ZipArchive::new(file).with_context(|| format!("reading zip {}", path.display()))?;
    let chat = chat_name(path);
    let mut out = Vec::new();
    let mut found = false;
    for i in 0..zip.len() {
        let mut f = zip.by_index(i)?;
        if !f.is_file() || !f.name().to_lowercase().ends_with(".txt") {
            continue;
        }
        let mut text = String::new();
        let mut buf = Vec::new();
        f.read_to_end(&mut buf)?;
        text.push_str(&String::from_utf8_lossy(&buf));
        if looks_like(&text) {
            found = true;
            out.extend(parse_text(&text, &chat));
        }
    }
    Ok(found.then_some(out))
}

//! imessage-exporter `-f txt` output.
//!
//! ```text
//! May 02, 2023  4:46:42 PM (Read by them after 1 minute)
//! +15555550123
//! message text, possibly
//! over several lines
//! ```
//! Attachments show up as file paths and tapbacks as `Loved “...”` blocks or a trailing `Tapbacks:` list; both are skipped.

use std::path::Path;
use std::sync::LazyLock;

use anyhow::{Context, Result};
use regex::Regex;

use crate::clean::{clean_text, normalise_newlines};
use crate::message::Message;

static HEADER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^([A-Z][a-z]{2}) (\d{1,2}), (\d{4})\s+(\d{1,2}):(\d{2}):(\d{2}) ([AP]M)\b").unwrap()
});

const TAPBACKS: &[&str] =
    &["Loved ", "Liked ", "Disliked ", "Laughed at ", "Emphasized ", "Questioned ", "Removed a "];

const META_LINES: &[&str] = &[
    "This message responded to an earlier message.",
    "This message was unsent.",
];

pub fn looks_like(text: &str) -> bool {
    text.lines().find(|l| !l.trim().is_empty()).map(|l| HEADER.is_match(l.trim_start_matches('\u{feff}'))).unwrap_or(false)
}

fn month(m: &str) -> u32 {
    match m {
        "Jan" => 1, "Feb" => 2, "Mar" => 3, "Apr" => 4, "May" => 5, "Jun" => 6,
        "Jul" => 7, "Aug" => 8, "Sep" => 9, "Oct" => 10, "Nov" => 11, "Dec" => 12,
        _ => 0,
    }
}

fn is_attachment_line(l: &str) -> bool {
    let t = l.trim();
    if t.contains("/Library/Messages/Attachments/") {
        return true;
    }
    !t.is_empty()
        && !t.contains(' ')
        && (t.starts_with('/') || t.starts_with("~/") || t.to_lowercase().contains("attachments/"))
}

fn is_tapback(text: &str) -> bool {
    TAPBACKS.iter().any(|p| {
        text.strip_prefix(p)
            .map(|rest| rest.starts_with('“') || rest.starts_with('"') || rest.starts_with("an image") || rest.starts_with("a "))
            .unwrap_or(false)
    })
}

pub fn parse_text(raw: &str, chat: &str) -> Vec<Message> {
    let text = normalise_newlines(raw);
    let lines: Vec<&str> = text.lines().collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < lines.len() {
        let Some(c) = HEADER.captures(lines[i]) else {
            i += 1;
            continue;
        };
        let mut h: u32 = c[4].parse().unwrap_or(0);
        if &c[7] == "PM" && h < 12 {
            h += 12;
        } else if &c[7] == "AM" && h == 12 {
            h = 0;
        }
        let ts = format!("{}-{:02}-{:02}T{:02}:{}:{}", &c[3], month(&c[1]), c[2].parse::<u32>().unwrap_or(0), h, &c[5], &c[6]);
        let sender = lines.get(i + 1).map(|s| s.trim().to_string()).unwrap_or_default();
        let mut j = i + 2;
        let mut body: Vec<&str> = Vec::new();
        let mut in_tapbacks = false;
        while j < lines.len() && !HEADER.is_match(lines[j]) {
            let l = lines[j];
            if l.trim() == "Tapbacks:" {
                in_tapbacks = true;
            }
            if !in_tapbacks && !is_attachment_line(l) && !META_LINES.contains(&l.trim()) {
                body.push(l);
            }
            j += 1;
        }
        i = j;
        if sender.is_empty() {
            continue;
        }
        let joined = body.join("\n");
        let Some(clean) = clean_text(&joined) else { continue };
        if is_tapback(&clean) {
            continue;
        }
        out.push(Message::export(Some(ts), sender, clean, chat));
    }
    out
}

pub fn parse_file(path: &Path) -> Result<Vec<Message>> {
    let bytes = std::fs::read(path).with_context(|| format!("reading {}", path.display()))?;
    let chat = path.file_stem().and_then(|s| s.to_str()).unwrap_or("imessage").to_string();
    Ok(parse_text(&String::from_utf8_lossy(&bytes), &chat))
}

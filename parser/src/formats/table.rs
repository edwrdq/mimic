//! Any CSV or JSONL with a timestamp, author and text, matched loosely by column name.

use std::io::{BufRead, BufReader};
use std::path::Path;

use anyhow::{bail, Context, Result};
use serde_json::{Map, Value};

use crate::clean::{clean_text, normalise_ts};
use crate::message::{Message, Source};

const TS: &[&str] = &["ts", "timestamp", "date", "datetime", "time", "sent_at", "created_at", "sent"];
const AUTHOR: &[&str] = &["author", "from", "sender", "name", "user", "username", "speaker"];
const TEXT: &[&str] = &["text", "content", "message", "body", "contents", "msg"];
const CHAT: &[&str] = &["chat", "conversation", "channel", "thread", "room"];

fn find(headers: &[String], names: &[&str]) -> Option<usize> {
    // first by exact (case-insensitive) name in priority order
    for n in names {
        if let Some(i) = headers.iter().position(|h| h.trim().eq_ignore_ascii_case(n)) {
            return Some(i);
        }
    }
    None
}

fn stem(path: &Path) -> String {
    path.file_stem().and_then(|s| s.to_str()).unwrap_or("chat").to_string()
}

pub fn parse_csv(path: &Path) -> Result<Vec<Message>> {
    let bytes = std::fs::read(path).with_context(|| format!("reading {}", path.display()))?;
    let data = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&bytes);
    let mut rdr = csv::ReaderBuilder::new().flexible(true).from_reader(data);
    let headers: Vec<String> = rdr.headers()?.iter().map(|s| s.to_string()).collect();
    let (Some(a), Some(t)) = (find(&headers, AUTHOR), find(&headers, TEXT)) else {
        bail!("{}: needs an author and a text column, found {:?}", path.display(), headers);
    };
    let ts = find(&headers, TS);
    let chat = find(&headers, CHAT);
    let default_chat = stem(path);
    let mut out = Vec::new();
    for rec in rdr.records() {
        let rec = rec?;
        let author = rec.get(a).unwrap_or("").trim();
        let Some(text) = clean_text(rec.get(t).unwrap_or("")) else { continue };
        if author.is_empty() {
            continue;
        }
        let ts = ts.and_then(|i| rec.get(i)).filter(|s| !s.trim().is_empty()).map(normalise_ts);
        let chat = chat.and_then(|i| rec.get(i)).filter(|s| !s.trim().is_empty()).unwrap_or(&default_chat);
        out.push(Message::export(ts, author, text, chat));
    }
    Ok(out)
}

fn get<'a>(obj: &'a Map<String, Value>, names: &[&str]) -> Option<&'a Value> {
    for n in names {
        if let Some((_, v)) = obj.iter().find(|(k, _)| k.eq_ignore_ascii_case(n)) {
            return Some(v);
        }
    }
    None
}

fn as_string(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

pub fn parse_jsonl(path: &Path) -> Result<Vec<Message>> {
    let f = std::fs::File::open(path).with_context(|| format!("opening {}", path.display()))?;
    let default_chat = stem(path);
    let mut out = Vec::new();
    for (n, line) in BufReader::new(f).lines().enumerate() {
        let line = line?;
        let line = line.trim_start_matches('\u{feff}').trim();
        if line.is_empty() {
            continue;
        }
        let v: Value = serde_json::from_str(line).with_context(|| format!("{}:{}", path.display(), n + 1))?;
        let Value::Object(obj) = v else { continue };
        let Some(author) = get(&obj, AUTHOR).and_then(as_string) else { continue };
        let Some(text) = get(&obj, TEXT).and_then(as_string).and_then(|t| clean_text(&t)) else { continue };
        let ts = get(&obj, TS).and_then(as_string).map(|s| normalise_ts(&s));
        let chat = get(&obj, CHAT).and_then(as_string).unwrap_or_else(|| default_chat.clone());
        let source = match obj.get("source").and_then(Value::as_str) {
            Some("paste") => Source::Paste,
            _ => Source::Export,
        };
        out.push(Message { ts, author: author.trim().to_string(), text, chat, source });
    }
    Ok(out)
}

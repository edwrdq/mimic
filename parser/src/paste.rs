//! Pasted plain text -> messages, split by a local model through Ollama.
//!
//! The model never copies text. It gets the paste with numbered lines and returns, per message,
//! `{author, start_line, end_line, ts}`. The text is sliced from the paste here, so every message is
//! verbatim by construction; a name/timestamp header at the start of the range is stripped in code.
//! Ranges that are out of bounds, reversed or overlapping are dropped and reported.

use std::collections::BTreeMap;
use std::sync::LazyLock;
use std::time::Duration;

use anyhow::{bail, Context, Result};
use regex::Regex;
use serde::Deserialize;
use serde_json::json;

use crate::clean::normalise_newlines;
use crate::message::{Message, Source};
use crate::push::agent;

pub const DEFAULT_MODEL: &str = "qwen4_35b";
pub const DEFAULT_CHUNK_CHARS: usize = 6000;

#[derive(Clone, Debug)]
pub struct PasteOptions {
    pub host: String,
    pub model: String,
    pub name: String,
    pub aliases: Vec<String>,
    pub chat: String,
    pub chunk_chars: usize,
}

impl PasteOptions {
    pub fn new(name: &str, chat: &str) -> Self {
        PasteOptions {
            host: std::env::var("OLLAMA_HOST").unwrap_or_else(|_| "http://localhost:11434".into()),
            model: std::env::var("MIMIC_OLLAMA_MODEL").unwrap_or_else(|_| DEFAULT_MODEL.into()),
            name: name.to_string(),
            aliases: Vec::new(),
            chat: chat.to_string(),
            chunk_chars: DEFAULT_CHUNK_CHARS,
        }
    }
}

#[derive(Debug, Default)]
pub struct PasteResult {
    pub messages: Vec<Message>,
    /// Human-readable reasons for anything the model returned that was dropped.
    pub dropped: Vec<String>,
}

#[derive(Deserialize, Debug, Clone)]
pub struct Span {
    pub author: String,
    pub start_line: i64,
    pub end_line: i64,
    #[serde(default)]
    pub ts: Option<String>,
}

#[derive(Deserialize)]
struct Spans {
    messages: Vec<Span>,
}

/// Normalise OLLAMA_HOST forms like "localhost:11434" or "0.0.0.0:11434" into a URL.
pub fn ollama_url(host: &str) -> String {
    let h = host.trim().trim_end_matches('/');
    let h = if h.starts_with("http://") || h.starts_with("https://") { h.to_string() } else { format!("http://{h}") };
    h.replace("://0.0.0.0", "://localhost")
}

pub fn schema() -> serde_json::Value {
    json!({
        "type": "object",
        "properties": {
            "messages": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "author": {"type": "string"},
                        "start_line": {"type": "integer"},
                        "end_line": {"type": "integer"},
                        "ts": {"type": ["string", "null"]}
                    },
                    "required": ["author", "start_line", "end_line", "ts"]
                }
            }
        },
        "required": ["messages"]
    })
}

pub const SYSTEM_PROMPT: &str = "You split a pasted chat conversation into its individual messages.\n\
The paste is given as numbered lines, `N| text`. Reply with JSON: {\"messages\": [{\"author\", \"start_line\", \"end_line\", \"ts\"}]}, in order.\n\
Rules:\n\
- Each message is a contiguous range of lines, start_line to end_line inclusive. Include the sender name or timestamp header lines that belong to the message.\n\
- A line that starts with a sender name (like `Sam: ...`) starts a new message. A line without a sender continues the previous message.\n\
- Never return text, only line numbers. Ranges must not overlap.\n\
- author: the sender's name as written. If it clearly refers to one of the known names, use that known name. Use \"unknown\" when unclear.\n\
- ts: the message's timestamp exactly as written in the paste, or null if there is none.\n\
- Leave out blank lines between messages and system notices (\"X joined\", \"Messages are encrypted\").";

pub fn user_prompt(numbered: &str, opts: &PasteOptions) -> String {
    if opts.name.trim().is_empty() {
        return format!("Paste:\n{numbered}");
    }
    let mut known = vec![format!("{} (the person being mimicked)", opts.name)];
    for a in &opts.aliases {
        known.push(format!("{a} (also {})", opts.name));
    }
    format!("Known names: {}\n\nPaste:\n{numbered}", known.join(", "))
}

/// Ask Ollama for message spans over `lines[first..=last]` (1-based global numbers).
fn ask(agent: &ureq::Agent, opts: &PasteOptions, lines: &[&str], first: usize, last: usize) -> Result<Vec<Span>> {
    let numbered: String = (first..=last).map(|n| format!("{n}| {}\n", lines[n - 1])).collect();
    let body = json!({
        "model": opts.model,
        "stream": false,
        "think": false,
        "format": schema(),
        "options": {"temperature": 0},
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": user_prompt(&numbered, opts)}
        ]
    });
    let url = format!("{}/api/chat", ollama_url(&opts.host));
    let mut resp = agent
        .post(&url)
        .send_json(&body)
        .with_context(|| format!("could not reach Ollama at {url}; is it running? (set OLLAMA_HOST to point elsewhere)"))?;
    let status = resp.status().as_u16();
    let text = resp.body_mut().read_to_string()?;
    if status != 200 {
        bail!("Ollama answered {status}: {text}");
    }
    let v: serde_json::Value = serde_json::from_str(&text).context("Ollama reply was not JSON")?;
    let content = v["message"]["content"].as_str().unwrap_or("");
    let spans: Spans = serde_json::from_str(content).with_context(|| format!("model output did not match the schema: {content}"))?;
    Ok(spans.messages)
}

static TS_PREFIX: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:\[[^\]]{0,40}\]\s*)?(?:\d{1,4}[./-]\d{1,2}[./-]\d{1,4},?\s*)?(?:\d{1,2}[:.]\d{2}(?:[:.]\d{2})?\s*(?:[AaPp]\.?\s?[Mm]\.?)?\s*[-–]?\s*)?").unwrap()
});
static TS_ONLY: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^\s*\[?(?:\d{1,4}[./-]\d{1,2}[./-]\d{1,4},?\s*)?\d{1,2}[:.]\d{2}(?:[:.]\d{2})?\s*(?:[AaPp]\.?\s?[Mm]\.?)?\]?\s*$").unwrap()
});

fn strip_prefix_ci<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    let mut it = s.char_indices();
    for pc in prefix.chars() {
        let (_, sc) = it.next()?;
        if !sc.to_lowercase().eq(pc.to_lowercase()) {
            return None;
        }
    }
    Some(match it.next() {
        Some((i, _)) => &s[i..],
        None => "",
    })
}

/// If `line` starts with a header for one of `names` (optional timestamp, the name, then `:`),
/// return what follows it; a line that is only a name gives `Some("")`. Otherwise None.
pub fn strip_header<'a>(line: &'a str, names: &[&str]) -> Option<&'a str> {
    let s = line.trim_start();
    let after_ts = &s[TS_PREFIX.find(s).map(|m| m.end()).unwrap_or(0)..];
    let mut sorted: Vec<&str> = names.iter().copied().filter(|n| !n.trim().is_empty()).collect();
    sorted.sort_by_key(|n| std::cmp::Reverse(n.len()));
    for n in sorted {
        if let Some(rest) = strip_prefix_ci(after_ts, n.trim()) {
            let rest_t = rest.trim_start();
            if rest_t.is_empty() || TS_ONLY.is_match(rest_t) {
                return Some("");
            }
            if let Some(r) = rest_t.strip_prefix(':').or_else(|| rest_t.strip_prefix('：')) {
                return Some(r.trim_start());
            }
        }
    }
    None
}

/// Slice a span's text from the paste, dropping its header and edge blank lines.
pub fn slice_text(lines: &[&str], span: &Span, names: &[&str]) -> String {
    let mut body: Vec<String> = lines[(span.start_line - 1) as usize..span.end_line as usize].iter().map(|s| s.to_string()).collect();
    // header: "Name: text", or "Name" on its own line, possibly followed by a time-only line
    while let Some(first) = body.first() {
        match strip_header(first, names) {
            Some("") => {
                body.remove(0);
                while body.first().map(|l| TS_ONLY.is_match(l)).unwrap_or(false) {
                    body.remove(0);
                }
                break;
            }
            Some(rest) => {
                body[0] = rest.to_string();
                break;
            }
            None => break,
        }
    }
    while body.first().map(|l| l.trim().is_empty()).unwrap_or(false) {
        body.remove(0);
    }
    while body.last().map(|l| l.trim().is_empty()).unwrap_or(false) {
        body.pop();
    }
    body.join("\n").trim().to_string()
}

/// Line ranges for chunks of about `max_chars`, cut at a blank line when there is one in the back half.
fn chunk_end(lines: &[&str], start: usize, max_chars: usize) -> usize {
    let mut used = 0;
    let mut end = start;
    let mut last_blank = None;
    while end <= lines.len() {
        used += lines[end - 1].len() + 1;
        if lines[end - 1].trim().is_empty() {
            last_blank = Some(end);
        }
        if used > max_chars && end > start {
            if let Some(b) = last_blank.filter(|&b| b > start + (end - start) / 2) {
                return b;
            }
            return end;
        }
        end += 1;
    }
    lines.len()
}

/// Validate spans and turn them into messages. `accepted` is keyed by start line, so overlapping chunks dedupe.
fn accept(
    lines: &[&str],
    spans: Vec<Span>,
    lo: usize,
    hi: usize,
    opts: &PasteOptions,
    accepted: &mut BTreeMap<usize, Message>,
    dropped: &mut Vec<String>,
) {
    let mut names: Vec<&str> = vec![opts.name.as_str()];
    names.extend(opts.aliases.iter().map(String::as_str));
    names.retain(|n| !n.trim().is_empty());
    let mut prev_end = lo as i64 - 1;
    for s in spans {
        let label = format!("lines {}-{} ({})", s.start_line, s.end_line, s.author);
        if s.start_line < lo as i64 || s.end_line > hi as i64 || s.start_line > s.end_line {
            dropped.push(format!("{label}: outside the paste or reversed"));
            continue;
        }
        if s.start_line <= prev_end {
            dropped.push(format!("{label}: overlaps the previous message"));
            continue;
        }
        prev_end = s.end_line;
        let mut header_names = names.clone();
        header_names.push(s.author.as_str());
        let text = slice_text(lines, &s, &header_names);
        if text.is_empty() {
            dropped.push(format!("{label}: no text after the header"));
            continue;
        }
        let raw = lines[(s.start_line - 1) as usize..s.end_line as usize].join("\n");
        let ts = s.ts.filter(|t| !t.trim().is_empty() && raw.contains(t.trim())).map(|t| t.trim().to_string());
        let author = s.author.trim();
        let author = if author.is_empty() {
            "unknown".to_string()
        } else if !opts.name.trim().is_empty() && crate::is_person(author, &opts.name, &opts.aliases) {
            opts.name.clone()
        } else {
            author.to_string()
        };
        accepted.insert(
            s.start_line as usize,
            Message { ts, author, text, chat: opts.chat.clone(), source: Source::Paste },
        );
    }
}

/// Split a paste into messages with Ollama.
pub fn parse_paste(raw: &str, opts: &PasteOptions) -> Result<PasteResult> {
    let text = normalise_newlines(raw);
    let lines: Vec<&str> = text.lines().collect();
    let mut result = PasteResult::default();
    if lines.iter().all(|l| l.trim().is_empty()) {
        return Ok(result);
    }
    let agent = agent(Duration::from_secs(600));
    let mut accepted: BTreeMap<usize, Message> = BTreeMap::new();
    let mut start = 1;
    loop {
        let end = chunk_end(&lines, start, opts.chunk_chars.max(200));
        let spans = ask(&agent, opts, &lines, start, end)?;
        let mut starts: Vec<i64> = spans.iter().map(|s| s.start_line).filter(|&s| s >= start as i64 && s <= end as i64).collect();
        starts.sort();
        // Results from an earlier chunk at or after this chunk's start are replaced.
        let _ = accepted.split_off(&start);
        if end >= lines.len() {
            accept(&lines, spans, start, end, opts, &mut accepted, &mut result.dropped);
            break;
        }
        // Overlap by two messages: the last ones in a chunk may be cut off, so redo them in the next chunk.
        let next = if starts.len() >= 3 { starts[starts.len() - 2] as usize } else { end + 1 };
        let next = if next <= start { end + 1 } else { next };
        let kept: Vec<Span> = spans.into_iter().filter(|s| (s.start_line as usize) < next).collect();
        accept(&lines, kept, start, next - 1, opts, &mut accepted, &mut result.dropped);
        start = next;
    }
    result.messages = accepted.into_values().collect();
    Ok(result)
}

/// The review table printed before saving.
pub fn review_table(msgs: &[Message]) -> String {
    let width = msgs.iter().map(|m| m.author.chars().count()).max().unwrap_or(6).clamp(6, 24);
    let mut out = format!("{:>4}  {:<width$}  text\n", "#", "author");
    for (i, m) in msgs.iter().enumerate() {
        let text = m.text.replace('\n', " ⏎ ");
        let short: String = text.chars().take(100).collect();
        let more = if text.chars().count() > 100 { "…" } else { "" };
        out.push_str(&format!("{:>4}  {:<width$}  {short}{more}\n", i + 1, m.author));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_headers() {
        let names = ["Alex", "Sam"];
        assert_eq!(strip_header("Alex: ya", &names), Some("ya"));
        assert_eq!(strip_header("alex:ya", &names), Some("ya"));
        assert_eq!(strip_header("[9:02 PM] Sam: hi: there", &names), Some("hi: there"));
        assert_eq!(strip_header("12/1/24, 9:02 PM - Sam: yo", &names), Some("yo"));
        assert_eq!(strip_header("Sam", &names), Some(""));
        assert_eq!(strip_header("Sam 9:41 PM", &names), Some(""));
        assert_eq!(strip_header("Samantha said hi", &names), None);
        assert_eq!(strip_header("just text", &names), None);
    }

    #[test]
    fn slices_name_on_own_line() {
        let lines = vec!["Sam", "9:41 PM", "are u up", "", "Alex", "ya"];
        let s = Span { author: "Sam".into(), start_line: 1, end_line: 4, ts: None };
        assert_eq!(slice_text(&lines, &s, &["Sam"]), "are u up");
    }

    #[test]
    fn host_forms() {
        assert_eq!(ollama_url("localhost:11434"), "http://localhost:11434");
        assert_eq!(ollama_url("0.0.0.0:11434"), "http://localhost:11434");
        assert_eq!(ollama_url("http://box.tail:11434/"), "http://box.tail:11434");
    }
}

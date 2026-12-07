//! Format detection and parallel parsing. One module per export format, all returning `Message`.

pub mod imessage;
pub mod json;
pub mod table;
pub mod whatsapp;

use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use rayon::prelude::*;

use crate::clean::normalise_newlines;
use crate::message::Message;

/// What one file turned out to be.
#[derive(Debug)]
pub struct Parsed {
    pub format: &'static str,
    pub messages: Vec<Message>,
}

#[derive(Clone, Debug)]
pub struct ParseOptions {
    /// Author name for exports that only hold the owner's messages (Discord data package).
    pub owner: String,
}

impl Default for ParseOptions {
    fn default() -> Self {
        ParseOptions { owner: "me".to_string() }
    }
}

/// Expand folders recursively into the files they contain, sorted for stable output.
pub fn collect_files(paths: &[PathBuf]) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for p in paths {
        if p.is_dir() {
            for e in walkdir::WalkDir::new(p).sort_by_file_name().into_iter().filter_map(|e| e.ok()) {
                if e.file_type().is_file() {
                    out.push(e.into_path());
                }
            }
        } else {
            out.push(p.clone());
        }
    }
    out
}

fn ext(path: &Path) -> String {
    path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase()
}

/// Detect the format of one file by extension and shape, and parse it.
/// Ok(None) means the file isn't a chat export we know (skipped, not an error).
pub fn parse_path(path: &Path, opts: &ParseOptions) -> Result<Option<Parsed>> {
    let parsed = match ext(path).as_str() {
        "zip" => whatsapp::parse_zip(path)?.map(|m| Parsed { format: "whatsapp", messages: m }),
        "txt" => {
            let bytes = std::fs::read(path).with_context(|| format!("reading {}", path.display()))?;
            let text = normalise_newlines(&String::from_utf8_lossy(&bytes));
            if whatsapp::looks_like(&text) {
                Some(Parsed { format: "whatsapp", messages: whatsapp::parse_text(&text, &whatsapp::chat_name(path)) })
            } else if imessage::looks_like(&text) {
                let chat = path.file_stem().and_then(|s| s.to_str()).unwrap_or("imessage");
                Some(Parsed { format: "imessage", messages: imessage::parse_text(&text, chat) })
            } else {
                None
            }
        }
        "json" => json::parse_file(path, &opts.owner)?.map(|(k, m)| Parsed { format: k.name(), messages: m }),
        "csv" => Some(Parsed { format: "csv", messages: table::parse_csv(path)? }),
        "jsonl" | "ndjson" => Some(Parsed { format: "jsonl", messages: table::parse_jsonl(path)? }),
        _ => None,
    };
    Ok(parsed.map(|mut p| {
        // Prefix the chat with its format so "Sam" on WhatsApp and "Sam" on Telegram stay separate chats.
        for m in &mut p.messages {
            m.chat = format!("{}/{}", p.format, m.chat);
        }
        sort_by_time(&mut p.messages);
        p
    }))
}

/// Stable-sort each chat's messages by timestamp when every message has one.
fn sort_by_time(msgs: &mut [Message]) {
    if msgs.iter().all(|m| m.ts.is_some()) {
        msgs.sort_by(|a, b| a.chat.cmp(&b.chat).then_with(|| a.ts.cmp(&b.ts)));
    }
}

pub struct FileResult {
    pub path: PathBuf,
    pub result: Result<Option<Parsed>>,
}

/// Parse many files in parallel, keeping input order.
pub fn parse_all(files: &[PathBuf], opts: &ParseOptions) -> Vec<FileResult> {
    files.par_iter().map(|p| FileResult { path: p.clone(), result: parse_path(p, opts) }).collect()
}

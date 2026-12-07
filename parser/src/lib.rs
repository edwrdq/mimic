//! mimic-parse: turn chat exports and pasted text into a `.mimic` bundle of messages.

pub mod bundle;
pub mod clean;
pub mod formats;
pub mod message;
pub mod paste;
pub mod push;

use std::collections::{BTreeMap, HashMap, HashSet};

pub use message::{Message, Source};

/// Everyone who appears, with message counts, most active first.
pub fn author_counts(msgs: &[Message]) -> Vec<(String, usize)> {
    let mut counts: HashMap<&str, usize> = HashMap::new();
    for m in msgs {
        *counts.entry(m.author.as_str()).or_default() += 1;
    }
    let mut v: Vec<(String, usize)> = counts.into_iter().map(|(a, c)| (a.to_string(), c)).collect();
    v.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    v
}

/// True when `author` is the person (by name or alias, case-insensitive).
pub fn is_person(author: &str, name: &str, aliases: &[String]) -> bool {
    let a = author.trim();
    a.eq_ignore_ascii_case(name) || aliases.iter().any(|x| a.eq_ignore_ascii_case(x.trim()))
}

/// Merge aliases into `name`, then keep only chats where the person speaks.
pub fn select_person(msgs: Vec<Message>, name: &str, aliases: &[String]) -> Vec<Message> {
    let msgs: Vec<Message> = msgs
        .into_iter()
        .map(|mut m| {
            if is_person(&m.author, name, aliases) {
                m.author = name.to_string();
            }
            m
        })
        .collect();
    let chats: HashSet<String> = msgs.iter().filter(|m| m.author == name).map(|m| m.chat.clone()).collect();
    msgs.into_iter().filter(|m| chats.contains(&m.chat)).collect()
}

/// Message count per chat, for summaries.
pub fn chat_counts(msgs: &[Message]) -> BTreeMap<String, usize> {
    let mut out = BTreeMap::new();
    for m in msgs {
        *out.entry(m.chat.clone()).or_default() += 1;
    }
    out
}

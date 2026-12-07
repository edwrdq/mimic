//! Telegram Desktop JSON and DiscordChatExporter JSON, streamed.
//!
//! A full Telegram export can be hundreds of MB, so the file is never loaded whole:
//! a serde visitor walks the top-level object and deserializes one message at a time.
//!
//! - Telegram single chat: `{ name, type, messages: [...] }`
//! - Telegram full export: `{ chats: { list: [ { name, messages: [...] } ] } }`
//! - DiscordChatExporter: `{ guild, channel, messages: [ { author: {name, nickname}, content } ] }`
//! - Discord data package: `[ { ID, Timestamp, Contents, Attachments } ]` (owner's messages only)

use std::fmt;
use std::io::{BufReader, Read};
use std::path::Path;

use anyhow::{Context, Result};
use serde::de::{DeserializeSeed, Deserializer, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde::Deserialize;
use serde_json::Value;

use crate::clean::{clean_text, normalise_ts};
use crate::message::Message;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum JsonKind {
    Telegram,
    Discord,
    DiscordPackage,
}

impl JsonKind {
    pub fn name(self) -> &'static str {
        match self {
            JsonKind::Telegram => "telegram",
            JsonKind::Discord => "discord",
            JsonKind::DiscordPackage => "discord-package",
        }
    }
}

#[derive(Deserialize)]
struct RawAuthor {
    name: Option<String>,
    nickname: Option<String>,
}

/// Union of the Telegram and Discord message fields we care about; everything else is skipped.
#[derive(Deserialize)]
struct RawMsg {
    #[serde(rename = "type")]
    kind: Option<String>,
    // Telegram
    date: Option<String>,
    from: Option<String>,
    text: Option<Value>,
    // Discord
    timestamp: Option<String>,
    content: Option<String>,
    author: Option<RawAuthor>,
}

#[derive(Deserialize)]
struct Named {
    name: Option<String>,
}

struct Pending {
    ts: Option<String>,
    author: String,
    text: String,
    discord: bool,
}

/// Telegram `text` is a string or a list of strings and entity objects (`{type, text}`).
fn telegram_text(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Array(parts) => parts
            .iter()
            .map(|p| match p {
                Value::String(s) => s.as_str(),
                Value::Object(o) => o.get("text").and_then(Value::as_str).unwrap_or(""),
                _ => "",
            })
            .collect(),
        _ => String::new(),
    }
}

fn convert(raw: RawMsg) -> Option<Pending> {
    if let Some(author) = raw.author {
        // Discord: only real user messages
        match raw.kind.as_deref() {
            None | Some("Default") | Some("Reply") => {}
            _ => return None,
        }
        let name = author.nickname.filter(|n| !n.is_empty()).or(author.name)?;
        let text = clean_text(raw.content.as_deref().unwrap_or(""))?;
        return Some(Pending { ts: raw.timestamp.map(|t| normalise_ts(&t)), author: name, text, discord: true });
    }
    if raw.kind.as_deref() == Some("service") {
        return None;
    }
    let text = clean_text(&raw.text.as_ref().map(telegram_text).unwrap_or_default())?;
    let author = raw.from.filter(|f| !f.is_empty()).unwrap_or_else(|| "unknown".to_string());
    Some(Pending { ts: raw.date.map(|t| normalise_ts(&t)), author, text, discord: false })
}

struct Ctx<'a> {
    out: &'a mut Vec<Message>,
    fallback_chat: &'a str,
    saw_telegram: bool,
    saw_discord: bool,
}

/// Visits one chat-like object (the root, or an entry of `chats.list`).
struct ChatSeed<'c, 'a> {
    ctx: &'c mut Ctx<'a>,
}

impl<'de, 'c, 'a> DeserializeSeed<'de> for ChatSeed<'c, 'a> {
    type Value = ();
    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<(), D::Error> {
        d.deserialize_any(self)
    }
}

impl<'de, 'c, 'a> Visitor<'de> for ChatSeed<'c, 'a> {
    type Value = ();
    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str("a chat object")
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<(), A::Error> {
        let mut name: Option<String> = None;
        let mut guild: Option<String> = None;
        let mut channel: Option<String> = None;
        let mut pending: Vec<Pending> = Vec::new();
        while let Some(key) = map.next_key::<String>()? {
            match key.as_str() {
                "name" => {
                    if let Value::String(s) = map.next_value::<Value>()? {
                        name = Some(s);
                    }
                }
                "guild" => guild = map.next_value::<Option<Named>>()?.and_then(|n| n.name),
                "channel" => channel = map.next_value::<Option<Named>>()?.and_then(|n| n.name),
                "messages" => map.next_value_seed(MessagesSeed { out: &mut pending })?,
                "chats" => map.next_value_seed(ChatsSeed { ctx: &mut *self.ctx })?,
                _ => {
                    map.next_value::<IgnoredAny>()?;
                }
            }
        }
        let chat = match (guild, channel, name) {
            (Some(g), Some(c), _) => format!("{g} #{c}"),
            (None, Some(c), _) => c,
            (_, None, Some(n)) => n,
            _ => self.ctx.fallback_chat.to_string(),
        };
        for p in pending {
            if p.discord {
                self.ctx.saw_discord = true;
            } else {
                self.ctx.saw_telegram = true;
            }
            self.ctx.out.push(Message::export(p.ts, p.author, p.text, chat.clone()));
        }
        Ok(())
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<(), A::Error> {
        while seq.next_element::<IgnoredAny>()?.is_some() {}
        Ok(())
    }
    fn visit_unit<E>(self) -> Result<(), E> {
        Ok(())
    }
}

struct MessagesSeed<'p> {
    out: &'p mut Vec<Pending>,
}

impl<'de, 'p> DeserializeSeed<'de> for MessagesSeed<'p> {
    type Value = ();
    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<(), D::Error> {
        d.deserialize_any(self)
    }
}

impl<'de, 'p> Visitor<'de> for MessagesSeed<'p> {
    type Value = ();
    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str("a list of messages")
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<(), A::Error> {
        // Deserialize into Value first so one odd message can't abort the whole file.
        while let Some(v) = seq.next_element::<Value>()? {
            if let Ok(raw) = serde_json::from_value::<RawMsg>(v) {
                if let Some(p) = convert(raw) {
                    self.out.push(p);
                }
            }
        }
        Ok(())
    }
    fn visit_unit<E>(self) -> Result<(), E> {
        Ok(())
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<(), A::Error> {
        while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
        Ok(())
    }
}

/// `chats: { list: [chat, ...] }`
struct ChatsSeed<'c, 'a> {
    ctx: &'c mut Ctx<'a>,
}

impl<'de, 'c, 'a> DeserializeSeed<'de> for ChatsSeed<'c, 'a> {
    type Value = ();
    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<(), D::Error> {
        d.deserialize_any(self)
    }
}

impl<'de, 'c, 'a> Visitor<'de> for ChatsSeed<'c, 'a> {
    type Value = ();
    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str("a chats object")
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<(), A::Error> {
        while let Some(key) = map.next_key::<String>()? {
            if key == "list" {
                map.next_value_seed(ListSeed { ctx: &mut *self.ctx })?;
            } else {
                map.next_value::<IgnoredAny>()?;
            }
        }
        Ok(())
    }
    fn visit_seq<A: SeqAccess<'de>>(self, seq: A) -> Result<(), A::Error> {
        ListSeed { ctx: self.ctx }.visit_seq(seq)
    }
    fn visit_unit<E>(self) -> Result<(), E> {
        Ok(())
    }
}

struct ListSeed<'c, 'a> {
    ctx: &'c mut Ctx<'a>,
}

impl<'de, 'c, 'a> DeserializeSeed<'de> for ListSeed<'c, 'a> {
    type Value = ();
    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<(), D::Error> {
        d.deserialize_seq(self)
    }
}

impl<'de, 'c, 'a> Visitor<'de> for ListSeed<'c, 'a> {
    type Value = ();
    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str("a list of chats")
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<(), A::Error> {
        while seq.next_element_seed(ChatSeed { ctx: &mut *self.ctx })?.is_some() {}
        Ok(())
    }
}

/// Stream a chat-export JSON object. Returns None if it held no chat messages
/// (some other JSON file that happens to sit in the export folder).
pub fn parse_object<R: Read>(reader: R, fallback_chat: &str) -> Result<Option<(JsonKind, Vec<Message>)>> {
    let mut out = Vec::new();
    let mut ctx = Ctx { out: &mut out, fallback_chat, saw_telegram: false, saw_discord: false };
    let mut de = serde_json::Deserializer::from_reader(BufReader::with_capacity(1 << 20, reader));
    ChatSeed { ctx: &mut ctx }.deserialize(&mut de)?;
    let kind = match (ctx.saw_telegram, ctx.saw_discord) {
        (_, true) => JsonKind::Discord,
        (true, false) => JsonKind::Telegram,
        (false, false) => return Ok(None),
    };
    Ok(Some((kind, out)))
}

#[derive(Deserialize)]
struct PackageMsg {
    #[serde(rename = "Timestamp")]
    timestamp: Option<String>,
    #[serde(rename = "Contents")]
    contents: Option<String>,
}

/// Discord data package `messages.json`: a list of the owner's own messages, newest first.
pub fn parse_package<R: Read>(reader: R, owner: &str, chat: &str) -> Result<Option<Vec<Message>>> {
    let items: Vec<Value> = serde_json::from_reader(BufReader::new(reader))?;
    let is_package = items.first().map(|v| v.get("Contents").is_some()).unwrap_or(false);
    if !is_package {
        return Ok(None);
    }
    let mut out: Vec<Message> = items
        .into_iter()
        .filter_map(|v| serde_json::from_value::<PackageMsg>(v).ok())
        .filter_map(|m| {
            let text = clean_text(m.contents.as_deref().unwrap_or(""))?;
            Some(Message::export(m.timestamp.map(|t| normalise_ts(&t)), owner, text, chat))
        })
        .collect();
    out.reverse();
    Ok(Some(out))
}

/// Chat label for a Discord package folder: the channel's name from channel.json, else the folder name.
pub fn package_chat_name(path: &Path) -> String {
    let dir = path.parent();
    if let Some(dir) = dir {
        if let Ok(s) = std::fs::read_to_string(dir.join("channel.json")) {
            if let Ok(v) = serde_json::from_str::<Value>(&s) {
                if let Some(n) = v.get("name").and_then(Value::as_str) {
                    return n.to_string();
                }
            }
        }
    }
    let folder = dir.and_then(|d| d.file_name()).and_then(|s| s.to_str()).unwrap_or("discord");
    format!("discord {folder}")
}

/// Open a .json file and dispatch on its first byte: `{` for exports, `[` for a Discord package.
pub fn parse_file(path: &Path, owner: &str) -> Result<Option<(JsonKind, Vec<Message>)>> {
    let mut f = std::fs::File::open(path).with_context(|| format!("opening {}", path.display()))?;
    let mut head = [0u8; 512];
    let n = f.read(&mut head)?;
    let first = head[..n]
        .iter()
        .copied()
        .skip_while(|b| b.is_ascii_whitespace() || *b == 0xEF || *b == 0xBB || *b == 0xBF)
        .next();
    let f = std::fs::File::open(path)?;
    let mut reader = BufReader::new(f);
    // skip a UTF-8 BOM if present
    if head.starts_with(&[0xEF, 0xBB, 0xBF]) {
        let mut bom = [0u8; 3];
        reader.read_exact(&mut bom)?;
    }
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("chat");
    match first {
        Some(b'{') => parse_object(reader, stem).with_context(|| format!("parsing {}", path.display())),
        Some(b'[') => Ok(parse_package(reader, owner, &package_chat_name(path))
            .with_context(|| format!("parsing {}", path.display()))?
            .map(|m| (JsonKind::DiscordPackage, m))),
        _ => Ok(None),
    }
}

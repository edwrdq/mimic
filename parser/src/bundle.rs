//! The `.mimic` bundle: zstd-compressed JSONL. Line 1 is the header, every other line a `Message`.

use std::collections::BTreeSet;
use std::io::{BufRead, BufReader, BufWriter, Read, Write};
use std::path::Path;

use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};

use crate::message::Message;

pub const FORMAT_VERSION: u32 = 1;

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, Default)]
pub struct Counts {
    pub messages: usize,
    pub chats: usize,
    /// messages written by the persona
    pub person: usize,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct Header {
    /// format version; the key doubles as a magic marker
    pub mimic: u32,
    pub name: String,
    pub aliases: Vec<String>,
    pub sources: Vec<String>,
    pub counts: Counts,
    pub created_unix: u64,
}

impl Header {
    pub fn new(name: &str, aliases: &[String], sources: &[String], msgs: &[Message]) -> Self {
        let chats: BTreeSet<&str> = msgs.iter().map(|m| m.chat.as_str()).collect();
        let created_unix =
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        let mut sources = sources.to_vec();
        sources.sort();
        sources.dedup();
        Header {
            mimic: FORMAT_VERSION,
            name: name.to_string(),
            aliases: aliases.to_vec(),
            sources,
            counts: Counts {
                messages: msgs.len(),
                chats: chats.len(),
                person: msgs.iter().filter(|m| m.author == name).count(),
            },
            created_unix,
        }
    }
}

pub fn write<W: Write>(w: W, header: &Header, msgs: &[Message]) -> Result<()> {
    let mut enc = zstd::Encoder::new(w, 9)?;
    {
        let mut bw = BufWriter::new(&mut enc);
        serde_json::to_writer(&mut bw, header)?;
        bw.write_all(b"\n")?;
        for m in msgs {
            serde_json::to_writer(&mut bw, m)?;
            bw.write_all(b"\n")?;
        }
        bw.flush()?;
    }
    enc.finish()?;
    Ok(())
}

pub fn write_file(path: &Path, header: &Header, msgs: &[Message]) -> Result<()> {
    let f = std::fs::File::create(path).with_context(|| format!("creating {}", path.display()))?;
    write(f, header, msgs)
}

pub fn read<R: Read>(r: R) -> Result<(Header, Vec<Message>)> {
    let dec = zstd::Decoder::new(r)?;
    let mut lines = BufReader::new(dec).lines();
    let Some(first) = lines.next() else { bail!("empty bundle") };
    let header: Header = serde_json::from_str(&first?).context("bad bundle header")?;
    if header.mimic != FORMAT_VERSION {
        bail!("unsupported bundle version {}", header.mimic);
    }
    let mut msgs = Vec::new();
    for line in lines {
        let line = line?;
        if !line.is_empty() {
            msgs.push(serde_json::from_str(&line)?);
        }
    }
    Ok((header, msgs))
}

pub fn read_file(path: &Path) -> Result<(Header, Vec<Message>)> {
    read(std::fs::File::open(path).with_context(|| format!("opening {}", path.display()))?)
}

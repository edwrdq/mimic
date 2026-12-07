use std::path::PathBuf;
use std::time::Instant;

use anyhow::{bail, Result};
use clap::{Parser, Subcommand};

use mimic_parse::formats::{collect_files, parse_all, ParseOptions};
use mimic_parse::bundle::{self, Header};
use mimic_parse::{author_counts, chat_counts, select_person, Message};

#[derive(Parser)]
#[command(name = "mimic-parse", version, about = "Parse chat exports into a mimic bundle")]
struct Cli {
    #[command(subcommand)]
    cmd: Cmd,
}

#[derive(Subcommand)]
enum Cmd {
    /// List everyone who appears in the exports, with message counts.
    Authors {
        /// Export files or folders (scanned recursively).
        #[arg(required = true)]
        paths: Vec<PathBuf>,
        /// Your name, used as the author of a Discord data package (which only holds your messages).
        #[arg(long)]
        name: Option<String>,
    },
    /// Write a .mimic bundle with only the chats where NAME speaks.
    Build {
        /// Export files or folders (scanned recursively).
        #[arg(required = true)]
        paths: Vec<PathBuf>,
        /// The person to mimic, as their name appears in the exports.
        #[arg(long)]
        name: String,
        /// Other names the same person appears under (repeatable), e.g. "Me" in iMessage.
        #[arg(long = "alias")]
        aliases: Vec<String>,
        /// Output bundle path.
        #[arg(short, long)]
        out: PathBuf,
    },
}

/// Parse every file, report skipped and failed files on stderr, return all messages.
fn load(paths: &[PathBuf], opts: &ParseOptions) -> Result<(Vec<Message>, Vec<String>)> {
    let files = collect_files(paths);
    if files.is_empty() {
        bail!("no files found");
    }
    let started = Instant::now();
    let mut all = Vec::new();
    let mut formats = Vec::new();
    let (mut parsed, mut skipped, mut failed) = (0, 0, 0);
    for fr in parse_all(&files, opts) {
        match fr.result {
            Ok(Some(p)) => {
                parsed += 1;
                eprintln!("  {:<16} {:>7} msgs  {}", p.format, p.messages.len(), fr.path.display());
                formats.push(p.format.to_string());
                all.extend(p.messages);
            }
            Ok(None) => skipped += 1,
            Err(e) => {
                failed += 1;
                eprintln!("  error: {e:#}");
            }
        }
    }
    eprintln!(
        "parsed {parsed} file(s), skipped {skipped}, failed {failed}: {} messages in {:.2?}",
        all.len(),
        started.elapsed()
    );
    Ok((all, formats))
}

fn main() -> Result<()> {
    let cli = Cli::parse();
    match cli.cmd {
        Cmd::Authors { paths, name } => {
            let opts = ParseOptions { owner: name.unwrap_or_else(|| "me".into()) };
            let (msgs, _) = load(&paths, &opts)?;
            for (author, count) in author_counts(&msgs) {
                println!("{count:>8}  {author}");
            }
        }
        Cmd::Build { paths, name, aliases, out } => {
            let opts = ParseOptions { owner: name.clone() };
            let (msgs, formats) = load(&paths, &opts)?;
            let picked = select_person(msgs, &name, &aliases);
            if !picked.iter().any(|m| m.author == name) {
                bail!("no messages by {name:?}; run `mimic-parse authors` to see the names in your exports");
            }
            let header = Header::new(&name, &aliases, &formats, &picked);
            for (chat, n) in chat_counts(&picked) {
                eprintln!("  {n:>7}  {chat}");
            }
            bundle::write_file(&out, &header, &picked)?;
            let size = std::fs::metadata(&out).map(|m| m.len()).unwrap_or(0);
            eprintln!(
                "wrote {}: {} messages ({} by {name}) in {} chats, {} KB",
                out.display(),
                header.counts.messages,
                header.counts.person,
                header.counts.chats,
                size.div_ceil(1024)
            );
        }
    }
    Ok(())
}

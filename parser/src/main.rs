use std::path::PathBuf;
use std::time::Instant;

use anyhow::{bail, Result};
use clap::{Parser, Subcommand};

use mimic_parse::formats::{collect_files, parse_all, ParseOptions};
use mimic_parse::{author_counts, Message};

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
}

/// Parse every file, report skipped and failed files on stderr, return all messages.
fn load(paths: &[PathBuf], opts: &ParseOptions) -> Result<Vec<Message>> {
    let files = collect_files(paths);
    if files.is_empty() {
        bail!("no files found");
    }
    let started = Instant::now();
    let mut all = Vec::new();
    let (mut parsed, mut skipped, mut failed) = (0, 0, 0);
    for fr in parse_all(&files, opts) {
        match fr.result {
            Ok(Some(p)) => {
                parsed += 1;
                eprintln!("  {:<16} {:>7} msgs  {}", p.format, p.messages.len(), fr.path.display());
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
    Ok(all)
}

fn main() -> Result<()> {
    let cli = Cli::parse();
    match cli.cmd {
        Cmd::Authors { paths, name } => {
            let opts = ParseOptions { owner: name.unwrap_or_else(|| "me".into()) };
            let msgs = load(&paths, &opts)?;
            for (author, count) in author_counts(&msgs) {
                println!("{count:>8}  {author}");
            }
        }
    }
    Ok(())
}

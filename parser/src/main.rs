use std::io::{Read, Write};
use std::path::PathBuf;
use std::time::Instant;

use anyhow::{bail, Context, Result};
use clap::{Args, Parser, Subcommand};

use mimic_parse::bundle::{self, Header};
use mimic_parse::formats::{collect_files, parse_all, ParseOptions};
use mimic_parse::paste::{parse_paste, review_table, PasteOptions, DEFAULT_CHUNK_CHARS};
use mimic_parse::{author_counts, chat_counts, select_person, Message};

#[derive(Parser)]
#[command(name = "mimic-parse", version, about = "Parse chat exports into a mimic bundle")]
struct Cli {
    #[command(subcommand)]
    cmd: Cmd,
}

#[derive(Args, Clone)]
struct OllamaArgs {
    /// Ollama model for splitting pasted text [env: MIMIC_OLLAMA_MODEL, default qwen4_35b]
    #[arg(long)]
    model: Option<String>,
    /// Ollama URL [env: OLLAMA_HOST, default http://localhost:11434]
    #[arg(long)]
    ollama: Option<String>,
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
        /// Print JSON (authors and a per-file report) instead of a table.
        #[arg(long)]
        json: bool,
    },
    /// Write a .mimic bundle with only the chats where NAME speaks.
    Build {
        /// Export files or folders (scanned recursively).
        paths: Vec<PathBuf>,
        /// The person to mimic, as their name appears in the exports.
        #[arg(long)]
        name: String,
        /// Other names the same person appears under (repeatable), e.g. "Me" in iMessage.
        #[arg(long = "alias")]
        aliases: Vec<String>,
        /// Pasted conversation as plain text, split by Ollama (repeatable). Chat label: paste/<file name>.
        #[arg(long = "paste")]
        pastes: Vec<PathBuf>,
        #[command(flatten)]
        ollama: OllamaArgs,
        /// Output bundle path.
        #[arg(short, long)]
        out: PathBuf,
    },
    /// Split a pasted conversation (plain text) into messages with a local Ollama model.
    /// Prints a review table on stderr and writes JSONL that `build` accepts as input.
    Paste {
        /// Text file with the paste; reads stdin when omitted or "-".
        file: Option<PathBuf>,
        /// The person being mimicked, if known (helps the model map names).
        #[arg(long, default_value = "")]
        name: String,
        #[arg(long = "alias")]
        aliases: Vec<String>,
        /// Label for the conversation, e.g. "sam-sms".
        #[arg(long)]
        chat: String,
        #[command(flatten)]
        ollama: OllamaArgs,
        /// Write JSONL here instead of stdout.
        #[arg(short, long)]
        out: Option<PathBuf>,
    },
    /// Upload a bundle to the web app, with an upload token from its Settings page.
    Push {
        bundle: PathBuf,
        /// Web app URL, e.g. https://mimic.example.ts.net
        #[arg(long)]
        server: String,
        /// Upload token [env: MIMIC_TOKEN]
        #[arg(long)]
        token: Option<String>,
    },
}

/// What happened to one input file, for `authors --json`.
#[derive(serde::Serialize)]
struct FileReport {
    path: String,
    status: &'static str, // parsed | skipped | error
    #[serde(skip_serializing_if = "Option::is_none")]
    format: Option<String>,
    messages: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

/// Parse every file, report skipped and failed files on stderr, return all messages and formats seen.
fn load(paths: &[PathBuf], opts: &ParseOptions) -> Result<(Vec<Message>, Vec<String>)> {
    load_with_report(paths, opts).map(|(m, f, _)| (m, f))
}

fn load_with_report(paths: &[PathBuf], opts: &ParseOptions) -> Result<(Vec<Message>, Vec<String>, Vec<FileReport>)> {
    let files = collect_files(paths);
    if files.is_empty() {
        bail!("no files found");
    }
    let started = Instant::now();
    let mut all = Vec::new();
    let mut formats = Vec::new();
    let (mut parsed, mut skipped, mut failed) = (0, 0, 0);
    let mut report = Vec::new();
    for fr in parse_all(&files, opts) {
        let path = fr.path.display().to_string();
        match fr.result {
            Ok(Some(p)) => {
                parsed += 1;
                report.push(FileReport { path, status: "parsed", format: Some(p.format.to_string()), messages: p.messages.len(), error: None });
                eprintln!("  {:<16} {:>7} msgs  {}", p.format, p.messages.len(), fr.path.display());
                formats.push(p.format.to_string());
                all.extend(p.messages);
            }
            Ok(None) => {
                skipped += 1;
                report.push(FileReport { path, status: "skipped", format: None, messages: 0, error: None });
            }
            Err(e) => {
                failed += 1;
                eprintln!("  error: {e:#}");
                report.push(FileReport { path, status: "error", format: None, messages: 0, error: Some(format!("{e:#}")) });
            }
        }
    }
    eprintln!(
        "parsed {parsed} file(s), skipped {skipped}, failed {failed}: {} messages in {:.2?}",
        all.len(),
        started.elapsed()
    );
    Ok((all, formats, report))
}

fn paste_opts(name: &str, aliases: &[String], chat: &str, o: &OllamaArgs) -> PasteOptions {
    let mut p = PasteOptions::new(name, chat);
    p.aliases = aliases.to_vec();
    if let Some(m) = &o.model {
        p.model = m.clone();
    }
    if let Some(h) = &o.ollama {
        p.host = h.clone();
    }
    p.chunk_chars = std::env::var("MIMIC_PASTE_CHUNK").ok().and_then(|v| v.parse().ok()).unwrap_or(DEFAULT_CHUNK_CHARS);
    p
}

fn run_paste(text: &str, opts: &PasteOptions) -> Result<Vec<Message>> {
    let started = Instant::now();
    eprintln!("splitting paste with {} at {} ...", opts.model, opts.host);
    let r = parse_paste(text, opts)?;
    eprint!("{}", review_table(&r.messages));
    for d in &r.dropped {
        eprintln!("  dropped: {d}");
    }
    eprintln!("{} messages, {} dropped, in {:.1?}", r.messages.len(), r.dropped.len(), started.elapsed());
    Ok(r.messages)
}

fn main() -> Result<()> {
    let cli = Cli::parse();
    match cli.cmd {
        Cmd::Authors { paths, name, json } => {
            let opts = ParseOptions { owner: name.unwrap_or_else(|| "me".into()) };
            let (msgs, _, report) = load_with_report(&paths, &opts)?;
            let counts = author_counts(&msgs);
            if json {
                let authors: Vec<_> = counts.iter().map(|(n, c)| serde_json::json!({"name": n, "count": c})).collect();
                println!("{}", serde_json::json!({ "authors": authors, "files": report, "messages": msgs.len() }));
            } else {
                for (author, count) in counts {
                    println!("{count:>8}  {author}");
                }
            }
        }
        Cmd::Build { paths, name, aliases, pastes, ollama, out } => {
            if paths.is_empty() && pastes.is_empty() {
                bail!("give export paths, --paste files, or both");
            }
            let opts = ParseOptions { owner: name.clone() };
            let (mut msgs, mut formats) = if paths.is_empty() { (Vec::new(), Vec::new()) } else { load(&paths, &opts)? };
            for p in &pastes {
                let text = std::fs::read_to_string(p).with_context(|| format!("reading {}", p.display()))?;
                let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("paste");
                let po = paste_opts(&name, &aliases, &format!("paste/{stem}"), &ollama);
                msgs.extend(run_paste(&text, &po)?);
                formats.push("paste".into());
            }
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
        Cmd::Paste { file, name, aliases, chat, ollama, out } => {
            let mut text = String::new();
            match file.as_ref().filter(|f| f.as_os_str() != "-") {
                Some(f) => text = std::fs::read_to_string(f).with_context(|| format!("reading {}", f.display()))?,
                None => {
                    std::io::stdin().read_to_string(&mut text)?;
                }
            }
            let msgs = run_paste(&text, &paste_opts(&name, &aliases, &chat, &ollama))?;
            let mut buf = Vec::new();
            for m in &msgs {
                serde_json::to_writer(&mut buf, m)?;
                buf.push(b'\n');
            }
            match out {
                Some(o) => {
                    std::fs::write(&o, &buf)?;
                    eprintln!("wrote {} (use it as a `build` input)", o.display());
                }
                None => std::io::stdout().write_all(&buf)?,
            }
        }
        Cmd::Push { bundle, server, token } => {
            let token = token
                .or_else(|| std::env::var("MIMIC_TOKEN").ok())
                .context("no upload token: pass --token or set MIMIC_TOKEN (create one in the web app's Settings)")?;
            let reply = mimic_parse::push::push(&bundle, &server, &token)?;
            println!("{}", serde_json::to_string_pretty(&reply)?);
        }
    }
    Ok(())
}

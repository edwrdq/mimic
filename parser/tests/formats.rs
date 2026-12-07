use std::io::Write;
use std::path::{Path, PathBuf};

use mimic_parse::formats::{collect_files, parse_all, parse_path, ParseOptions};
use mimic_parse::{author_counts, select_person, Message, Source};

fn fixture(rel: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures").join(rel)
}

fn parse(rel: &str) -> (String, Vec<Message>) {
    let p = parse_path(&fixture(rel), &ParseOptions { owner: "Alex Rivera".into() }).unwrap().expect("recognised");
    (p.format.to_string(), p.messages)
}

fn texts(msgs: &[Message]) -> Vec<(&str, &str)> {
    msgs.iter().map(|m| (m.author.as_str(), m.text.as_str())).collect()
}

#[test]
fn whatsapp_android() {
    let (fmt, msgs) = parse("whatsapp/WhatsApp Chat with Sam.txt");
    assert_eq!(fmt, "whatsapp");
    assert_eq!(
        texts(&msgs),
        vec![
            ("Sam", "you coming tonight?"),
            ("Alex Rivera", "ya prob"),
            ("Alex Rivera", "wait what time"),
            ("Sam", "like 10\nit's at marcos place"),
            ("Alex Rivera", "bet 🔥🔥"),
            ("Alex Rivera", "lmao ok see u there"),
            ("Alex Rivera", "tacos tmrw??"),
        ]
    );
    assert!(msgs.iter().all(|m| m.chat == "whatsapp/Sam" && m.source == Source::Export));
    // 12/13/24 forces month-first; 9:02 PM -> 21:02
    assert_eq!(msgs[0].ts.as_deref(), Some("2024-12-01T21:02:00"));
    assert_eq!(msgs[6].ts.as_deref(), Some("2024-12-13T23:15:00"));
}

#[test]
fn whatsapp_ios() {
    let (_, msgs) = parse("whatsapp/ios_chat.txt");
    assert_eq!(
        texts(&msgs),
        vec![
            ("Jordan", "did u see the game"),
            ("Alex Rivera", "nah i was at work"),
            ("Alex Rivera", "who won"),
            ("Jordan", "celtics by 20\nlol"),
            ("Alex Rivera", "ugh of course"),
        ]
    );
    // 13/12/2024 forces day-first
    assert_eq!(msgs[3].ts.as_deref(), Some("2024-12-13T08:16:30"));
    assert_eq!(msgs[0].ts.as_deref(), Some("2024-12-01T21:02:11"));
}

#[test]
fn whatsapp_crlf_and_zip() {
    let dir = tempfile::tempdir().unwrap();
    let raw = std::fs::read_to_string(fixture("whatsapp/WhatsApp Chat with Sam.txt")).unwrap();
    let crlf = raw.replace('\n', "\r\n");

    let txt = dir.path().join("WhatsApp Chat with Sam.txt");
    std::fs::write(&txt, &crlf).unwrap();
    let a = parse_path(&txt, &ParseOptions::default()).unwrap().unwrap();

    // .zip is gitignored, so the zip fixture is built here from the .txt one
    let zpath = dir.path().join("WhatsApp Chat - Sam.zip");
    let mut zw = zip::ZipWriter::new(std::fs::File::create(&zpath).unwrap());
    zw.start_file("_chat.txt", zip::write::SimpleFileOptions::default()).unwrap();
    zw.write_all(crlf.as_bytes()).unwrap();
    zw.finish().unwrap();
    let b = parse_path(&zpath, &ParseOptions::default()).unwrap().unwrap();

    let (_, expected) = parse("whatsapp/WhatsApp Chat with Sam.txt");
    assert_eq!(a.messages, expected);
    assert_eq!(b.format, "whatsapp");
    assert_eq!(b.messages, expected);
}

#[test]
fn whatsapp_24h_and_narrow_space_ampm() {
    let text = "01/12/2024, 21:02 - Sam: hi\n02/12/2024, 9:05\u{202f}am - Alex: morning\n";
    let msgs = mimic_parse::formats::whatsapp::parse_text(text, "x");
    assert_eq!(msgs.len(), 2);
    // no field > 12, Android defaults to month-first
    assert_eq!(msgs[0].ts.as_deref(), Some("2024-01-12T21:02:00"));
    assert_eq!(msgs[1].ts.as_deref(), Some("2024-02-12T09:05:00"));
}

#[test]
fn telegram_single_chat() {
    let (fmt, msgs) = parse("telegram/result.json");
    assert_eq!(fmt, "telegram");
    assert_eq!(
        texts(&msgs),
        vec![
            ("Sam", "u up?"),
            ("Alex Rivera", "ya check this https://example.com lol"),
            ("Alex Rivera", "its so good"),
            ("Sam", "WOW"),
        ]
    );
    assert!(msgs.iter().all(|m| m.chat == "telegram/Sam"));
    assert_eq!(msgs[0].ts.as_deref(), Some("2024-12-01T21:00:00"));
}

#[test]
fn telegram_full_export() {
    let (_, msgs) = parse("telegram/full_export.json");
    let chats: Vec<&str> = msgs.iter().map(|m| m.chat.as_str()).collect();
    assert_eq!(chats, vec!["telegram/Book Club", "telegram/Book Club", "telegram/Sam", "telegram/Sam"]);
    assert!(msgs.iter().any(|m| m.author == "unknown" && m.text == "hello from a deleted account"));
}

#[test]
fn discord_chat_exporter() {
    let (fmt, msgs) = parse("discord/dce.json");
    assert_eq!(fmt, "discord");
    assert_eq!(texts(&msgs), vec![("Sam", "anyone playing tonight"), ("alexr", "im down after 9")]);
    assert_eq!(msgs[0].chat, "discord/Friends #general");
}

#[test]
fn discord_data_package() {
    let (fmt, msgs) = parse("discord/package/c111/messages.json");
    assert_eq!(fmt, "discord-package");
    // oldest first, owner as author, attachment-only message dropped
    assert_eq!(texts(&msgs), vec![("Alex Rivera", "omw"), ("Alex Rivera", "yeah ill bring snacks")]);
    assert_eq!(msgs[0].ts.as_deref(), Some("2024-12-01T21:00:00"));
    // channel.json next to it is not a chat
    assert!(parse_path(&fixture("discord/package/c111/channel.json"), &ParseOptions::default()).unwrap().is_none());
}

#[test]
fn imessage_txt() {
    let (fmt, msgs) = parse("imessage/+15555550123.txt");
    assert_eq!(fmt, "imessage");
    assert_eq!(
        texts(&msgs),
        vec![
            ("+15555550123", "hey are we still on for dinner"),
            ("Me", "yes!!\nwhat time works"),
            ("+15555550123", "7?"),
            ("Me", "perfect see u then"),
        ]
    );
    assert_eq!(msgs[0].ts.as_deref(), Some("2023-05-02T16:46:42"));
}

#[test]
fn csv_and_jsonl() {
    let (fmt, msgs) = parse("csv/chat.csv");
    assert_eq!(fmt, "csv");
    assert_eq!(msgs.len(), 4);
    assert_eq!(msgs[3].text, "\"maybe\" just became no");
    assert_eq!(msgs[2].text, "moving day 😭");
    assert!(msgs.iter().all(|m| m.chat == "csv/sms"));

    let (fmt, msgs) = parse("csv/chat.jsonl");
    assert_eq!(fmt, "jsonl");
    assert_eq!(texts(&msgs), vec![("Jordan", "coffee?"), ("Alex Rivera", "always")]);
    assert_eq!(msgs[0].chat, "jsonl/chat");
}

#[test]
fn unknown_text_is_skipped() {
    assert!(parse_path(&fixture("paste/convo.txt"), &ParseOptions::default()).unwrap().is_none());
}

#[test]
fn folder_scan_authors_and_aliases() {
    let files = collect_files(&[fixture("")]);
    let opts = ParseOptions { owner: "Alex Rivera".into() };
    let msgs: Vec<Message> = parse_all(&files, &opts)
        .into_iter()
        .filter_map(|r| r.result.unwrap())
        .flat_map(|p| p.messages)
        .collect();
    let counts = author_counts(&msgs);
    assert_eq!(counts[0].0, "Alex Rivera");

    let aliases = vec!["Me".to_string(), "alexr".to_string()];
    let picked = select_person(msgs, "Alex Rivera", &aliases);
    assert!(!picked.iter().any(|m| m.author == "Me" || m.author == "alexr"));
    // the Telegram "Book Club" chat has no message from Alex, so it is dropped
    assert!(!picked.iter().any(|m| m.chat == "telegram/Book Club"));
    assert!(picked.iter().any(|m| m.chat == "imessage/+15555550123"));
}

mod common;

use std::path::Path;
use std::process::Command;
use std::sync::LazyLock;

use regex::Regex;
use serde_json::{json, Value};

use mimic_parse::paste::{parse_paste, PasteOptions};
use mimic_parse::Source;

fn ollama_reply(spans: Value) -> String {
    json!({"model": "qwen4_35b", "message": {"role": "assistant", "content": spans.to_string()}, "done": true}).to_string()
}

fn opts(url: &str) -> PasteOptions {
    let mut o = PasteOptions::new("Alex Rivera", "paste/convo");
    o.host = url.to_string();
    o.aliases = vec!["Alex".into()];
    o
}

const CONVO: &str = include_str!("../../fixtures/paste/convo.txt");

#[test]
fn slices_exact_text_from_line_ranges() {
    let mock = common::serve(|_| {
        (
            200,
            ollama_reply(json!({"messages": [
                {"author": "Sam", "start_line": 1, "end_line": 1, "ts": null},
                {"author": "Alex", "start_line": 2, "end_line": 2, "ts": null},
                {"author": "Alex", "start_line": 3, "end_line": 3, "ts": "9:02"},
                {"author": "Sam", "start_line": 4, "end_line": 5, "ts": null},
                {"author": "Alex", "start_line": 7, "end_line": 7, "ts": null},
                {"author": "Alex", "start_line": 9, "end_line": 12, "ts": null}
            ]})),
        )
    });
    let r = parse_paste(CONVO, &opts(&mock.url)).unwrap();
    let got: Vec<(&str, &str)> = r.messages.iter().map(|m| (m.author.as_str(), m.text.as_str())).collect();
    assert_eq!(
        got,
        vec![
            ("Sam", "are you still coming saturday"),
            ("Alex Rivera", "ya"),
            ("Alex Rivera", "wait is it at ur place or marcos"),
            ("Sam", "mine\nbring chips pls"),
            ("Alex Rivera", "ok bet 🔥"),
        ]
    );
    assert!(r.messages.iter().all(|m| m.source == Source::Paste && m.chat == "paste/convo"));
    // a ts that isn't in the message's lines is not trusted
    assert_eq!(r.messages[2].ts, None);
    assert_eq!(r.dropped.len(), 1);
    assert!(r.dropped[0].contains("outside the paste"));

    // the request: structured output, no thinking, temperature 0, numbered lines
    let reqs = mock.received.lock().unwrap();
    assert_eq!(reqs.len(), 1);
    assert_eq!(reqs[0].path, "/api/chat");
    let body: Value = serde_json::from_slice(&reqs[0].body).unwrap();
    assert_eq!(body["think"], json!(false));
    assert_eq!(body["stream"], json!(false));
    assert_eq!(body["options"]["temperature"], json!(0));
    assert_eq!(body["model"], json!("qwen4_35b"));
    assert!(body["format"]["properties"]["messages"].is_object());
    let user = body["messages"][1]["content"].as_str().unwrap();
    assert!(user.contains("1| Sam: are you still coming saturday"));
    assert!(user.contains("7| Alex: ok bet 🔥"));
    assert!(user.contains("Alex Rivera (the person being mimicked)"));
}

#[test]
fn drops_overlapping_and_reversed_ranges() {
    let mock = common::serve(|_| {
        (
            200,
            ollama_reply(json!({"messages": [
                {"author": "Sam", "start_line": 1, "end_line": 2, "ts": null},
                {"author": "Alex", "start_line": 2, "end_line": 3, "ts": null},
                {"author": "Sam", "start_line": 5, "end_line": 4, "ts": null}
            ]})),
        )
    });
    let r = parse_paste(CONVO, &opts(&mock.url)).unwrap();
    assert_eq!(r.messages.len(), 1);
    assert_eq!(r.dropped.len(), 2);
}

static LINE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(\d+)\| (\w+): ").unwrap());

/// A fake model that splits on `Name:` prefixes, so chunking can be tested on long pastes.
fn rule_based(req: &common::Received) -> (u16, String) {
    let body: Value = serde_json::from_slice(&req.body).unwrap();
    let user = body["messages"][1]["content"].as_str().unwrap();
    let mut spans: Vec<Value> = Vec::new();
    for line in user.lines() {
        if let Some(c) = LINE.captures(line) {
            let n: i64 = c[1].parse().unwrap();
            spans.push(json!({"author": &c[2], "start_line": n, "end_line": n, "ts": null}));
        } else if let Some((n, _)) = line.split_once("| ") {
            if let (Ok(n), Some(last)) = (n.parse::<i64>(), spans.last_mut()) {
                last["end_line"] = json!(n);
            }
        }
    }
    (200, ollama_reply(json!({ "messages": spans })))
}

#[test]
fn long_pastes_are_chunked_with_overlap_and_deduped() {
    let mut paste = String::new();
    for i in 0..300 {
        let who = if i % 3 == 0 { "Sam" } else { "Alex" };
        paste.push_str(&format!("{who}: message number {i}\n"));
        if i % 10 == 0 {
            paste.push('\n');
        }
    }
    let mock = common::serve(rule_based);
    let mut o = opts(&mock.url);
    o.chunk_chars = 600;
    let r = parse_paste(&paste, &o).unwrap();
    let nums: Vec<String> = r.messages.iter().map(|m| m.text.clone()).collect();
    let expected: Vec<String> = (0..300).map(|i| format!("message number {i}")).collect();
    assert_eq!(nums, expected);
    assert!(r.dropped.is_empty(), "{:?}", r.dropped);
    assert!(mock.received.lock().unwrap().len() > 5, "should take several chunks");
}

#[test]
fn unreachable_ollama_is_a_clear_error() {
    let mut o = opts("http://127.0.0.1:9");
    o.chunk_chars = 6000;
    let err = parse_paste(CONVO, &o).unwrap_err();
    assert!(format!("{err:#}").contains("could not reach Ollama"));
}

#[test]
fn cli_paste_then_build_with_the_jsonl() {
    let mock = common::serve(rule_based);
    let dir = tempfile::tempdir().unwrap();
    let jsonl = dir.path().join("pasted.jsonl");
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures/paste/convo.txt");
    let o = Command::new(env!("CARGO_BIN_EXE_mimic-parse"))
        .arg("paste")
        .arg(&fixture)
        .args(["--name", "Alex Rivera", "--alias", "Alex", "--chat", "sam-sms", "--ollama", &mock.url, "-o"])
        .arg(&jsonl)
        .output()
        .unwrap();
    assert!(o.status.success(), "{}", String::from_utf8_lossy(&o.stderr));
    let stderr = String::from_utf8_lossy(&o.stderr);
    assert!(stderr.contains("author"), "review table on stderr");
    let lines: Vec<Value> =
        std::fs::read_to_string(&jsonl).unwrap().lines().map(|l| serde_json::from_str(l).unwrap()).collect();
    assert_eq!(lines.len(), 5);
    assert_eq!(lines[3]["text"], json!("mine\nbring chips pls"));
    assert_eq!(lines[3]["source"], json!("paste"));

    // build accepts the reviewed JSONL and keeps source: paste
    let out = dir.path().join("a.mimic");
    let ok = Command::new(env!("CARGO_BIN_EXE_mimic-parse"))
        .arg("build")
        .arg(&jsonl)
        .args(["--name", "Alex Rivera", "-o"])
        .arg(&out)
        .status()
        .unwrap();
    assert!(ok.success());
    let (h, msgs) = mimic_parse::bundle::read_file(&out).unwrap();
    assert_eq!(h.counts.person, 3);
    assert!(msgs.iter().all(|m| m.source == Source::Paste));

    // and build --paste runs the split itself
    let out2 = dir.path().join("b.mimic");
    let ok = Command::new(env!("CARGO_BIN_EXE_mimic-parse"))
        .arg("build")
        .args(["--name", "Alex Rivera", "--alias", "Alex", "--ollama", &mock.url, "--paste"])
        .arg(&fixture)
        .arg("-o")
        .arg(&out2)
        .status()
        .unwrap();
    assert!(ok.success());
    let (h, msgs) = mimic_parse::bundle::read_file(&out2).unwrap();
    assert_eq!(h.counts.messages, 5);
    assert_eq!(msgs[0].chat, "paste/convo");
}

#[test]
fn paste_without_a_name_keeps_authors_as_written() {
    let mock = common::serve(rule_based);
    let mut o = PasteOptions::new("", "paste/x");
    o.host = mock.url.clone();
    let r = parse_paste(CONVO, &o).unwrap();
    assert_eq!(r.messages[1].author, "Alex");
    let body: Value = serde_json::from_slice(&mock.received.lock().unwrap()[0].body).unwrap();
    assert!(!body["messages"][1]["content"].as_str().unwrap().contains("Known names"));
}

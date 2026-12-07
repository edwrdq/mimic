use std::path::{Path, PathBuf};
use std::process::Command;

use mimic_parse::bundle;

fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures")
}

#[test]
fn build_writes_a_readable_bundle_with_only_the_persons_chats() {
    let dir = tempfile::tempdir().unwrap();
    let out = dir.path().join("alex.mimic");
    let status = Command::new(env!("CARGO_BIN_EXE_mimic-parse"))
        .arg("build")
        .arg(fixtures())
        .args(["--name", "Alex Rivera", "--alias", "Me", "--alias", "alexr", "-o"])
        .arg(&out)
        .status()
        .unwrap();
    assert!(status.success());

    let bytes = std::fs::read(&out).unwrap();
    assert_eq!(&bytes[..4], &[0x28, 0xB5, 0x2F, 0xFD], "zstd magic");

    let (header, msgs) = bundle::read_file(&out).unwrap();
    assert_eq!(header.mimic, 1);
    assert_eq!(header.name, "Alex Rivera");
    assert_eq!(header.aliases, vec!["Me", "alexr"]);
    assert_eq!(header.counts.messages, msgs.len());
    assert!(header.sources.contains(&"whatsapp".to_string()));
    assert!(header.sources.contains(&"imessage".to_string()));
    assert!(!msgs.iter().any(|m| m.chat == "telegram/Book Club"));
    assert!(!msgs.iter().any(|m| m.author == "Me"));
    assert_eq!(header.counts.person, msgs.iter().filter(|m| m.author == "Alex Rivera").count());
}

#[test]
fn build_fails_for_unknown_person() {
    let dir = tempfile::tempdir().unwrap();
    let out = dir.path().join("x.mimic");
    let o = Command::new(env!("CARGO_BIN_EXE_mimic-parse"))
        .arg("build")
        .arg(fixtures().join("whatsapp"))
        .args(["--name", "Nobody", "-o"])
        .arg(&out)
        .output()
        .unwrap();
    assert!(!o.status.success());
    assert!(String::from_utf8_lossy(&o.stderr).contains("no messages by"));
    assert!(!out.exists());
}

#[test]
fn authors_json_reports_authors_and_files() {
    let o = Command::new(env!("CARGO_BIN_EXE_mimic-parse"))
        .args(["authors", "--json", "--name", "Alex Rivera"])
        .arg(fixtures())
        .output()
        .unwrap();
    assert!(o.status.success());
    let v: serde_json::Value = serde_json::from_slice(&o.stdout).unwrap();
    assert_eq!(v["authors"][0]["name"], "Alex Rivera");
    let files = v["files"].as_array().unwrap();
    let skipped: Vec<&str> = files.iter().filter(|f| f["status"] == "skipped").map(|f| f["path"].as_str().unwrap()).collect();
    assert!(skipped.iter().any(|p| p.ends_with("convo.txt")), "plain-text paste is reported as skipped");
    assert!(files.iter().any(|f| f["format"] == "telegram"));
}

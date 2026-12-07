mod common;

use std::path::Path;
use std::process::Command;

fn build_bundle(dir: &Path) -> std::path::PathBuf {
    let out = dir.join("alex.mimic");
    let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures/whatsapp");
    let ok = Command::new(env!("CARGO_BIN_EXE_mimic-parse"))
        .arg("build")
        .arg(fixtures)
        .args(["--name", "Alex Rivera", "-o"])
        .arg(&out)
        .status()
        .unwrap();
    assert!(ok.success());
    out
}

#[test]
fn push_sends_the_bundle_with_the_token() {
    let mock = common::serve(|r| {
        if r.header("authorization") == Some("Bearer mimic_good") {
            (201, r#"{"persona":{"id":1,"name":"Alex Rivera"},"added":9}"#.into())
        } else {
            (401, r#"{"error":"not logged in and no valid upload token"}"#.into())
        }
    });
    let dir = tempfile::tempdir().unwrap();
    let bundle = build_bundle(dir.path());

    let reply = mimic_parse::push::push(&bundle, &format!("{}/", mock.url), "mimic_good").unwrap();
    assert_eq!(reply["added"], 9);
    {
        let reqs = mock.received.lock().unwrap();
        assert_eq!(reqs[0].path, "/api/bundles");
        assert_eq!(reqs[0].header("content-type"), Some("application/octet-stream"));
        assert_eq!(reqs[0].body, std::fs::read(&bundle).unwrap());
    }

    let err = mimic_parse::push::push(&bundle, &mock.url, "mimic_bad").unwrap_err();
    assert!(format!("{err:#}").contains("401: not logged in"));

    // CLI reads the token from MIMIC_TOKEN
    let o = Command::new(env!("CARGO_BIN_EXE_mimic-parse"))
        .arg("push")
        .arg(&bundle)
        .args(["--server", &mock.url])
        .env("MIMIC_TOKEN", "mimic_good")
        .output()
        .unwrap();
    assert!(o.status.success());
    assert!(String::from_utf8_lossy(&o.stdout).contains("\"added\": 9"));
}

#[test]
fn push_refuses_a_file_that_is_not_a_bundle() {
    let dir = tempfile::tempdir().unwrap();
    let f = dir.path().join("x.mimic");
    std::fs::write(&f, b"hello").unwrap();
    let err = mimic_parse::push::push(&f, "http://127.0.0.1:9", "t").unwrap_err();
    assert!(format!("{err:#}").contains("not a valid bundle"));
}

//! Upload a bundle to the web app with an upload token from Settings.

use std::path::Path;
use std::time::Duration;

use anyhow::{bail, Context, Result};

use crate::bundle;

pub fn agent(timeout: Duration) -> ureq::Agent {
    // ureq is built without a bundled crypto provider; use ring (already installed is fine).
    let _ = rustls::crypto::ring::default_provider().install_default();
    ureq::Agent::config_builder()
        .timeout_global(Some(timeout))
        .http_status_as_error(false)
        .build()
        .into()
}

/// POST the bundle to `{server}/api/bundles`. Returns the server's JSON reply.
pub fn push(path: &Path, server: &str, token: &str) -> Result<serde_json::Value> {
    // Check it locally first so a wrong file fails fast with a clear message.
    let (header, msgs) = bundle::read_file(path).with_context(|| format!("{} is not a valid bundle", path.display()))?;
    let bytes = std::fs::read(path)?;
    let url = format!("{}/api/bundles", server.trim_end_matches('/'));
    eprintln!("uploading {} ({} messages, {} KB) to {url}", header.name, msgs.len(), bytes.len().div_ceil(1024));

    let mut resp = agent(Duration::from_secs(600))
        .post(&url)
        .header("Authorization", &format!("Bearer {token}"))
        .header("Content-Type", "application/octet-stream")
        .send(&bytes[..])
        .with_context(|| format!("could not reach {url}"))?;
    let status = resp.status().as_u16();
    let body = resp.body_mut().read_to_string().unwrap_or_default();
    if !(200..300).contains(&status) {
        let msg = serde_json::from_str::<serde_json::Value>(&body)
            .ok()
            .and_then(|v| v.get("error").and_then(|e| e.as_str()).map(str::to_string))
            .unwrap_or(body);
        bail!("server answered {status}: {msg}");
    }
    Ok(serde_json::from_str(&body).unwrap_or(serde_json::Value::Null))
}

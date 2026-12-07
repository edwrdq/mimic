use serde::{Deserialize, Serialize};

/// Where a message came from: a chat export file, or plain text pasted and split by a model.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    #[default]
    Export,
    Paste,
}

/// One chat message, the unit every parser returns.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Message {
    /// ISO 8601 timestamp; optional for pasted text.
    pub ts: Option<String>,
    pub author: String,
    pub text: String,
    pub chat: String,
    #[serde(default)]
    pub source: Source,
}

impl Message {
    pub fn export(ts: Option<String>, author: impl Into<String>, text: impl Into<String>, chat: impl Into<String>) -> Self {
        Message { ts, author: author.into(), text: text.into(), chat: chat.into(), source: Source::Export }
    }
}

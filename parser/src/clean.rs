//! Noise removal shared by every parser.

/// Invisible direction and formatting marks that exports sprinkle into text.
const INVISIBLE: &[char] = &[
    '\u{200e}', '\u{200f}', '\u{202a}', '\u{202b}', '\u{202c}', '\u{202d}', '\u{202e}', '\u{2066}', '\u{2067}',
    '\u{2068}', '\u{2069}', '\u{feff}', '\u{200b}',
];

const EDITED_SUFFIXES: &[&str] = &["<This message was edited>", "<Mensaje editado>", "(edited)"];

/// Whole-message texts that are placeholders, not something the person typed.
const NOISE_EXACT: &[&str] = &[
    "<media omitted>",
    "media omitted",
    "image omitted",
    "video omitted",
    "audio omitted",
    "sticker omitted",
    "gif omitted",
    "document omitted",
    "contact card omitted",
    "location omitted",
    "this message was deleted",
    "this message was deleted.",
    "you deleted this message",
    "you deleted this message.",
    "message deleted",
    "missed voice call",
    "missed video call",
    "missed group voice call",
    "missed group video call",
    "voice call",
    "video call",
    "null",
    "waiting for this message. this may take a while.",
    "pinned a message.",
];

/// Strip invisible marks, the "edited" suffix and surrounding whitespace.
/// Returns None when nothing typed by a person is left (media, deletions, calls, empty).
pub fn clean_text(raw: &str) -> Option<String> {
    let mut s: String = raw.chars().filter(|c| !INVISIBLE.contains(c)).collect();
    s = s.replace("\r\n", "\n").replace('\r', "\n");
    let mut trimmed = s.trim().to_string();
    loop {
        let before = trimmed.len();
        for suf in EDITED_SUFFIXES {
            if let Some(rest) = trimmed.strip_suffix(suf) {
                trimmed = rest.trim_end().to_string();
            }
        }
        if trimmed.len() == before {
            break;
        }
    }
    if trimmed.is_empty() {
        return None;
    }
    let lower = trimmed.to_lowercase();
    if NOISE_EXACT.contains(&lower.as_str()) {
        return None;
    }
    // WhatsApp iOS attachments: "<attached: 00000012-PHOTO-2024-01-01.jpg>"
    if lower.starts_with("<attached:") && lower.ends_with('>') {
        return None;
    }
    // WhatsApp "file.pdf (file attached)"
    if lower.ends_with("(file attached)") && !lower.contains('\n') {
        return None;
    }
    Some(trimmed)
}

/// Remove a UTF-8 BOM and normalise CRLF / CR line endings to LF.
pub fn normalise_newlines(s: &str) -> String {
    let s = s.strip_prefix('\u{feff}').unwrap_or(s);
    if s.contains('\r') {
        s.replace("\r\n", "\n").replace('\r', "\n")
    } else {
        s.to_string()
    }
}

/// "2024-12-01 21:05:00" -> "2024-12-01T21:05:00"; everything else unchanged.
pub fn normalise_ts(s: &str) -> String {
    let s = s.trim();
    let b = s.as_bytes();
    if b.len() >= 19 && b[4] == b'-' && b[7] == b'-' && b[10] == b' ' && b[13] == b':' {
        let mut out = s.to_string();
        out.replace_range(10..11, "T");
        return out;
    }
    s.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drops_noise_and_keeps_text() {
        assert_eq!(clean_text("<Media omitted>"), None);
        assert_eq!(clean_text("\u{200e}image omitted"), None);
        assert_eq!(clean_text("This message was deleted"), None);
        assert_eq!(clean_text("Missed voice call"), None);
        assert_eq!(clean_text("   "), None);
        assert_eq!(clean_text("lol ok <This message was edited>").as_deref(), Some("lol ok"));
        assert_eq!(clean_text("\u{200f}hi\u{200e} there ").as_deref(), Some("hi there"));
        assert_eq!(clean_text("Hello").as_deref(), Some("Hello"));
    }

    #[test]
    fn newlines_and_ts() {
        assert_eq!(normalise_newlines("\u{feff}a\r\nb\rc"), "a\nb\nc");
        assert_eq!(normalise_ts("2024-12-01 21:05:00"), "2024-12-01T21:05:00");
        assert_eq!(normalise_ts("2024-12-01T21:05:00"), "2024-12-01T21:05:00");
    }
}

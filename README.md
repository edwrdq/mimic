# mimic

A web app that replies the way one person texts. A native Rust CLI (`mimic-parse`) parses chat
exports on your fastest machine into a small `.mimic` bundle; a Next.js app with SQLite turns
the bundle into examples and a style profile, and generates replies through any model on
OpenRouter. See [ARCHITECTURE.md](ARCHITECTURE.md) for the design.

## Consent and privacy

mimic is meant for **your own messages, or people who have agreed** to be mimicked.

- Raw export files stay on the machine that parses them. The bundle holds only the chats you pick
  (those where the person speaks), and it is deleted after ingest; the server keeps the parsed
  messages in one SQLite file you can back up or delete.
- The app sits behind a login. Don't host someone's messages on a page without one.
- Every reply sends real past messages to OpenRouter and to whichever provider serves the model.
  Free models are often served by providers that log or train on prompts; check OpenRouter's
  privacy settings before using real chats.
- No export, bundle, database or `.env` file belongs in git; `.gitignore` excludes `exports/`,
  `*.mimic`, `*.db`, `*.zip` and `.env*`.

## Parser (`parser/`)

```sh
cd parser
cargo build --release
./target/release/mimic-parse authors ~/exports                      # who's in there, with counts
./target/release/mimic-parse build ~/exports --name "Alex" --alias Me -o alex.mimic
MIMIC_TOKEN=mimic_... ./target/release/mimic-parse push alex.mimic --server https://your-server

# pasted plain text, split by a local model through Ollama (OLLAMA_HOST, MIMIC_OLLAMA_MODEL)
./target/release/mimic-parse paste convo.txt --name "Alex" --chat sam-sms -o sam.jsonl   # review table on stderr
./target/release/mimic-parse build ~/exports sam.jsonl --name "Alex" -o alex.mimic          # or: build --paste convo.txt
```

Create the upload token in the web app under Settings.

Supported: WhatsApp (.txt or .zip, Android and iOS), Telegram Desktop JSON, DiscordChatExporter
JSON, Discord data package (`messages.json`, needs `--name`), imessage-exporter `-f txt`, and any
CSV/JSONL with timestamp, author and text columns. Folders are scanned recursively.

Static Linux build: `cargo build --release --target x86_64-unknown-linux-musl`
(needs `musl-tools`, or `CC_x86_64_unknown_linux_musl=clang`).

## Web app (`web/`)

```sh
cd web
npm install
npm run dev        # http://localhost:3000
npm test
```

Environment (server only):

| Variable | Purpose |
| --- | --- |
| `OPENROUTER_API_KEY` | OpenRouter key for replies. Never sent to the browser. |
| `MIMIC_PASSWORD` | Optional fixed login password. Without it, the first visit chooses one: set it before exposing the server. |
| `MIMIC_DB` | SQLite path (default `web/data/mimic.db`). |
| `OLLAMA_HOST` | Default Ollama URL for paste parsing (default `http://localhost:11434`). |

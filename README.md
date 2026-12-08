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
npm run dev        # http://localhost:3000, this machine only
npm run build && npm run serve   # production, listening on every interface (LAN, Tailscale) on port 3000
npm test
```

**First run:** the login page asks for a one-time setup code before you choose a password, so nobody
else on the network can claim it first. The code is printed in the server log and written to
`web/data/setup-code.txt` (readable only by you); both go away once the password is set.

**Uploading raw exports from the web app:** on the Import page, "Upload exports" takes Telegram or
Discord `.json`, WhatsApp `.txt`/`.zip`, iMessage `.txt`, `.csv`/`.jsonl`, and plain `.txt` files of
pasted messages. They are processed on the server's machine: `mimic-parse` (built in `parser/`, or
`MIMIC_PARSE_BIN`) parses exports, and Ollama (URL and model in Settings) splits pasted text. You
pick the person, it builds, and the uploaded files are deleted (abandoned uploads after 2 hours).

### Running in the background

`npm run serve` stops for good if it crashes or the machine reboots. To keep it up, run it as a
systemd user service (Linux) with [deploy/mimic.service](deploy/mimic.service). It restarts 5 seconds
after a crash and starts on boot.

The file assumes the repo is at `~/Documents/github/mimic` and npm is at `/usr/bin/npm`; edit it if
not. Stop any `npm run serve` already using port 3000, then, from the repo root:

```sh
(cd web && npm install && npm run build)
mkdir -p ~/.config/systemd/user web/data
cp deploy/mimic.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now mimic
loginctl enable-linger      # start on boot, and keep running after logout
```

Day to day:

```sh
systemctl --user status mimic
systemctl --user stop mimic
(cd web && npm run build) && systemctl --user restart mimic   # after changing code
tail -f web/data/server.log
```

Local models need Ollama, which runs separately as its own service.

Environment (server only):

| Variable | Purpose |
| --- | --- |
| `OPENROUTER_API_KEY` | OpenRouter key for replies. Never sent to the browser. |
| `MIMIC_PASSWORD` | Optional fixed login password. Without it, the first visit chooses one: set it before exposing the server. |
| `MIMIC_DB` | SQLite path (default `web/data/mimic.db`). |
| `OLLAMA_HOST` | Default Ollama URL for paste parsing (default `http://localhost:11434`). |
| `MIMIC_PARSE_BIN` | Path to `mimic-parse` for web uploads (default: `../parser/target/release/mimic-parse`). |

# Progress

Build plan steps 1–6 from ARCHITECTURE.md are done, one commit each. Step 7 ("pick from Open choices") is for you.
Choices that differ from the plan are in [DECISIONS.md](DECISIONS.md).

| Step | Commit | State |
| --- | --- | --- |
| 1. Parser crate | `f377c99` | done |
| 2. Bundle and CI | `100c2e8` | done; CI written but never run (no remote) |
| 3. Next.js skeleton | `8ddcdd5` | done |
| 4. Ingest + paste | `0d180f4` | done |
| 5. Chat | `cc4db53` | done; the live smoke test found an empty-reply problem, fixed but not re-verified live |
| 6. Design pass + PWA | `9c83f9d` | done; not checked on a real phone |

## Update: network access and web uploads

- The app runs on this laptop on port 3000 (LAN and Tailscale) as the systemd user service `mimic`, which restarts it after a crash or reboot (see the README, "Running in the background"). The log is in `web/data/server.log`.
- First run needs the setup code in `web/data/setup-code.txt`.
- Import → "Upload exports" parses raw exports and plain-text pastes on the laptop (mimic-parse + Ollama). Checked live on fake fixtures: WhatsApp and Telegram parsed, the paste was split by `qwen4_35b`, and the persona was built in about 10 s.
- Tests now: Rust 28 passed, web 52 passed (the export tests run the real binary against a mock Ollama).

## Test results (step 6)

- **Rust** (`cd parser && cargo test`): 26 passed, 0 failed. Covers every format, CRLF/BOM, WhatsApp .zip, bundle round trip, `build`, `paste` (mock Ollama: line ranges, overlap and range checks, chunking 300 lines into several requests), and `push` (mock server: token, errors).
- **Web** (`cd web && npm test`): 48 passed, 0 failed, in 5 files. Covers migrations, login, sessions, rate limit, upload tokens, bundle ingest (including a bundle written by the real Rust binary, when it's built), turns, examples, profile numbers, FTS retrieval, paste preview and save with the verbatim check, the prompt, OpenRouter streaming (keepalives, mid-stream errors, 429, empty replies), the model list, SSE chat end to end, the manifest, icons and the photo field. OpenRouter and Ollama are mocked in every test.
- `npm run typecheck` and `next build`: clean.
- Static Linux binary: `x86_64-unknown-linux-musl` builds as `static-pie` and runs.
- Headless Chromium screenshots of every page in light, dark and phone sizes showed no console or hydration errors. Chat was driven with mocked `/api/models` and `/api/chat`.

## Live checks against real services

- **Ollama (`qwen4_35b`, `think: false`)**: `mimic-parse paste fixtures/paste/convo.txt` split the fake paste into the right 5 messages with the right authors and exact text, in 13.6 s including model load.
- **OpenRouter smoke test** (one model list call plus one chat completion, run through the Next.js server because `OPENROUTER_API_KEY` wasn't in my shell; Next.js loaded it from `web/.env.local`, which I didn't open):
  - The model list worked: 12 free models, `openrouter/free`, and DeepSeek V4.1 Flash (`deepseek/deepseek-v4.1-flash-1017`).
  - The chat call to `openrouter/free` answered 200 but streamed **no text**, so no bubbles appeared. The most likely cause is a thinking model spending the 400-token budget on reasoning. The fix: requests now send `reasoning: {effort: "minimal", exclude: true}`, and an empty stream shows a clear error instead of nothing. **This is not verified live.** Try one message in the chat page with a specific `:free` model and with DeepSeek.

## How to run

```sh
# parser
cd parser
cargo build --release
./target/release/mimic-parse authors ~/exports --name "Your Name"
./target/release/mimic-parse build ~/exports --name "Alex" --alias Me -o alex.mimic

# web app (needs OPENROUTER_API_KEY; optional MIMIC_PASSWORD, MIMIC_DB, OLLAMA_HOST)
cd web
npm install
npm run build && npm start        # or: npm run dev
# open http://localhost:3000, choose a password, create an upload token in Settings, then:
MIMIC_TOKEN=mimic_... ../parser/target/release/mimic-parse push alex.mimic --server http://localhost:3000
```

The static Linux binary: `cargo build --release --target x86_64-unknown-linux-musl`, which needs `musl-tools`. On this machine, which has no `musl-gcc`, use `CC_x86_64_unknown_linux_musl=clang`.

## What's left

1. **Try your real export:** `mimic-parse authors` on it, then `build` and `push`, and check that the spec sheet matches how the person texts (build plan steps 1 and 4). Only fake fixtures were used here.
2. **Re-check OpenRouter live** (see above): one free model, `openrouter/free`, and DeepSeek.
3. **Run CI:** push the repo to GitHub. The Windows MSVC job and the `musl-tools` Linux job have never run.
4. **Check on a phone:** the persona page's halftone and the import reveal, for GPU use and battery. Install the PWA from the browser menu.
5. **Step 7, Open choices:** a "talking as" contact picker, an embeddings fallback, a fine-tune data export button, passkey login (only password login exists).
6. **Known limits:**
   - Login rate limiting is in memory, per process, keyed by `x-forwarded-for`. That header is spoofable unless a proxy sets it.
   - Bundles up to 256 MB are parsed in memory on the server.
   - The web paste box takes up to 500k characters; use `mimic-parse paste` for more.
   - Discord data packages need `--name`.
   - iMessage senders show up as phone numbers until you add them as aliases or names.
7. **Not in the repo:** a CLAUDE.md never existed. `web/.env.local` is untouched and gitignored, like `*.db`, `*.mimic`, `exports/` and `*.zip`.

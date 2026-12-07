# mimic architecture

## Overview

mimic is a web app that replies the way one person texts, usable from any device with a browser. The heavy part, parsing large chat exports, is a native Rust CLI you run on your fastest machine: Linux first, Windows later. It writes a compact parsed bundle that you upload to the web app. Everything else is TypeScript: a Next.js app with a small database, and replies from any model on OpenRouter. There is no training step in v1.

- **Input:** chat exports from WhatsApp (including the .zip), Telegram, Discord, iMessage, or any CSV/JSONL with timestamp, author and text, plus conversations pasted as plain text, split into messages by a local model through Ollama.
- **Output:** a chat page that streams replies as separate texts, a persona "spec sheet" of how they text, and an optional fine-tuning dataset.
- **Non-goals for v1:** sending messages to real chat apps, voice, embeddings, fine-tuning, multiple users, macOS builds of the parser.
- **Consent:** it is meant for your own messages or people who have agreed. Raw export files stay on the machine that parses them, the bundle holds only the chats you pick, the app sits behind a login, and no export, bundle or database file enters git.

## Components and data flow

```
INGEST (once per persona)
  Chat exports / pasted text
        |  (fastest machine, Linux)
        v
  mimic-parse (Rust CLI)  --->  person.mimic bundle (zstd JSONL)
                                       |  mimic-parse push / upload
                                       v
  Server (Next.js): turns + examples + style profile  --->  SQLite (examples, FTS5 index, personas)

CHAT (every message, from any device)
  Your message (+ last 4 turns)
        -> Retriever (FTS5 bm25: top 12 + 4 random examples)
        -> Prompt builder (profile, examples, last 20 messages)
        -> OpenRouter (only outbound call)
        -> Reply streamed to the browser, split into separate bubbles
        -> saved to chat history
```

The Rust CLI parses exports on your fastest machine and uploads a bundle of only the chosen chats. The server builds examples, the profile and the search index, and handles every chat message from any device. The only things that leave the server are the prompts sent to OpenRouter.

## Data model and layout

All persona data lives in one SQLite file on the server, so it is easy to back up or delete.

| Object | Fields | Where it lives |
| --- | --- | --- |
| Message | ts (ISO 8601, optional for pasted text), author, text, chat, source (export or paste) | produced by the Rust CLI, from export files or from pasted text via Ollama |
| Bundle | header (format version, persona name, aliases, source formats, counts) + messages from the chosen chats, as zstd-compressed JSONL | a `.mimic` file on the parsing machine, then uploaded; not kept after ingest |
| Turn | chat, author, ts, parts (consecutive messages by one author) | computed on the server at ingest |
| Example | id, persona_id, chat, ts, context (up to 6 earlier turns: author, text), reply (the person's burst) | `examples` table |
| Search index | last, context, reply text per example | `examples_fts` FTS5 table |
| Profile | name, message_count, median and p90 length, % lowercase start, % period end, % emoji, % ! and ?, avg messages per turn, top emojis, top words | `personas.profile` JSON column |
| Chats | saved conversations with the mimic | `chats` and `chat_messages` tables |

The OpenRouter key is a server environment variable and never reaches the browser.

Repo layout:

```
mimic/
  parser/             Rust workspace: native CLI `mimic-parse` (Linux first, Windows later)
    src/formats/      one module per export format
    src/paste.rs      pasted text -> messages via Ollama
    src/bundle.rs     .mimic writer (zstd JSONL)
    src/push.rs       upload to the server with a token
  web/                Next.js app (App Router, TypeScript)
    app/              pages and API route handlers
    lib/ingest.ts     bundle reader, turns, examples, profile
    lib/retrieve.ts   FTS5 queries and example picking
    lib/prompt.ts     prompt builder
    lib/openrouter.ts streaming client
  fixtures/           tiny fake chats per format, used by tests
  .gitignore          target/, node_modules/, *.db, *.mimic, exports/, *.zip, .env*
```

## Export parsing

The parser is the only Rust in the project: a native CLI, `mimic-parse`, built for Linux first (x86_64, a static musl binary so it runs on any distro) and Windows later (x86_64 MSVC). Run it on whichever machine is fastest; it never needs the web server except to upload.

- **Speed:** files are parsed in parallel with `rayon`; large JSON (a full Telegram export can be hundreds of MB) is streamed with `serde_json`'s streaming deserializer instead of loaded whole; WhatsApp .zip files are read in place with the `zip` crate.
- **Portability from day one:** paths through `std::path` only, CRLF line endings and UTF-8 BOMs handled (Windows exports have both), no Unix-only APIs, CI builds and tests both targets even while Linux is the focus.
- **Commands:** `mimic-parse authors <paths>` lists everyone with counts; `mimic-parse build <paths> --name NAME [--alias X] [--paste FILE] -o alex.mimic` writes the bundle with only chats where that person speaks; `mimic-parse push alex.mimic --server URL` uploads it with a token created in the web app's Settings.

One parser per source, auto-detected by file extension and shape, all returning `Message`. A folder is scanned recursively.

| Source | How to get it | Detection | Notes |
| --- | --- | --- | --- |
| WhatsApp | Export chat, without media | .txt (or .zip) with date-time-author lines | Android `12/1/24, 9:02 PM - Name: text` and iOS `[01/12/2024, 21:02:11] Name: text`; continuation lines join the previous message; system lines end it |
| Telegram | Telegram Desktop, Export data, JSON | .json with `messages` or `chats.list` | `text` can be a string or a list of entity objects; skip `type: service` |
| Discord (others too) | DiscordChatExporter, JSON | .json with `channel` | author = nickname, else name |
| Discord (own data package) | Privacy settings, request data | .json list with `Contents` | only the owner's messages, no context; needs `--name` |
| iMessage | imessage-exporter `-f txt` | .txt whose blocks start with `May 02, 2023  4:46:42 PM` | sender line is a phone number or `Me`; skip attachment and tapback blocks |
| Anything else | your own conversion | .csv or .jsonl | columns matched loosely: ts/timestamp/date, author/from/sender, text/content/message |

All parsers drop noise: media placeholders, deleted messages, missed calls, invisible direction marks, and the "edited" suffix. `mimic-parse authors` lists everyone with message counts, and `--alias` merges the names one person appears under (for example "Me" in iMessage and a display name in WhatsApp).

## Pasted messages (AI parsing with Ollama)

Conversations pasted as plain text, with no export format, are split into messages by a local model served through Ollama (https://ollama.com/blog/structured-outputs). The model runs on your own machine, so pasted chats stay private like exports do.

- **CLI:** `mimic-parse paste [FILE or stdin] --name NAME [--alias X] --chat LABEL` calls Ollama at `http://localhost:11434/api/chat` (override with `OLLAMA_HOST`). The results go into the same bundle (`mimic-parse build <paths> --paste FILE`), tagged `source: paste`.
- **Web:** a Paste box on the Import page sends the text to the server, which forwards it to an Ollama URL set in Settings (for example the fast machine over Tailscale). If no Ollama is reachable, the box says so and points to the CLI.
- **Call:** `stream: false`, `temperature: 0`, and `format` set to a JSON schema: `{ messages: [{ author, text, ts (nullable) }] }`, so the reply is always valid JSON.
- **Prompt:** split the paste into messages in order; copy each message's text exactly (no spelling fixes, no summaries); use author names as written, mapped to the known names given; `unknown` when unclear; timestamps only if they appear.
- **Long pastes:** split on blank lines into chunks of about 6,000 characters that overlap by two messages, then drop the duplicates.
- **Verbatim check:** style is the whole point, so a rewritten message is worse than a missing one. Every returned text must appear in the paste after whitespace is normalised; anything that doesn't is dropped and reported.
- **Review before saving:** the CLI prints a table of author and text, and the web shows a preview where authors can be reassigned with one click.
- **Model:** set in config. Tested and working: `qwen4_35b` returned correct structured JSON (right authors, exact text). It is a thinking model, so send `"think": false` in the request: thinking took most of the 7 s on a 3-line test and isn't needed for splitting text. Try a second model on the same paste and keep the one that passes the verbatim check most often.

## Turns, examples and style profile

The unit of style is a burst, not a single message: people often send "ya prob" then "wait what time" as two texts. These steps run in TypeScript on the server when a bundle is uploaded.

1. **Group into turns.** Consecutive messages from the same author in the same chat become one turn with `parts[]`.
2. **Build examples.** For every turn by the target person, keep up to 6 earlier turns from the same chat as context and the burst as the reply. Each turn is capped at 600 characters.
3. **Measure the profile** from the target's messages (bare links excluded): median and 90th-percentile length, how often they start lowercase, end with a period, use emoji, `!` or `?`, average messages per turn, top 10 emojis and top 60 words.

The profile becomes a short bullet list in the prompt. Concrete numbers ("starts lowercase 100% of the time") steer the model better than adjectives like "casual".

## Retrieval

Retrieval uses SQLite's built-in FTS5 full-text index (https://sqlite.org/fts5.html), whose `bm25()` function ranks matches and takes a weight per column. Keywords already find "what did they say last time someone mentioned tacos", with no extra service and no embedding model.

- **Columns per example:** `last` (the message they replied to, weight 2), `context` (earlier turns, weight 1), `reply` (their burst, weight 1), linked to `examples` by rowid.
- **Query:** the words of the last 4 chat messages plus the new one, each quoted and joined with OR, filtered to the persona.
- **Pick:** the top 12 hits, skipping any example within 2 positions of one already chosen in the same chat, because neighbours share most of their context. Then add 4 random examples that have context, so the voice stays general when nothing matches.
- **Driver:** `better-sqlite3` on a Node server, which runs queries synchronously and fast.

## Prompting and the OpenRouter call

Each reply is one streamed chat-completions call to OpenRouter (https://openrouter.ai/docs/guides/features/compatibility), which is OpenAI-compatible. A Next.js route handler makes the call with `fetch` (or the `openai` npm package pointed at OpenRouter's base URL) and relays the token stream to the browser as server-sent events.

| Detail | Value |
| --- | --- |
| Endpoint | `POST https://openrouter.ai/api/v1/chat/completions` |
| Auth | `Authorization: Bearer <key>`, key from the `OPENROUTER_API_KEY` server env var |
| App headers (optional) | `HTTP-Referer` and `X-OpenRouter-Title: mimic` |
| Model | a `provider/model` slug chosen in the chat window's model picker (see Model picker below) |
| Streaming | `stream: true`; ignore SSE lines starting with `:` (keepalives); a chunk with an `error` key means the stream failed mid-way |
| temperature / max_tokens | 1.1 / 400 |

**System prompt, rebuilt every turn:**

1. Role: you are writing text messages as NAME; match their length, casing, punctuation, slang, emoji, humour and opinions; don't sound like an assistant or be more polite or wordy than they are.
2. The profile as bullets with real numbers.
3. The retrieved examples, each formatted as `Them: ...` / `NAME: ...` lines with one line per message in a burst, separated by `---`.
4. Closing rules: reply only with NAME's next message(s), one per line; don't invent private facts (addresses, numbers, events) that aren't in the examples.

**Then** the last 20 chat messages as user/assistant turns, then the new message.

**Streaming into bubbles:** strip a leading `NAME:`, and start a new bubble at each newline as tokens arrive, with a short typing pause between bubbles so a burst feels like real texts.

**Privacy:** every prompt carries real past messages to OpenRouter and whichever provider serves the model. Check OpenRouter's privacy settings to exclude providers that log or train on prompts.

### Model picker (free models + DeepSeek)

The chat window has a model picker in its header, so you can switch models mid-conversation and compare replies.

- **Free models, live:** the server fetches `GET https://openrouter.ai/api/v1/models` (cached for an hour) and lists every chat model whose slug ends in `:free` (prompt and completion price 0). Don't hard-code free slugs: OpenRouter's free list changes often, and older free models such as `deepseek/deepseek-r1:free` have been removed.
- **Also always shown:** `openrouter/free` (OpenRouter's router that picks any available free model), and DeepSeek V4.1 Flash as the paid fallback, found in the same model list by name. If a free DeepSeek variant appears in the list, it shows up automatically.
- **Default:** the last model you picked, stored per persona. Out of the box, the first free model; DeepSeek if no free model answers.
- **Free-tier limits** (from a [Dec 2026 check](https://klymentiev.com/blog/openrouter-free-tier)): 20 requests a minute, and 50 a day until the account has bought $10 of credits in total, then 1,000 a day. The daily count resets at 00:00 UTC. A 429 response shows "free limit reached" in the picker and offers to switch to DeepSeek, instead of failing silently. Free providers can also refuse with 429 on their own.
- **Labels:** each option shows its name, "free" or its price per million tokens, and context length, all from the model list.
- **Privacy trade-off:** free endpoints are often served by providers that log or train on prompts, and blocking those in OpenRouter's privacy settings can hide most free models. Show a one-line note under the free group so it's a conscious choice for real messages.

## Pages and API

The app is Next.js (App Router) with React and TypeScript, served from one small Node server so the same SQLite file is reachable from every device. It is responsive and installable as a PWA, so it works like an app on a phone. React is picked because the halftone and gradient library below ships React components.

| Page | What it shows | API routes |
| --- | --- | --- |
| Login | a single-user passkey or password | `POST /api/session` |
| Import | upload a `.mimic` bundle (or watch one arrive from `mimic-parse push`), paste box, confirm the person and aliases, see build progress | `POST /api/bundles` (token or session auth), `POST /api/paste`, `POST /api/personas/:id/build` |
| Persona | halftone portrait, the profile as a printed spec sheet, sample real bursts | `GET /api/personas`, `GET` / `DELETE /api/personas/:id` |
| Chat | model picker in the header (free models + DeepSeek), streamed replies as separate bubbles, a drawer showing which past examples were used for each reply | `GET /api/models` (free + DeepSeek, cached from OpenRouter), `POST /api/chat` (SSE stream), `POST /api/chat/dry-run` |
| Settings | temperature, examples per reply, Ollama URL, upload tokens for the CLI | `POST /api/tokens` |

## Design direction

The look is printed matter: newsprint paper, ink, one signal colour, and halftone used where it means something, not as wallpaper. The idea fits the product, since a mimic is a reproduction of a person, the way a halftone is a reproduction of a photo.

- **Palette:** warm paper off-white, near-black ink, one accent (signal orange). Dark mode inverts to ink paper with cream dots, keeping the same accent.
- **Type:** a tight neo-grotesk for UI and names, plus a monospace for numbers, timestamps and the spec sheet (for example Inter Tight and JetBrains Mono, both free).
- **Shape:** 2 to 4 px corners, 1 px ink rules, no drop shadows or glass. Crop marks and registration marks as small details on cards.
- **Halftone where it carries meaning:**
  - Persona portrait: their photo through a halftone dot filter on a hex grid, ink on paper. This is the persona's identity across the app.
  - Home and empty states: a dot field that rises into an orange glow, with dots swelling under the cursor.
  - Typing indicator: a small dot grid that pulses while tokens stream.
  - Import: a dithered reveal that resolves as parsing progresses.
  - Panels: a static grain gradient with paper texture, cheap to render.
- **Bubbles:** flat. Theirs are ink on paper, yours are inverted. Bursts stack tightly with a short pause between them.
- **Performance:** animate at most one shader at a time, pause shaders when the tab is hidden, cap pixel count, and respect reduced-motion settings. On phones, swap animated shaders for a static frame rendered once, to save battery.

References to study before designing:

| Reference | What to take from it |
| --- | --- |
| [Paper Shaders: Halftone Dots](https://shaders.paper.design/halftone-dots) | The portrait filter. Props for hex grid, dot style (classic, gooey, holes, soft), grain and contrast. Apache 2.0, React package `@paper-design/shaders-react`. |
| [Paper Shaders: Grain Gradient](https://shaders.paper.design/grain-gradient) and [Dithering](https://shaders.paper.design/dithering) | Panel backgrounds and the import reveal. |
| [CMYK halftone shader, rosettes on warm paper](https://www.shadcn.io/shaders/cmyk-halftone-shader) | The paper-and-ink colour feel for the persona card. |
| [Halftone Horizon](https://memorabl.es/work/halftone-horizon) by Malay Patel | The home screen: a dot sky arching into an orange glow, with cursor-lens dots. |
| [Watch Texture](https://memorabl.es/work/watch-texture) and [Fluid Orb Texture](https://memorabl.es/work/fluid-orb-texture) | Hover-reactive dot grids for the typing indicator and empty states. |
| [Ghost Studio rebrand](https://memorabl.es/work/ghost-studio-rebrand) | Grey halftone collage with noise, for the persona page header. |
| [DOTBOY identity](https://memorabl.es/work/dotboy) | Dots that hold numerals, an idea for showing profile stats as a dot matrix. |
| [Mineral Collection on Codrops](https://tympanus.net/codrops/?p=124903) | Dithered, archival "specimen card" layout for the persona spec sheet. |
| [Memorables: halftone collection](https://memorabl.es/inspiration/halftone-design) | 16 more halftone works to browse. |

## Open choices

Each row has a recommendation that keeps v1 small. Change any of them before you start building.

| Decision | Options | Recommendation | Why |
| --- | --- | --- | --- |
| Parser output | Upload a bundle of messages, or run turns, examples and profile in Rust too and upload those | Messages only | Keeps Rust to parsing, as decided (pasted text included). Moving turn grouping and the profile into Rust later is easy if ingest on the server gets slow. |
| Hosting | One small Node server with SQLite (a VPS, Fly.io, Railway, or a home machine on Tailscale), or Vercel with hosted Postgres | One Node server + SQLite | Simplest to run and back up, and FTS5 gives BM25 for free. Serverless needs Postgres full-text instead, which ranks differently. |
| Login | Single-user passkey or password, or full accounts | Single user | It's your data on your server. A hosted page with someone's messages behind no login is the one thing to avoid. |
| Model | Free models only, or free + paid DeepSeek | Free first, DeepSeek V4.1 Flash as fallback, all in the chat picker | Free costs nothing but has daily limits and weaker privacy. Compare replies with the examples drawer open. |
| Retrieval | FTS5 BM25, or embeddings (sqlite-vec or pgvector) | FTS5 | No model or extra cost. Add embeddings only if it misses paraphrases ("starving" vs "hungry"). |
| Who the mimic is talking to | One generic voice, or weighted to a specific contact | Generic first, then a "talking as" picker | People text each friend differently; boosting examples from chats with that contact is a small change to the picker. |
| Facts about their life | None, or a fact sheet summarised once at ingest | None in v1 | A fact sheet costs a pass over the whole export and concentrates private details in one place. |
| Fine-tuning | Prompting only, or a LoRA on an open model | Prompting only in v1 | Keep an "export fine-tune data" button so a LoRA can be served later behind any OpenAI-compatible endpoint. |

## Build plan

Build in this order. Each step ends with something you can run.

1. **Parser crate.** `parser/` with one fixture and one test per format, starting with the export you actually have. `mimic-parse authors` on your real export should show sensible counts; time it on the biggest file.
2. **Bundle and CI.** `mimic-parse build` writing `.mimic` files; GitHub Actions building and testing a static Linux binary (x86_64-unknown-linux-musl), with a Windows job (x86_64-pc-windows-msvc) added once Linux is solid.
3. **Next.js skeleton.** App Router, SQLite schema and migrations, single-user login, upload tokens, `.gitignore` for `*.db`, `*.mimic` and exports, README with the consent note.
4. **Ingest.** `POST /api/bundles` plus `mimic-parse push`; build turns, examples, profile and the FTS5 index. Check the profile numbers match your sense of how the person texts. Then add the paste command with Ollama, its verbatim check and review table, and the web Paste box last.
5. **Chat.** Prompt builder, dry-run route to read the prompt, then streaming from OpenRouter into bubbles. Mock `fetch` in tests.
6. **Design pass.** Palette, type and components first, then add shaders one at a time from the references, checking GPU use on a phone as you go. PWA manifest last.
7. **Then pick from Open choices.**

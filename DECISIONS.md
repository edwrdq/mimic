# Decisions

Choices made while building that differ from, or fill gaps in, ARCHITECTURE.md.

## Process

- **No CLAUDE.md existed** in the repo when the build started; ARCHITECTURE.md was the only spec.
- **No real exports were used.** Everything ran on the fake fixtures in `fixtures/`. "`mimic-parse authors` on your real export" from build step 1 is left for you to try. Timing used a synthetic export instead: 1M Telegram messages (177 MB) plus 1M WhatsApp lines (60 MB) parsed in ~1.2 s on this machine.

## Parser

- **Chat names are prefixed with the format** (`whatsapp/Sam`, `telegram/Sam`), so two chats with the same name from different apps stay separate conversations when turns are grouped.
- **Discord data package author** is the `--name` value (default `me` for `authors`), because the package holds only the owner's messages. Its `messages.json` is read whole, not streamed: package files are one per channel and small. Telegram and DiscordChatExporter JSON are streamed.
- **WhatsApp date order** (day-first or month-first) is decided per file: any first field over 12 means day-first, any second field over 12 means month-first, otherwise Android defaults to month-first and iOS to day-first.
- **The `.zip` WhatsApp fixture is built inside the test** from the `.txt` fixture, because `*.zip` is gitignored.
- **`.gitattributes` marks `fixtures/**` as `-text`** so Windows checkouts keep the exact bytes; the CRLF tests add CRLF themselves.
- **Static musl build locally** uses `CC_x86_64_unknown_linux_musl=clang` because this machine has no `musl-gcc` (zstd and rustls' aws-lc need a C compiler). CI installs `musl-tools`. The result is a `static-pie` binary.
- **Windows CI job is included now** (Linux tests were all green first) but could not be run locally.
- **Bundle header** is the first JSONL line: `{"mimic": 1, name, aliases, sources, counts: {messages, chats, person}, created_unix}`. The `mimic` key is the format version.

## Pasted text

- **Line ranges instead of copied text.** Per your instructions, the model gets numbered lines and returns `{author, start_line, end_line, ts}`; the text is sliced from the paste in code, with `"think": false`. ARCHITECTURE.md's schema had the model return `text`. Slicing makes every message verbatim by construction, so the verbatim check becomes: reject ranges that are out of bounds, reversed or overlapping; strip a leading `[time] Name:` header (or a name-only line) in code; keep a `ts` only if it appears in the message's own lines.
- **The web Save step still runs a text verbatim check** (whitespace-normalised substring of the paste), because the browser sends the reviewed messages back.
- **Chunk overlap** works on line numbers: the next chunk starts at the second-to-last message of the previous one, and the later chunk's answer wins for those lines.
- **`mimic-parse paste -o file.jsonl`** writes JSONL with `"source": "paste"`, which `build` accepts as an input, so a reviewed paste can go into a bundle. `build --paste FILE` also works directly.
- The same algorithm is ported to TypeScript (`web/lib/paste.ts`) for the web Paste box, with the Ollama URL and model from Settings.

## Web app

- **Login:** `MIMIC_PASSWORD` if set; otherwise the first visit chooses a password (scrypt hash in `settings`). Set `MIMIC_PASSWORD`, or log in once, before exposing the server. Sessions are random tokens in an HttpOnly, SameSite=Lax cookie (Secure behind https), stored as sha256. 5 failed logins per 15 minutes per client gets a 429.
- **Parsed messages are kept in a `messages` table.** The bundle file itself is not kept, but the server needs the messages to rebuild examples after aliases change or a paste is added.
- **Uploading a bundle builds immediately.** A persona is matched by name (case-insensitive); pushing again adds only new messages (exact duplicates by chat, ts, author and text are skipped). Alias edits on the Import page are applied with "Save & rebuild" (`POST /api/personas/:id/build`).
- **Example context is stored as `[{author, parts}]`** rather than `{author, text}`, so the prompt can print one line per message in a burst.
- **Settings** has its own route, `GET/POST /api/settings` (temperature, examples per reply, random examples, Ollama URL and model), which ARCHITECTURE.md's route table doesn't list.
- **TypeScript 7 and Next.js 16** are the current releases and are used as-is. `npm run typecheck` turns off incremental mode because TS 7's cache gave stale errors.

## Chat

- **Bubble splitting happens on the server.** `/api/chat` streams SSE events (`meta` with the examples used, `typing` with the bubble being written, `bubble` per finished text, `error`, `done`); the browser adds the typing pause between bubbles. A leading `NAME:` (full name or first name) is stripped from every bubble, not only the first, because models often prefix each line.
- **The assistant reply is saved as one `chat_messages` row** with bubbles joined by newlines, plus the model and the example ids, so the examples drawer works for old replies too.
- **Empty replies are an error, not silence.** The one real smoke test (below) got a 200 stream with no content from `openrouter/free`. The client now raises "the model returned no text (finish_reason …)" when that happens, and every request sends `reasoning: {effort: "minimal", exclude: true}` so thinking models don't spend the 400-token budget on hidden reasoning. Whether that fixes the empty reply is **not yet verified** against the live API: you allowed one real call only.
- **Smoke test ran through the Next.js server**, because `OPENROUTER_API_KEY` wasn't set in the shell this build ran in; Next.js loaded it from `web/.env.local` (the file was never opened or printed by me). It made one `GET /models` call and one chat completion.
- **DeepSeek V4.1 Flash is found by matching** `deepseek` + `v4.1` + `flash` in the model id or name, excluding `:free` variants (which land in the free group). The live list showed `deepseek/deepseek-v4.1-flash-1017`.
- **Default model** when the persona has no saved pick: the first `:free` model alphabetically (not `openrouter/free`), then `openrouter/free`. The automatic "DeepSeek if no free model answers" fallback is the picker's "switch to DeepSeek" button after a 429, not an automatic retry, so money is never spent without a click.

## TLS in the parser

- **rustls with `ring` instead of ureq's default `aws-lc`.** Once `push` and `paste` actually used ureq, the static musl build failed to link `aws-lc-sys` on this machine (its C was built against glibc headers through the clang workaround). With `ring` the static-pie build links and runs. CI still installs `musl-tools`. HTTPS from the static binary uses the bundled webpki roots; it was not exercised against a live https server here.

## Design pass

- **Panels use CSS, not WebGL.** "A static grain gradient with paper texture" is a CSS gradient plus an SVG `feTurbulence` noise tile, so no panel costs a WebGL context (browsers cap them at ~16 per page).
- **The home and login dot field is canvas 2D, not a shader.** It redraws only on resize and pointer moves (no animation loop), and ignores the pointer on phones and with reduced motion.
- **One WebGL shader per page at most:** the halftone portrait (Paper Shaders `HalftoneDots`, hex grid, `speed: 0`, so one frame) on the persona page, and the `Dithering` import reveal, which animates only while an upload is running. Both cap their pixel count and render a static frame on phones (`pointer: coarse` and narrow) or with reduced motion. The typing indicator is a CSS 3x3 dot grid.
- **Persona photo:** added as migration 2 (`personas.photo`), a JPEG data URL downscaled to 512 px in the browser (max 1.5 MB, JPEG/PNG/WebP only). Without a photo the portrait halftones a generated monogram. Home-page avatars are plain grayscale `<img>`s, so the list never opens several WebGL contexts.
- **PWA:** `app/manifest.ts`, PNG icons drawn by `next/og` at `/icons/192|512|180` (plus a maskable variant), `public/icon.svg`, and a service worker that only serves an offline page for navigations. It never caches pages or API responses, since they hold private messages.
- **Phone GPU use was not measured.** No phone was available; the phone screenshot came from headless Chromium with a mobile viewport. Check the persona page and import reveal on a real phone.
- **Picking a model no longer bumps `updated_at`**, so the persona list order and the Import page's "Arrived" notice only react to real data changes.

## After v1: network access and web uploads

- **The app listens on every interface** (`npm run serve` = `next start -H 0.0.0.0 -p 3000`). The ufw firewall on this laptop allows port 3000 only from the LAN subnet `10.0.0.0/24` and on `tailscale0`, not from anywhere.
- **First-run setup code.** Once the app is reachable over the network, "the first visitor chooses the password" isn't safe. Setting the password now needs a 6-digit code from the server log or `web/data/setup-code.txt` (mode 600). Failed setup attempts share one global limit (5 per 15 minutes), so rotating `x-forwarded-for` can't be used to brute-force the code.
- **Raw exports can be uploaded in the web app and are parsed by the Rust CLI on the server machine**, not reimplemented in TypeScript. `/api/exports` saves the files to a private folder next to the database (`web/data/uploads/<random id>`, mode 700) and runs `mimic-parse authors --json`. Any `.txt` file it doesn't recognise as an export goes through `mimic-parse paste` (Ollama URL and model from Settings). Then `/api/exports/:id` runs `build` for the person you pick and ingests the bundle. The raw files are deleted after the build, on discard, or after 2 hours. This bends the original rule that raw exports never leave the parsing machine: here the laptop is both the parsing machine and the server.
- **Plain-text files uploaded this way skip the per-message review** that the Paste box has: their authors show up in the "who is the person" list instead. Use the Paste box when you want to check each split.
- **`mimic-parse authors --json`** and **`paste` without `--name`** were added to the CLI for this flow.
- **`web/data/` is gitignored as a whole** (database, setup code, uploads, server log).

## Risograph palette

- The palette moved from newsprint and signal orange to risograph: cream paper `#f7f3ec`, ink `#1a1a1a`, fluorescent pink `#ff3ea5` and a teal second ink `#00a99d`. In dark mode the paper is `#141313` and the inks are `#ff5cb4` and `#2dd4bf`. ARCHITECTURE.md still describes the orange palette; this supersedes it.
- In light mode the fluorescent inks are only 2.7–2.9:1 against the paper, so they are used for fills (buttons, the horizon, the icon dot). Text in an accent color uses deeper shades of the same inks (`--accent-text` `#c0177b`, `--accent-2-text` `#00776e`, both above 4.5:1).
- Pink stays the primary accent (buttons, focus, progress). Teal marks secondary things: link hovers, status lines, and the band of the dot horizon below the pink glow.

## Favouring recent examples

- Retrieval multiplies each match's bm25 relevance by a recency weight: `0.25 + 0.75 × 0.5^(age / half-life)`. Age is counted back from the persona's newest message, not from today, so an archive that stops years ago isn't penalised as a whole. A very old example keeps a quarter of its relevance, so it still wins when it matches much better.
- With recency on, retrieval considers up to 25× as many bm25 candidates (at most 500) before re-ranking, so a recent match further down the bm25 list can still surface.
- Random examples are drawn with the same weights (weighted sampling without replacement).
- Undated examples, mostly pastes, count as recent: pastes are usually recent conversations.
- The half-life is a global setting, `recencyHalfLifeDays` (default 365; 0 turns it off). The style profile still covers all messages; basing it on a recent period is a possible next step.

## No cap on turn length

- Examples keep every turn whole. The 600-character cap per turn from ARCHITECTURE.md was removed at the user's request, so long messages and long bursts reach the prompt as written. One very long example can make a prompt large; the per-reply example counts in Settings are the lever for that.
- Existing personas keep capped examples until rebuilt ("Save & rebuild" on the Import page, or any new upload for them).

## Local Ollama models in chat

- Installed Ollama models appear in the chat model picker under "Local (Ollama)", with ids `ollama/<name>`. They use the Ollama URL from Settings, the same one paste parsing uses. Embedding models are left out.
- Replies come from Ollama's native `/api/chat` (streamed NDJSON) with `think: false`. Models that reject that flag are retried without it. They go through the same bubble splitting as OpenRouter replies.
- A local model is never the default pick (a big one is slow to load on a laptop) unless it's the only model available. The model list loads from Ollama and OpenRouter independently, so either can be down without hiding the other.

## Status page

- `/status` shows the GPU (temperature, load, power, clock and VRAM from `nvidia-smi`, with a mood line for the temperature), what Ollama has loaded and how much of it is on the GPU, CPU temperature and fans (Linux hwmon), memory, battery, uptime, and the app's own counts. It refreshes every 3 seconds while the tab is visible, and keeps three minutes of temperature and load history in the browser.
- Every probe is optional: no `nvidia-smi` or no hwmon gives empty values, not errors. Several open status pages share one probe per second.
- Reads from `/sys` are marked `turbopackIgnore` so the build doesn't try to trace them.

## Chat export and import

- "export" on the chat page downloads the chat as JSON: `{mimicChat: 1, persona, title, createdAt, messages: [{role, content, model, at}]}`. "import" restores such a file as a new chat on the persona you're viewing, keeping its title, models and times. Importing never merges into or overwrites an existing chat.
- Which examples each reply used isn't exported: those ids point at examples that are rebuilt whenever the persona gets new data. Restored replies have no examples link.
- A file exported from a different persona can still be imported; the page says so.

## Bigger local context and compacting

- **Local chat models get `num_ctx` from Settings** (`ollamaContext`, default 16384). Ollama otherwise used 4096 for `qwen4_35b`, and silently dropped the start of longer prompts, which is the instructions and examples. 16k costs about 1.1 GB more memory for that model.
- **The 20-message history cutoff is gone. Long chats are compacted instead.** Before a reply, if the chat's messages since its last summary pass `compactAfterTokens` (default 6000, estimated at 3.5 characters a token; 0 = never), everything but the last `compactKeepMessages` (default 10) is merged into a running summary. The summary is written by the same model the chat uses, stored on the chat (`summary`, `summary_upto`), and placed in the system prompt; only the newer messages are sent as turns.
- The chat page shows "Compacting…" while it happens. A failed summary doesn't fail the reply: the full history is sent that time, with a notice. "compact now" does it on demand.
- Chat exports carry the summary and how many messages it covers, so an imported chat stays compacted.
- "show prompt" reports estimated token sizes and the compaction state.

## Background service

- **The app runs as a systemd user service** (`deploy/mimic.service`), replacing a detached `npm run serve`. A user service needs no root; with lingering on, it starts at boot without a login.
- `Restart=always` with a 5-second wait, so systemd's start limit (5 tries in 10 seconds) never makes it give up.
- Output is appended to `web/data/server.log`, where the docs already point for the setup code.

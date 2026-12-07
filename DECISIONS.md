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

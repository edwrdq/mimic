/**
 * Pasted plain text -> messages through Ollama. Same method as parser/src/paste.rs:
 * the model gets numbered lines and returns {author, start_line, end_line, ts} per message;
 * the text is sliced from the paste here, so it is verbatim by construction.
 */

export type PastedMessage = { author: string; text: string; ts: string | null; start_line: number; end_line: number };

export type PasteOptions = {
  url: string;
  model: string;
  name: string;
  aliases: string[];
  chunkChars?: number;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

type Span = { author: string; start_line: number; end_line: number; ts: string | null };

export class OllamaUnreachable extends Error {}

export const SCHEMA = {
  type: "object",
  properties: {
    messages: {
      type: "array",
      items: {
        type: "object",
        properties: {
          author: { type: "string" },
          start_line: { type: "integer" },
          end_line: { type: "integer" },
          ts: { type: ["string", "null"] },
        },
        required: ["author", "start_line", "end_line", "ts"],
      },
    },
  },
  required: ["messages"],
};

export const SYSTEM_PROMPT = `You split a pasted chat conversation into its individual messages.
The paste is given as numbered lines, \`N| text\`. Reply with JSON: {"messages": [{"author", "start_line", "end_line", "ts"}]}, in order.
Rules:
- Each message is a contiguous range of lines, start_line to end_line inclusive. Include the sender name or timestamp header lines that belong to the message.
- A line that starts with a sender name (like \`Sam: ...\`) starts a new message. A line without a sender continues the previous message.
- Never return text, only line numbers. Ranges must not overlap.
- author: the sender's name as written. If it clearly refers to one of the known names, use that known name. Use "unknown" when unclear.
- ts: the message's timestamp exactly as written in the paste, or null if there is none.
- Leave out blank lines between messages and system notices ("X joined", "Messages are encrypted").`;

export function ollamaUrl(host: string): string {
  let h = host.trim().replace(/\/+$/, "");
  if (!/^https?:\/\//.test(h)) h = `http://${h}`;
  return h.replace("://0.0.0.0", "://localhost");
}

const TS_PREFIX =
  /^(?:\[[^\]]{0,40}\]\s*)?(?:\d{1,4}[./-]\d{1,2}[./-]\d{1,4},?\s*)?(?:\d{1,2}[:.]\d{2}(?:[:.]\d{2})?\s*(?:[AaPp]\.?\s?[Mm]\.?)?\s*[-–]?\s*)?/;
const TS_ONLY =
  /^\s*\[?(?:\d{1,4}[./-]\d{1,2}[./-]\d{1,4},?\s*)?\d{1,2}[:.]\d{2}(?:[:.]\d{2})?\s*(?:[AaPp]\.?\s?[Mm]\.?)?\]?\s*$/;

/** Text after a `[time] Name:` header, "" for a name-only line, null when the line has no header. */
export function stripHeader(line: string, names: string[]): string | null {
  const s = line.trimStart();
  const afterTs = s.slice(s.match(TS_PREFIX)?.[0].length ?? 0);
  const sorted = names.map((n) => n.trim()).filter(Boolean).sort((a, b) => b.length - a.length);
  for (const n of sorted) {
    if (afterTs.slice(0, n.length).toLowerCase() !== n.toLowerCase()) continue;
    const rest = afterTs.slice(n.length).trimStart();
    if (!rest || TS_ONLY.test(rest)) return "";
    if (rest.startsWith(":") || rest.startsWith("：")) return rest.slice(1).trimStart();
  }
  return null;
}

export function sliceText(lines: string[], span: Span, names: string[]): string {
  const body = lines.slice(span.start_line - 1, span.end_line);
  if (body.length) {
    const h = stripHeader(body[0], names);
    if (h === "") {
      body.shift();
      while (body.length && TS_ONLY.test(body[0])) body.shift();
    } else if (h !== null) {
      body[0] = h;
    }
  }
  while (body.length && !body[0].trim()) body.shift();
  while (body.length && !body[body.length - 1].trim()) body.pop();
  return body.join("\n").trim();
}

function chunkEnd(lines: string[], start: number, maxChars: number): number {
  let used = 0;
  let lastBlank: number | null = null;
  for (let end = start; end <= lines.length; end++) {
    used += lines[end - 1].length + 1;
    if (!lines[end - 1].trim()) lastBlank = end;
    if (used > maxChars && end > start) {
      if (lastBlank !== null && lastBlank > start + (end - start) / 2) return lastBlank;
      return end;
    }
  }
  return lines.length;
}

async function ask(lines: string[], first: number, last: number, o: PasteOptions): Promise<Span[]> {
  const numbered = lines
    .slice(first - 1, last)
    .map((l, i) => `${first + i}| ${l}`)
    .join("\n");
  const known = [`${o.name} (the person being mimicked)`, ...o.aliases.map((a) => `${a} (also ${o.name})`)];
  const body = {
    model: o.model,
    stream: false,
    think: false,
    format: SCHEMA,
    options: { temperature: 0 },
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: `Known names: ${known.join(", ")}\n\nPaste:\n${numbered}\n` },
    ],
  };
  const url = `${ollamaUrl(o.url)}/api/chat`;
  let res: Response;
  try {
    res = await (o.fetchImpl ?? fetch)(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(o.timeoutMs ?? 600_000),
    });
  } catch (e) {
    throw new OllamaUnreachable(`could not reach Ollama at ${ollamaUrl(o.url)}: ${(e as Error).message}`);
  }
  if (!res.ok) throw new Error(`Ollama answered ${res.status}: ${await res.text()}`);
  const data = (await res.json()) as { message?: { content?: string } };
  const parsed = JSON.parse(data.message?.content ?? "") as { messages?: Span[] };
  return Array.isArray(parsed.messages) ? parsed.messages : [];
}

/** Split a paste. Returns messages in order plus reasons for anything dropped. */
export async function parsePaste(raw: string, o: PasteOptions): Promise<{ messages: PastedMessage[]; dropped: string[] }> {
  const lines = raw.replace(/^﻿/, "").replace(/\r\n?/g, "\n").split("\n");
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  const dropped: string[] = [];
  const accepted = new Map<number, PastedMessage>();
  if (lines.every((l) => !l.trim())) return { messages: [], dropped };
  const names = [o.name, ...o.aliases];
  const isPerson = (a: string) => names.some((n) => n.trim().toLowerCase() === a.trim().toLowerCase());

  const accept = (spans: Span[], lo: number, hi: number) => {
    let prevEnd = lo - 1;
    for (const s of spans) {
      const label = `lines ${s.start_line}-${s.end_line} (${s.author})`;
      if (!Number.isInteger(s.start_line) || !Number.isInteger(s.end_line) || s.start_line < lo || s.end_line > hi || s.start_line > s.end_line) {
        dropped.push(`${label}: outside the paste or reversed`);
        continue;
      }
      if (s.start_line <= prevEnd) {
        dropped.push(`${label}: overlaps the previous message`);
        continue;
      }
      prevEnd = s.end_line;
      const author = (s.author ?? "").trim() || "unknown";
      const text = sliceText(lines, s, [...names, author]);
      if (!text) {
        dropped.push(`${label}: no text after the header`);
        continue;
      }
      const rawRange = lines.slice(s.start_line - 1, s.end_line).join("\n");
      const ts = s.ts && s.ts.trim() && rawRange.includes(s.ts.trim()) ? s.ts.trim() : null;
      accepted.set(s.start_line, {
        author: isPerson(author) ? o.name : author,
        text,
        ts,
        start_line: s.start_line,
        end_line: s.end_line,
      });
    }
  };

  let start = 1;
  for (;;) {
    const end = chunkEnd(lines, start, Math.max(200, o.chunkChars ?? 6000));
    const spans = await ask(lines, start, end, o);
    if (end >= lines.length) {
      accept(spans, start, end);
      break;
    }
    const starts = spans.map((s) => s.start_line).filter((s) => s >= start && s <= end).sort((a, b) => a - b);
    let next = starts.length >= 3 ? starts[starts.length - 2] : end + 1;
    if (next <= start) next = end + 1;
    accept(spans.filter((s) => s.start_line < next), start, next - 1);
    start = next;
  }
  return { messages: [...accepted.entries()].sort((a, b) => a[0] - b[0]).map(([, m]) => m), dropped };
}

const norm = (s: string) => s.replace(/\s+/g, " ").trim();

/** Verbatim check for saving: every message text must appear in the paste after whitespace is normalised. */
export function verbatimCheck<T extends { text: string }>(paste: string, msgs: T[]): { kept: T[]; rejected: T[] } {
  const p = norm(paste);
  const kept: T[] = [];
  const rejected: T[] = [];
  for (const m of msgs) (norm(m.text) && p.includes(norm(m.text)) ? kept : rejected).push(m);
  return { kept, rejected };
}

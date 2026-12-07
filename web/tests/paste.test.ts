import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { parsePaste, stripHeader, verbatimCheck } from "@/lib/paste";
import { POST } from "@/app/api/paste/route";
import { saveSettings } from "@/lib/settings";
import { getPersona } from "@/lib/ingest";
import { fresh, login, req } from "./helpers";

const CONVO = fs.readFileSync(path.resolve(import.meta.dirname, "../../fixtures/paste/convo.txt"), "utf8");

const reply = (messages: unknown[]) =>
  new Response(JSON.stringify({ message: { role: "assistant", content: JSON.stringify({ messages }) }, done: true }), {
    headers: { "content-type": "application/json" },
  });

/** A fake model that splits on `Name:` prefixes. */
const ruleBased: typeof fetch = async (_url, init) => {
  const body = JSON.parse(String(init!.body));
  const spans: { author: string; start_line: number; end_line: number; ts: null }[] = [];
  for (const line of (body.messages[1].content as string).split("\n")) {
    const m = line.match(/^(\d+)\| (\w+): /);
    const n = line.match(/^(\d+)\| /);
    if (m) spans.push({ author: m[2], start_line: +m[1], end_line: +m[1], ts: null });
    else if (n && spans.length) spans[spans.length - 1].end_line = +n[1];
  }
  return reply(spans);
};

beforeEach(() => {
  fresh();
  vi.unstubAllGlobals();
});

describe("paste parsing", () => {
  it("sends think:false and a schema, slices exact text, maps aliases", async () => {
    const fetchImpl = vi.fn(async () =>
      reply([
        { author: "Sam", start_line: 1, end_line: 1, ts: null },
        { author: "Alex", start_line: 2, end_line: 2, ts: null },
        { author: "Alex", start_line: 3, end_line: 3, ts: null },
        { author: "Sam", start_line: 4, end_line: 5, ts: null },
        { author: "Alex", start_line: 7, end_line: 7, ts: null },
        { author: "Alex", start_line: 3, end_line: 2, ts: null },
      ]),
    );
    const r = await parsePaste(CONVO, { url: "localhost:11434", model: "qwen4_35b", name: "Alex Rivera", aliases: ["Alex"], fetchImpl });
    expect(r.messages.map((m) => [m.author, m.text])).toEqual([
      ["Sam", "are you still coming saturday"],
      ["Alex Rivera", "ya"],
      ["Alex Rivera", "wait is it at ur place or marcos"],
      ["Sam", "mine\nbring chips pls"],
      ["Alex Rivera", "ok bet 🔥"],
    ]);
    expect(r.dropped).toHaveLength(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://localhost:11434/api/chat");
    const body = JSON.parse(String(init.body));
    expect(body.think).toBe(false);
    expect(body.stream).toBe(false);
    expect(body.options.temperature).toBe(0);
    expect(body.format.properties.messages.type).toBe("array");
    expect(body.messages[1].content).toContain("4| Sam: mine");
  });

  it("chunks long pastes and dedupes the overlap", async () => {
    const lines = Array.from({ length: 200 }, (_, i) => `${i % 3 ? "Alex" : "Sam"}: number ${i}`);
    const fetchImpl = vi.fn(ruleBased);
    const r = await parsePaste(lines.join("\n"), { url: "x", model: "m", name: "Alex", aliases: [], chunkChars: 500, fetchImpl });
    expect(r.messages.map((m) => m.text)).toEqual(lines.map((_, i) => `number ${i}`));
    expect(fetchImpl.mock.calls.length).toBeGreaterThan(4);
  });

  it("strips headers like the Rust version", () => {
    expect(stripHeader("[9:02 PM] Sam: hi: there", ["Sam"])).toBe("hi: there");
    expect(stripHeader("Sam 9:41 PM", ["Sam"])).toBe("");
    expect(stripHeader("Samantha said hi", ["Sam"])).toBeNull();
  });

  it("verbatim check keeps only text that is in the paste", () => {
    const { kept, rejected } = verbatimCheck("Sam: hey   there\nAlex: yo", [{ text: "hey there" }, { text: "Hey there!" }]);
    expect(kept).toHaveLength(1);
    expect(rejected).toHaveLength(1);
  });
});

describe("paste API", () => {
  it("previews, then saves reviewed messages into a new persona", async () => {
    const cookie = await login();
    vi.stubGlobal("fetch", ruleBased);
    const pr = await POST(req("/api/paste", { method: "POST", cookie, json: { mode: "preview", text: CONVO, name: "Alex" } }));
    expect(pr.status).toBe(200);
    const preview = (await pr.json()) as { messages: { author: string; text: string; ts: null }[] };
    expect(preview.messages).toHaveLength(5);

    // reviewer reassigns one author, and a tampered text is rejected
    const msgs = preview.messages.map((m) => ({ ...m }));
    msgs[4].text = "ok bet 🔥 (edited)";
    const sr = await POST(req("/api/paste", { method: "POST", cookie, json: { mode: "save", text: CONVO, name: "Alex", chat: "sam", messages: msgs } }));
    expect(sr.status).toBe(200);
    const saved = (await sr.json()) as { persona: { id: number }; added: number; rejected: number; examples: number };
    expect(saved.added).toBe(4);
    expect(saved.rejected).toBe(1);
    expect(saved.examples).toBe(1);
    expect(getPersona(saved.persona.id)!.name).toBe("Alex");
  });

  it("says so when Ollama is unreachable", async () => {
    const cookie = await login();
    saveSettings({ ollamaUrl: "http://127.0.0.1:9" });
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("fetch failed");
    });
    const r = await POST(req("/api/paste", { method: "POST", cookie, json: { mode: "preview", text: CONVO, name: "Alex" } }));
    expect(r.status).toBe(503);
    expect(((await r.json()) as { error: string }).error).toMatch(/mimic-parse paste/);
  });

  it("needs a session", async () => {
    expect((await POST(req("/api/paste", { method: "POST", json: { text: "x", name: "A" } }))).status).toBe(401);
  });
});

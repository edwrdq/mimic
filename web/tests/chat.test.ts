import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeBundle, type Message } from "@/lib/bundle";
import { ingestBundle } from "@/lib/ingest";
import { RECENCY_FLOOR, buildQuery, recencyWeight, retrieve } from "@/lib/retrieve";
import { buildSystemPrompt, formatExample } from "@/lib/prompt";
import { BubbleSplitter } from "@/lib/bubbles";
import { clearModelCacheForTests, defaultModel, pickModels, streamChat } from "@/lib/openrouter";
import { parseBundle } from "@/lib/bundle";
import { saveSettings } from "@/lib/settings";
import * as chat from "@/app/api/chat/route";
import * as dry from "@/app/api/chat/dry-run/route";
import * as models from "@/app/api/models/route";
import * as chatById from "@/app/api/chats/[id]/route";
import { fresh, login, params, req } from "./helpers";

const KEY = "sk-or-test-key-123";

const msg = (author: string, text: string, chat = "whatsapp/Sam"): Message => ({ author, text, chat, ts: null, source: "export" });

/** A persona with a few distinct topics and a long chat for neighbour-skipping. */
function seed(): number {
  const msgs: Message[] = [
    msg("Sam", "want tacos tonight?"),
    msg("Alex", "tacos always"),
    msg("Alex", "el farolito?"),
    msg("Sam", "did u finish the essay"),
    msg("Alex", "lol no"),
    msg("Sam", "tacos again tmrw?"),
    msg("Alex", "obviously"),
    msg("Jordan", "game tonight", "whatsapp/Jordan"),
    msg("Alex", "im down", "whatsapp/Jordan"),
    msg("Jordan", "bring snacks", "whatsapp/Jordan"),
    msg("Alex", "ok bet 🔥", "whatsapp/Jordan"),
  ];
  const b = parseBundle(makeBundle({ mimic: 1, name: "Alex", aliases: [], sources: ["whatsapp"], counts: { messages: 0, chats: 0, person: 0 } }, msgs));
  return ingestBundle(b.header, b.messages).persona.id;
}

/** An SSE response from a list of raw lines, split into awkward chunks. */
function sse(lines: string[], status = 200): Response {
  const text = lines.join("\n") + "\n";
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < text.length; i += 7) c.enqueue(enc.encode(text.slice(i, i + 7)));
      c.close();
    },
  });
  return new Response(body, { status, headers: { "content-type": "text/event-stream" } });
}

const delta = (content: string) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}`;

/** Read an SSE response from our /api/chat into events. */
async function events(res: Response): Promise<{ event: string; data: any }[]> {
  const text = await res.text();
  return text
    .split("\n\n")
    .filter(Boolean)
    .map((block) => {
      const event = block.match(/^event: (.*)$/m)![1];
      const data = JSON.parse(block.match(/^data: (.*)$/m)![1]);
      return { event, data };
    });
}

beforeEach(() => {
  fresh();
  process.env.OPENROUTER_API_KEY = KEY;
  clearModelCacheForTests();
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.OPENROUTER_API_KEY;
});

describe("retrieval", () => {
  it("quotes each word and joins with OR", () => {
    expect(buildQuery(["Tacos tonight?", 'he said "hi"', "tacos"])).toBe('"tacos" OR "tonight" OR "he" OR "said" OR "hi"');
    expect(buildQuery(["?!"])).toBe("");
  });

  it("ranks keyword matches first, skips neighbours, then adds random examples with context", () => {
    const id = seed();
    const { examples } = retrieve(id, ["tacos?"], 12, 4);
    const matched = examples.filter((e) => e.matched);
    // Replies at turns 1 and 5 match; turn 3 ("lol no") matches only through its context
    // and sits within 2 turns of an already chosen example, so it is skipped.
    expect(matched.map((e) => e.pos).sort()).toEqual([1, 5]);
    expect(matched.some((e) => e.reply.includes("lol no"))).toBe(false);
    const all = new Set(examples.map((e) => e.id));
    expect(all.size).toBe(examples.length);
    expect(examples.filter((e) => !e.matched).every((e) => e.context.length > 0)).toBe(true);
  });

  it("weights examples by age from the persona's newest message", () => {
    const newest = Date.parse("2025-06-01T00:00:00");
    expect(recencyWeight("2025-06-01T00:00:00", newest, 365)).toBe(1);
    expect(recencyWeight("2024-06-01T00:00:00", newest, 365)).toBeCloseTo(RECENCY_FLOOR + (1 - RECENCY_FLOOR) / 2, 2);
    expect(recencyWeight("2015-06-01T00:00:00", newest, 365)).toBeCloseTo(RECENCY_FLOOR, 2);
    expect(recencyWeight(null, newest, 365)).toBe(1); // undated (pastes) count as recent
    expect(recencyWeight("2015-06-01T00:00:00", newest, 0)).toBe(1); // off
  });

  it("prefers a recent example over an equally good old one, unless turned off", () => {
    // The same exchange in 2019 and 2025, worded the way the person wrote at the time.
    const at = (ts: string) => (author: string, text: string, chat: string): Message => ({ author, text, chat, ts, source: "export" });
    const old = at("2019-03-01T12:00:00"), now = at("2025-03-01T12:00:00");
    const msgs: Message[] = [
      old("Sam", "pizza tonight?", "whatsapp/Sam"), old("Alex", "Sure, sounds good.", "whatsapp/Sam"),
      now("Sam", "pizza tonight?", "whatsapp/Sam 2"), now("Alex", "ya omw", "whatsapp/Sam 2"),
    ];
    const b = parseBundle(makeBundle({ mimic: 1, name: "Alex", aliases: [], sources: ["whatsapp"], counts: { messages: 0, chats: 0, person: 0 } }, msgs));
    const id = ingestBundle(b.header, b.messages).persona.id;
    expect(retrieve(id, ["pizza tonight?"], 1, 0, 365).examples[0].reply).toEqual(["ya omw"]);
    // Random picks lean recent too. Weights are ~1 vs ~0.26, so the 2025 one should win ~79% of draws.
    let recent = 0;
    for (let i = 0; i < 400; i++) if (retrieve(id, [], 0, 1, 365).examples[0].reply[0] === "ya omw") recent++;
    expect(recent / 400).toBeGreaterThan(0.65);
    // Turned off, the draw is even.
    let off = 0;
    for (let i = 0; i < 400; i++) if (retrieve(id, [], 0, 1, 0).examples[0].reply[0] === "ya omw") off++;
    expect(off / 400).toBeLessThan(0.65);
  });

  it("only searches the persona's own examples", () => {
    const id = seed();
    expect(retrieve(id + 99, ["tacos"], 12, 0).examples).toHaveLength(0);
  });
});

describe("prompt", () => {
  it("formats examples as Them / NAME lines, one per message", () => {
    const text = formatExample({ id: 1, chat: "c", pos: 1, matched: true, context: [{ author: "Sam", parts: ["want tacos?", "now"] }], reply: ["ya", "omw"] }, "Alex");
    expect(text).toBe("Them: want tacos?\nThem: now\nAlex: ya\nAlex: omw");
  });

  it("puts role, profile numbers, examples and closing rules in the system prompt", () => {
    const id = seed();
    const { examples } = retrieve(id, ["tacos"], 2, 0);
    const sys = buildSystemPrompt("Alex", null, examples);
    expect(sys).toMatch(/^You are writing text messages as Alex/);
    expect(sys).toContain("Them: want tacos tonight?");
    expect(sys).toMatch(/Don't invent private facts/);
  });
});

describe("bubbles", () => {
  it("splits on newlines, strips a NAME: prefix, skips blank lines", () => {
    const s = new BubbleSplitter("Alex Rivera");
    expect(s.push("Alex Rivera: ya ")).toEqual([]);
    expect(s.partial).toBe("ya");
    expect(s.push("prob\n\nAlex: wait")).toEqual(["ya prob"]);
    expect(s.push(" what time\nok")).toEqual(["wait what time"]);
    expect(s.flush()).toEqual(["ok"]);
  });
});

describe("OpenRouter client", () => {
  it("streams deltas, ignores keepalives, sends the key and headers", async () => {
    const fetchImpl = vi.fn(async () => sse([": OPENROUTER PROCESSING", "", delta("ya "), delta("prob\nwait"), "", "data: [DONE]"]));
    const out: string[] = [];
    for await (const d of streamChat({ model: "x:free", messages: [], referer: "http://localhost:3000", fetchImpl })) out.push(d);
    expect(out.join("")).toBe("ya prob\nwait");
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
    const h = init.headers as Record<string, string>;
    expect(h.authorization).toBe(`Bearer ${KEY}`);
    expect(h["X-OpenRouter-Title"]).toBe("mimic");
    expect(h["HTTP-Referer"]).toBe("http://localhost:3000");
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({ model: "x:free", stream: true, temperature: 1.1, max_tokens: 400, reasoning: { exclude: true } });
  });

  it("raises a mid-stream error chunk", async () => {
    const fetchImpl = async () => sse([delta("hi"), `data: ${JSON.stringify({ error: { code: 502, message: "provider died" } })}`]);
    const it = streamChat({ model: "x", messages: [], fetchImpl });
    expect((await it.next()).value).toBe("hi");
    await expect(it.next()).rejects.toThrow(/provider died/);
  });

  it("turns an empty stream into an error instead of a silent reply", async () => {
    const reasoningOnly = `data: ${JSON.stringify({ choices: [{ delta: { content: "", reasoning: "hmm" } }] })}`;
    const finished = `data: ${JSON.stringify({ choices: [{ delta: { content: "" }, finish_reason: "length" }] })}`;
    const fetchImpl = async () => sse([reasoningOnly, finished, "data: [DONE]"]);
    await expect(streamChat({ model: "x", messages: [], fetchImpl }).next()).rejects.toMatchObject({
      code: "empty",
      message: expect.stringMatching(/finish_reason: length.*reasoning/),
    });
  });

  it("maps 429 to rate_limited", async () => {
    const fetchImpl = async () => new Response(JSON.stringify({ error: { message: "Rate limit exceeded: free-models-per-day" } }), { status: 429 });
    await expect(streamChat({ model: "x", messages: [], fetchImpl }).next()).rejects.toMatchObject({ code: "rate_limited", status: 429 });
  });

  it("refuses to run without a key", async () => {
    delete process.env.OPENROUTER_API_KEY;
    await expect(streamChat({ model: "x", messages: [], fetchImpl: vi.fn() }).next()).rejects.toMatchObject({ code: "no_key" });
  });
});

const RAW_MODELS = [
  { id: "meta-llama/llama-9-8b-instruct:free", name: "Llama 9 8B (free)", context_length: 131072, pricing: { prompt: "0", completion: "0" }, architecture: { output_modalities: ["text"] } },
  { id: "deepseek/deepseek-v4.1-flash:free", name: "DeepSeek V4.1 Flash (free)", context_length: 65536, pricing: { prompt: "0", completion: "0" }, architecture: { output_modalities: ["text"] } },
  { id: "acme/image-gen:free", name: "Image (free)", pricing: { prompt: "0", completion: "0" }, architecture: { output_modalities: ["image"] } },
  { id: "acme/paid", name: "Paid", pricing: { prompt: "0.000001", completion: "0.000002" } },
  { id: "deepseek/deepseek-v4.1-flash", name: "DeepSeek: DeepSeek V4.1 Flash", context_length: 131072, pricing: { prompt: "0.00000014", completion: "0.00000028" } },
  { id: "openrouter/free", name: "Free Models Router", context_length: 200000, pricing: { prompt: "0", completion: "0" } },
];

describe("model list", () => {
  it("lists free text models, the free router and DeepSeek V4.1 Flash with prices", () => {
    const m = pickModels(RAW_MODELS);
    expect(m.map((x) => x.id)).toEqual([
      "openrouter/free",
      "deepseek/deepseek-v4.1-flash:free",
      "meta-llama/llama-9-8b-instruct:free",
      "deepseek/deepseek-v4.1-flash",
    ]);
    const ds = m.find((x) => x.group === "deepseek")!;
    expect(ds.price).toEqual({ prompt: 0.14, completion: 0.28 });
    expect(defaultModel(m, null)).toBe("deepseek/deepseek-v4.1-flash:free");
    expect(defaultModel(m, "acme/x")).toBe("acme/x");
    expect(defaultModel(pickModels(RAW_MODELS.filter((r) => !r.id.endsWith(":free"))), null)).toBe("openrouter/free");
  });

  it("GET /api/models caches for an hour and uses the persona's last pick", async () => {
    const cookie = await login();
    const id = seed();
    const f = vi.fn(async () => Response.json({ data: RAW_MODELS }));
    vi.stubGlobal("fetch", f);
    const r1 = await models.GET(req(`/api/models?personaId=${id}`, { cookie }));
    const j = (await r1.json()) as { models: unknown[]; default: string };
    expect(j.models).toHaveLength(4);
    expect(j.default).toBe("deepseek/deepseek-v4.1-flash:free");
    await models.GET(req("/api/models", { cookie }));
    expect(f).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(j)).not.toContain(KEY);
  });
});

describe("chat API", () => {
  it("dry-run shows the prompt without calling a model", async () => {
    const cookie = await login();
    const id = seed();
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    const r = await dry.POST(req("/api/chat/dry-run", { method: "POST", cookie, json: { personaId: id, message: "tacos later?" } }));
    expect(r.status).toBe(200);
    const j = (await r.json()) as { system: string; messages: { role: string; content: string }[]; query: string };
    expect(j.query).toContain('"tacos"');
    expect(j.system).toContain("Starts messages with a lowercase letter");
    expect(j.system).toContain("Them: want tacos tonight?");
    expect(j.messages.at(-1)).toEqual({ role: "user", content: "tacos later?" });
    expect(f).not.toHaveBeenCalled();
  });

  it("streams bubbles over SSE, saves the reply and sends history next time", async () => {
    const cookie = await login();
    const id = seed();
    saveSettings({ temperature: 0.9 });
    const f = vi.fn(async () => sse([": keepalive", delta("Alex: tacos "), delta("always\n"), delta("wya"), "data: [DONE]"]));
    vi.stubGlobal("fetch", f);

    const r = await chat.POST(req("/api/chat", { method: "POST", cookie, json: { personaId: id, message: "tacos?", model: "x/y:free" } }));
    expect(r.headers.get("content-type")).toMatch(/text\/event-stream/);
    const ev = await events(r);
    expect(ev[0].event).toBe("meta");
    expect(ev[0].data.examples.length).toBeGreaterThan(0);
    expect(ev.filter((e) => e.event === "bubble").map((e) => e.data.text)).toEqual(["tacos always", "wya"]);
    expect(ev.some((e) => e.event === "typing")).toBe(true);
    expect(ev.at(-1)!.event).toBe("done");
    const chatId = ev[0].data.chatId as number;
    const body1 = JSON.parse(String((f.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body1.temperature).toBe(0.9);

    // second message carries the first exchange as history
    vi.stubGlobal("fetch", vi.fn(async () => sse([delta("ok")])));
    await events(await chat.POST(req("/api/chat", { method: "POST", cookie, json: { personaId: id, chatId, message: "where", model: "x/y:free" } })));
    const f2 = (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as unknown as [string, RequestInit];
    const sent = JSON.parse(String(f2[1].body)).messages as { role: string; content: string }[];
    expect(sent.slice(1)).toEqual([
      { role: "user", content: "tacos?" },
      { role: "assistant", content: "tacos always\nwya" },
      { role: "user", content: "where" },
    ]);

    const saved = await chatById.GET(req(`/api/chats/${chatId}?examples=1`, { cookie }), params({ id: String(chatId) }));
    const sj = (await saved.json()) as { messages: { role: string; model: string; examples?: unknown[] }[] };
    expect(sj.messages.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect(sj.messages[1].model).toBe("x/y:free");
    expect(sj.messages[1].examples!.length).toBeGreaterThan(0);
  });

  it("reports a free-limit 429 as an error event instead of failing silently", async () => {
    const cookie = await login();
    const id = seed();
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: { message: "Rate limit exceeded" } }), { status: 429 }));
    const ev = await events(await chat.POST(req("/api/chat", { method: "POST", cookie, json: { personaId: id, message: "hi", model: "x:free" } })));
    const err = ev.find((e) => e.event === "error")!;
    expect(err.data.code).toBe("rate_limited");
    expect(ev.at(-1)).toEqual({ event: "done", data: { messageId: null } });
    expect(JSON.stringify(ev)).not.toContain(KEY);
  });

  it("needs a session and a model", async () => {
    expect((await chat.POST(req("/api/chat", { method: "POST", json: { personaId: 1, message: "x", model: "m" } }))).status).toBe(401);
    const cookie = await login();
    expect((await chat.POST(req("/api/chat", { method: "POST", cookie, json: { personaId: 1, message: "x" } }))).status).toBe(400);
  });
});

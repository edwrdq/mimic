import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeBundle, type Message } from "@/lib/bundle";
import { ingestBundle } from "@/lib/ingest";
import { RECENCY_FLOOR, buildQuery, recencyWeight, retrieve } from "@/lib/retrieve";
import { buildSystemPrompt, formatExample } from "@/lib/prompt";
import { BubbleSplitter } from "@/lib/bubbles";
import { clearModelCacheForTests, defaultModel, pickModels, streamChat } from "@/lib/openrouter";
import { parseBundle } from "@/lib/bundle";
import { saveSettings } from "@/lib/settings";
import { streamOllama } from "@/lib/ollama-chat";
import * as chat from "@/app/api/chat/route";
import * as dry from "@/app/api/chat/dry-run/route";
import * as models from "@/app/api/models/route";
import * as chatById from "@/app/api/chats/[id]/route";
import * as chatsList from "@/app/api/chats/route";
import * as chatExport from "@/app/api/chats/[id]/export/route";
import * as chatImport from "@/app/api/chats/import/route";
import * as chatCompact from "@/app/api/chats/[id]/compact/route";
import { addChatMessage, chatContext, createChat, getChat } from "@/lib/chat";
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
    const f = vi.fn(async (url: string) =>
      url.endsWith("/api/tags")
        ? Response.json({ models: [{ name: "qwen4_35b:latest", details: { parameter_size: "56.4B" } }, { name: "nomic-embed-text:latest" }] })
        : Response.json({ data: RAW_MODELS }),
    );
    vi.stubGlobal("fetch", f);
    const r1 = await models.GET(req(`/api/models?personaId=${id}`, { cookie }));
    const j = (await r1.json()) as { models: { id: string; group: string; name: string }[]; default: string };
    expect(j.models).toHaveLength(5);
    // local models are listed (embedding models left out) but never the default
    expect(j.models.filter((m) => m.group === "local")).toEqual([expect.objectContaining({ id: "ollama/qwen4_35b", name: "qwen4_35b (56.4B)" })]);
    expect(j.default).toBe("deepseek/deepseek-v4.1-flash:free");
    await models.GET(req("/api/models", { cookie }));
    expect(f.mock.calls.filter(([u]) => !String(u).endsWith("/api/tags"))).toHaveLength(1);
    expect(JSON.stringify(j)).not.toContain(KEY);
  });

  it("GET /api/models still lists local models when OpenRouter is down", async () => {
    const cookie = await login();
    vi.stubGlobal("fetch", async (url: string) =>
      url.endsWith("/api/tags") ? Response.json({ models: [{ name: "llama4:8b" }] }) : new Response("down", { status: 503 }),
    );
    const r = await models.GET(req("/api/models", { cookie }));
    expect(r.status).toBe(200);
    const j = (await r.json()) as { models: { id: string }[]; default: string; warning: string };
    expect(j.models.map((m) => m.id)).toEqual(["ollama/llama4:8b"]);
    expect(j.default).toBe("ollama/llama4:8b");
    expect(j.warning).toMatch(/OpenRouter/);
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

  it("streams a reply from local Ollama for ollama/ models, with thinking off and no OpenRouter key", async () => {
    const cookie = await login();
    const id = seed();
    saveSettings({ ollamaUrl: "http://ollama.test:11434/" });
    delete process.env.OPENROUTER_API_KEY;
    const ndjson = ['{"message":{"role":"assistant","content":"ya "},"done":false}', '{"message":{"content":"omw\\nbet"},"done":false}', '{"done":true}'];
    const f = vi.fn(async (_url: string, _init?: RequestInit) => {
      const enc = new TextEncoder();
      const text = ndjson.join("\n");
      return new Response(
        new ReadableStream({
          start(c) {
            for (let i = 0; i < text.length; i += 5) c.enqueue(enc.encode(text.slice(i, i + 5)));
            c.close();
          },
        }),
      );
    });
    vi.stubGlobal("fetch", f);
    const ev = await events(await chat.POST(req("/api/chat", { method: "POST", cookie, json: { personaId: id, message: "tacos?", model: "ollama/qwen4_35b" } })));
    expect(ev.filter((e) => e.event === "bubble").map((e) => e.data.text)).toEqual(["ya omw", "bet"]);
    expect(ev.some((e) => e.event === "error")).toBe(false);
    const [url, init] = f.mock.calls[0];
    expect(url).toBe("http://ollama.test:11434/api/chat");
    const body = JSON.parse(String(init!.body));
    expect(body).toMatchObject({ model: "qwen4_35b", stream: true, think: false, options: { temperature: 1.1, num_predict: 400, num_ctx: 16384 } });
  });

  it("retries without the think flag for local models that reject it, and reports Ollama being down", async () => {
    const bodies: Record<string, unknown>[] = [];
    const f = async (_u: string, init?: RequestInit) => {
      const b = JSON.parse(String(init!.body));
      bodies.push(b);
      return "think" in b
        ? Response.json({ error: '"tinyllama" does not support thinking' }, { status: 400 })
        : new Response('{"message":{"content":"hi"},"done":true}\n');
    };
    const out: string[] = [];
    for await (const d of streamOllama({ model: "ollama/tinyllama", messages: [], ollamaUrl: "http://x", fetchImpl: f as typeof fetch })) out.push(d);
    expect(out).toEqual(["hi"]);
    expect(bodies).toHaveLength(2);

    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    await expect(async () => {
      for await (const _ of streamOllama({ model: "ollama/x", messages: [], ollamaUrl: "http://x", fetchImpl: down })) void _;
    }).rejects.toThrow(/isn't reachable/);
  });

  it("deleting a chat removes it and its messages for every device", async () => {
    const cookie = await login();
    const id = seed();
    vi.stubGlobal("fetch", vi.fn(async () => sse([delta("ya")])));
    const ev = await events(await chat.POST(req("/api/chat", { method: "POST", cookie, json: { personaId: id, message: "tacos?", model: "x/y:free" } })));
    const chatId = ev[0].data.chatId as number;
    const p = params({ id: String(chatId) });

    expect((await chatById.DELETE(req(`/api/chats/${chatId}`, { method: "DELETE" }), p)).status).toBe(401);
    expect((await chatById.DELETE(req(`/api/chats/${chatId}`, { method: "DELETE", cookie }), p)).status).toBe(200);
    expect((await chatById.GET(req(`/api/chats/${chatId}`, { cookie }), p)).status).toBe(404);
    const { getDb } = await import("@/lib/db");
    expect(getDb().prepare("SELECT count(*) AS n FROM chat_messages WHERE chat_id = ?").get(chatId)).toEqual({ n: 0 });
    const list = (await (await chatsList.GET(req(`/api/chats?personaId=${id}`, { cookie }))).json()) as { chats: { id: number }[] };
    expect(list.chats.some((c) => c.id === chatId)).toBe(false);

    // another device still showing it gets a clear 404 instead of writing into a deleted chat
    const stale = await chat.POST(req("/api/chat", { method: "POST", cookie, json: { personaId: id, chatId, message: "hello?", model: "x/y:free" } }));
    expect(stale.status).toBe(404);
    expect(await stale.json()).toEqual({ error: "chat not found" });
    // deleting twice is a 404, which the page treats as already gone
    expect((await chatById.DELETE(req(`/api/chats/${chatId}`, { method: "DELETE", cookie }), p)).status).toBe(404);
  });

  it("exports a chat as a file, and importing it after deleting brings it back", async () => {
    const cookie = await login();
    const id = seed();
    vi.stubGlobal("fetch", vi.fn(async () => sse([delta("ya\nomw")])));
    const ev = await events(await chat.POST(req("/api/chat", { method: "POST", cookie, json: { personaId: id, message: "tacos tonight?", model: "x/y:free" } })));
    const chatId = ev[0].data.chatId as number;
    const p = params({ id: String(chatId) });

    expect((await chatExport.GET(req(`/api/chats/${chatId}/export`), p)).status).toBe(401);
    const r = await chatExport.GET(req(`/api/chats/${chatId}/export`, { cookie }), p);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-disposition")).toMatch(/attachment; filename="mimic-Alex-tacos-tonight-\d{4}-\d{2}-\d{2}\.json"/);
    const file = await r.json();
    expect(file).toMatchObject({
      mimicChat: 1,
      persona: "Alex",
      title: "tacos tonight?",
      messages: [
        { role: "user", content: "tacos tonight?", model: null },
        { role: "assistant", content: "ya\nomw", model: "x/y:free" },
      ],
    });

    await chatById.DELETE(req(`/api/chats/${chatId}`, { method: "DELETE", cookie }), p);
    const imp = await chatImport.POST(req("/api/chats/import", { method: "POST", cookie, json: { personaId: id, chat: file } }));
    expect(imp.status).toBe(200);
    const j = (await imp.json()) as { chatId: number; messages: number; personaMismatch: boolean };
    expect(j).toMatchObject({ messages: 2, personaMismatch: false });
    const back = (await (await chatById.GET(req(`/api/chats/${j.chatId}`, { cookie }), params({ id: String(j.chatId) }))).json()) as {
      chat: { title: string };
      messages: { role: string; content: string; model: string | null; created_at: number }[];
    };
    expect(back.chat.title).toBe("tacos tonight?");
    expect(back.messages.map((m) => [m.role, m.content, m.model])).toEqual([
      ["user", "tacos tonight?", null],
      ["assistant", "ya\nomw", "x/y:free"],
    ]);
    expect(back.messages[0].created_at).toBe(Date.parse(file.messages[0].at));

    // it continues like any chat: the restored history goes to the model
    vi.stubGlobal("fetch", vi.fn(async () => sse([delta("ok")])));
    await events(await chat.POST(req("/api/chat", { method: "POST", cookie, json: { personaId: id, chatId: j.chatId, message: "where", model: "x/y:free" } })));
    const sent = JSON.parse(String(((globalThis.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(sent.messages.slice(1, 3)).toEqual([{ role: "user", content: "tacos tonight?" }, { role: "assistant", content: "ya\nomw" }]);
  });

  it("rejects files that aren't chat exports and flags a different persona", async () => {
    const cookie = await login();
    const id = seed();
    const post = (chat: unknown, personaId = id) => chatImport.POST(req("/api/chats/import", { method: "POST", cookie, json: { personaId, chat } }));
    const good = { mimicChat: 1, persona: "Someone Else", title: "", createdAt: "2026-01-01T00:00:00Z", messages: [{ role: "user", content: "hi", model: null, at: "x" }] };
    expect((await post({ hello: 1 })).status).toBe(400);
    expect((await post({ ...good, mimicChat: 9 })).status).toBe(400);
    expect((await post({ ...good, messages: [] })).status).toBe(400);
    expect((await post({ ...good, messages: [{ role: "system", content: "x" }] })).status).toBe(400);
    expect((await post(good, id + 99)).status).toBe(404);
    const r = await post(good);
    expect(await r.json()).toMatchObject({ messages: 1, personaMismatch: true });
  });

  describe("compacting", () => {
    /** A chat with `n` alternating messages, each ~70 characters. */
    function longChat(personaId: number, n: number): number {
      const chatId = createChat(personaId, "long one");
      for (let i = 0; i < n; i++) addChatMessage(chatId, i % 2 ? "assistant" : "user", `message number ${i} `.padEnd(70, "x"), i % 2 ? "x/y:free" : null);
      return chatId;
    }
    /** OpenRouter mock: summary requests get `summary`, replies get `reply`. */
    const mock = (summary: string | null, reply = "ok") =>
      vi.fn(async (_u: string, init?: RequestInit) => {
        const isSummary = JSON.parse(String(init!.body)).messages[0].content.includes("running summary");
        if (isSummary && summary === null) return new Response(JSON.stringify({ error: { message: "nope" } }), { status: 500 });
        return sse([delta(isSummary ? summary! : reply)]);
      });
    const bodies = (f: ReturnType<typeof mock>) => f.mock.calls.map((c) => JSON.parse(String((c as unknown as [string, RequestInit])[1].body)));

    it("summarises older messages once history passes the threshold, keeping the latest word for word", async () => {
      const cookie = await login();
      const id = seed();
      saveSettings({ compactAfterTokens: 200, compactKeepMessages: 4 });
      const chatId = longChat(id, 12); // ~12 × 24 tokens > 200
      const f = mock("Them and Alex planned tacos at 8.");
      vi.stubGlobal("fetch", f);
      const ev = await events(await chat.POST(req("/api/chat", { method: "POST", cookie, json: { personaId: id, chatId, message: "still on?", model: "x/y:free" } })));
      expect(ev.map((e) => e.event).slice(0, 3)).toEqual(["compacting", "compacted", "meta"]);
      expect(ev[1].data).toEqual({ compacted: 8, kept: 4 });

      const [summaryCall, replyCall] = bodies(f);
      expect(summaryCall.messages[1].content).toContain("message number 0");
      expect(summaryCall.messages[1].content).toContain("message number 7");
      expect(summaryCall.messages[1].content).not.toContain("message number 8");
      expect(summaryCall.messages[1].content).not.toContain("still on?");
      // the reply prompt: summary in the system prompt, then the 4 kept messages and the new one
      expect(replyCall.messages[0].content).toContain("Earlier in this conversation");
      expect(replyCall.messages[0].content).toContain("Them and Alex planned tacos at 8.");
      expect(replyCall.messages.slice(1).map((m: { content: string }) => m.content.split(" ").slice(0, 3).join(" "))).toEqual([
        "message number 8",
        "message number 9",
        "message number 10",
        "message number 11",
        "still on?",
      ]);

      // next message: below the threshold again, so no second compaction
      const f2 = mock("unused");
      vi.stubGlobal("fetch", f2);
      const ev2 = await events(await chat.POST(req("/api/chat", { method: "POST", cookie, json: { personaId: id, chatId, message: "k", model: "x/y:free" } })));
      expect(ev2.some((e) => e.event === "compacting")).toBe(false);
      expect(bodies(f2)).toHaveLength(1);
    });

    it("never compacts when the threshold is 0, and sends whole chats (no 20-message cut)", async () => {
      const cookie = await login();
      const id = seed();
      saveSettings({ compactAfterTokens: 0 });
      const chatId = longChat(id, 30);
      const f = mock("unused");
      vi.stubGlobal("fetch", f);
      const ev = await events(await chat.POST(req("/api/chat", { method: "POST", cookie, json: { personaId: id, chatId, message: "hey", model: "x/y:free" } })));
      expect(ev.some((e) => e.event === "compacting")).toBe(false);
      expect(bodies(f)[0].messages).toHaveLength(32);
    });

    it("sends the full history with a notice when the summary call fails", async () => {
      const cookie = await login();
      const id = seed();
      saveSettings({ compactAfterTokens: 100, compactKeepMessages: 2 });
      const chatId = longChat(id, 8);
      const f = mock(null);
      vi.stubGlobal("fetch", f);
      const ev = await events(await chat.POST(req("/api/chat", { method: "POST", cookie, json: { personaId: id, chatId, message: "hey", model: "x/y:free" } })));
      expect(ev.find((e) => e.event === "notice")!.data.message).toMatch(/couldn't compact/);
      expect(ev.filter((e) => e.event === "bubble").map((e) => e.data.text)).toEqual(["ok"]);
      expect(bodies(f)[1].messages).toHaveLength(10);
      expect(getChat(chatId)!.summary).toBeNull();
    });

    it("compacts on demand, and the summary survives export and import", async () => {
      const cookie = await login();
      const id = seed();
      saveSettings({ compactKeepMessages: 3 });
      const chatId = longChat(id, 3);
      const p = params({ id: String(chatId) });
      vi.stubGlobal("fetch", mock("short summary"));
      const none = await chatCompact.POST(req(`/api/chats/${chatId}/compact`, { method: "POST", cookie, json: { model: "x/y:free" } }), p);
      expect(none.status).toBe(400);
      for (let i = 3; i < 9; i++) addChatMessage(chatId, i % 2 ? "assistant" : "user", `later ${i}`);
      const r = await chatCompact.POST(req(`/api/chats/${chatId}/compact`, { method: "POST", cookie, json: { model: "x/y:free" } }), p);
      expect(await r.json()).toEqual({ summary: "short summary", compacted: 6, kept: 3 });

      const file = await (await chatExport.GET(req(`/api/chats/${chatId}/export`, { cookie }), p)).json();
      expect(file.summary).toEqual({ text: "short summary", messages: 6 });
      const imp = (await (await chatImport.POST(req("/api/chats/import", { method: "POST", cookie, json: { personaId: id, chat: file } }))).json()) as { chatId: number };
      const ctx = chatContext(imp.chatId);
      expect(ctx.summary).toBe("short summary");
      expect(ctx.compacted).toBe(6);
      expect(ctx.history.map((m) => m.content)).toEqual(["later 6", "later 7", "later 8"]);
    });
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

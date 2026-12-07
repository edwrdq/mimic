import { beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeBundle, parseBundle, type BundleHeader, type Message } from "@/lib/bundle";
import { buildExamples, ftsColumns, groupTurns } from "@/lib/turns";
import { buildProfile, emojisIn, profileBullets } from "@/lib/profile";
import { ingestBundle, getPersona, updatePersona, buildPersona } from "@/lib/ingest";
import { getDb } from "@/lib/db";
import * as bundles from "@/app/api/bundles/route";
import * as personaRoute from "@/app/api/personas/[id]/route";
import * as buildRoute from "@/app/api/personas/[id]/build/route";
import { createUploadToken } from "@/lib/tokens";
import { fresh, login, params, req } from "./helpers";

const m = (author: string, text: string, chat = "whatsapp/Sam", ts: string | null = null): Message => ({
  author,
  text,
  chat,
  ts,
  source: "export",
});

const header = (name = "Alex", aliases: string[] = []): BundleHeader => ({
  mimic: 1,
  name,
  aliases,
  sources: ["whatsapp"],
  counts: { messages: 0, chats: 0, person: 0 },
});

const convo: Message[] = [
  m("Sam", "you coming tonight?"),
  m("Alex", "ya prob"),
  m("Alex", "wait what time"),
  m("Sam", "like 10"),
  m("Sam", "it's at marcos place"),
  m("Alex", "bet 🔥🔥"),
  m("Jordan", "tacos tmrw?", "whatsapp/Jordan"),
  m("Me", "omg yes. tacos", "whatsapp/Jordan"),
];

beforeEach(() => {
  fresh();
});

describe("turns and examples", () => {
  it("groups consecutive messages into bursts", () => {
    const turns = groupTurns(convo.slice(0, 6));
    expect(turns.map((t) => [t.author, t.parts])).toEqual([
      ["Sam", ["you coming tonight?"]],
      ["Alex", ["ya prob", "wait what time"]],
      ["Sam", ["like 10", "it's at marcos place"]],
      ["Alex", ["bet 🔥🔥"]],
    ]);
    expect(turns.map((t) => t.pos)).toEqual([0, 1, 2, 3]);
  });

  it("builds one example per person turn with up to 6 turns of context", () => {
    const many: Message[] = [];
    for (let i = 0; i < 10; i++) many.push(m(i % 2 ? "Alex" : "Sam", `msg ${i}`));
    const ex = buildExamples(groupTurns(many), (a) => a === "Alex");
    expect(ex).toHaveLength(5);
    expect(ex[0].context.map((c) => c.parts[0])).toEqual(["msg 0"]);
    expect(ex[4].context).toHaveLength(6);
    expect(ex[4].context[5].parts).toEqual(["msg 8"]);
    expect(ex[4].reply).toEqual(["msg 9"]);
    expect(ftsColumns(ex[1])).toEqual({ last: "msg 2", context: "msg 0\nmsg 1", reply: "msg 3" });
  });

  it("keeps long turns whole", () => {
    const long = "a".repeat(5000);
    const ex = buildExamples(groupTurns([m("Sam", long), m("Alex", long), m("Alex", "b".repeat(900))]), (a) => a === "Alex");
    expect(ex[0].context[0].parts).toEqual([long]);
    expect(ex[0].reply).toEqual([long, "b".repeat(900)]);
  });
});

describe("profile", () => {
  it("measures real numbers from the person's messages, excluding bare links", () => {
    const turns = groupTurns([
      m("Alex", "ya prob"),
      m("Alex", "Wait what time?"),
      m("Sam", "10"),
      m("Alex", "bet 🔥🔥"),
      m("Sam", "ok"),
      m("Alex", "see u there."),
      m("Alex", "https://example.com/x"),
    ]).filter((t) => t.author === "Alex");
    const p = buildProfile("Alex", turns);
    expect(p.message_count).toBe(4);
    expect(p.turn_count).toBe(3);
    expect(p.pct_lower_start).toBe(75);
    expect(p.pct_period_end).toBe(25);
    expect(p.pct_emoji).toBe(25);
    expect(p.pct_question).toBe(25);
    expect(p.pct_exclaim).toBe(0);
    expect(p.top_emojis).toEqual([["🔥", 2]]);
    expect(p.avg_msgs_per_turn).toBeCloseTo(1.7, 1);
    expect(p.median_len).toBe(10); // lengths 6 (bet 🔥🔥), 7, 12, 15 -> (7+12)/2 rounded
    expect(p.p90_len).toBe(15);
    expect(p.top_words.map(([w]) => w)).toContain("ya");
    expect(p.top_words.map(([w]) => w)).not.toContain("example");
    expect(profileBullets(p)[1]).toBe("Starts messages with a lowercase letter 75% of the time.");
  });

  it("finds emoji graphemes, folding skin tones", () => {
    expect(emojisIn("ok 👍🏽 lol ❤️ 👨‍👩‍👧")).toEqual(["👍", "❤️", "👨‍👩‍👧"]);
  });
});

describe("bundle ingest", () => {
  it("round-trips a bundle and builds examples, profile and FTS", () => {
    const { header: h, messages } = parseBundle(makeBundle(header("Alex", ["Me"]), convo));
    const r = ingestBundle(h, messages);
    expect(r.created).toBe(true);
    expect(r.added).toBe(8);
    // Alex: 2 turns with Sam, "Me" in the Jordan chat counts as Alex via alias
    expect(r.examples).toBe(3);
    const p = getPersona(r.persona.id)!;
    expect(p.profile!.message_count).toBe(4);

    const hits = getDb()
      .prepare("SELECT rowid FROM examples_fts WHERE examples_fts MATCH ? AND persona_id = ?")
      .all('"tacos"', p.id);
    expect(hits).toHaveLength(1);
  });

  it("skips duplicates when the same bundle is pushed again", () => {
    const b = parseBundle(makeBundle(header(), convo));
    ingestBundle(b.header, b.messages);
    const again = ingestBundle(b.header, [...b.messages, m("Alex", "new one")]);
    expect(again.created).toBe(false);
    expect(again.added).toBe(1);
    expect(again.duplicates).toBe(8);
  });

  it("rejects things that aren't bundles", () => {
    expect(() => parseBundle(new TextEncoder().encode("hello"))).toThrow(/not a .mimic bundle/);
  });

  it("applies alias changes on rebuild", () => {
    const b = parseBundle(makeBundle(header(), convo));
    const r = ingestBundle(b.header, b.messages);
    expect(r.examples).toBe(2);
    updatePersona(r.persona.id, { aliases: ["Me"] });
    expect(buildPersona(r.persona.id).examples).toBe(3);
  });
});

describe("bundle API", () => {
  it("accepts an upload token or a session, and nothing else", async () => {
    const body = makeBundle(header(), convo);
    const post = (headers: Record<string, string>) =>
      bundles.POST(req("/api/bundles", { method: "POST", headers: { "content-type": "application/octet-stream", ...headers }, body }));

    expect((await post({})).status).toBe(401);
    expect((await post({ authorization: "Bearer mimic_nope" })).status).toBe(401);

    const { token } = createUploadToken("cli");
    const r = await post({ authorization: `Bearer ${token}` });
    expect(r.status).toBe(201);
    const j = (await r.json()) as { persona: { id: number; name: string }; examples: number };
    expect(j.persona.name).toBe("Alex");
    expect(j.examples).toBe(2);

    const cookie = await login();
    const form = new FormData();
    form.append("bundle", new Blob([makeBundle(header(), [m("Alex", "via the web")])]), "alex.mimic");
    const r2 = await bundles.POST(req("/api/bundles", { method: "POST", cookie, body: form }));
    expect(r2.status).toBe(200);
    expect(((await r2.json()) as { added: number }).added).toBe(1);

    const g = await personaRoute.GET(req(`/api/personas/${j.persona.id}`, { cookie }), params({ id: String(j.persona.id) }));
    const pj = (await g.json()) as { persona: { profile: { message_count: number } }; samples: unknown[] };
    expect(pj.persona.profile.message_count).toBe(4);
    expect(pj.samples.length).toBeGreaterThan(0);

    const b = await buildRoute.POST(req(`/api/personas/${j.persona.id}/build`, { method: "POST", cookie }), params({ id: String(j.persona.id) }));
    expect(b.status).toBe(200);

    const d = await personaRoute.DELETE(req(`/api/personas/${j.persona.id}`, { method: "DELETE", cookie }), params({ id: String(j.persona.id) }));
    expect(d.status).toBe(200);
    expect(getDb().prepare("SELECT count(*) n FROM examples_fts").get()).toEqual({ n: 0 });
    expect(getDb().prepare("SELECT count(*) n FROM messages").get()).toEqual({ n: 0 });
  });

  it("rejects garbage with 400", async () => {
    const { token } = createUploadToken("cli");
    const r = await bundles.POST(
      req("/api/bundles", { method: "POST", headers: { authorization: `Bearer ${token}` }, body: "not zstd" }),
    );
    expect(r.status).toBe(400);
  });
});

// Cross-language check: a bundle written by the Rust CLI ingests here. Skipped when the binary isn't built.
const bin = path.resolve(import.meta.dirname, "../../parser/target/debug/mimic-parse");
describe.skipIf(!fs.existsSync(bin))("bundle from mimic-parse", () => {
  it("ingests the fixtures bundle", () => {
    const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "mimic-")), "alex.mimic");
    const fixtures = path.resolve(import.meta.dirname, "../../fixtures");
    execFileSync(bin, ["build", fixtures, "--name", "Alex Rivera", "--alias", "Me", "--alias", "alexr", "-o", out], {
      stdio: "pipe",
    });
    const { header: h, messages } = parseBundle(fs.readFileSync(out));
    expect(h.name).toBe("Alex Rivera");
    const r = ingestBundle(h, messages);
    expect(r.examples).toBeGreaterThan(5);
    expect(getPersona(r.persona.id)!.profile!.top_words.map(([w]) => w)).toContain("tacos");
    fs.rmSync(path.dirname(out), { recursive: true });
  });
});

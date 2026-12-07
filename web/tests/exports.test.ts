import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { AddressInfo } from "node:net";
import * as upload from "@/app/api/exports/route";
import * as byId from "@/app/api/exports/[id]/route";
import { parserBin, safeName } from "@/lib/exports";
import { getPersona } from "@/lib/ingest";
import { saveSettings } from "@/lib/settings";
import { fresh, login, params, req } from "./helpers";

const FIX = path.resolve(import.meta.dirname, "../../fixtures");

describe("safeName", () => {
  it("keeps names but nothing that escapes the folder", () => {
    expect(safeName("WhatsApp Chat with Sam.txt")).toBe("WhatsApp Chat with Sam.txt");
    expect(safeName("../../etc/passwd")).toBe("passwd");
    expect(safeName("..\\..\\x.json")).toBe("x.json");
    expect(safeName(".env")).toBe("_.env");
    expect(safeName("")).toBe("file");
  });
});

// Runs the real mimic-parse binary; skipped where it isn't built (e.g. the web-only CI job).
describe.skipIf(!parserBin())("raw export upload", () => {
  let ollama: http.Server;
  let ollamaUrl = "";
  let ollamaCalls = 0;

  beforeAll(async () => {
    // A fake Ollama that splits on "Name:" prefixes, like the Rust tests' mock.
    ollama = http.createServer((rq, rs) => {
      let body = "";
      rq.on("data", (c) => (body += c));
      rq.on("end", () => {
        ollamaCalls++;
        const content = JSON.parse(body).messages[1].content as string;
        const spans: { author: string; start_line: number; end_line: number; ts: null }[] = [];
        for (const line of content.split("\n")) {
          const m = line.match(/^(\d+)\| (\w+): /);
          const n = line.match(/^(\d+)\| /);
          if (m) spans.push({ author: m[2], start_line: +m[1], end_line: +m[1], ts: null });
          else if (n && spans.length && line.slice(n[0].length).trim()) spans[spans.length - 1].end_line = +n[1];
        }
        rs.setHeader("content-type", "application/json");
        rs.end(JSON.stringify({ message: { role: "assistant", content: JSON.stringify({ messages: spans }) }, done: true }));
      });
    });
    await new Promise<void>((r) => ollama.listen(0, "127.0.0.1", r));
    ollamaUrl = `http://127.0.0.1:${(ollama.address() as AddressInfo).port}`;
  });
  afterAll(() => ollama.close());
  beforeEach(() => {
    fresh();
  });

  const form = (files: string[]) => {
    const f = new FormData();
    for (const rel of files) f.append("files", new Blob([fs.readFileSync(path.join(FIX, rel))]), path.basename(rel));
    return f;
  };

  it("parses exports and pastes on this machine, then builds the chosen person and deletes the files", async () => {
    const cookie = await login();
    saveSettings({ ollamaUrl });
    const r = await upload.POST(
      req("/api/exports", {
        method: "POST",
        cookie,
        body: form(["whatsapp/WhatsApp Chat with Sam.txt", "telegram/result.json", "discord/dce.json", "paste/convo.txt"]),
      }),
    );
    expect(r.status).toBe(200);
    const scan = (await r.json()) as { id: string; authors: { name: string; count: number }[]; files: { path: string; status: string; format?: string; messages: number }[] };
    expect(scan.authors[0].name).toBe("Alex Rivera");
    expect(scan.authors.map((a) => a.name)).toEqual(expect.arrayContaining(["Sam", "Alex", "alexr"]));
    const paste = scan.files.find((f) => f.path === "convo.txt")!;
    expect(paste).toMatchObject({ status: "pasted", messages: 5 });
    expect(scan.files.find((f) => f.path === "result.json")).toMatchObject({ status: "parsed", format: "telegram" });
    expect(ollamaCalls).toBeGreaterThan(0);

    const b = await byId.POST(
      req(`/api/exports/${scan.id}`, { method: "POST", cookie, json: { name: "Alex Rivera", aliases: ["Alex", "alexr"] } }),
      params({ id: scan.id }),
    );
    expect(b.status).toBe(200);
    const built = (await b.json()) as { persona: { id: number }; examples: number };
    expect(built.examples).toBeGreaterThan(5);
    expect(getPersona(built.persona.id)!.sources).toEqual(expect.arrayContaining(["whatsapp", "telegram", "discord", "jsonl"]));

    // raw files are gone
    const again = await byId.POST(req(`/api/exports/${scan.id}`, { method: "POST", cookie, json: { name: "Alex Rivera" } }), params({ id: scan.id }));
    expect(again.status).toBe(404);
  });

  it("reports a paste that Ollama couldn't split instead of failing the upload", async () => {
    const cookie = await login();
    saveSettings({ ollamaUrl: "http://127.0.0.1:9" });
    const r = await upload.POST(req("/api/exports", { method: "POST", cookie, body: form(["paste/convo.txt", "csv/chat.csv"]) }));
    expect(r.status).toBe(200);
    const scan = (await r.json()) as { id: string; files: { path: string; status: string; error?: string }[] };
    expect(scan.files.find((f) => f.path === "convo.txt")).toMatchObject({ status: "error" });
    expect(scan.files.find((f) => f.path === "convo.txt")!.error).toMatch(/Ollama/);
    expect((await byId.DELETE(req(`/api/exports/${scan.id}`, { method: "DELETE", cookie }), params({ id: scan.id }))).status).toBe(200);
  });

  it("rejects other file types, bad ids and missing sessions", async () => {
    const cookie = await login();
    const f = new FormData();
    f.append("files", new Blob(["x"]), "notes.pdf");
    expect((await upload.POST(req("/api/exports", { method: "POST", cookie, body: f }))).status).toBe(400);
    expect((await byId.POST(req("/api/exports/../../x", { method: "POST", cookie, json: { name: "A" } }), params({ id: "../../x" }))).status).toBe(400);
    expect((await upload.POST(req("/api/exports", { method: "POST", body: form(["csv/chat.csv"]) }))).status).toBe(401);
  });
});

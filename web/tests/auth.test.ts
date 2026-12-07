import { beforeEach, describe, expect, it } from "vitest";
import { GET, POST, DELETE } from "@/app/api/session/route";
import * as tokens from "@/app/api/tokens/route";
import * as tokenById from "@/app/api/tokens/[id]/route";
import { verifyUploadToken } from "@/lib/tokens";
import { ensureSetupCode, hashPassword, verifyPasswordHash } from "@/lib/auth";
import { cookieFrom, fresh, login, params, req } from "./helpers";

beforeEach(() => {
  fresh();
});

describe("migrations", () => {
  it("creates every table and records the version", () => {
    const db = fresh();
    const names = (db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table')").all() as { name: string }[]).map(
      (r) => r.name,
    );
    for (const t of ["settings", "sessions", "upload_tokens", "personas", "messages", "examples", "examples_fts", "chats", "chat_messages"]) {
      expect(names).toContain(t);
    }
    expect(db.pragma("user_version", { simple: true })).toBeGreaterThan(0);
  });
});

describe("password hashing", () => {
  it("verifies the right password only", () => {
    const h = hashPassword("hunter2hunter2");
    expect(verifyPasswordHash("hunter2hunter2", h)).toBe(true);
    expect(verifyPasswordHash("hunter2hunter3", h)).toBe(false);
  });
});

describe("session API", () => {
  it("first run sets the password, then logs in and out", async () => {
    let r = await GET(req("/api/session"));
    expect(await r.json()).toEqual({ authenticated: false, setupNeeded: true });

    const setupCode = ensureSetupCode()!;
    expect(setupCode).toMatch(/^\d{6}$/);
    // without the code from the server log, nobody on the network can claim the password
    r = await POST(req("/api/session", { method: "POST", json: { password: "long enough pw" } }));
    expect(r.status).toBe(400);
    r = await POST(req("/api/session", { method: "POST", json: { password: "long enough pw", setupCode: "000000" === setupCode ? "111111" : "000000" } }));
    expect(r.status).toBe(400);

    r = await POST(req("/api/session", { method: "POST", json: { password: "short", setupCode } }));
    expect(r.status).toBe(400);

    r = await POST(req("/api/session", { method: "POST", json: { password: "long enough pw", setupCode } }));
    expect(r.status).toBe(200);
    expect(ensureSetupCode()).toBeNull();
    const set = r.headers.get("set-cookie")!;
    expect(set).toMatch(/HttpOnly/);
    expect(set).toMatch(/SameSite=Lax/);
    const cookie = cookieFrom(r);

    r = await GET(req("/api/session", { cookie }));
    expect(await r.json()).toEqual({ authenticated: true, setupNeeded: false });

    r = await POST(req("/api/session", { method: "POST", json: { password: "wrong password" } }));
    expect(r.status).toBe(401);

    r = await DELETE(req("/api/session", { method: "DELETE", cookie }));
    expect(r.status).toBe(200);
    r = await GET(req("/api/session", { cookie }));
    expect((await r.json()).authenticated).toBe(false);
  });

  it("uses MIMIC_PASSWORD when set", async () => {
    process.env.MIMIC_PASSWORD = "from the env";
    expect((await (await GET(req("/api/session"))).json()).setupNeeded).toBe(false);
    expect((await POST(req("/api/session", { method: "POST", json: { password: "nope nope" } }))).status).toBe(401);
    expect((await POST(req("/api/session", { method: "POST", json: { password: "from the env" } }))).status).toBe(200);
    delete process.env.MIMIC_PASSWORD;
  });

  it("rate-limits repeated failures", async () => {
    await login();
    for (let i = 0; i < 5; i++) {
      expect((await POST(req("/api/session", { method: "POST", json: { password: "bad bad bad" } }))).status).toBe(401);
    }
    expect((await POST(req("/api/session", { method: "POST", json: { password: "correct horse battery" } }))).status).toBe(429);
  });

  it("marks the cookie Secure behind https", async () => {
    const r = await POST(
      req("/api/session", { method: "POST", json: { password: "long enough pw", setupCode: ensureSetupCode() }, headers: { "x-forwarded-proto": "https" } }),
    );
    expect(r.headers.get("set-cookie")).toMatch(/Secure/);
  });
});

describe("upload tokens", () => {
  it("requires a session", async () => {
    expect((await tokens.GET(req("/api/tokens"))).status).toBe(401);
    expect((await tokens.POST(req("/api/tokens", { method: "POST", json: {} }))).status).toBe(401);
  });

  it("creates, verifies, lists and revokes", async () => {
    const cookie = await login();
    const r = await tokens.POST(req("/api/tokens", { method: "POST", cookie, json: { label: "desktop" } }));
    expect(r.status).toBe(201);
    const { id, token } = (await r.json()) as { id: number; token: string };
    expect(token).toMatch(/^mimic_/);

    expect(verifyUploadToken(req("/x", { headers: { authorization: `Bearer ${token}` } }))).toBe(true);
    expect(verifyUploadToken(req("/x", { headers: { authorization: "Bearer mimic_wrong" } }))).toBe(false);
    expect(verifyUploadToken(req("/x"))).toBe(false);

    const list = (await (await tokens.GET(req("/api/tokens", { cookie }))).json()) as { tokens: { label: string; last_used_at: number | null }[] };
    expect(list.tokens).toHaveLength(1);
    expect(list.tokens[0].label).toBe("desktop");
    expect(list.tokens[0].last_used_at).not.toBeNull();
    expect(JSON.stringify(list)).not.toContain(token);

    expect((await tokenById.DELETE(req(`/api/tokens/${id}`, { method: "DELETE", cookie }), params({ id: String(id) }))).status).toBe(200);
    expect(verifyUploadToken(req("/x", { headers: { authorization: `Bearer ${token}` } }))).toBe(false);
  });
});

import { beforeEach, describe, expect, it } from "vitest";
import manifest from "@/app/manifest";
import { GET as icon } from "@/app/icons/[size]/route";
import * as personaRoute from "@/app/api/personas/[id]/route";
import { createPersona, getPersona, listPersonas, updatePersona } from "@/lib/ingest";
import { fresh, login, params, req } from "./helpers";

beforeEach(() => {
  fresh();
});

describe("PWA", () => {
  it("has an installable manifest with 192 and 512 PNG icons", () => {
    const m = manifest();
    expect(m.display).toBe("standalone");
    expect(m.start_url).toBe("/");
    const sizes = (m.icons ?? []).filter((i) => i.type === "image/png").map((i) => i.sizes);
    expect(sizes).toContain("192x192");
    expect(sizes).toContain("512x512");
    expect(m.icons!.some((i) => i.purpose === "maskable")).toBe(true);
  });

  it("renders PNG icons only for known sizes", async () => {
    const r = await icon(req("/icons/192"), params({ size: "192" }));
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("image/png");
    const bytes = new Uint8Array(await r.arrayBuffer());
    expect([...bytes.slice(1, 4)].map((b) => String.fromCharCode(b)).join("")).toBe("PNG");
    expect((await icon(req("/icons/7"), params({ size: "7" }))).status).toBe(404);
  });
});

describe("persona photo", () => {
  const tinyJpeg = "data:image/jpeg;base64," + Buffer.from("fake jpeg bytes").toString("base64");

  it("stores a data URL photo and rejects anything else", async () => {
    const cookie = await login();
    const p = createPersona("Alex");
    const patch = (photo: unknown) =>
      personaRoute.PATCH(req(`/api/personas/${p.id}`, { method: "PATCH", cookie, json: { photo } }), params({ id: String(p.id) }));

    expect((await patch(tinyJpeg)).status).toBe(200);
    expect(getPersona(p.id)!.photo).toBe(tinyJpeg);
    expect((await patch("https://example.com/x.jpg")).status).toBe(400);
    expect((await patch("data:image/svg+xml;base64,PHN2Zz4=")).status).toBe(400);
    expect((await patch("data:image/png;base64," + "A".repeat(1_600_000))).status).toBe(400);
    expect((await patch(null)).status).toBe(200);
    expect(getPersona(p.id)!.photo).toBeNull();
  });

  it("picking a model doesn't reorder the persona list", () => {
    const a = createPersona("A");
    const before = getPersona(a.id)!.updated_at;
    updatePersona(a.id, { model: "x:free" });
    expect(getPersona(a.id)!.updated_at).toBe(before);
    expect(listPersonas()).toHaveLength(1);
  });
});

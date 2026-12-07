import { beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as route from "@/app/api/status/route";
import { hwmon, parseNvidiaSmi, type Status } from "@/lib/status";
import { vibe } from "@/lib/vibe";
import { fresh, login, req } from "./helpers";

describe("status probes", () => {
  it("parses nvidia-smi CSV, including [N/A] fields", () => {
    const g = parseNvidiaSmi("NVIDIA GeForce RTX 4070 Laptop GPU, 55.56, 0, 6848, 8188, 2.02, 210, P8\nOther GPU, 71, 98, [N/A], [N/A], [N/A], 1800, [N/A]\n");
    expect(g[0]).toEqual({ name: "NVIDIA GeForce RTX 4070 Laptop GPU", tempC: 55.56, utilPct: 0, memUsedMiB: 6848, memTotalMiB: 8188, powerW: 2.02, clockMHz: 210, pstate: "P8" });
    expect(g[1]).toMatchObject({ tempC: 71, utilPct: 98, memUsedMiB: null, powerW: null, pstate: null });
    expect(parseNvidiaSmi("")).toEqual([]);
  });

  it("reads the CPU package temperature and labelled fans from hwmon", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "hwmon-"));
    const write = (rel: string, v: string) => {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), v);
    };
    write("hwmon1/name", "acpitz\n");
    write("hwmon1/temp1_input", "99000\n");
    write("hwmon7/name", "coretemp\n");
    write("hwmon7/temp2_input", "50000\n");
    write("hwmon7/temp2_label", "Core 0\n");
    write("hwmon7/temp1_input", "62000\n");
    write("hwmon7/temp1_label", "Package id 0\n");
    write("hwmon8/name", "asus\n");
    write("hwmon8/fan1_input", "5800\n");
    write("hwmon8/fan1_label", "cpu_fan\n");
    write("hwmon8/fan2_input", "0\n");
    expect(hwmon(root)).toEqual({ cpuTempC: 62, fans: [{ label: "cpu fan", rpm: 5800 }, { label: "asus fan2", rpm: 0 }] });
    expect(hwmon(path.join(root, "missing"))).toEqual({ cpuTempC: null, fans: [] });
    fs.rmSync(root, { recursive: true });
  });

  it("has a vibe for every temperature", () => {
    expect(vibe(null)).toMatch(/no sensor/);
    expect(vibe(40)).toBe("chilling");
    expect(vibe(95)).toBe("send help");
  });
});

describe("GET /api/status", () => {
  beforeEach(() => {
    fresh();
  });

  it("needs a session, then reports what it can find", async () => {
    expect((await route.GET(req("/api/status"))).status).toBe(401);
    const cookie = await login();
    const r = await route.GET(req("/api/status", { cookie }));
    expect(r.status).toBe(200);
    const s = (await r.json()) as Status;
    expect(s.memory.totalBytes).toBeGreaterThan(0);
    expect(s.cpu.cores).toBeGreaterThan(0);
    expect(Array.isArray(s.gpus)).toBe(true);
    expect(s.app).toMatchObject({ personas: 0, messages: 0, dbBytes: null });
  });
});

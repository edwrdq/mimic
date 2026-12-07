import { json, readJson, requireSession } from "@/lib/http";
import { getSettings, saveSettings, type Settings } from "@/lib/settings";

export const runtime = "nodejs";

export async function GET(req: Request) {
  const denied = requireSession(req);
  if (denied) return denied;
  return json(getSettings());
}

export async function POST(req: Request) {
  const denied = requireSession(req);
  if (denied) return denied;
  const body = (await readJson<Partial<Settings>>(req)) ?? {};
  return json(saveSettings(body));
}

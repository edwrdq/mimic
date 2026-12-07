import { json, requireSession } from "@/lib/http";
import { getStatus } from "@/lib/status";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GPU, CPU, fans, memory, battery, Ollama and app stats for the status page. */
export async function GET(req: Request) {
  const denied = requireSession(req);
  if (denied) return denied;
  return json(await getStatus());
}

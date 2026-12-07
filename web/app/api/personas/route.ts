import { json, requireSession } from "@/lib/http";
import { listPersonas } from "@/lib/ingest";

export const runtime = "nodejs";

export async function GET(req: Request) {
  const denied = requireSession(req);
  if (denied) return denied;
  return json({
    personas: listPersonas().map((p) => ({
      id: p.id,
      name: p.name,
      aliases: p.aliases,
      sources: p.sources,
      message_count: p.message_count,
      example_count: p.example_count,
      updated_at: p.updated_at,
    })),
  });
}

import { listChats } from "@/lib/chat";
import { error, json, requireSession } from "@/lib/http";

export const runtime = "nodejs";

export async function GET(req: Request) {
  const denied = requireSession(req);
  if (denied) return denied;
  const personaId = Number(new URL(req.url).searchParams.get("personaId"));
  if (!Number.isInteger(personaId) || personaId <= 0) return error("personaId required", 400);
  return json({ chats: listChats(personaId) });
}

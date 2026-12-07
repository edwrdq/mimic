import { chatMessages, getChat } from "@/lib/chat";
import { getDb } from "@/lib/db";
import { error, idParam, json, requireSession } from "@/lib/http";
import { getExamples } from "@/lib/retrieve";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

/** A saved chat. `?examples=1` also returns the examples used by each reply, for the drawer. */
export async function GET(req: Request, ctx: Ctx) {
  const denied = requireSession(req);
  if (denied) return denied;
  const id = idParam((await ctx.params).id);
  const chat = id ? getChat(id) : null;
  if (!chat) return error("not found", 404);
  const messages = chatMessages(chat.id);
  const withExamples = new URL(req.url).searchParams.get("examples") === "1";
  return json({
    chat,
    messages: messages.map((m) => ({ ...m, examples: withExamples ? getExamples(m.example_ids) : undefined })),
  });
}

export async function DELETE(req: Request, ctx: Ctx) {
  const denied = requireSession(req);
  if (denied) return denied;
  const id = idParam((await ctx.params).id);
  if (!id) return error("bad id", 400);
  return getDb().prepare("DELETE FROM chats WHERE id = ?").run(id).changes ? json({ ok: true }) : error("not found", 404);
}

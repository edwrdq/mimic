import { error, idParam, json, requireSession } from "@/lib/http";
import { deleteUploadToken } from "@/lib/tokens";

export const runtime = "nodejs";

export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const denied = requireSession(req);
  if (denied) return denied;
  const id = idParam((await ctx.params).id);
  if (!id) return error("bad id", 400);
  return deleteUploadToken(id) ? json({ ok: true }) : error("not found", 404);
}

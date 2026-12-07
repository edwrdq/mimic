import { exportChat, exportFileName } from "@/lib/chat-export";
import { error, idParam, requireSession } from "@/lib/http";

export const runtime = "nodejs";

/** Download a chat as a JSON file that /api/chats/import can restore. */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const denied = requireSession(req);
  if (denied) return denied;
  const id = idParam((await ctx.params).id);
  const file = id ? exportChat(id) : null;
  if (!file) return error("not found", 404);
  const name = exportFileName(file);
  return new Response(JSON.stringify(file, null, 2), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="${name.replace(/[^\x20-\x7e]|"/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      "cache-control": "no-store",
    },
  });
}

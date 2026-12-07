import { hasSession } from "@/lib/auth";
import { BundleError, parseBundle } from "@/lib/bundle";
import { error, json } from "@/lib/http";
import { ingestBundle } from "@/lib/ingest";
import { verifyUploadToken } from "@/lib/tokens";

export const runtime = "nodejs";

const MAX_BYTES = 256 * 1024 * 1024;

/**
 * Upload a .mimic bundle, from the Import page (session, multipart or raw body) or from
 * `mimic-parse push` (Bearer upload token, raw body). The bundle is parsed in memory and not kept.
 */
export async function POST(req: Request) {
  if (!hasSession(req) && !verifyUploadToken(req)) return error("not logged in and no valid upload token", 401);

  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > MAX_BYTES) return error("bundle too large", 413);

  let bytes: Uint8Array;
  const type = req.headers.get("content-type") ?? "";
  if (type.startsWith("multipart/form-data")) {
    const form = await req.formData();
    const file = form.get("bundle");
    if (!(file instanceof Blob)) return error("form field 'bundle' missing", 400);
    bytes = new Uint8Array(await file.arrayBuffer());
  } else {
    bytes = new Uint8Array(await req.arrayBuffer());
  }
  if (bytes.length > MAX_BYTES) return error("bundle too large", 413);

  try {
    const { header, messages } = parseBundle(bytes);
    if (!messages.length) return error("bundle has no messages", 400);
    const r = ingestBundle(header, messages);
    return json(
      {
        persona: { id: r.persona.id, name: r.persona.name, aliases: r.persona.aliases },
        created: r.created,
        added: r.added,
        duplicates: r.duplicates,
        examples: r.examples,
        messages: r.persona.message_count,
      },
      r.created ? 201 : 200,
    );
  } catch (e) {
    if (e instanceof BundleError) return error(e.message, 400);
    throw e;
  }
}

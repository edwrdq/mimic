import { error, json, requireSession } from "@/lib/http";
import { ExportError, MAX_UPLOAD_BYTES, scanUpload } from "@/lib/exports";

export const runtime = "nodejs";
export const maxDuration = 3600;

/**
 * Upload raw chat exports (form field `files`, repeatable). They are parsed on this machine by
 * mimic-parse; plain-text .txt files are split into messages by Ollama. Returns the authors found,
 * so the person can be picked before building. Nothing is saved to the database yet.
 */
export async function POST(req: Request) {
  const denied = requireSession(req);
  if (denied) return denied;
  if (Number(req.headers.get("content-length") ?? 0) > MAX_UPLOAD_BYTES) return error("upload too large (1 GB max)", 413);
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return error("expected a multipart form with files", 400);
  }
  const files: { name: string; data: Uint8Array }[] = [];
  for (const f of form.getAll("files")) {
    if (f instanceof File) files.push({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) });
  }
  try {
    return json(await scanUpload(files));
  } catch (e) {
    if (e instanceof ExportError) return error(e.message, e.status);
    throw e;
  }
}

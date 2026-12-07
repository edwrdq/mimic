/** Upload tokens for `mimic-parse push`. Only a hash is stored; the token is shown once. */
import { getDb, now } from "./db";
import { randomToken, sha256 } from "./auth";

export type UploadToken = { id: number; label: string; created_at: number; last_used_at: number | null };

export function createUploadToken(label: string): { id: number; token: string } {
  const token = `mimic_${randomToken(24)}`;
  const info = getDb()
    .prepare("INSERT INTO upload_tokens (label, hash, created_at) VALUES (?, ?, ?)")
    .run(label.trim() || "cli", sha256(token), now());
  return { id: Number(info.lastInsertRowid), token };
}

export function listUploadTokens(): UploadToken[] {
  return getDb()
    .prepare("SELECT id, label, created_at, last_used_at FROM upload_tokens ORDER BY id DESC")
    .all() as UploadToken[];
}

export function deleteUploadToken(id: number): boolean {
  return getDb().prepare("DELETE FROM upload_tokens WHERE id = ?").run(id).changes > 0;
}

/** Check an `Authorization: Bearer mimic_...` header and record its use. */
export function verifyUploadToken(req: Request): boolean {
  const auth = req.headers.get("authorization") ?? "";
  const m = auth.match(/^Bearer\s+(\S+)$/i);
  if (!m) return false;
  const row = getDb().prepare("SELECT id FROM upload_tokens WHERE hash = ?").get(sha256(m[1])) as
    | { id: number }
    | undefined;
  if (!row) return false;
  getDb().prepare("UPDATE upload_tokens SET last_used_at = ? WHERE id = ?").run(now(), row.id);
  return true;
}

/** Example retrieval: FTS5 bm25 over (last ×2, context, reply), then a few random examples. */
import { getDb } from "./db";
import type { ContextTurn } from "./turns";

export type RetrievedExample = {
  id: number;
  chat: string;
  pos: number;
  context: ContextTurn[];
  reply: string[];
  matched: boolean;
};

const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’]*/gu;
const MAX_TERMS = 64;

/** The words of the recent messages, each quoted and joined with OR. Empty when there are no words. */
export function buildQuery(texts: string[]): string {
  const seen = new Set<string>();
  for (const t of texts) {
    for (const w of t.toLowerCase().match(WORD) ?? []) {
      const word = w.replace(/['’]+$/, "");
      if (word.length < 2 && !/\p{Extended_Pictographic}/u.test(word)) continue;
      seen.add(word);
    }
  }
  return [...seen]
    .slice(-MAX_TERMS)
    .map((w) => `"${w.replace(/"/g, '""')}"`)
    .join(" OR ");
}

type Row = { id: number; chat: string; pos: number; context: string; reply: string };

const toExample = (r: Row, matched: boolean): RetrievedExample => ({
  id: r.id,
  chat: r.chat,
  pos: r.pos,
  context: JSON.parse(r.context),
  reply: JSON.parse(r.reply),
  matched,
});

/**
 * Pick examples for a reply: the top `top` bm25 hits, skipping any within 2 turns of one already
 * chosen in the same chat (neighbours share most of their context), then `random` random examples
 * that have context.
 */
export function retrieve(personaId: number, texts: string[], top = 12, random = 4): { query: string; examples: RetrievedExample[] } {
  const db = getDb();
  const query = buildQuery(texts);
  const chosen: RetrievedExample[] = [];
  if (query && top > 0) {
    const rows = db
      .prepare(
        `SELECT e.id, e.chat, e.pos, e.context, e.reply
           FROM examples_fts f JOIN examples e ON e.id = f.rowid
          WHERE examples_fts MATCH ? AND f.persona_id = ?
          ORDER BY bm25(examples_fts, 2.0, 1.0, 1.0, 0.0)
          LIMIT ?`,
      )
      .all(query, personaId, top * 8) as Row[];
    for (const r of rows) {
      if (chosen.length >= top) break;
      if (chosen.some((c) => c.chat === r.chat && Math.abs(c.pos - r.pos) <= 2)) continue;
      chosen.push(toExample(r, true));
    }
  }
  if (random > 0) {
    const ids = chosen.map((c) => c.id);
    const rows = db
      .prepare(
        `SELECT id, chat, pos, context, reply FROM examples
          WHERE persona_id = ? AND json_array_length(context) > 0
            AND id NOT IN (SELECT value FROM json_each(?))
          ORDER BY random() LIMIT ?`,
      )
      .all(personaId, JSON.stringify(ids), random) as Row[];
    chosen.push(...rows.map((r) => toExample(r, false)));
  }
  return { query, examples: chosen };
}

export function getExamples(ids: number[]): RetrievedExample[] {
  if (!ids.length) return [];
  const rows = getDb()
    .prepare("SELECT id, chat, pos, context, reply FROM examples WHERE id IN (SELECT value FROM json_each(?))")
    .all(JSON.stringify(ids)) as Row[];
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.flatMap((id) => (byId.has(id) ? [toExample(byId.get(id)!, true)] : []));
}

/**
 * Example retrieval: FTS5 bm25 over (last ×2, context, reply), then a few random examples.
 * With a recency half-life, newer examples are favoured: see recencyWeight.
 */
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

type Row = { id: number; chat: string; pos: number; context: string; reply: string; ts?: string | null };

/** How much of its relevance a very old example keeps: old ones still win when they match much better. */
export const RECENCY_FLOOR = 0.25;
const DAY_MS = 86_400_000;

/**
 * Multiplier in [RECENCY_FLOOR, 1] for an example's age, counted back from the persona's newest
 * message (not from today, so an archive that stops in 2021 isn't penalised as a whole). It halves
 * the distance to the floor every `halfLifeDays`. Undated examples (most pastes) count as recent.
 */
export function recencyWeight(ts: string | null | undefined, newestMs: number | null, halfLifeDays: number): number {
  if (!halfLifeDays || newestMs === null || !ts) return 1;
  const t = Date.parse(ts);
  if (Number.isNaN(t)) return 1;
  const ageDays = Math.max(0, (newestMs - t) / DAY_MS);
  return RECENCY_FLOOR + (1 - RECENCY_FLOOR) * 0.5 ** (ageDays / halfLifeDays);
}

function newestTs(personaId: number): number | null {
  const r = getDb().prepare("SELECT max(ts) AS ts FROM examples WHERE persona_id = ? AND ts IS NOT NULL").get(personaId) as { ts: string | null };
  const t = r.ts ? Date.parse(r.ts) : NaN;
  return Number.isNaN(t) ? null : t;
}

const toExample = (r: Row, matched: boolean): RetrievedExample => ({
  id: r.id,
  chat: r.chat,
  pos: r.pos,
  context: JSON.parse(r.context),
  reply: JSON.parse(r.reply),
  matched,
});

/**
 * Pick examples for a reply: the top `top` hits by bm25 relevance (times the recency weight when
 * `halfLifeDays` > 0), skipping any within 2 turns of one already chosen in the same chat
 * (neighbours share most of their context), then `random` random examples that have context,
 * drawn with the same recency weighting.
 */
export function retrieve(
  personaId: number,
  texts: string[],
  top = 12,
  random = 4,
  halfLifeDays = 0,
): { query: string; examples: RetrievedExample[] } {
  const db = getDb();
  const query = buildQuery(texts);
  const chosen: RetrievedExample[] = [];
  const newest = halfLifeDays > 0 ? newestTs(personaId) : null;
  if (query && top > 0) {
    const rows = db
      .prepare(
        `SELECT e.id, e.chat, e.pos, e.context, e.reply, e.ts, bm25(examples_fts, 2.0, 1.0, 1.0, 0.0) AS rank
           FROM examples_fts f JOIN examples e ON e.id = f.rowid
          WHERE examples_fts MATCH ? AND f.persona_id = ?
          ORDER BY rank
          LIMIT ?`,
      )
      .all(query, personaId, newest === null ? top * 8 : Math.min(top * 25, 500)) as (Row & { rank: number })[];
    if (newest !== null) {
      // bm25 is negative, lower is better: relevance = -rank
      const score = (r: Row & { rank: number }) => -r.rank * recencyWeight(r.ts, newest, halfLifeDays);
      rows.sort((a, b) => score(b) - score(a));
    }
    for (const r of rows) {
      if (chosen.length >= top) break;
      if (chosen.some((c) => c.chat === r.chat && Math.abs(c.pos - r.pos) <= 2)) continue;
      chosen.push(toExample(r, true));
    }
  }
  if (random > 0) {
    const ids = chosen.map((c) => c.id);
    let rows = db
      .prepare(
        `SELECT id, chat, pos, context, reply, ts FROM examples
          WHERE persona_id = ? AND json_array_length(context) > 0
            AND id NOT IN (SELECT value FROM json_each(?))
          ORDER BY random() LIMIT ?`,
      )
      .all(personaId, JSON.stringify(ids), newest === null ? random : random * 50) as Row[];
    if (newest !== null) {
      // weighted sampling without replacement (Efraimidis–Spirakis): highest u^(1/w) wins
      rows = rows
        .map((r) => ({ r, k: Math.random() ** (1 / recencyWeight(r.ts, newest, halfLifeDays)) }))
        .sort((a, b) => b.k - a.k)
        .slice(0, random)
        .map((x) => x.r);
    }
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

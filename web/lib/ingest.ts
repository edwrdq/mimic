/**
 * Ingest: store a bundle's messages under a persona, then build turns, examples, the profile
 * and the FTS5 index from everything stored for that persona.
 */
import { getDb, now } from "./db";
import type { BundleHeader, Message } from "./bundle";
import { buildExamples, ftsColumns, groupTurns, type ChatMessage } from "./turns";
import { buildProfile, type Profile } from "./profile";

export type Persona = {
  id: number;
  name: string;
  aliases: string[];
  sources: string[];
  profile: Profile | null;
  model: string | null;
  photo: string | null;
  message_count: number;
  example_count: number;
  created_at: number;
  updated_at: number;
};

type PersonaRow = Omit<Persona, "aliases" | "sources" | "profile"> & { aliases: string; sources: string; profile: string | null };

const fromRow = (r: PersonaRow): Persona => ({
  ...r,
  aliases: JSON.parse(r.aliases),
  sources: JSON.parse(r.sources),
  profile: r.profile ? JSON.parse(r.profile) : null,
});

export function getPersona(id: number): Persona | null {
  const r = getDb().prepare("SELECT * FROM personas WHERE id = ?").get(id) as PersonaRow | undefined;
  return r ? fromRow(r) : null;
}

export function listPersonas(): Persona[] {
  return (getDb().prepare("SELECT * FROM personas ORDER BY updated_at DESC").all() as PersonaRow[]).map(fromRow);
}

export function findPersonaByName(name: string): Persona | null {
  const r = getDb().prepare("SELECT * FROM personas WHERE lower(name) = lower(?)").get(name.trim()) as PersonaRow | undefined;
  return r ? fromRow(r) : null;
}

export function createPersona(name: string, aliases: string[] = [], sources: string[] = []): Persona {
  const t = now();
  const info = getDb()
    .prepare("INSERT INTO personas (name, aliases, sources, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
    .run(name.trim(), JSON.stringify(uniq(aliases)), JSON.stringify(uniq(sources)), t, t);
  return getPersona(Number(info.lastInsertRowid))!;
}

export const MAX_PHOTO_CHARS = 1_500_000;
const PHOTO_RE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;

export function validPhoto(photo: string): boolean {
  return photo.length <= MAX_PHOTO_CHARS && PHOTO_RE.test(photo);
}

export function updatePersona(
  id: number,
  patch: { name?: string; aliases?: string[]; model?: string | null; photo?: string | null },
): Persona | null {
  const p = getPersona(id);
  if (!p) return null;
  const name = patch.name?.trim() || p.name;
  const aliases = patch.aliases ? uniq(patch.aliases) : p.aliases;
  const model = patch.model === undefined ? p.model : patch.model;
  const photo = patch.photo === undefined ? p.photo : patch.photo;
  if (photo && !validPhoto(photo)) throw new Error("photo must be a JPEG, PNG or WebP data URL under 1.5 MB");
  // the model pick changes often and shouldn't reorder the persona list
  const touched = patch.name !== undefined || patch.aliases !== undefined || patch.photo !== undefined;
  getDb()
    .prepare("UPDATE personas SET name = ?, aliases = ?, model = ?, photo = ?, updated_at = ? WHERE id = ?")
    .run(name, JSON.stringify(aliases), model, photo, touched ? now() : p.updated_at, id);
  return getPersona(id);
}

export function deletePersona(id: number): boolean {
  const db = getDb();
  return db.transaction(() => {
    db.prepare("DELETE FROM examples_fts WHERE persona_id = ?").run(id);
    return db.prepare("DELETE FROM personas WHERE id = ?").run(id).changes > 0;
  })();
}

function uniq(xs: string[]): string[] {
  return [...new Set(xs.map((x) => x.trim()).filter(Boolean))];
}

export function personMatcher(p: Pick<Persona, "name" | "aliases">): (author: string) => boolean {
  const names = new Set([p.name, ...p.aliases].map((n) => n.trim().toLowerCase()));
  return (author) => names.has(author.trim().toLowerCase());
}

/**
 * Store messages under a persona, skipping exact duplicates (same chat, ts, author, text) so a
 * bundle can be pushed again after adding exports. Returns how many were added and skipped.
 */
export function addMessages(personaId: number, messages: Message[]): { added: number; duplicates: number } {
  const db = getDb();
  return db.transaction(() => {
    const existing = new Set<string>();
    const maxSeq = new Map<string, number>();
    for (const r of db
      .prepare("SELECT chat, seq, ts, author, text FROM messages WHERE persona_id = ?")
      .iterate(personaId) as Iterable<{ chat: string; seq: number; ts: string | null; author: string; text: string }>) {
      existing.add(key(r));
      maxSeq.set(r.chat, Math.max(maxSeq.get(r.chat) ?? -1, r.seq));
    }
    const insert = db.prepare(
      "INSERT INTO messages (persona_id, chat, seq, ts, author, text, source) VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    let added = 0;
    let duplicates = 0;
    for (const m of messages) {
      const k = key(m);
      if (existing.has(k)) {
        duplicates++;
        continue;
      }
      existing.add(k);
      const seq = (maxSeq.get(m.chat) ?? -1) + 1;
      maxSeq.set(m.chat, seq);
      insert.run(personaId, m.chat, seq, m.ts, m.author, m.text, m.source);
      added++;
    }
    db.prepare("UPDATE personas SET updated_at = ? WHERE id = ?").run(now(), personaId);
    return { added, duplicates };
  })();
}

const key = (m: { chat: string; ts: string | null; author: string; text: string }) =>
  JSON.stringify([m.chat, m.ts, m.author, m.text]);

/** Rebuild turns, examples, the FTS index and the profile from the persona's stored messages. */
export function buildPersona(personaId: number): { examples: number; messages: number; profile: Profile } {
  const db = getDb();
  const persona = getPersona(personaId);
  if (!persona) throw new Error(`no persona ${personaId}`);
  const isPerson = personMatcher(persona);

  const rows = db
    .prepare("SELECT chat, ts, author, text FROM messages WHERE persona_id = ? ORDER BY chat, seq")
    .all(personaId) as ChatMessage[];
  // Merge aliases into the persona's name so a burst under two names is still one turn.
  const msgs = rows.map((m) => (isPerson(m.author) ? { ...m, author: persona.name } : m));
  const turns = groupTurns(msgs);
  const examples = buildExamples(turns, (a) => a === persona.name);
  const profile = buildProfile(
    persona.name,
    turns.filter((t) => t.author === persona.name),
  );

  db.transaction(() => {
    db.prepare("DELETE FROM examples_fts WHERE persona_id = ?").run(personaId);
    db.prepare("DELETE FROM examples WHERE persona_id = ?").run(personaId);
    const ins = db.prepare(
      "INSERT INTO examples (persona_id, chat, pos, ts, context, reply) VALUES (?, ?, ?, ?, ?, ?)",
    );
    const insFts = db.prepare("INSERT INTO examples_fts (rowid, last, context, reply, persona_id) VALUES (?, ?, ?, ?, ?)");
    for (const e of examples) {
      const id = Number(ins.run(personaId, e.chat, e.pos, e.ts, JSON.stringify(e.context), JSON.stringify(e.reply)).lastInsertRowid);
      const c = ftsColumns(e);
      insFts.run(id, c.last, c.context, c.reply, personaId);
    }
    db.prepare("UPDATE personas SET profile = ?, message_count = ?, example_count = ?, updated_at = ? WHERE id = ?").run(
      JSON.stringify(profile),
      profile.message_count,
      examples.length,
      now(),
      personaId,
    );
  })();
  return { examples: examples.length, messages: rows.length, profile };
}

/**
 * Ingest a parsed bundle: find or create the persona by name, add its messages and build.
 */
export function ingestBundle(header: BundleHeader, messages: Message[]) {
  let persona = findPersonaByName(header.name);
  let created = false;
  if (!persona) {
    persona = createPersona(header.name, header.aliases, header.sources);
    created = true;
  } else {
    const aliases = [...new Set([...persona.aliases, ...header.aliases])];
    const sources = [...new Set([...persona.sources, ...header.sources])];
    getDb()
      .prepare("UPDATE personas SET aliases = ?, sources = ? WHERE id = ?")
      .run(JSON.stringify(aliases), JSON.stringify(sources), persona.id);
  }
  const { added, duplicates } = addMessages(persona.id, messages);
  const built = buildPersona(persona.id);
  return { persona: getPersona(persona.id)!, created, added, duplicates, examples: built.examples };
}

/** A few real bursts for the persona page. */
export function sampleBursts(personaId: number, n = 6): { context: string; reply: string[] }[] {
  const rows = getDb()
    .prepare(
      "SELECT context, reply FROM examples WHERE persona_id = ? AND json_array_length(context) > 0 ORDER BY random() LIMIT ?",
    )
    .all(personaId, n) as { context: string; reply: string }[];
  return rows.map((r) => {
    const ctx = JSON.parse(r.context) as { parts: string[] }[];
    return { context: ctx[ctx.length - 1]?.parts.join("\n") ?? "", reply: JSON.parse(r.reply) };
  });
}

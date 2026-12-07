/** Saved conversations with a mimic, and assembling everything one reply needs. */
import { getDb, now } from "./db";
import { getPersona, type Persona } from "./ingest";
import { buildMessages, buildSystemPrompt, HISTORY_MESSAGES, type ChatTurn } from "./prompt";
import { retrieve, type RetrievedExample } from "./retrieve";
import { getSettings } from "./settings";

export type StoredMessage = {
  id: number;
  role: "user" | "assistant";
  content: string;
  model: string | null;
  example_ids: number[];
  created_at: number;
};

export type ChatSummary = { id: number; title: string; created_at: number; count: number };

export function createChat(personaId: number, title = ""): number {
  return Number(
    getDb().prepare("INSERT INTO chats (persona_id, title, created_at) VALUES (?, ?, ?)").run(personaId, title.slice(0, 80), now())
      .lastInsertRowid,
  );
}

export function getChat(chatId: number): { id: number; persona_id: number; title: string } | null {
  return (getDb().prepare("SELECT id, persona_id, title FROM chats WHERE id = ?").get(chatId) as
    | { id: number; persona_id: number; title: string }
    | undefined) ?? null;
}

export function listChats(personaId: number): ChatSummary[] {
  return getDb()
    .prepare(
      `SELECT c.id, c.title, c.created_at, count(m.id) AS count
         FROM chats c LEFT JOIN chat_messages m ON m.chat_id = c.id
        WHERE c.persona_id = ? GROUP BY c.id ORDER BY c.id DESC`,
    )
    .all(personaId) as ChatSummary[];
}

export function chatMessages(chatId: number): StoredMessage[] {
  const rows = getDb()
    .prepare("SELECT id, role, content, model, example_ids, created_at FROM chat_messages WHERE chat_id = ? ORDER BY id")
    .all(chatId) as (Omit<StoredMessage, "example_ids"> & { example_ids: string | null })[];
  return rows.map((r) => ({ ...r, example_ids: r.example_ids ? JSON.parse(r.example_ids) : [] }));
}

export function addChatMessage(chatId: number, role: "user" | "assistant", content: string, model: string | null = null, exampleIds: number[] = []): number {
  return Number(
    getDb()
      .prepare("INSERT INTO chat_messages (chat_id, role, content, model, example_ids, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(chatId, role, content, model, exampleIds.length ? JSON.stringify(exampleIds) : null, now()).lastInsertRowid,
  );
}

export type PreparedReply = {
  persona: Persona;
  system: string;
  messages: { role: "system" | "user" | "assistant"; content: string }[];
  examples: RetrievedExample[];
  query: string;
};

/**
 * Everything for one reply: retrieve examples using the last 4 chat messages plus the new one,
 * build the system prompt, and add the last 20 messages of history.
 */
export function prepareReply(personaId: number, history: ChatTurn[], message: string): PreparedReply | null {
  const persona = getPersona(personaId);
  if (!persona) return null;
  const s = getSettings();
  const recent = [...history.slice(-4).map((h) => h.content), message];
  const { query, examples } = retrieve(personaId, recent, s.examplesPerReply, s.randomExamples, s.recencyHalfLifeDays);
  const system = buildSystemPrompt(persona.name, persona.profile, examples);
  return { persona, system, messages: buildMessages(system, history.slice(-HISTORY_MESSAGES), message), examples, query };
}

export function historyOf(chatId: number | null): ChatTurn[] {
  if (!chatId) return [];
  return chatMessages(chatId).map((m) => ({ role: m.role, content: m.content }));
}

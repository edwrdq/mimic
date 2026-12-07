/**
 * Chat export files: a chat as JSON you can keep anywhere (e.g. on a phone), delete from the
 * server, and import again later. Example ids aren't included: they point at examples that are
 * rebuilt whenever the persona gets new data, so a restored chat has no example drawer.
 */
import { getChat, chatMessages } from "./chat";
import { getDb, now } from "./db";
import { getPersona } from "./ingest";

export const CHAT_FILE_VERSION = 1;
const MAX_MESSAGES = 50_000;
const MAX_CONTENT = 200_000;

export type ChatFile = {
  mimicChat: number;
  exportedAt: string;
  persona: string;
  title: string;
  createdAt: string;
  messages: { role: "user" | "assistant"; content: string; model: string | null; at: string }[];
  /** The compacted summary, covering the first `messages` messages (optional). */
  summary?: { text: string; messages: number } | null;
};

export function exportChat(chatId: number): ChatFile | null {
  const chat = getChat(chatId);
  if (!chat) return null;
  const created = getDb().prepare("SELECT created_at FROM chats WHERE id = ?").get(chatId) as { created_at: number };
  const msgs = chatMessages(chatId);
  return {
    mimicChat: CHAT_FILE_VERSION,
    exportedAt: new Date().toISOString(),
    persona: getPersona(chat.persona_id)?.name ?? "",
    title: chat.title,
    createdAt: new Date(created.created_at).toISOString(),
    messages: msgs.map((m) => ({
      role: m.role,
      content: m.content,
      model: m.model ?? null,
      at: new Date(m.created_at).toISOString(),
    })),
    summary: chat.summary ? { text: chat.summary, messages: msgs.filter((m) => m.id <= chat.summary_upto).length } : null,
  };
}

/** A file name like `mimic-Alex-Rivera-tacos-tonight-2026-12-07.json`. */
export function exportFileName(f: ChatFile): string {
  const slug = (s: string) =>
    s
      .normalize("NFKD")
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40);
  return ["mimic", slug(f.persona), slug(f.title), f.exportedAt.slice(0, 10)].filter(Boolean).join("-") + ".json";
}

export class ChatFileError extends Error {}

const time = (s: unknown, fallback: number) => {
  const t = typeof s === "string" ? Date.parse(s) : NaN;
  return Number.isNaN(t) ? fallback : t;
};

/** Check a file someone uploads; throws ChatFileError with a readable reason. */
export function validateChatFile(data: unknown): ChatFile {
  const f = data as Partial<ChatFile> | null;
  if (!f || typeof f !== "object" || f.mimicChat === undefined) throw new ChatFileError("not a mimic chat export");
  if (f.mimicChat !== CHAT_FILE_VERSION) throw new ChatFileError(`unsupported chat export version ${String(f.mimicChat)}`);
  if (!Array.isArray(f.messages) || !f.messages.length) throw new ChatFileError("the export has no messages");
  if (f.messages.length > MAX_MESSAGES) throw new ChatFileError(`too many messages (${MAX_MESSAGES} max)`);
  for (const [i, m] of f.messages.entries()) {
    if (!m || (m.role !== "user" && m.role !== "assistant") || typeof m.content !== "string" || !m.content.trim()) {
      throw new ChatFileError(`message ${i + 1} is malformed`);
    }
    if (m.content.length > MAX_CONTENT) throw new ChatFileError(`message ${i + 1} is too long`);
  }
  return f as ChatFile;
}

/** Restore an export as a new chat under `personaId`, keeping titles, models and times. */
export function importChat(personaId: number, file: ChatFile): { chatId: number; messages: number; personaMismatch: boolean } {
  const persona = getPersona(personaId);
  if (!persona) throw new ChatFileError("persona not found");
  const db = getDb();
  const t0 = now();
  return db.transaction(() => {
    const title = (typeof file.title === "string" && file.title.trim()) || file.messages.find((m) => m.role === "user")?.content.slice(0, 60) || "";
    const chatId = Number(
      db.prepare("INSERT INTO chats (persona_id, title, created_at) VALUES (?, ?, ?)").run(personaId, title.slice(0, 80), time(file.createdAt, t0)).lastInsertRowid,
    );
    const ins = db.prepare("INSERT INTO chat_messages (chat_id, role, content, model, example_ids, created_at) VALUES (?, ?, ?, ?, NULL, ?)");
    const ids: number[] = [];
    for (const m of file.messages) {
      ids.push(Number(ins.run(chatId, m.role, m.content, typeof m.model === "string" ? m.model.slice(0, 200) : null, time(m.at, t0)).lastInsertRowid));
    }
    const s = file.summary;
    if (s && typeof s.text === "string" && s.text.trim() && Number.isInteger(s.messages) && s.messages > 0) {
      const upto = ids[Math.min(s.messages, ids.length) - 1];
      db.prepare("UPDATE chats SET summary = ?, summary_upto = ? WHERE id = ?").run(s.text.slice(0, 20_000), upto, chatId);
    }
    const named = typeof file.persona === "string" ? file.persona.trim().toLowerCase() : "";
    return { chatId, messages: file.messages.length, personaMismatch: !!named && named !== persona.name.toLowerCase() };
  })();
}

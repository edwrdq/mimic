/** Turns and examples: the unit of style is a burst of consecutive messages, not one message. */

export type ChatMessage = { chat: string; author: string; text: string; ts: string | null };

export type Turn = { chat: string; author: string; ts: string | null; parts: string[]; pos: number };

export type ContextTurn = { author: string; parts: string[] };

export type Example = {
  chat: string;
  pos: number;
  ts: string | null;
  context: ContextTurn[]; // oldest first; the last one is what they replied to
  reply: string[];
};

export const MAX_CONTEXT_TURNS = 6;
export const MAX_TURN_CHARS = 600;

/** Group messages (already in order) into turns: consecutive messages by one author in one chat. */
export function groupTurns(messages: ChatMessage[]): Turn[] {
  const turns: Turn[] = [];
  const posByChat = new Map<string, number>();
  for (const m of messages) {
    const last = turns[turns.length - 1];
    if (last && last.chat === m.chat && last.author === m.author) {
      last.parts.push(m.text);
    } else {
      const pos = posByChat.get(m.chat) ?? 0;
      posByChat.set(m.chat, pos + 1);
      turns.push({ chat: m.chat, author: m.author, ts: m.ts, parts: [m.text], pos });
    }
  }
  return turns;
}

/** Keep whole parts while they fit in `max` characters, cutting the first one that doesn't. */
export function capParts(parts: string[], max = MAX_TURN_CHARS): string[] {
  const out: string[] = [];
  let used = 0;
  for (const p of parts) {
    const chars = [...p];
    if (used + chars.length <= max) {
      out.push(p);
      used += chars.length;
    } else {
      const room = max - used;
      if (room > 0) out.push(chars.slice(0, room).join(""));
      break;
    }
  }
  return out;
}

/** For every turn by the person, up to 6 earlier turns from the same chat as context and the burst as the reply. */
export function buildExamples(turns: Turn[], isPerson: (author: string) => boolean): Example[] {
  const examples: Example[] = [];
  const byChat = new Map<string, Turn[]>();
  for (const t of turns) {
    const list = byChat.get(t.chat) ?? [];
    list.push(t);
    byChat.set(t.chat, list);
  }
  for (const list of byChat.values()) {
    list.forEach((t, i) => {
      if (!isPerson(t.author)) return;
      const context = list
        .slice(Math.max(0, i - MAX_CONTEXT_TURNS), i)
        .map((c) => ({ author: c.author, parts: capParts(c.parts) }));
      examples.push({ chat: t.chat, pos: t.pos, ts: t.ts, context, reply: capParts(t.parts) });
    });
  }
  return examples;
}

/** Text for the FTS columns: last = the turn they replied to, context = earlier turns, reply = their burst. */
export function ftsColumns(e: Example): { last: string; context: string; reply: string } {
  const last = e.context[e.context.length - 1];
  return {
    last: last ? last.parts.join("\n") : "",
    context: e.context
      .slice(0, -1)
      .map((c) => c.parts.join("\n"))
      .join("\n"),
    reply: e.reply.join("\n"),
  };
}

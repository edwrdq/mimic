/**
 * Compacting long chats: once the messages since the last summary pass a token threshold, all but
 * the most recent few are folded into a running summary (written by the chat's own model) that the
 * prompt carries instead. Thresholds come from Settings.
 */
import { chatContext, type StoredMessage } from "./chat";
import { getDb } from "./db";
import { completeModel } from "./llm";
import type { ChatRequest } from "./openrouter";

/** Rough token count: ~3.5 characters per token, on the safe side for chat text and emoji. */
export const estimateTokens = (text: string) => Math.ceil([...text].length / 3.5);

export const historyTokens = (messages: { content: string }[]) => messages.reduce((n, m) => n + estimateTokens(m.content) + 4, 0);

export function needsCompaction(history: StoredMessage[], afterTokens: number, keep: number): boolean {
  return afterTokens > 0 && history.length > keep && historyTokens(history) > afterTokens;
}

export const SUMMARY_MAX_TOKENS = 700;

export function summaryPrompt(name: string, previous: string | null, messages: StoredMessage[]): ChatRequest["messages"] {
  const lines = messages.map((m) => `${m.role === "assistant" ? name : "Them"}: ${m.content.replace(/\s*\n\s*/g, " / ")}`).join("\n");
  return [
    {
      role: "system",
      content:
        `You keep a running summary of a text conversation between ${name} and another person ("Them"), ` +
        `so ${name} remembers it when replying later. Keep facts either side shared, names, plans and times, ` +
        `open questions, promises, running jokes and the mood. Drop greetings and filler. Merge the earlier summary ` +
        `with the new messages into one updated summary: short plain-text lines (no markdown, headings or bold), ` +
        `third person, at most 250 words. ` +
        `Output only the summary.`,
    },
    { role: "user", content: `Earlier summary:\n${previous?.trim() || "(none yet)"}\n\nNew messages, oldest first:\n${lines}` },
  ];
}

export type CompactResult = { summary: string; compacted: number; kept: number };

/**
 * Fold everything but the last `keep` messages since the previous summary into the summary.
 * Returns null when there is nothing to fold.
 */
export async function compactChat(chatId: number, name: string, model: string, keep: number, signal?: AbortSignal): Promise<CompactResult | null> {
  const ctx = chatContext(chatId);
  const fold = ctx.history.slice(0, Math.max(0, ctx.history.length - keep));
  if (!fold.length) return null;
  const summary = await completeModel({
    model,
    messages: summaryPrompt(name, ctx.summary, fold),
    temperature: 0.3,
    maxTokens: SUMMARY_MAX_TOKENS,
    signal,
  });
  if (!summary) throw new Error("the model returned an empty summary");
  getDb().prepare("UPDATE chats SET summary = ?, summary_upto = ? WHERE id = ?").run(summary, fold[fold.length - 1].id, chatId);
  return { summary, compacted: ctx.compacted + fold.length, kept: ctx.history.length - fold.length };
}

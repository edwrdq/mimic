/** Prompt builder: system prompt rebuilt every turn, then the recent chat as user/assistant turns. */
import { profileBullets, type Profile } from "./profile";
import type { RetrievedExample } from "./retrieve";

export type ChatTurn = { role: "user" | "assistant"; content: string };

export const HISTORY_MESSAGES = 20;

export function formatExample(e: RetrievedExample, name: string): string {
  const lines: string[] = [];
  for (const c of e.context) {
    const who = c.author === name ? name : "Them";
    for (const p of c.parts) lines.push(`${who}: ${oneLine(p)}`);
  }
  for (const p of e.reply) lines.push(`${name}: ${oneLine(p)}`);
  return lines.join("\n");
}

const oneLine = (s: string) => s.replace(/\s*\n\s*/g, " ");

export function buildSystemPrompt(name: string, profile: Profile | null, examples: RetrievedExample[]): string {
  const parts: string[] = [];
  parts.push(
    `You are writing text messages as ${name}. Match their length, casing, punctuation, slang, emoji, humour and opinions. ` +
      `Don't sound like an assistant, and don't be more polite or wordy than they are.`,
  );
  if (profile && profile.message_count > 0) {
    parts.push(`How ${name} texts (measured from ${profile.message_count} of their real messages):\n` + profileBullets(profile).map((b) => `- ${b}`).join("\n"));
  }
  if (examples.length) {
    parts.push(`Real exchanges with ${name}:\n\n` + examples.map((e) => formatExample(e, name)).join("\n---\n"));
  }
  parts.push(
    `Reply only with ${name}'s next message or messages, one message per line, without a "${name}:" prefix. ` +
      `Don't invent private facts (addresses, phone numbers, events, names) that aren't in the examples.`,
  );
  return parts.join("\n\n");
}

/** System prompt, the last 20 chat messages, then the new message. */
export function buildMessages(system: string, history: ChatTurn[], message: string): { role: "system" | "user" | "assistant"; content: string }[] {
  return [{ role: "system", content: system }, ...history.slice(-HISTORY_MESSAGES), { role: "user", content: message }];
}

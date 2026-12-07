/** The style profile: concrete numbers about how the person texts. */
import type { Turn } from "./turns";

export type Profile = {
  name: string;
  message_count: number;
  turn_count: number;
  median_len: number;
  p90_len: number;
  pct_lower_start: number;
  pct_period_end: number;
  pct_emoji: number;
  pct_exclaim: number;
  pct_question: number;
  avg_msgs_per_turn: number;
  top_emojis: [string, number][];
  top_words: [string, number][];
};

const BARE_LINK = /^\s*https?:\/\/\S+\s*$/i;
const PICTO = /\p{Extended_Pictographic}/u;
const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’]*/gu;
const URL_RE = /https?:\/\/\S+/gi;

// Very common function words; slang ("u", "ya", "lol") is exactly what should show up, so it stays.
const STOPWORDS = new Set(
  (
    "the a an and or but of to in on at for with is are was were be been it its this that these those " +
    "as by from if then than so do does did have has had not no yes i me my we our you your he she they them " +
    "his her their there here what which who whom will would can could should just about into over also"
  ).split(" "),
);

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function emojisIn(text: string): string[] {
  const out: string[] = [];
  for (const { segment } of segmenter.segment(text)) {
    if (PICTO.test(segment)) out.push(segment.replace(/[\u{1F3FB}-\u{1F3FF}]/gu, ""));
  }
  return out;
}

const charLen = (s: string) => [...s].length;

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function median(sorted: number[]): number {
  if (!sorted.length) return 0;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

const pct = (n: number, d: number) => (d ? Math.round((100 * n) / d) : 0);

function top(counts: Map<string, number>, n: number): [string, number][] {
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n);
}

/** Measure the person's style from their own turns (bare links excluded). */
export function buildProfile(name: string, personTurns: Turn[]): Profile {
  const msgs = personTurns.flatMap((t) => t.parts).filter((t) => !BARE_LINK.test(t));
  const lens = msgs.map(charLen).sort((a, b) => a - b);

  let cased = 0;
  let lower = 0;
  let period = 0;
  let emoji = 0;
  let excl = 0;
  let q = 0;
  const emojiCounts = new Map<string, number>();
  const wordCounts = new Map<string, number>();

  for (const m of msgs) {
    const firstLetter = m.match(/\p{L}/u)?.[0];
    if (firstLetter && firstLetter.toLowerCase() !== firstLetter.toUpperCase()) {
      cased++;
      if (firstLetter === firstLetter.toLowerCase()) lower++;
    }
    const trimmed = m.trimEnd();
    if (trimmed.endsWith(".") && !trimmed.endsWith("..")) period++;
    const es = emojisIn(m);
    if (es.length) emoji++;
    for (const e of es) emojiCounts.set(e, (emojiCounts.get(e) ?? 0) + 1);
    if (m.includes("!")) excl++;
    if (m.includes("?")) q++;
    for (const w of m.replace(URL_RE, " ").toLowerCase().match(WORD) ?? []) {
      const word = w.replace(/['’]+$/, "");
      if (!word || STOPWORDS.has(word) || /^\d+$/.test(word)) continue;
      wordCounts.set(word, (wordCounts.get(word) ?? 0) + 1);
    }
  }

  const turnsWithMsgs = personTurns.filter((t) => t.parts.length);
  return {
    name,
    message_count: msgs.length,
    turn_count: turnsWithMsgs.length,
    median_len: median(lens),
    p90_len: percentile(lens, 90),
    pct_lower_start: pct(lower, cased),
    pct_period_end: pct(period, msgs.length),
    pct_emoji: pct(emoji, msgs.length),
    pct_exclaim: pct(excl, msgs.length),
    pct_question: pct(q, msgs.length),
    avg_msgs_per_turn: turnsWithMsgs.length
      ? Math.round((10 * turnsWithMsgs.reduce((s, t) => s + t.parts.length, 0)) / turnsWithMsgs.length) / 10
      : 0,
    top_emojis: top(emojiCounts, 10),
    top_words: top(wordCounts, 60),
  };
}

/** The profile as prompt bullets with real numbers. */
export function profileBullets(p: Profile): string[] {
  const b = [
    `Typical message length: ${p.median_len} characters (90% are under ${p.p90_len}).`,
    `Starts messages with a lowercase letter ${p.pct_lower_start}% of the time.`,
    `Ends messages with a period ${p.pct_period_end}% of the time.`,
    `Uses emoji in ${p.pct_emoji}% of messages${p.top_emojis.length ? `; favourites: ${p.top_emojis.map(([e]) => e).join(" ")}` : ""}.`,
    `Uses "!" in ${p.pct_exclaim}% and "?" in ${p.pct_question}% of messages.`,
    `Sends ${p.avg_msgs_per_turn} messages in a row on average before the other person replies.`,
  ];
  if (p.top_words.length) b.push(`Words they use a lot: ${p.top_words.slice(0, 30).map(([w]) => w).join(", ")}.`);
  return b;
}

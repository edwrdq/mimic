/** Reader for `.mimic` bundles: zstd-compressed JSONL, header line first. Mirrors parser/src/bundle.rs. */
import zlib from "node:zlib";

export const BUNDLE_VERSION = 1;

export type Source = "export" | "paste";

export type Message = {
  ts: string | null;
  author: string;
  text: string;
  chat: string;
  source: Source;
};

export type BundleHeader = {
  mimic: number;
  name: string;
  aliases: string[];
  sources: string[];
  counts: { messages: number; chats: number; person: number };
  created_unix?: number;
};

export class BundleError extends Error {}

const ZSTD_MAGIC = [0x28, 0xb5, 0x2f, 0xfd];
const MAX_DECOMPRESSED = 1024 * 1024 * 1024; // 1 GiB

export function parseBundle(bytes: Uint8Array): { header: BundleHeader; messages: Message[] } {
  if (bytes.length < 4 || !ZSTD_MAGIC.every((b, i) => bytes[i] === b)) {
    throw new BundleError("not a .mimic bundle (expected zstd data)");
  }
  let text: string;
  try {
    text = zlib.zstdDecompressSync(bytes, { maxOutputLength: MAX_DECOMPRESSED }).toString("utf8");
  } catch (e) {
    throw new BundleError(`could not decompress bundle: ${(e as Error).message}`);
  }
  const lines = text.split("\n");
  let header: BundleHeader;
  try {
    header = JSON.parse(lines[0]);
  } catch {
    throw new BundleError("bad bundle header");
  }
  if (header?.mimic !== BUNDLE_VERSION) throw new BundleError(`unsupported bundle version ${header?.mimic}`);
  if (typeof header.name !== "string" || !header.name.trim()) throw new BundleError("bundle has no persona name");
  header.aliases = Array.isArray(header.aliases) ? header.aliases.filter((a) => typeof a === "string") : [];
  header.sources = Array.isArray(header.sources) ? header.sources.filter((a) => typeof a === "string") : [];

  const messages: Message[] = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    let m: Partial<Message>;
    try {
      m = JSON.parse(line);
    } catch {
      throw new BundleError(`bad message on line ${i + 1}`);
    }
    if (typeof m.author !== "string" || typeof m.text !== "string" || typeof m.chat !== "string") {
      throw new BundleError(`message on line ${i + 1} is missing author, text or chat`);
    }
    messages.push({
      ts: typeof m.ts === "string" ? m.ts : null,
      author: m.author,
      text: m.text,
      chat: m.chat,
      source: m.source === "paste" ? "paste" : "export",
    });
  }
  return { header, messages };
}

/** Build a bundle (tests, and anything that wants to round-trip). */
export function makeBundle(header: BundleHeader, messages: Message[]): Uint8Array<ArrayBuffer> {
  const body = [JSON.stringify(header), ...messages.map((m) => JSON.stringify(m))].join("\n") + "\n";
  return new Uint8Array(zlib.zstdCompressSync(Buffer.from(body, "utf8")));
}

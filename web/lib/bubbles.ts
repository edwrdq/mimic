/**
 * Turns a token stream into separate text bubbles: a new bubble at each newline, a leading
 * "NAME:" stripped, blank lines skipped.
 */
export class BubbleSplitter {
  private buf = "";
  private prefix: RegExp;

  constructor(name: string) {
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    this.prefix = new RegExp(`^\\s*(?:\\*\\*)?(?:${esc}|${esc.split(/\s+/)[0]})(?:\\*\\*)?\\s*:\\s*`, "i");
  }

  /** Feed a chunk; returns bubbles completed by it. */
  push(chunk: string): string[] {
    this.buf += chunk;
    const out: string[] = [];
    let i: number;
    while ((i = this.buf.indexOf("\n")) >= 0) {
      const line = this.clean(this.buf.slice(0, i));
      this.buf = this.buf.slice(i + 1);
      if (line) out.push(line);
    }
    return out;
  }

  /** The bubble still being typed (for a live preview). */
  get partial(): string {
    return this.clean(this.buf);
  }

  /** End of stream: the last bubble, if any. */
  flush(): string[] {
    const line = this.clean(this.buf);
    this.buf = "";
    return line ? [line] : [];
  }

  private clean(line: string): string {
    return line.replace(/\r$/, "").replace(this.prefix, "").trim();
  }
}

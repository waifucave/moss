// A bot's answer comes like messages from a person: each bubble is held back until it is whole, then it is there in one
// piece (`reply_bubble`), and the next one is written. The engine finds where a bubble ends, once for every client; which
// blocks of a reply share a bubble is the clients' rule (the window's `replyPieces.ts`, the phones' `Markdown.pieces` and
// `replyPieces`), and a cut here is only ever made where theirs is:
//
// * every paragraph is a bubble; a heading stays with what follows it; a list with the paragraph that introduces it; a quote is
//   one; a component (`moss-bot`), a table and code stand alone, and a rule only parts two bubbles. An interactive block
//   (`openui-lang`) stands with the words that introduce it, and a list stays whole here with the code in its items.
// * so a paragraph is let go when the block after it has begun and says that it doesn't belong to it: a letter or two.
//
// A paragraph that runs very long is parted at a sentence's end: a paragraph break goes into the reply there, in what the
// clients hear and in the log alike (`logged`), so the conversation reads the same later.
const LONG = { chars: 700, ms: 8_000, least: 40, most: 20_000 } as const;

type Kind = "paragraph" | "heading" | "rich" | "quote" | "component" | "table" | "code";

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)[^`\n]*$/;
const LIST = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:\s|$)/;
const HEADING = /^ {0,3}#{1,6}(?:\s|$)/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const UNDERLINE = /^ {0,3}(?:=+|-+)[ \t]*$/;
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
/** A line that has begun but may still become a list, a heading, a rule or a fence. */
const UNSURE = /^\s*(?:[-*+_=]{1,2}|[-*_](?:[ \t]*[-*_])*[ \t]*|#{1,6}|\d{1,9}[.)]?|`{1,2}|~{1,2})?$/;
/** A short form whose full stop ends no sentence. */
const SHORT_FORM = /(?:^|[^\p{L}])(?:Dr|Mr|Mrs|Ms|St|No|Nr|vs|Prof|Sr|Jr)\.$/u;
/** A sentence's end: its mark, what closes it, then a space and the next one's first letter. */
const SENTENCE = /(?:[\p{L}\p{N}]{2}|[\])*_`"”’])[.!?…]+[)"'”’*_]*(?=\s+["“‘(]?\p{Lu})|[。！？]["”’）」』]*(?=[^\s"”’）」』])/gu;

export class ReplyBubbles {
  /** The answer as it came, without the breaks put in. */
  #raw = "";
  /** What was let go: how much of `raw`, and the text with its breaks. */
  #sent = 0;
  #shown = "";
  #visible = "";
  #breaks: number[] = [];
  /** The line everything before which is read, and the block it stands in. */
  #line = 0;
  #kind: Kind | undefined;
  #blank = false;
  #fence: { sign: string; alone: boolean } | undefined;
  /** Where the paragraph being written begins, and when it did. */
  #para = 0;
  #since = 0;
  /** How much of the paragraph was looked at for a sentence's end, and the last one found. */
  #looked = 0;
  #end = 0;

  constructor(private readonly o: { now(): number }) {}

  /** The whole bubbles of the answer being written, as one text; empty when there are none yet. */
  get shown(): string { return this.#visible; }

  /** A paced bubble is only visible after the pause before it. */
  release(): void { this.#visible = this.#shown; }

  /** More of the answer. What can be shown now, when something can: it follows what was. */
  push(delta: string, hold = false): string | undefined {
    if (this.#raw === "") { delta = delta.replace(/^\s+/, ""); this.#since = this.o.now(); }
    this.#raw += delta;
    const had = this.#shown.length;
    this.#read();
    this.#part();
    if (!hold) this.release();
    return this.#shown.length > had ? this.#shown.slice(had) : undefined;
  }

  /** The answer is complete: its text for the log, with the breaks its long paragraphs were parted at. The next one begins. */
  logged(text: string): string {
    const lead = text.length - text.trimStart().length;
    const same = text.startsWith(this.#raw.slice(0, this.#sent), lead);
    let out = text;
    if (same) for (const at of [...this.#breaks].reverse()) out = `${out.slice(0, lead + at)}\n\n${out.slice(lead + at).replace(/^\s+/, "")}`;
    this.reset();
    return out;
  }

  reset(): void {
    this.#raw = ""; this.#sent = 0; this.#shown = ""; this.#visible = ""; this.#breaks = [];
    this.#line = 0; this.#kind = undefined; this.#blank = false; this.#fence = undefined; this.#begins(0);
  }

  /** Everything before `at` is whole bubbles. */
  #go(at: number): void {
    const text = this.#raw.slice(this.#sent, at);
    if (text.trim() !== "") { this.#shown += text; this.#since = this.o.now(); this.#sent = at; }
    this.#begins(at);
    this.#kind = undefined;
  }

  #begins(at: number): void { this.#para = at; this.#looked = 0; this.#end = 0; }

  #read(): void {
    const text = this.#raw;
    while (this.#line < text.length) {
      const at = this.#line, nl = text.indexOf("\n", at), whole = nl >= 0;
      const line = text.slice(at, whole ? nl : text.length), next = whole ? nl + 1 : text.length;
      if (this.#fence !== undefined) {
        if (!whole) return;
        const mark = line.trim(), sign = this.#fence.sign;
        if (mark.length >= sign.length && mark === sign[0]!.repeat(mark.length)) {
          const alone = this.#fence.alone;
          this.#fence = undefined;
          if (alone) this.#go(next);
        }
        this.#line = next;
        continue;
      }
      if (line.trim() === "") {
        if (!whole) return;
        this.#blank = true;
        this.#line = next;
        continue;
      }
      const before = this.#kind;
      // A line of the block there is: a paragraph's next line, a table's row, an item's own lines.
      const inside = !this.#blank && before !== undefined;
      if (!whole && UNSURE.test(line)) return;
      if (inside && before === "paragraph" && UNDERLINE.test(line)) {
        if (!whole) return;
        // The line above was a heading.
        this.#kind = "heading"; this.#line = next;
        continue;
      }
      if (RULE.test(line)) {
        if (!whole) return;
        this.#go(at); this.#line = next; this.#blank = false;
        continue;
      }
      const fence = /^ {0,3}(?:`{3}|~{3})/.test(line);
      if (fence && !whole) return;
      const opens = fence ? FENCE.exec(line) : null;
      const kind: Kind | "unsure" = opens !== null ? fenced(opens[2]!, before === "rich" && /^ {2}/.test(line))
        : before === "rich" && this.#blank && /^(?: {2,}|\t)/.test(line) ? "rich"
        : HEADING.test(line) ? "heading"
        : LIST.test(line) ? "rich"
        : /^ {0,3}>/.test(line) ? "quote"
        : (this.#blank || before === undefined) && /^(?: {4}|\t)/.test(line) ? "code"
        : /^\s*\|/.test(line) && (!inside || before === "heading" || before === "paragraph") ? this.#table(next, whole)
        : inside && before !== "heading" ? before!
        : "paragraph";
      if (kind === "unsure") return;
      // A line goes on with the block above it unless it opens one of another kind.
      const same = inside && kind === before && kind !== "heading" && kind !== "component";
      if (!same && before !== undefined && !joins(before, kind)) this.#go(at);
      if (!same) {
        if (kind === "paragraph") this.#begins(at);
        this.#kind = kind;
      }
      this.#blank = false;
      if (opens !== null) this.#fence = { sign: opens[1]!, alone: kind === "component" || kind === "code" };
      // The line isn't whole: what kind of block it is in is known, and it is read again as it grows.
      if (!whole) return;
      this.#line = next;
    }
  }

  /** Whether a line that begins with a bar is a table's head: the line under it says so. */
  #table(next: number, whole: boolean): Kind | "unsure" {
    if (!whole) return "unsure";
    const nl = this.#raw.indexOf("\n", next);
    if (nl < 0 && /^[\s|:-]*$/.test(this.#raw.slice(next))) return "unsure";
    return TABLE_RULE.test(this.#raw.slice(next, nl < 0 ? undefined : nl)) ? "table" : "paragraph";
  }

  /** A paragraph that runs very long is let go up to its last whole sentence. */
  #part(): void {
    if (this.#kind !== "paragraph" || this.#fence !== undefined) return;
    const length = this.#raw.length - this.#para;
    if (length <= LONG.chars && this.o.now() - this.#since < LONG.ms || length > LONG.most) return;
    const para = this.#raw.slice(this.#para);
    if (/\n\s*\n/.test(para)) return;
    // Only what is new is looked at, with the sentence it may end.
    const from = Math.max(0, this.#looked - 40);
    for (const m of para.slice(from).matchAll(SENTENCE)) {
      const at = from + m.index + m[0].length;
      const said = para.slice(0, at);
      if (at >= LONG.least && !SHORT_FORM.test(said) && closed(said)) this.#end = at;
    }
    this.#looked = para.length;
    const end = this.#end;
    if (end === 0) return;
    const at = this.#para + end;
    const rest = at + /^\s*/.exec(this.#raw.slice(at))![0].length;
    this.#breaks.push(at);
    this.#shown += `${this.#raw.slice(this.#sent, at)}\n\n`;
    this.#sent = rest;
    this.#begins(rest);
    this.#since = this.o.now();
    if (this.#line < rest) this.#line = rest;
  }
}

/** What a fence opens; `within`: in a list's item, by how far it stands in. */
function fenced(tag: string, within: boolean): Kind {
  return tag.toLowerCase() === "moss-bot" ? "component" : within || tag === "openui-lang" ? "rich" : "code";
}

/** Whether a block stands in the bubble of the block before it. */
function joins(before: Kind, kind: Kind): boolean {
  // Code by its indent goes on after an empty line; fenced code was let go at its end.
  if (before === "code" || kind === "code") return before === kind;
  if (before === "component" || kind === "component" || before === "table" || kind === "table") return false;
  return before === "heading" || kind === "rich" && (before === "paragraph" || before === "rich") || kind === "quote" && before === "quote";
}

/** Whether every span the text opens is closed in it: nothing is parted inside bold words, code, a link or a formula. A price, a sum's
 *  star or a bracket on its own opens nothing. */
function closed(text: string): boolean {
  const bare = text.replace(/`[^`\n]*`/g, "").replace(/\\[*_`$[\]~]/g, "").replace(/\$(?=\d)|(?<=\s)\*(?=\s)/g, "");
  const even = (sign: string) => (bare.split(sign).length - 1) % 2 === 0;
  return even("`") && even("**") && even("*") && even("~~") && even("$") && bare.lastIndexOf("[") <= bare.lastIndexOf("]")
    && bare.lastIndexOf("](") <= bare.lastIndexOf(")") && bare.lastIndexOf("\\(") <= bare.lastIndexOf("\\)");
}

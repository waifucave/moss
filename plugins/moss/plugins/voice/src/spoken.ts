// An answer as it is said aloud, while it is still being written: its sentences, with what only makes sense to the eye named once and short. A table is "a table
// with 4 rows", never its cells; code is "some code"; an address is its host, a path its last name. All of it stands on the screen. What is said keeps the
// answer's order and its words.
import { wordsIn } from "./words";

/** The most that is read out of one text, about four minutes; it ends with a whole sentence. */
export const SPOKEN_MAX = 4_000;
/** A name in backticks is said when it is this short; a longer one is code. */
const NAME_MAX = 40;

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const RULE = /^\s*([-*_]\s*){3,}$/;
const DIVIDER = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?\s*$/;
const ITEM = /^\s*(#{1,6}\s|[-*+]\s|\d+[.)]\s)/;
/** The start of a line that may still become a fence, a rule, a table's row or a list's mark. */
const UNDECIDED = /^\s*(\||`{2,}|~{2,}|#{0,6}\s*$|>*\s*$|[-*_+](\s*[-*_])*\s*$|\d+[.)]?\s*$)/;
/** The end of a sentence that is followed by something, or by nothing more on its line. */
const SENTENCE = /[.!?…]+["')»”’]*(?=\s)|[。！？]/g;

/** An address by its host, a file by its name. */
const hostOf = (url: string): string => url.replace(/^https?:\/\/(www\.)?/i, "").replace(/[/?#:].*$/s, "");
const PATH = /(^|[\s("'“])((?:~|\.{1,2})?\/?[\w@+.-]+(?:\/[\w@+.-]+)+\/?(?::\d+(?:[:-]\d+)*)?)(?=$|[\s)"'”,;:!?])/g;
function pathName(path: string, code = false): string | undefined {
  const dots = code ? "" : (/\.+$/.exec(path)?.[0] ?? "");
  const bare = path.slice(0, path.length - dots.length).replace(/:\d+(?:[:-]\d+)*$/, "");
  const parts = bare.split("/").filter((p) => p !== "" && p !== "." && p !== ".." && p !== "~");
  const last = parts.at(-1);
  if (last === undefined || /\s/.test(bare)) return undefined;
  return /^(~|\.{0,2})\//.test(bare) || /\.[A-Za-z]\w{0,7}$/.test(last) || (code && parts.length > 2) ? last + dots : undefined;
}
const codeName = (code: string): string => {
  const c = code.trim();
  if (/^https?:\/\/\S+$/i.test(c)) return hostOf(c);
  return (c.includes("/") ? pathName(c, true) : undefined) ?? (c.length <= NAME_MAX ? c.replace(/(\.[A-Za-z]\w{0,7}):\d+(?:[:-]\d+)*$/, "$1") : "");
};

/** One line's words, or a settled piece of one. `first`: it begins the line. */
function line(raw: string, first: boolean): string {
  const whole = first ? raw.replace(/^\s*(#{1,6}\s|>+)\s*/, "").replace(/^\s*(?:[-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?/, "") : raw;
  // What a code span says is no markup any more: it stands aside until the rest is read.
  const names: string[] = [];
  return whole
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/(`+)(.+?)\1/g, (_, _t: string, code: string) => `\u0000${names.push(codeName(code)) - 1}\u0000`)
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<?(https?:\/\/[^\s)>]+?)([.,;:!?]*)>?(?=$|[\s)])/gi, (_, url: string, end: string) => hostOf(url) + end)
    .replace(PATH, (all, before: string, path: string) => { const name = pathName(path); return name === undefined ? all : before + name; })
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(^|[^\w*])\*([^*\s][^*]*)\*(?!\w)/g, "$1$2")
    .replace(/~~(.+?)~~/g, "$1")
    .replace(/\u0000(\d+)\u0000/g, (_, n: string) => names[Number(n)]!)
    .replace(/\s+/g, " ")
    .replace(/ ([.,;:!?])/g, "$1")
    .trim();
}

/** Whether no markup that began in it may still go on. */
function settled(piece: string): boolean {
  const s = piece.replace(/(`+)(.+?)\1/g, "").replace(/!?\[[^\]]*\]\([^)]*\)/g, "").replace(/\[[^\]]*\](?!\()/g, "");
  return !/[`[]/.test(s) && (s.split("**").length & 1) === 1 && (s.split("~~").length & 1) === 1 && !/<[/a-z][^>]*$/i.test(s) && !/(^|[^\w*])\*[^*\s][^*]*$/.test(s.replace(/\*\*/g, "").replace(/(^|[^\w*])\*([^*\s][^*]*)\*(?!\w)/g, "$1$2"));
}

/** How many sentences a text has finished; a line's end finishes one too. */
export const sentences = (text: string): number => text.match(/[.!?…]+["')»”’]*(?=\s)|[。！？]|[^\s.!?…。！？"')»”’](?=[^\S\n]*\n)/g)?.length ?? 0;

/** One text, handed over as it is written: `push` answers what can be said by now, `end` the rest. */
export class Spoken {
  #rest = "";
  /** A part of this line is said already. */
  #begun = false;
  #item = false;
  #fence: string | undefined;
  /** A line with a bar in it, which the next one may make a table's head. */
  #head: string | undefined;
  /** The rows of the table that is being written. */
  #rows: number | undefined;
  #out = "";
  #said = "";
  #size = 0;
  #over = false;
  readonly #words: ReturnType<typeof wordsIn>;

  constructor(language?: string) {
    this.#words = wordsIn(language);
  }

  push(more: string): string {
    this.#rest += more;
    for (let at = this.#rest.indexOf("\n"); at >= 0; at = this.#rest.indexOf("\n")) {
      const raw = this.#rest.slice(0, at).replace(/\r$/, "");
      this.#rest = this.#rest.slice(at + 1);
      this.#line(raw);
    }
    this.#piece();
    return this.#take();
  }

  end(): string {
    if (this.#rest !== "") this.#line(this.#rest);
    this.#rest = "";
    this.#table();
    this.#flushHead();
    return this.#take().trimEnd();
  }

  #take(): string {
    const out = this.#out;
    this.#out = "";
    return out;
  }

  #say(text: string): void {
    if (this.#over || text === "") return;
    let more = text;
    if (this.#size + more.length > SPOKEN_MAX) {
      this.#over = true;
      const room = more.slice(0, Math.max(0, SPOKEN_MAX - this.#size));
      more = room.slice(0, Math.max(0, ...[...room.matchAll(SENTENCE)].map((m) => m.index + m[0].length)));
    }
    this.#size += more.length;
    this.#out += more;
    this.#said = (this.#said + more).slice(-2);
  }

  /** The line is over: a heading or a list's item is a sentence of its own. */
  #break(): void {
    if (this.#item && !/[.,;:!?…]\s?$/.test(this.#said)) this.#say(".");
    if (this.#size > 0 && !this.#said.endsWith("\n")) this.#say("\n");
  }

  #flushHead(): void {
    const head = this.#head;
    this.#head = undefined;
    if (head !== undefined && !/^\s*\|.*\|\s*$/.test(head)) this.#whole(head);
  }

  #table(): void {
    const rows = this.#rows;
    this.#rows = undefined;
    if (rows !== undefined) this.#name(this.#words?.table(rows));
  }

  #name(text: string | undefined): void {
    if (text !== undefined) this.#say(`${text}\n`);
  }

  #whole(raw: string): void {
    const said = line(raw, !this.#begun);
    if (!this.#begun) this.#item = ITEM.test(raw);
    const any = this.#begun || said !== "";
    this.#begun = false;
    if (!any) return;
    this.#say(said);
    this.#break();
    this.#item = false;
  }

  #line(raw: string): void {
    if (this.#begun) return this.#whole(raw);
    const mark = FENCE.exec(raw)?.[1];
    if (this.#fence !== undefined) {
      if (mark !== undefined && mark[0] === this.#fence[0] && mark.length >= this.#fence.length && raw.trim() === mark) this.#fence = undefined;
      return;
    }
    if (DIVIDER.test(raw)) {
      // The row above it is the table's head, whether or not it is drawn with bars at its ends.
      this.#head = undefined;
      this.#rows ??= 0;
      return;
    }
    if (this.#rows !== undefined) {
      if (raw.includes("|")) { this.#rows++; return; }
      this.#table();
    }
    this.#flushHead();
    if (mark !== undefined) { this.#fence = mark; this.#name(this.#words?.code); return; }
    if (RULE.test(raw)) return;
    if (raw.trim() === "") { if (this.#size > 0 && this.#said !== "\n\n") this.#say("\n"); return; }
    if (raw.includes("|")) { this.#head = raw; return; }
    this.#whole(raw);
  }

  /** What of the unfinished line can be said: whole words, up to where no markup is open. */
  #piece(): void {
    const s = this.#rest;
    if (this.#fence !== undefined || this.#rows !== undefined) return;
    if (!this.#begun && (UNDECIDED.test(s) || s.includes("|"))) return;
    for (let at = s.length - 1; at > 0; at--) {
      if (!/\s/.test(s[at]!) || !settled(s.slice(0, at))) continue;
      const raw = s.slice(0, at);
      const said = !this.#begun && UNDECIDED.test(raw) ? "" : line(raw, !this.#begun);
      if (said === "") return;
      this.#flushHead();
      if (!this.#begun) this.#item = ITEM.test(raw);
      this.#say(`${said} `);
      this.#begun = true;
      this.#rest = s.slice(at + 1);
      return;
    }
  }
}

/** The words of a whole `markdown` to say, or "" when it holds none. */
export function spokenAnswer(markdown: string, language?: string): string {
  const s = new Spoken(language);
  return (s.push(`${markdown}\n`) + s.end()).trim();
}

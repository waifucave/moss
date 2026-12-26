// What a terminal shows, from the output as it came: escape sequences read, not drawn. Colours become the panel's own styles; a line
// written over (a progress bar, a corrected word) reads as it ended up; a cleared screen starts empty. A full-screen program's own
// drawing (an editor's) isn't followed: its text stands in the order it was written. Lines a program goes back up to and writes anew (a choice
// moved with the arrow keys) are followed. The terminal panel draws it whole, a reply's block the last lines of it.

/** A run of output in one style. */
export interface TerminalChunk {
  text: string;
  style?: "error" | "warning" | "success" | "prompt" | "dim" | "bold" | "link" | "magenta";
}

type Style = TerminalChunk["style"];
/** How much output a view keeps to draw. */
export const SCREEN_KEPT = 200_000;

/** The kept output with one more piece, cut at a line's start. */
export function kept(raw: string, data: string): string {
  const all = raw + data;
  if (all.length <= SCREEN_KEPT) return all;
  const cut = all.slice(-SCREEN_KEPT);
  const line = cut.indexOf("\n");
  return line < 0 || line > cut.length / 2 ? cut : cut.slice(line + 1);
}

interface Pen { bold: boolean; dim: boolean; line: boolean; color?: Style }
const styleOf = (p: Pen): Style => p.color ?? (p.line ? "link" : p.dim ? "dim" : p.bold ? "bold" : undefined);
/** The panel's styles for the eight colours that say something; blue and cyan are no more than emphasis here. */
const COLOURS: Record<number, Style> = { 1: "error", 2: "success", 3: "warning", 4: "prompt", 5: "magenta", 6: "prompt" };

function pen(p: Pen, codes: string): Pen {
  const n = codes === "" ? [0] : codes.split(/[;:]/).map(Number);
  let next: Pen = { ...p };
  for (let i = 0; i < n.length; i++) {
    const c = n[i]!;
    if (c === 0) next = { bold: false, dim: false, line: false };
    else if (c === 1) next.bold = true;
    else if (c === 2) next.dim = true;
    else if (c === 4) next.line = true;
    else if (c === 22) { next.bold = false; next.dim = false; }
    else if (c === 24) next.line = false;
    else if (c === 38 || c === 48) { i += n[i + 1] === 5 ? 2 : n[i + 1] === 2 ? 4 : 0; }
    else if (c === 90) { delete next.color; next.dim = true; }
    else if ((c >= 30 && c <= 37) || (c >= 91 && c <= 97)) { const s = COLOURS[c % 10]; if (s === undefined) delete next.color; else next.color = s; }
    else if (c === 39) delete next.color;
  }
  return next;
}

export function screenOf(raw: string): TerminalChunk[] {
  let lines: { c: string; s: Style }[][] = [[]];
  let at = 0, row = 0;
  /** To a line: one there already, which is then written over, or a new one below. */
  const to = (r: number) => { row = Math.max(0, r); while (lines.length <= row) lines.push([]); };
  let p: Pen = { bold: false, dim: false, line: false };
  // eslint-disable-next-line no-control-regex
  const token = /\u001b\[([0-?]*)[ -/]*([@-~])|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\|$)|\u001b[PX^_][\s\S]*?(?:\u001b\\|$)|\u001b\[[0-?]*[ -/]*$|\u001b[ -/]*[0-~]?|[\s\S]/gu;
  for (const m of raw.matchAll(token)) {
    const line = lines[row]!;
    if (m[2] !== undefined) {
      const codes = m[1]!;
      if (m[2] === "m") p = pen(p, codes);
      else if (m[2] === "K" && (codes === "" || codes === "0")) line.length = Math.min(line.length, at);
      else if (m[2] === "K") { if (codes === "2") line.length = 0; else for (let i = 0; i < Math.min(at, line.length); i++) line[i] = { c: " ", s: undefined }; }
      else if (m[2] === "J" && (codes === "2" || codes === "3")) { lines = [[]]; at = row = 0; }
      else if (m[2] === "J" && (codes === "" || codes === "0")) { lines.length = row + 1; line.length = Math.min(line.length, at); }
      else if (m[2] === "A" || m[2] === "F") { to(row - (Number(codes) || 1)); if (m[2] === "F") at = 0; }
      else if (m[2] === "B" || m[2] === "E") { to(Math.min(lines.length - 1, row + (Number(codes) || 1))); if (m[2] === "E") at = 0; }
      else if (m[2] === "D") at = Math.max(0, at - (Number(codes) || 1));
      else if (m[2] === "C") at += Number(codes) || 1;
      else if (m[2] === "G") at = Math.max(0, (Number(codes) || 1) - 1);
      continue;
    }
    const c = m[0];
    if (c === "\n") { to(row + 1); at = 0; }
    else if (c === "\r") at = 0;
    else if (c === "\b") at = Math.max(0, at - 1);
    else if (c === "\t") { do { while (line.length < at) line.push({ c: " ", s: undefined }); line[at++] = { c: " ", s: undefined }; } while (at % 8 !== 0); }
    else if (c >= " " && c[0] !== "\u001b" && c !== "\u007f") { while (line.length < at) line.push({ c: " ", s: undefined }); line[at++] = { c, s: styleOf(p) }; }
  }
  const out: TerminalChunk[] = [];
  const add = (text: string, style: Style) => {
    const last = out[out.length - 1];
    if (last !== undefined && last.style === style) last.text += text;
    else out.push(style === undefined ? { text } : { text, style });
  };
  lines.forEach((line, i) => {
    if (i > 0) add("\n", undefined);
    // Room a shell's prompt filled and left isn't drawn; the last line keeps it, where the cursor stands.
    let end = line.length;
    if (i < lines.length - 1) while (end > 0 && line[end - 1]!.c === " ") end--;
    for (let j = 0; j < end; j++) add(line[j]!.c, line[j]!.s);
  });
  return out;
}

/** The last `n` lines of what a terminal shows; what is empty below them isn't counted. */
export function lastLines(chunks: readonly TerminalChunk[], n: number): TerminalChunk[] {
  const out: TerminalChunk[] = [];
  let left = n, words = false;
  for (let i = chunks.length - 1; i >= 0 && left > 0; i--) {
    let { text } = chunks[i]!;
    const { style } = chunks[i]!;
    if (!words) { text = text.trimEnd(); if (text === "") continue; words = true; }
    const parts = text.split("\n");
    // (The first part ends a line begun in the piece before it.)
    if (parts.length > left) { text = parts.slice(-left).join("\n"); left = 0; } else left -= parts.length - 1;
    out.unshift(style === undefined ? { text } : { text, style });
  }
  return out;
}

/** Whether a program that has been quiet for a moment stands waiting for the person: its words end in the middle of a line (a question, a password),
 *  or it has hidden the cursor to draw a choice of its own. */
export function waitsForPerson(raw: string): boolean {
  if (raw.lastIndexOf("\u001b[?25l") > raw.lastIndexOf("\u001b[?25h")) return true;
  const chunks = screenOf(raw.slice(-20_000));
  return (chunks.at(-1)?.text.split("\n").at(-1) ?? "").trim() !== "";
}

interface Joins {
  join?(session: string, terminalId: string): Promise<{ data: string; exited?: { code: number | null } }>;
  onData(terminalId: string, fn: (data: string, exited?: { code: number | null }, pipes?: boolean) => void): () => void;
}

/** Follows a terminal that holds one command (`SessionView.terminals`): `on` gets all it has said so far, then again with each piece. Heard before it is
 *  asked for, so nothing said in between is missed or told twice. */
export function followTerminal(term: Joins, session: string, id: string, on: (raw: string) => void): () => void {
  let raw: string | undefined, early = "", over = false;
  const stop = term.onData(id, (data) => {
    if (data === "" || over) return;
    if (raw === undefined) early += data;
    else on((raw = kept(raw, data)));
  });
  void term.join?.(session, id).then((was) => {
    if (over) return;
    // (What came while it answered may stand in the answer already.)
    on((raw = early !== "" && !was.data.endsWith(early) ? kept(was.data, early) : was.data));
  }, () => undefined);
  return () => { over = true; stop(); };
}

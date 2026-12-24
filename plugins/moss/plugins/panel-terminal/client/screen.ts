// What a terminal shows, from the output as it came: escape sequences read, not drawn. Colours become the panel's own styles; a line
// written over (a progress bar, a corrected word) reads as it ended up; a cleared screen starts empty. A full-screen program's own
// drawing (an editor's) isn't followed: its text stands in the order it was written.
import type { TerminalChunk } from "./types";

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
/** The panel's styles for the eight colours that say something; blue, magenta and cyan are no more than emphasis here. */
const COLOURS: Record<number, Style> = { 1: "error", 2: "success", 3: "warning", 4: "prompt", 5: "prompt", 6: "prompt" };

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
  let at = 0;
  let p: Pen = { bold: false, dim: false, line: false };
  // eslint-disable-next-line no-control-regex
  const token = /\u001b\[([0-?]*)[ -/]*([@-~])|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\|$)|\u001b[PX^_][\s\S]*?(?:\u001b\\|$)|\u001b\[[0-?]*[ -/]*$|\u001b[ -/]*[0-~]?|[\s\S]/gu;
  for (const m of raw.matchAll(token)) {
    const line = lines[lines.length - 1]!;
    if (m[2] !== undefined) {
      const codes = m[1]!;
      if (m[2] === "m") p = pen(p, codes);
      else if (m[2] === "K" && (codes === "" || codes === "0")) line.length = Math.min(line.length, at);
      else if (m[2] === "K") { if (codes === "2") line.length = 0; else for (let i = 0; i < Math.min(at, line.length); i++) line[i] = { c: " ", s: undefined }; }
      else if (m[2] === "J" && (codes === "2" || codes === "3")) { lines = [[]]; at = 0; }
      else if (m[2] === "D") at = Math.max(0, at - (Number(codes) || 1));
      else if (m[2] === "C") at += Number(codes) || 1;
      else if (m[2] === "G") at = Math.max(0, (Number(codes) || 1) - 1);
      continue;
    }
    const c = m[0];
    if (c === "\n") { lines.push([]); at = 0; }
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

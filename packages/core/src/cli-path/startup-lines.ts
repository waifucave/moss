// "Use moss in the terminal" on macOS and Linux: the ONE marked line MOSS adds to a shell startup file so a new terminal has
// `<MOSS home>/bin` on its PATH, and the edits that add and remove it. Pure: text in, text out, no file read here.
//
// The line is found by its whole text (the command and the mark after it), never by a pattern, so removing it touches no
// other line: every other byte of the file stays as it was, a missing last newline included (the line is added after a
// newline of its own and taken away with it). Adding is idempotent. The line guards itself, so a shell that reads two of
// the files it is in (a Linux login bash reads `.profile`, which reads `.bashrc`) puts the folder on PATH once.
//
// A file MOSS had to create carries the second mark (`MADE_MARK`): when removing the line leaves such a file empty, the file
// goes too. A file the person had, even an empty one, is never removed.
import { posix } from "node:path";

/** The mark after MOSS's line. */
export const LINE_MARK = "# added by MOSS: Use moss in the terminal";
/** The mark on a line in a file MOSS created for it. */
export const MADE_MARK = `${LINE_MARK} (MOSS made this file)`;

/** The shells MOSS writes a line for. */
export type ShellKind = "zsh" | "bash" | "fish" | "sh";

/** The shell's kind from its path or name (`/bin/zsh`, `-zsh`, `fish`); undefined for one MOSS has no line for (tcsh, nu…). */
export function shellKind(shell: string | undefined): ShellKind | undefined {
  if (shell === undefined || shell.trim() === "") return undefined;
  const name = posix.basename(shell.trim()).replace(/^-/, "");
  if (name === "zsh" || name === "bash" || name === "fish") return name;
  if (name === "sh" || name === "dash" || name === "ksh" || name === "mksh" || name === "ash") return "sh";
  return undefined;
}

/** The folder as a shell reads it inside double quotes: under the person's home as `$HOME/…`, else in full. fish takes a
 *  backtick inside double quotes as itself (and a backslash before one as a backslash), sh does not. */
function quotedFolder(binDir: string, home: string, fish = false): string {
  const esc = (s: string) => s.replace(fish ? /(["\\$])/g : /(["\\$`])/g, "\\$1");
  const rel = posix.relative(home, binDir);
  if (rel !== "" && !rel.startsWith("..") && !posix.isAbsolute(rel)) return `$HOME/${esc(rel)}`;
  return esc(binDir);
}

/** The command for sh, bash and zsh (without its mark): the folder first on PATH, once. */
export function posixCommand(binDir: string, home: string): string {
  const d = quotedFolder(binDir, home);
  return `case ":$PATH:" in *":${d}:"*) ;; *) export PATH="${d}:$PATH" ;; esac`;
}

/** The command for fish (without its mark): `\`, `"` and `$` escaped inside double quotes. */
export function fishCommand(binDir: string, home: string): string {
  const d = quotedFolder(binDir, home, true);
  return `if not contains -- "${d}" $PATH; set -gx PATH "${d}" $PATH; end`;
}

/** The command for a shell kind. */
export function commandFor(kind: ShellKind, binDir: string, home: string): string {
  return kind === "fish" ? fishCommand(binDir, home) : posixCommand(binDir, home);
}

// Bytes as latin1 text, one character per byte, so the edits below keep every byte of the file (any encoding, any `\r`).
const asText = (b: Uint8Array): string => Buffer.from(b).toString("latin1");
const asBytes = (s: string): Buffer => Buffer.from(s, "latin1");
const utf8AsText = (s: string): string => Buffer.from(s, "utf8").toString("latin1");

/** The file's lines with their ends: [start, end of text, end with its newline]. */
function lines(text: string): { start: number; end: number; next: number }[] {
  const out: { start: number; end: number; next: number }[] = [];
  let at = 0;
  while (at < text.length) {
    const nl = text.indexOf("\n", at);
    if (nl < 0) { out.push({ start: at, end: text.length, next: text.length }); break; }
    out.push({ start: at, end: nl, next: nl + 1 });
    at = nl + 1;
  }
  return out;
}

const lineText = (text: string, l: { start: number; end: number }): string => text.slice(l.start, l.end).replace(/\r$/, "");

/** Whether the file holds MOSS's line for this command (with either mark). */
export function hasLine(file: Uint8Array, command: string): boolean {
  const text = asText(file);
  const mine = new Set([utf8AsText(`${command} ${LINE_MARK}`), utf8AsText(`${command} ${MADE_MARK}`)]);
  return lines(text).some((l) => mine.has(lineText(text, l)));
}

/** The file with MOSS's line added after everything in it, or undefined when it is there already. `made`: MOSS creates the
 *  file for it (the file was missing). */
export function addLine(file: Uint8Array, command: string, made: boolean): Buffer | undefined {
  if (hasLine(file, command)) return undefined;
  const text = asText(file);
  const line = utf8AsText(`${command} ${made ? MADE_MARK : LINE_MARK}`);
  if (text.length === 0) return asBytes(`${line}\n`);
  // A file without a last newline keeps having none: the line goes after a newline of its own, and leaves with it.
  return asBytes(text.endsWith("\n") ? `${text}${line}\n` : `${text}\n${line}`);
}

/** The file with every copy of MOSS's line taken out (and only those), whether one was, and whether the file is one MOSS
 *  made and is now empty (the caller removes it). */
export function removeLine(file: Uint8Array, command: string): { file: Buffer; removed: boolean; emptyMade: boolean } {
  const text = asText(file);
  const plain = utf8AsText(`${command} ${LINE_MARK}`);
  const made = utf8AsText(`${command} ${MADE_MARK}`);
  let out = "";
  let removed = false;
  let wasMade = false;
  for (const l of lines(text)) {
    const t = lineText(text, l);
    if (t !== plain && t !== made) { out += text.slice(l.start, l.next); continue; }
    removed = true;
    if (t === made) wasMade = true;
    // The last line without a newline of its own: the newline before it was the one `addLine` put there.
    if (l.next === l.end && out.endsWith("\n")) out = out.slice(0, -1);
  }
  return { file: removed ? asBytes(out) : Buffer.from(file), removed, emptyMade: removed && wasMade && out.length === 0 };
}

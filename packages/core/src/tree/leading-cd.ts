// The one reading of a Bash command's leading `cd`, for the router (`route.ts`: which computer a call goes to) and for
// the dispatch (`tools.ts` `bashTarget`: which folder it runs in there). Both ask this function, so a command can never
// be sent to one computer by one reading and run in another's folder by a second.
//
// The accepted syntax (the bot's prompt promises it, `otherComputersLine`): `cd <folder>` alone, or followed by `&&`, `;`
// or a new line and the rest of the command. The folder is one word: bare, 'single-quoted' or "double-quoted".
const LEADING_CD = /^\s*cd\s+("([^"]+)"|'([^']+)'|([^\s;&|]+))[ \t]*(?:(&&|;|\r?\n)\s*([\s\S]*))?\s*$/;

import { splitTreePath } from "../contracts/tree";

/** A Bash call's `workdir` (the nested `exec_command`'s, G4's) when it is a tree path `home/<Computer>/…` in by-folder mode: the
 *  call is routed and run exactly as if its command began with `cd <workdir> &&`, so there is one reading of where a command
 *  runs. Any other `workdir` (a real path, a relative one) is the shell's own and leaves the command as it is. The ONE place
 *  this is decided: the router and the dispatch both ask it. */
export function withWorkdir(command: string, workdir: unknown): string {
  if (typeof workdir !== "string" || workdir === "" || /['"\n\r]/.test(workdir) || splitTreePath(workdir) === null) return command;
  return `cd '${workdir}' && ${command}`;
}

export interface LeadingCd {
  /** The folder as written (a tree path, or a path relative to the session's folder). */
  folder: string;
  /** What joins the `cd` to the rest of the command, when something does. */
  separator?: "&&" | ";" | "\n";
  /** The rest of the command, trimmed; absent when nothing follows the `cd` (and no separator), `""` when a separator
   *  ends the text. */
  rest?: string;
  /** `cd <folder> &&` with nothing after it: an incomplete list, which a shell reads as a syntax error. */
  incomplete: boolean;
}

/** The command's leading `cd`, or null when it does not start with one in the accepted syntax. */
export function parseLeadingCd(command: string): LeadingCd | null {
  const m = LEADING_CD.exec(command);
  if (m === null) return null;
  // A CRLF line end is reported as "\n": the router writes the separator back into a command it rebuilds, and a bare \r
  // there would be a word of its own to the shell.
  const separator = (m[5] === "\r\n" ? "\n" : m[5]) as "&&" | ";" | "\n" | undefined;
  const rest = m[6]?.trim();
  return {
    folder: m[2] ?? m[3] ?? m[4]!,
    ...(separator === undefined ? {} : { separator }),
    ...(rest === undefined ? {} : { rest }),
    incomplete: separator === "&&" && rest === "",
  };
}

/** The plain refusal for an incomplete list. */
export function incompleteCdMessage(command: string): string {
  return `${command.trim()}: nothing follows the "&&"; write the command after it, or leave the "&&" out. Nothing was run.`;
}

/** Words that, standing where a command starts, may move the shell's folder: `cd`, `pushd`, `popd`, and `eval`, which
 *  runs its words as shell text (an `eval "cd x"` moves it). */
const MOVERS = new Set(["cd", "pushd", "popd", "eval"]);
/** Words after which another command starts. */
const THEN_COMMAND = new Set(["then", "do", "else", "elif", "if", "while", "until", "!", "time", "command", "builtin", "{"]);

/** Whether a command may move the shell's folder: one of `MOVERS` stands where a command starts (the start of the text,
 *  or after `;`, `&`, `|`, a new line, a parenthesis, a backtick, `then`, `do`…, or variable assignments). A `cd` that is
 *  only a word in the data (`printf '%s' cd`, `echo cd`, a quoted text) does not move it. */
export function movesFolder(command: string): boolean {
  const n = command.length;
  let i = 0;
  let atCommand = true;
  while (i < n) {
    const c = command[i]!;
    if (c === "\n" || c === ";" || c === "&" || c === "|" || c === "(" || c === ")" || c === "`") { atCommand = true; i++; continue; }
    if (c === " " || c === "\t" || c === "\r") { i++; continue; }
    if (c === "\\" && command[i + 1] === "\n") { i += 2; continue; } // a line continuation
    // A comment runs to the end of its line.
    if (c === "#") {
      while (i < n && command[i] !== "\n") i++;
      continue;
    }
    // One word, its quotes taken off.
    let word = "";
    const start = i;
    while (i < n) {
      const d = command[i]!;
      if (d === "\\") { word += command[i + 1] ?? ""; i += 2; continue; }
      if (d === "'") {
        const end = command.indexOf("'", i + 1);
        const stop = end < 0 ? n : end;
        word += command.slice(i + 1, stop);
        i = stop + 1;
        continue;
      }
      if (d === '"') {
        i++;
        while (i < n && command[i] !== '"') {
          if (command[i] === "\\") { word += command[i + 1] ?? ""; i += 2; } else { word += command[i]; i++; }
        }
        i++;
        continue;
      }
      if (/[\s;&|()`]/.test(d)) break;
      word += d;
      i++;
    }
    // Any other space character (a form feed…) ends no word and starts none.
    if (i === start) { i++; continue; }
    if (!atCommand) continue;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word) || THEN_COMMAND.has(word)) continue;
    if (MOVERS.has(word)) return true;
    atCommand = false;
  }
  return false;
}

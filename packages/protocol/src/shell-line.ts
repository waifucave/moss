// A command an agent wrote in its reply, in a fenced block of its own marked as shell, which the person can run with one press (`terminal.runLine`).
// The window asks here whether a block has a Run button, and the engine asks again at the press, from the reply as it is kept: so what runs is what
// stands in the block, letter for letter, and a block that shows less than it holds never runs.

import { UNSHOWN_CHAR } from "./visible-text";

/** The marks of a block that count as shell. (`console` and the like hold a prompt and output too.) */
export const SHELL_MARKS: readonly string[] = ["sh", "shell", "bash", "zsh"];
/** The marks of Windows' own shells: only where the session's environment is a Windows one. */
export const WINDOWS_MARKS: readonly string[] = ["powershell", "pwsh", "ps1", "cmd", "bat"];
/** The longest line that is run. */
export const SHELL_LINE_MAX = 4_000;

/** Besides what never shows (`UNSHOWN_CHAR`): what has no picture of its own, and every space but the ordinary one. */
const UNSEEN = /[\p{Co}\p{Cn}\p{Default_Ignorable_Code_Point}]|(?! )\p{White_Space}/u;

/** Whether a line can be run as it stands: one line with words, nothing in it that doesn't show. */
export const plainLine = (line: string): boolean => line.trim() !== "" && line.length <= SHELL_LINE_MAX && !UNSHOWN_CHAR.test(line) && !UNSEEN.test(line);

/** The command of the fenced block that begins at `at` in `text`: undefined when it isn't marked as shell, isn't one line, isn't closed yet, or holds
 *  something that doesn't show. */
export function shellLineAt(text: string, at: number, windows = false): string | undefined {
  if (!Number.isInteger(at) || at < 0 || at >= text.length) return undefined;
  const m = /^(`{3,}|~{3,})[ \t]*([^\s`]+)[^\n]*\n([^\n]*)\n([ \t>]*)(`{3,}|~{3,})[ \t]*\r?(?:\n|$)/.exec(text.slice(at, at + SHELL_LINE_MAX + 1_000));
  if (m === null) return undefined;
  const [, open, mark, body, , close] = m as unknown as [string, string, string, string, string, string];
  if (close[0] !== open[0] || close.length < open.length) return undefined;
  const word = mark.toLowerCase();
  if (!SHELL_MARKS.includes(word) && !(windows && WINDOWS_MARKS.includes(word))) return undefined;
  // In a list or a quotation the block's lines begin with what stands before its fence: as many spaces, or the same marks.
  const before = text.slice(text.lastIndexOf("\n", at - 1) + 1, at), raw = body.replace(/\r$/, "");
  const line = before === "" ? raw : raw.startsWith(before) ? raw.slice(before.length) : raw.slice(Math.min(before.length, /^ */.exec(raw)![0].length));
  return plainLine(line) ? line : undefined;
}

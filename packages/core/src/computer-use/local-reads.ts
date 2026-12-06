// The person's read rules for what Computer use opens on a bot's word: a local path or a `file://` URL given to an app to
// open (`apps.open(path)`), a Finder reveal or open-with, a Safari `file:` URL, an app command's `{ file }`, a file
// uploaded into a page. The engine reads none of them itself, but the app then draws the file's text on the screen the bot
// reads, so each goes through the one judge (`fence/person-reads.ts` `personReadDenied`) first.
//
// What this can NOT cover: a file the person already has open on screen (the bot may look at the screen), what a page or
// an app loads by itself once it is open, and a ruled-out file's text copied through an app's own commands.
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The judge: a real local path in, the plain sentence for why it is ruled out out (or undefined). */
type Judge = (path: string) => string | undefined;
let judge: Judge | undefined;

/** The daemon gives its judge here when it starts Computer use; undefined clears it (tests). */
export function setLocalReadJudge(fn: Judge | undefined): void {
  judge = fn;
}

/** The local path a target names: a `file:` URL's path, `~/…` expanded, an absolute path; undefined for anything else (a
 *  web address, an app name, a relative name that names no place). */
export function localPathOf(target: string, cwd?: string): string | undefined {
  const t = target.trim();
  if (/^file:/i.test(t)) {
    try { return fileURLToPath(t); } catch { return undefined; }
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(t) && !/^[a-z]:[\\/]/i.test(t)) return undefined;
  if (t === "~") return homedir();
  if (t.startsWith("~/")) return `${homedir()}/${t.slice(2)}`;
  if (isAbsolute(t)) return t;
  if ((t.startsWith("./") || t.startsWith("../")) && cwd !== undefined) return resolve(cwd, t);
  return undefined;
}

/** Why a bot may not open `target` (a path, a `file:` URL), or undefined. A `file:` URL the judge can't turn into a path is
 *  refused (never loaded unjudged). With no judge (no rules) nothing is refused. */
export function localReadRefusal(target: string, cwd?: string): string | undefined {
  if (judge === undefined) return undefined;
  if (/^file:/i.test(target.trim())) {
    const p = localPathOf(target, cwd);
    if (p === undefined) return "that file URL can't be checked against the person's read rules, so it is not opened";
    return judge(p);
  }
  const p = localPathOf(target, cwd);
  return p === undefined ? undefined : judge(p);
}

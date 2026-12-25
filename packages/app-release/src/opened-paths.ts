// What the person gives an app from outside: files or folders dropped on its icon, or opened with it. The Mac says them one by one
// (`open-file`, also before the app is ready); Windows and Linux put them in the arguments of a start, the first or a second. They are only
// paths to put into a message box: nothing is opened, sent or changed by them.
import { statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";

/** The most that is taken at once; the message box has its own, lower bounds. */
export const OPENED_MAX = 64;

/** The paths in a start's arguments: full ones, or `file:` addresses (a Linux launcher's). Flags and everything else are left out. */
export function pathsIn(argv: readonly string[]): string[] {
  const out: string[] = [];
  for (const arg of argv.slice(1)) {
    let path = arg;
    if (arg.startsWith("file:")) try { path = fileURLToPath(arg); } catch { continue; }
    if (!arg.startsWith("-") && isAbsolute(path) && path.length <= 4096 && !out.includes(path)) out.push(path);
  }
  return out.slice(0, OPENED_MAX);
}

/** Files and folders apart; what isn't there is neither. */
export function sorted(paths: readonly string[]): { files: string[]; folders: string[] } {
  const files: string[] = [], folders: string[] = [];
  for (const path of paths) {
    try {
      const st = statSync(path);
      if (st.isDirectory()) folders.push(path);
      else if (st.isFile()) files.push(path);
    } catch { /* gone, or not to be read */ }
  }
  return { files, folders };
}

/** Gathers what comes one by one into one handover. */
export class OpenedPaths {
  #paths: string[] = [];
  #due = false;

  constructor(private readonly hand: (paths: string[]) => void, private readonly soon: (fn: () => void) => void = (fn) => { setTimeout(fn, 150); }) {}

  add(paths: readonly string[]): void {
    for (const p of paths) if (this.#paths.length < OPENED_MAX && !this.#paths.includes(p)) this.#paths.push(p);
    if (this.#due || this.#paths.length === 0) return;
    this.#due = true;
    this.soon(() => {
      this.#due = false;
      this.hand(this.#paths.splice(0));
    });
  }
}

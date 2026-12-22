// Launch Services' leftovers of a try: every registered copy of MOSS Code or MOSS (their bundle ids, and the test twin's own) other than the owner's installed apps in
// /Applications, which are allowed and never touched. A copy under the try's own folders or the system temp folder is unregistered; any other path is
// printed and left as it is.
//
//   bun scripts/try/ls-leftovers.ts [--unregister <own folder>...]
// Prints one line per path still registered afterwards (none when there is none); exit 0. A copy in the try's folders or the temp folder is the try's
// leftover: its line is the bare path, and the caller counts it. A copy anywhere else was not made by the try (a copy the person keeps elsewhere, a
// mounted disk image): its line starts with `not the try's: `, and the caller prints it without counting it.
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { sep } from "node:path";
import { TEST_TWIN_IDENTIFIERS } from "../test-build";

/** The bundle ids a try's copies carry: the real build's (the installed apps' ids), and the test twin's own
 *  (scripts/test-build.ts TEST_TWIN_IDENTIFIERS; a twin built before the twins had their own ids carries the real ones). */
export const WATCHED_IDS: readonly string[] = ["com.waifucave.moss.code", "com.waifucave.moss", TEST_TWIN_IDENTIFIERS.code, TEST_TWIN_IDENTIFIERS.moss];
/** The owner's installed apps: allowed to stay registered. */
export const INSTALLED_APPS: readonly string[] = ["/Applications/MOSS Code.app", "/Applications/MOSS.app"];
const LSREGISTER = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";

/** The paths `lsregister -dump` lists whose bundle id is one of `ids`, but the installed apps; in the dump's order, each once. */
export function leftovers(dump: string, ids: readonly string[] = WATCHED_IDS, installed: readonly string[] = INSTALLED_APPS): string[] {
  const out: string[] = [];
  for (const block of dump.split(/^-{20,}\s*$/m)) {
    const path = /^path:\s*(.+?)(?:\s+\(0x[0-9a-f]+\))?\s*$/m.exec(block)?.[1];
    if (path === undefined || installed.includes(path)) continue;
    const have = [...block.matchAll(/^(?:identifier|bundle id):\s*(\S+)/gm)].map((m) => m[1]!);
    if (have.some((id) => ids.includes(id)) && !out.includes(path)) out.push(path);
  }
  return out;
}

/** Whether `path` is inside one of `roots` (the try's own folders, the system temp folder): the only copies this script unregisters. */
export function mayUnregister(path: string, roots: readonly string[]): boolean {
  return roots.some((r) => r !== "" && r !== sep && (path === r || path.startsWith(r.endsWith(sep) ? r : r + sep)));
}

/** The prefix of a line naming a registered copy the try did not make (outside its folders and the temp folder): printed, not counted. */
export const NOT_THE_TRYS = "not the try's: ";

/** One output line per registered path: the bare path for a copy in `roots` (the try's leftover), `NOT_THE_TRYS` + path for any other. */
export function reportLines(paths: readonly string[], roots: readonly string[]): string[] {
  return paths.map((p) => (mayUnregister(p, roots) ? p : NOT_THE_TRYS + p));
}

const dumpNow = (): string => spawnSync(LSREGISTER, ["-dump"], { encoding: "utf8", maxBuffer: 512 * 1024 * 1024 }).stdout ?? "";

if (import.meta.main) {
  const args = process.argv.slice(2);
  const own = args[0] === "--unregister" ? args.slice(1) : [];
  const temp = [process.env.TMPDIR ?? "", tmpdir(), "/private/var/folders", "/var/folders", "/private/tmp", "/tmp"].filter((x) => x !== "").map((x) => x.replace(/\/+$/, ""));
  const roots = [...own.map((r) => r.replace(/\/+$/, "")), ...temp];
  for (const p of leftovers(dumpNow())) if (own.length > 0 && mayUnregister(p, roots)) spawnSync(LSREGISTER, ["-u", p]);
  for (const line of reportLines(leftovers(dumpNow()), roots)) console.log(line);
}

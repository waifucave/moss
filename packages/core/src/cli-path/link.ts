// `<MOSS home>/bin/moss`: the command a terminal finds, pointing at this home's engine (the engine binary is also the `moss`
// command; the Linux packages link `/usr/bin/moss` to it the same way). macOS and Linux: a symbolic link, relative
// (`daemon/moss-core`) when the engine is the home's own copy, so an update that replaces that copy, or the home moving,
// keeps it right. Windows, where a symbolic link needs a privilege: `moss.cmd`, two lines that run the engine beside it the
// same way (`%~dp0`), or by its full path otherwise.
//
// A `moss` there that is neither a link nor MOSS's own `moss.cmd` is not MOSS's: it is left as it is and the link is not made.
import { existsSync, lstatSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync, mkdirSync } from "node:fs";
import { posix, win32 } from "node:path";

export type LinkOs = "macos" | "linux" | "windows";

const pathFor = (os: LinkOs) => (os === "windows" ? win32 : posix);

/** The folder a terminal's PATH gains: `<home>/bin`. */
export function binDir(mossHome: string, os: LinkOs): string {
  return pathFor(os).join(mossHome, "bin");
}

/** Where the command is. */
export function linkPath(mossHome: string, os: LinkOs): string {
  return pathFor(os).join(mossHome, "bin", os === "windows" ? "moss.cmd" : "moss");
}

/** The home's own engine copy (what `engine install` places and every update replaces). */
export function homeEngine(mossHome: string, os: LinkOs): string {
  return pathFor(os).join(mossHome, "bin", "daemon", os === "windows" ? "moss-core.exe" : "moss-core");
}

const CMD_MARK = "@rem MOSS: Use moss in the terminal";

/** What the link holds for `target`: the link's text (macOS, Linux) or the `.cmd` file's (Windows). */
export function linkValue(mossHome: string, target: string, os: LinkOs): string {
  const p = pathFor(os);
  const own = homeEngine(mossHome, os);
  const same = os === "windows" ? p.resolve(target).toLowerCase() === p.resolve(own).toLowerCase() : p.resolve(target) === p.resolve(own);
  if (os !== "windows") return same ? posix.join("daemon", "moss-core") : p.resolve(target);
  const exe = same ? "%~dp0daemon\\moss-core.exe" : p.resolve(target).replace(/%/g, "%%");
  return `${CMD_MARK}\r\n@"${exe}" %*\r\n`;
}

/** What is at the link's place now: nothing, MOSS's link (with what it holds), or something else. */
export function readLink(mossHome: string, os: LinkOs): { kind: "none" } | { kind: "ours"; value: string } | { kind: "other" } {
  const at = linkPath(mossHome, os);
  let st;
  try { st = lstatSync(at); } catch { return { kind: "none" }; }
  if (os !== "windows") return st.isSymbolicLink() ? { kind: "ours", value: readlinkSync(at) } : { kind: "other" };
  if (!st.isFile()) return { kind: "other" };
  const text = readFileSync(at, "utf8");
  return text.startsWith(CMD_MARK) ? { kind: "ours", value: text } : { kind: "other" };
}

/** Whether MOSS's link is there and reaches a file: on macOS and Linux the link resolves to one; on Windows the `.cmd` names
 *  `target` (the engine it would name now). A link to an engine that moved still works until the next start re-points it. */
export function linkWorks(mossHome: string, target: string, os: LinkOs): boolean {
  const now = readLink(mossHome, os);
  if (now.kind !== "ours") return false;
  if (os === "windows") return now.value === linkValue(mossHome, target, os);
  return existsSync(linkPath(mossHome, os));
}

/** Whether the link is there and points at `target`. */
export function linkIsCurrent(mossHome: string, target: string, os: LinkOs): boolean {
  const now = readLink(mossHome, os);
  return now.kind === "ours" && now.value === linkValue(mossHome, target, os);
}

/** Makes the link point at `target`, replacing MOSS's own one in one rename. False when another file holds the place. */
export function placeLink(mossHome: string, target: string, os: LinkOs): boolean {
  const now = readLink(mossHome, os);
  if (now.kind === "other") return false;
  const want = linkValue(mossHome, target, os);
  if (now.kind === "ours" && now.value === want) return true;
  const at = linkPath(mossHome, os);
  mkdirSync(pathFor(os).dirname(at), { recursive: true });
  const staged = `${at}.new-${process.pid}`;
  rmSync(staged, { force: true });
  if (os === "windows") writeFileSync(staged, want);
  else symlinkSync(want, staged);
  renameSync(staged, at);
  return true;
}

/** Removes MOSS's own link (never another file). */
export function removeLink(mossHome: string, os: LinkOs): void {
  if (readLink(mossHome, os).kind === "ours") rmSync(linkPath(mossHome, os), { force: true });
}

/** The engine a link should name: the home's own copy when it is there, else the running engine's binary (a compiled
 *  `moss-core`, never Bun running the sources); undefined when there is none. */
export function engineTarget(mossHome: string, os: LinkOs, execPath: string): string | undefined {
  const own = homeEngine(mossHome, os);
  if (existsSync(own)) return own;
  const name = pathFor(os).basename(execPath).toLowerCase();
  return name === "moss-core" || name === "moss-core.exe" ? execPath : undefined;
}

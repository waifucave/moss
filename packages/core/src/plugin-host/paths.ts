// A plugin's folders in the MOSS home, by its id (`<root>/<top>[/<child>]`): its data folder and its log.
import { randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { ContractError } from "../contracts/common";
import { syncDir, syncFile } from "../sessions/durable-io";

/** `<root>/<id>`, each part of the id checked as a plugin id's (`invalid` otherwise). */
export function pluginPath(root: string, pluginId: string): string {
  const parts = pluginId.split("/");
  if (parts.length > 2 || parts.some((p) => !/^[a-z0-9][a-z0-9-]{0,63}$/.test(p))) throw new ContractError("invalid", `${pluginId} isn't a plugin id`);
  return join(root, ...parts);
}

/** `<home>/plugin-data/<id>/`, made on first use. */
export function pluginDataFolder(mossHome: string, pluginId: string): string {
  const dir = pluginPath(join(mossHome, "plugin-data"), pluginId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/** A plugin's relative file path as an asset URL's path (#332's review): each segment percent-encoded, or undefined for
 *  one that could leave the plugin's folder or name another origin: a `..` or `.` segment, a backslash, a scheme
 *  (`https:`), `//`, a leading `/`, an empty segment, or a control character. */
export function assetPath(path: string): string | undefined {
  if (typeof path !== "string" || path === "" || path.length > 1024) return undefined;
  if (path.includes("\\") || path.startsWith("/") || path.includes("//") || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(path) || /[\u0000-\u001f\u007f]/.test(path)) return undefined;
  const parts = path.split("/");
  if (parts.some((p) => p === "" || p === "." || p === "..")) return undefined;
  return parts.map((p) => encodeURIComponent(p)).join("/");
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** A JSON object file, or {} when there is none. One that doesn't parse as an object is moved aside
 *  (`<file>.corrupt-<time>`) and the read fails, naming both, so nothing writes over it unseen (#332's review). One the
 *  disk can't read now fails too and stays where it is: nothing says that it is damaged. */
export function readJsonOrKeepAside(f: string, what: string): Record<string, unknown> {
  let text: string;
  try {
    text = readFileSync(f, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return {};
    throw new ContractError("failed", `${what} at ${f} can't be read now (${code ?? (err as Error).message}); it is left as it is`);
  }
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    v = undefined;
  }
  if (isObject(v)) return v;
  const aside = `${f}.corrupt-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  try {
    renameSync(f, aside);
    listed.delete(dirname(f));
  } catch (err) {
    throw new ContractError("failed", `${what} at ${f} can't be read, and couldn't be moved aside (${(err as Error).message})`);
  }
  throw new ContractError("failed", `${what} at ${f} couldn't be read; it's kept at ${aside}, and starts empty`);
}

const listed = new Map<string, { at: number; aside: string[] }>();

/** When `readJsonOrKeepAside` last moved this file aside as damaged, by the copy's name; undefined when it never did. What the file held before then
 *  went without anybody removing it. */
export function lastKeptAside(f: string): number | undefined {
  const dir = dirname(f);
  let names: string[];
  try {
    // (Asked of every value that syncs: the folder is listed again only once it changed.)
    const at = statSync(dir).mtimeMs, had = listed.get(dir);
    names = had !== undefined && had.at === at ? had.aside : readdirSync(dir).filter((n) => n.includes(".corrupt-"));
    listed.set(dir, { at, aside: names });
  } catch { return undefined; }
  const start = `${basename(f)}.corrupt-`;
  const times = names.filter((n) => n.startsWith(start)).map((n) => Date.parse(n.slice(start.length).replace(/T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z$/, "T$1:$2:$3.$4Z"))).filter((t) => Number.isFinite(t));
  return times.length === 0 ? undefined : Math.max(...times);
}

/** Writes a small JSON file whole: through a temporary one, on the drive before the rename, so a power cut leaves the old one or the new one, never an
 *  empty one. */
export function writeJsonFlushed(f: string, value: unknown): void {
  mkdirSync(dirname(f), { recursive: true, mode: 0o700 });
  const tmp = `${f}.${process.pid}.${randomUUID()}.tmp`;
  try {
    const fd = openSync(tmp, "wx", 0o600);
    try {
      writeFileSync(fd, JSON.stringify(value));
      flushing.file(fd);
    } finally { closeSync(fd); }
    renameSync(tmp, f);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
  // (In its place already: a folder that can't be flushed is no failed write.)
  try { flushing.folder(dirname(f)); } catch { /* the drive writes it when it does */ }
}
/** The flushes `writeJsonFlushed` makes, so a test can watch or fail them. */
export const flushing = { file: syncFile, folder: syncDir };

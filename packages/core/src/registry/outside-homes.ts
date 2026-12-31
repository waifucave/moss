// P5 (the reviewer's read 44): a folder a plugin names to read outside its sandbox (`host.outside.read`) that holds the
// user's home, or is MOSS's own home, in it or holding it, is refused with why, on this computer, where both homes are
// known: the plugin doesn't validate, so its card never promises a read the fence wouldn't give (`outsideReadFolders`
// drops such a folder too, the fence's own hold). The SDK's validator refuses the shapes it can judge anywhere (`/`,
// the disk's top folders, `/System`); this judges the rest by real paths.
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import type { ValidationIssue } from "@waifucave/moss-protocol";

const real = (p: string): string => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};
const inside = (p: string, root: string) => p === root || p.startsWith(root.endsWith(sep) ? root : root + sep);

/** The homes a folder plugin's names are judged against: the user's (`HOME`) and MOSS's, the parent of its plugins
 *  folder. */
export function homesOf(pluginsDir: string, userHome: string = homedir()): { userHome: string; mossHome: string } {
  return { userHome, mossHome: dirname(pluginsDir) };
}

/** The folders of the user's a manifest names to write, by who writes them: its host half's process (`host.outside.write`) and each `stdio`
 *  server (its `outside.write`). Exactly what the OK card listed. */
export function outsideWritesOf(manifest: unknown): { host: string[]; servers: Record<string, string[]> } {
  const m = manifest as { host?: { outside?: { write?: unknown } }; contributes?: { mcpServers?: Record<string, { outside?: { write?: unknown } } | null> } } | undefined;
  const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  return {
    host: list(m?.host?.outside?.write),
    servers: Object.fromEntries(Object.entries(m?.contributes?.mcpServers ?? {}).map(([name, s]) => [name, list(s?.outside?.write)] as const).filter(([, l]) => l.length > 0)),
  };
}

/** Folders a manifest names (`~/…` or absolute) as real paths for a process's fence here: never the whole home, a folder that holds it, or
 *  MOSS's own, in it or holding it. One that isn't there yet is named all the same, so the plugin may make it. */
export function foldersHere(names: readonly string[], o: { userHome: string; mossHome: string }): string[] {
  const home = real(o.userHome);
  const moss = real(o.mossHome);
  const out = new Set<string>();
  for (const p of names) {
    const at = p === "~" ? o.userHome : p.startsWith("~/") ? join(o.userHome, p.slice(2)) : resolve(p);
    const r = real(at);
    if (r === "/" || inside(home, r) || inside(r, moss) || inside(moss, r)) continue;
    out.add(r);
    out.add(at);
  }
  return [...out];
}

/** The refusals for the folders a manifest names outside its sandbox (`host.outside.read` and `write`, a server's `outside.write`) on this
 *  computer: each that holds the user's home or MOSS's, or lies in MOSS's. */
export function outsideHomeIssues(manifest: unknown, o: { userHome: string; mossHome: string }): ValidationIssue[] {
  const read = (manifest as { host?: { outside?: { read?: unknown } } } | undefined)?.host?.outside?.read;
  const writes = outsideWritesOf(manifest);
  const home = real(o.userHome);
  const moss = real(o.mossHome);
  const issues: ValidationIssue[] = [];
  const look = (names: readonly unknown[], path: string, does: "read" | "write"): void => names.forEach((p, i) => {
    if (typeof p !== "string") return;
    const at = real(p === "~" ? o.userHome : p.startsWith("~/") ? join(o.userHome, p.slice(2)) : resolve(p));
    const why = inside(home, at) ? "holds your whole home folder" : inside(moss, at) ? "holds MOSS's own folder" : inside(at, moss) ? "is inside MOSS's own folder" : undefined;
    if (why === undefined) return;
    issues.push({
      severity: "error", refuses: "plugin", code: "outside_folder_home", file: "moss.json", path: `${path}/${i}`,
      message: `"${p}" ${why}, so it isn't a folder it may ${does} outside its sandbox: name the folder inside your home that it needs`,
    });
  });
  look(Array.isArray(read) ? read : [], "/host/outside/read", "read");
  look(writes.host, "/host/outside/write", "write");
  for (const [name, list] of Object.entries(writes.servers)) look(list, `/contributes/mcpServers/${name}/outside/write`, "write");
  return issues;
}

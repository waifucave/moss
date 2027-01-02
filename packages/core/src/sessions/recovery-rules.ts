// Only while a project save is outstanding. Keep its known restrictions, never confer grants
// from an old copy. The journal and these in-memory records belong to one engine home.
import { dirname, join, resolve, sep } from "node:path";

export const spelling = (path: string): string => (process.platform === "linux" ? path : path.normalize("NFC").toLowerCase());
export const cutSaveNotes = (home: string): string => join(home, "run", "cut-saves");
export const below = (root: string, dir: string): boolean => root === dir || root.startsWith(dir.endsWith(sep) ? dir : dir + sep);

export interface Restrictions { deny: string[]; ask: string[] }
export function restrictionsOf(value: unknown): Restrictions {
  const permissions = (value as { permissions?: { deny?: unknown; ask?: unknown } } | undefined)?.permissions;
  const list = (v: unknown): string[] => Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  return { deny: list(permissions?.deny), ask: list(permissions?.ask) };
}

export interface PendingRules {
  file: string;
  root: string;
  aliases: Set<string>;
  restrictions: Restrictions;
  slow: boolean;
}
export const pending = new Map<string, PendingRules>();

/** A trusted run that already read the committed tier keeps its restrictions too, independently
 *  of the local file that was being written. Paths are still relative to their original project. */
const committed = new Map<string, Restrictions>();
export function rememberCommitted(home: string, root: string, raw: unknown): void {
  const key = JSON.stringify([home, spelling(resolve(root))]);
  const rules = restrictionsOf(raw);
  if (rules.deny.length || rules.ask.length) committed.set(key, rules);
  else committed.delete(key);
}

export function pendingProjectRules(home: string, cwd: string): (PendingRules & { committed?: Restrictions }) | undefined {
  const folder = cutSaveNotes(home), at = spelling(resolve(cwd));
  for (const [note, item] of pending) {
    if (dirname(note) !== folder || !(below(at, spelling(item.root)) || item.aliases.has(at))) continue;
    const known = committed.get(JSON.stringify([home, spelling(item.root)]));
    return known ? { ...item, committed: known } : item;
  }
  return undefined;
}

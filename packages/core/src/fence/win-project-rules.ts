// A trusted project's own Read deny rules for a coding session's Windows shell (lane PW2). On macOS and Linux the runtime reads the run
// home's merged settings (the user tier plus, for a trusted project, its committed `.moss/settings.json` and local
// `.moss/settings.local.json`), so a project's `permissions.deny` holds there; the Windows shell is MOSS's own and took the user tier alone.
// This reads the two project files the way `ProjectSettingsResolver` does: only for a trusted project, never through a link, and no
// larger than a settings file can be; the rules are mapped by `personReadRulesFromRules` with the project's root as their own root.
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { projectDirOf } from "../old-names";
import { pendingProjectRules, rememberCommitted } from "../sessions/recovery-rules";

/** The largest settings file read (a settings file is a few KB; a bigger one is not read). */
const MAX_BYTES = 1 << 20;

/** `permissions.deny` (strings only) of a project's two tiers, committed first; none for an untrusted project, a root at or above the
 *  person's home (that dot-folder is the engine's own home, not a project), or a file that is a link, too big or not JSON. */
export function projectDenyRules(root: string, o: { trusted: boolean; userHome: string; mossHome?: string }): string[] {
  if (!o.trusted) return [];
  const norm = (p: string) => p.replace(/[\\/]+$/, "").toLowerCase();
  const home = norm(o.userHome), at = norm(root);
  if (at === home || home.startsWith(`${at}\\`) || home.startsWith(`${at}/`)) return [];
  const interrupted = o.mossHome ? pendingProjectRules(o.mossHome, root) : undefined;
  if (interrupted?.slow) return [...new Set([...(interrupted.committed?.deny ?? []), ...interrupted.restrictions.deny])];
  const dir = projectDirOf(root);
  try { if (!lstatSync(dir).isDirectory()) return []; } catch { return []; }
  const out: string[] = [...(interrupted?.restrictions.deny ?? [])];
  for (const file of ["settings.json", "settings.local.json"]) {
    if (interrupted && file === "settings.local.json") continue;
    const path = join(dir, file);
    try {
      const st = lstatSync(path);
      if (!st.isFile() || st.size > MAX_BYTES) continue;
      const parsed = JSON.parse(readFileSync(path, "utf8")) as { permissions?: { deny?: unknown } };
      if (file === "settings.json" && o.mossHome) rememberCommitted(o.mossHome, root, parsed);
      const deny = parsed.permissions?.deny;
      if (Array.isArray(deny)) for (const r of deny) if (typeof r === "string") out.push(r);
    } catch { /* absent, unreadable or not JSON: no rules from it */ }
  }
  return out;
}

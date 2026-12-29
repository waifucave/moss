// WS-21 (spec §4.2, §4.3): where an approval card's "always" answers are saved — claude's own locations,
// in claude's grammar, so both runtimes read them natively from the run folder's settings tiers:
//
//   "Allow … everywhere"        → `<home>/sdk/settings.json` `permissions.allow` (the user tier)
//   "Allow … in this project"   → `<root>/.moss/settings.local.json` `permissions.allow` (the local tier,
//                                 F17 — anchored at the canonical git root), offered and written ONLY for a
//                                 TRUSTED project; then `**\/.moss/settings.local.json` joins the user's
//                                 global git excludes (F21) so the file never lands in a commit.
//
// The daemon writes both files; the router refuses any `updatedPermissions` destination other than
// `session` (so claude itself never writes `.claude/settings.local.json` into the repo). The retired
// stores — `<home>/permissions/projects.json` (the approved-rules record) and a project's
// `.moss/permissions.local.json` — are no longer written; `moss doctor` reports what is left in them
// and `moss migrate-project` moves it.
import { lstatSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";
import { sdkAllowRulesFor } from "../runtime-sdk/mode-options";
import { advanceAuthorityRevision } from "../authority-revision";
import { updateSdkSettings } from "../sdk-files";
import { cutSaveNotes, finishCutSaves, saveJsonFile } from "../sessions/atomic-file";
import { ensureGlobalGitExclude, ensureGlobalGitExcludeLater } from "./git-exclude";

/** A saved answer that was refused — the approval itself still resolves (the caller logs this). */
export class SavedAnswerRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SavedAnswerRefused";
  }
}

/** MOSS's rule → claude's grammar (`sdkAllowRulesFor`: never wider than what was saved). A rule the
 *  runtimes cannot apply (a writable-directory `Edit(<dir>)`, a refused shape) is refused, not saved. */
function claudeRulesFor(mossRule: string): string[] {
  const rules = sdkAllowRulesFor([mossRule]);
  if (rules.length === 0) throw new SavedAnswerRefused(`"${mossRule}" is not a rule the runtimes can apply, so it was not saved`);
  return rules;
}

function withAllowed(allow: unknown, rules: readonly string[]): string[] {
  if (allow !== undefined && (!Array.isArray(allow) || allow.some((r) => typeof r !== "string"))) {
    throw new SavedAnswerRefused("These saved answers need another version of MOSS. They were left untouched.");
  }
  const out: string[] = allow === undefined ? [] : [...allow];
  for (const r of rules) if (!out.includes(r)) out.push(r);
  return out;
}

/** "Allow … everywhere": atomic, deduped, every other key of the user's file preserved. Returns the
 *  claude-grammar rules written. Throws `SavedAnswerRefused`/`SdkFileUnreadable`. */
export function saveAnswerEverywhere(home: string, mossRule: string): string[] {
  const rules = claudeRulesFor(mossRule);
  updateSdkSettings(home, (s) => ({ ...s, permissions: { ...(s.permissions ?? {}), allow: withAllowed(s.permissions?.allow, rules) } }));
  return rules;
}

const canonical = (p: string): string => {
  try { return realpathSync(p); } catch { return p; }
};

/**
 * "Allow … in this project": `<root>/.moss/settings.local.json`, the local settings tier. `root` is the
 * project's canonical git root (the tier's anchor, F17) — or its project root outside a repository.
 * Refused, and nothing written, when:
 *  - the project is not trusted (the card never offers it then; this is the second door);
 *  - `root` is the MOSS home or inside it (MOSS's own state is never "a project");
 *  - `<root>/.moss` or the file itself is a symbolic link (a planted link must never redirect the
 *    write — the same guard the retired `permissions.local.json` writer had);
 *  - the file exists but is not a JSON object (a hand-edited file is never clobbered).
 * Saved into the file itself (`saveJsonFile`), deduped, every other key preserved. Then the global git exclude (best-effort): waited for on the command line, and after the return
 * in the engine (`engine`), whose thread doesn't wait for git.
 */
export function saveAnswerInProject(opts: { root: string; mossHome: string; trusted: boolean; engine?: true }, mossRule: string): { path: string; rules: string[] } {
  if (!opts.trusted) throw new SavedAnswerRefused(`${opts.root} is not a trusted folder, so an "in this folder" answer is not saved there`);
  const root = canonical(opts.root);
  const home = canonical(opts.mossHome);
  if (root === home || root.startsWith(home.endsWith(sep) ? home : home + sep)) {
    throw new SavedAnswerRefused(`refusing to save a folder rule for ${root} — it is the MOSS home itself or inside it`);
  }
  const rules = claudeRulesFor(mossRule);
  const dotMoss = join(root, ".moss");
  const path = join(dotMoss, "settings.local.json");
  const linkAt = (p: string): boolean => { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } };
  if (linkAt(dotMoss)) throw new SavedAnswerRefused(`refusing to save a folder rule — ${dotMoss} is a symbolic link, not a real directory`);
  mkdirSync(dotMoss, { recursive: true });
  if (linkAt(path)) throw new SavedAnswerRefused(`refusing to save a folder rule — ${path} is a symbolic link, not a real file`);
  const notes = cutSaveNotes(opts.mossHome);
  finishCutSaves(notes, path); // before it is read
  let current: Record<string, unknown> = {};
  let raw: string | undefined;
  try { raw = readFileSync(path, "utf8"); } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  if (raw !== undefined) {
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { parsed = undefined; }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new SavedAnswerRefused(`${path} is not a readable JSON object — it was left untouched, and the answer was not saved`);
    }
    current = parsed as Record<string, unknown>;
  }
  const permissions = (current.permissions !== null && typeof current.permissions === "object" && !Array.isArray(current.permissions))
    ? current.permissions as Record<string, unknown>
    : {};
  saveJsonFile(path, { ...current, permissions: { ...permissions, allow: withAllowed(permissions.allow, rules) } }, { mode: 0o600, inPlace: notes });
  advanceAuthorityRevision(path);
  if (opts.engine === true) void ensureGlobalGitExcludeLater(root);
  else ensureGlobalGitExclude(root);
  return { path, rules };
}

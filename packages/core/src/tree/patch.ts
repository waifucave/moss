// A patch (`apply_patch`) for the files of another environment: worked out here by the runtime's own `applyPatchOps`, over that environment's files,
// then sent there as one call that makes all of it or nothing (`tree.patch`, `holder.ts`). An environment whose MOSS doesn't know that call says so
// before anything is sent; a harness's patch then goes file by file, as every patch did (`oneByOne`).
import { applyPatchOps, ApplyPatchError, parsePatchOrRefuse, type ApplyPatchResult, type PatchIo } from "@waifucave/clover-agent-runtime";
import type { TreePatchChange } from "@waifucave/moss-protocol";
import { isContractError } from "../contracts/common";
import { patchFits } from "./patch-words";
import type { TreeFiles } from "./tools";

/** The tree's own file calls as the runtime's `PatchIo`. Paths are tree paths (`home/<Computer>/…`). */
export function treePatchIo(files: TreeFiles): PatchIo {
  return {
    inspect: async (path, how) => {
      const st = await (how.followLink ? files.stat(path) : files.statNoFollow(path));
      if (st === null) return { real: path, exists: false, kind: "file" };
      if (st.type === "symlink") throw new Error(`"${path}" is a symbolic link; refusing to change it through the link`);
      return { real: st.path, exists: true, kind: st.type === "file" ? "file" : st.type === "dir" ? "directory" : "other" };
    },
    read: async (path) => ({ text: await files.readText(path), mtimeMs: 0 }),
    write: async (path, content, expected) => {
      if (expected === undefined) {
        // `stat` answers null for a path whose folder isn't there yet (a link-free walk would refuse it); the write makes the folders.
        if ((await files.stat(path)) !== null) throw new Error(`"${path}" appeared after the patch was checked; it was not written`);
      } else if ((await files.readText(path)) !== expected) {
        throw new Error(`"${path}" changed after the patch was checked; it was not written`);
      }
      await files.writeText(path, content);
      return { mtimeMs: 0 };
    },
    remove: async (path, expected) => {
      if ((await files.readText(path)) !== expected) throw new Error(`"${path}" changed after the patch was checked; it was not removed`);
      await files.remove(path);
    },
  };
}

/** The changes a patch makes to the files as they are now; nothing is written. */
async function planned(ops: ReturnType<typeof parsePatchOrRefuse>, files: TreeFiles, at: PatchPlace): Promise<{ result: ApplyPatchResult; changes: TreePatchChange[] }> {
  const wrote = new Map<string, TreePatchChange>();
  const result = await applyPatchOps(ops, {
    ...treePatchIo(files),
    write: async (path, now, was) => { wrote.set(path, { path, was: was ?? null, now: now.toWellFormed() }); return { mtimeMs: 0 }; },
    remove: async (path, was) => { wrote.set(path, { path, was, now: null }); },
  }, { cwd: at.folder, resolvePath: at.resolve });
  for (const f of result.files) {
    const to = wrote.get(f.path), from = f.movedFrom === undefined ? undefined : wrote.get(f.movedFrom);
    if (to === undefined || from === undefined || from.was === null) continue;
    wrote.delete(from.path);
    wrote.set(to.path, { ...to, from: { path: from.path, was: from.was } });
  }
  return { result, changes: [...wrote.values()] };
}

/** Codex's own answer to a patch that applied: what changed, one line a file (A added, M modified, D deleted). */
export function patchSummary(result: ApplyPatchResult, shown: (path: string) => string): string {
  const lines = result.files.map((f) => `${f.type === "add" ? "A" : f.type === "delete" ? "D" : "M"} ${shown(f.path)}`);
  return ["Success. Updated the following files:", ...lines].join("\n");
}

/** Where a patch is applied: the folder its relative paths are in, and how a path is read there. */
export interface PatchPlace { folder: string; resolve(cwd: string, path: string): string }

/** The patches of one session that were on their way when the link was lost: the same one sent again is asked as it was, so that it is found done. */
export class LostPatches {
  readonly #of = new Map<string, { changes: TreePatchChange[]; result: ApplyPatchResult }>();
  get(key: string) { return this.#of.get(key); }
  forget(key: string): void { this.#of.delete(key); }
  keep(key: string, sent: { changes: TreePatchChange[]; result: ApplyPatchResult }): void {
    this.#of.delete(key);
    this.#of.set(key, sent);
    if (this.#of.size > 4) this.#of.delete(this.#of.keys().next().value!);
  }
}

/** Applies a patch to another environment's files. `oneByOne`: where that MOSS doesn't take a whole patch, its files are changed one after another. */
export async function applyTreePatch(patch: string, files: TreeFiles, at: PatchPlace, o: { lost?: LostPatches; oneByOne: boolean }): Promise<{ text: string; isError: boolean; refused?: true }> {
  const base = at.folder.replace(/\/+$/, ""), shown = (p: string) => (p.startsWith(`${base}/`) ? p.slice(base.length + 1) : p);
  const done = (result: ApplyPatchResult, already = false) => ({ text: `${already ? "This patch had been done there already: only its answer was lost.\n" : ""}${patchSummary(result, shown)}`, isError: false });
  const key = JSON.stringify([base, patch]);
  const send = async (sent: { changes: TreePatchChange[]; result: ApplyPatchResult }, again = false) => {
    patchFits(sent.changes);
    try {
      const { already } = await files.patch!(sent.changes);
      o.lost?.forget(key);
      return done(sent.result, already && again);
    } catch (e) {
      if (isContractError(e) && e.detail?.lostInFlight === true) o.lost?.keep(key, sent); else o.lost?.forget(key);
      throw e;
    }
  };
  try {
    const ops = parsePatchOrRefuse(patch);
    const before = o.lost?.get(key);
    // (Files that are neither as they were nor as it makes them: it is worked out anew on what stands there.)
    if (before !== undefined && files.patch !== undefined) try { return await send(before, true); } catch (e) { if (!isContractError(e, "conflict")) throw e; }
    if (files.patch !== undefined) {
      const plan = await planned(ops, files, at);
      if (plan.changes.length === 0) return done(plan.result);
      try { return await send(plan); } catch (e) { if (!o.oneByOne || !isContractError(e, "unsupported")) throw e; }
    }
    return done(await applyPatchOps(ops, treePatchIo(files), { cwd: at.folder, resolvePath: at.resolve }));
  } catch (e) {
    if (e instanceof ApplyPatchError) return { text: e.message, isError: true };
    const said = `apply_patch failed: ${e instanceof Error ? e.message : String(e)}`;
    // What was lost on the way, and what couldn't be put back, says itself how it stands.
    const settled = isContractError(e) && (e.detail?.lostInFlight === true || e.detail?.left !== undefined);
    return { text: settled ? `${said}.` : `${said}. Nothing was changed.`, isError: true, ...(isContractError(e, "refused") ? { refused: true as const } : {}) };
  }
}

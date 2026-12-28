// `apply_patch`: the agent runtime's `applyPatchOps` (the one parser and the one check-then-write algorithm), over this computer's
// files or another computer's through the door's tree. Nothing here parses a patch or writes a file of its own.
//
// A patch is not atomic across files: every operation is checked against the files as they are before any is written, then the files
// are written one by one in patch order. If one fails part way, the files already written stay written and the answer names them and the
// one that failed. On another computer the holder judges each write as it comes (its own fence and cards), so a refusal there can come
// after files before it were written; nothing before the first write is changed by it.
//
// No read-first rule (the controller's ruling): a patch needs no earlier Read of the file. A file's line endings, its byte-order mark and a
// missing final newline are kept, as the runtime does (`applyHunks`); a file that is not UTF-8 text is refused and left as it is.
import { relative, isAbsolute, sep } from "node:path";
import { ApplyPatchError, applyPatchOps, localPatchIo, parsePatchOrRefuse, type ApplyPatchResult, type PatchIo } from "@waifucave/clover-agent-runtime";
import type { ExecSession, ExecToolResult } from "../contracts/exec-tools";
import type { TreeFiles } from "../tree/tools";

export interface PatchDeps {
  /** The sandbox settings the session's commands run under here: a patch's writes keep inside the same write roots and denies. */
  sandbox?(session: ExecSession): { enabled?: boolean; filesystem?: { allowWrite?: string[]; denyWrite?: string[]; denyRead?: string[] } } | undefined;
  /** MOSS's own look at a path of this computer for a session (its fence, the key files): why it is refused, or undefined. */
  checkPath?(session: string, path: string, access: "read" | "write"): string | undefined;
  /** A folder this call's scratch files may use (the runtime's file writer wants one). */
  tempDir(session: string): string;
  home: string;
}

const text = (t: string, isError = false): ExecToolResult => ({ text: t, isError });

/** Codex's own answer to a patch that applied: what changed, one line a file (A added, M modified, D deleted). */
export function patchSummary(result: ApplyPatchResult, shown: (path: string) => string): string {
  const lines = result.files.map((f) => `${f.type === "add" ? "A" : f.type === "delete" ? "D" : "M"} ${shown(f.path)}`);
  return ["Success. Updated the following files:", ...lines].join("\n");
}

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

/** Applies `patch` for `session`: on this computer, or on the one it acts on. */
export async function applyPatchFor(session: ExecSession, patch: string, signal: AbortSignal, callId: string, d: PatchDeps): Promise<ExecToolResult> {
  let ops: ReturnType<typeof parsePatchOrRefuse>;
  try {
    ops = parsePatchOrRefuse(patch);
  } catch (err) {
    return text(err instanceof Error ? err.message : String(err), true);
  }
  try {
    const a = session.attached;
    if (a !== undefined) {
      const got = await a.files(callId, signal);
      if (got.kind === "denied") return text(got.reason, true);
      if (got.kind === "files") {
        const base = got.folder.replace(/\/+$/, "");
        const result = await applyPatchOps(ops, treePatchIo(got.files), {
          cwd: base,
          // As a file tool's path is read there (the door's router): `/…` and `~` are that computer's own, outside its home too.
          resolvePath: (cwd, p) => got.resolve(cwd, p),
        });
        return text(patchSummary(result, (p) => (p.startsWith(`${base}/`) ? p.slice(base.length + 1) : p)));
      }
      // "local": that computer is this one; the patch is applied here below.
    }
    if (session.localPatchPath) {
      // Resolve every source and destination before inspecting or writing the first file.
      for (const op of ops) {
        op.path = session.localPatchPath(op.path);
        if (op.kind === "update" && op.moveTo !== undefined) op.moveTo = session.localPatchPath(op.moveTo);
      }
    }
    const base = session.folder;
    const settings = d.sandbox?.(session);
    const fs = settings?.filesystem;
    // The runtime's own file writer, held to the session's write roots and denies (the same a shell of that session gets).
    const ctx = {
      cwd: base, home: d.home, sessionId: session.id,
      readState: { lookup: () => undefined, recordRead: () => {} },
      emitFrame: () => {}, permissions: { probeReadAccess: () => "silent" as const },
      tempDir: d.tempDir(session.id),
      sandboxSettings: settings?.enabled === false ? { enabled: false } : { filesystem: { enforceWriteRootsInFileTools: true, allowWrite: [...(fs?.allowWrite ?? [])], denyWrite: [...(fs?.denyWrite ?? [])], denyRead: [...(fs?.denyRead ?? [])] } },
      session: { setCwd() {}, addBoundedRoot() {}, removeBoundedRoot() {}, setPermissionMode() {}, getBoundedRoots: () => [base, ...(fs?.allowWrite ?? [])], getPermissionMode: () => "default", getSessionRoot: () => base, setSessionRoot() {} },
    };
    const local = localPatchIo(ctx as unknown as Parameters<typeof localPatchIo>[0]);
    const io: PatchIo = d.checkPath === undefined ? local : {
      ...local,
      inspect: async (path, how) => {
        for (const access of how.access) {
          const refused = d.checkPath!(session.id, path, access);
          if (refused !== undefined) throw new Error(refused);
        }
        return local.inspect(path, how);
      },
    };
    const result = await applyPatchOps(ops, io, { cwd: base });
    return text(patchSummary(result, (p) => {
      const rel = relative(base, p);
      return rel === "" || rel.startsWith("..") || isAbsolute(rel) ? p : rel.split(sep).join("/");
    }));
  } catch (err) {
    if (err instanceof ApplyPatchError) return text(err.message, true);
    return text(`apply_patch failed: ${err instanceof Error ? err.message : String(err)}`, true);
  }
}

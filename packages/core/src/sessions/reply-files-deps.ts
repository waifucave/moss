// The daemon's seams for a session's reply-file checks (`reply-files.ts`), made in one place from what the
// daemon already holds: the folder tree resolves a place, the person's read rules and the engine's guarded
// files refuse, and the session's own fence policy refuses its bot's places. `refusal` here is the same judge
// the Read tool answers to, on this computer's files; a file on another computer is judged there when a door
// uses it. Nothing here reads a file: the stat off the link is the tree's own asynchronous one.
import { resolve as resolvePath } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { readDeniedByRuntime } from "../agent/stage-image";
import type { Fence } from "../contracts/fence";
import { personReadDenied, type PersonReadRules } from "../fence/person-reads";
import type { CoreTree } from "../tree/tree";
import type { ReplyFilesDeps } from "./reply-files";

export interface ReplyFilesWiring {
  tree: Pick<CoreTree, "resolve" | "toTreePath" | "toDiskPath" | "stat">;
  fence: Pick<Fence, "forCaller">;
  mossHome: string;
  userHome: string;
  self: string;
  personReads(): PersonReadRules | undefined;
}

/** Whether this session may read `real` on this computer, or why not in plain words that never say what the
 *  file is: the person's read rules first (a person's rule always wins), then the guarded files, then — for a
 *  bot's session — the read denies its own fence policy draws for it. */
export function replyRefusal(w: ReplyFilesWiring, caller: Caller, bot: string | undefined, real: string): Promise<string | undefined> {
  return Promise.resolve().then(() => {
    try {
      if (personReadDenied(real, w.personReads(), { userHome: w.userHome }) !== undefined) {
        return "that file is one the person's read rules keep this session from reading";
      }
    } catch {
      return "its read rules could not be checked";
    }
    try {
      if (readDeniedByRuntime(real, w.mossHome)) return "that file is one of the engine's own guarded places";
    } catch { /* the guarded list is best-effort alone; the rules above already refused */ }
    if (bot !== undefined) {
      try {
        const lower = real.toLowerCase();
        for (const denied of w.fence.forCaller(caller).policy().denyRead) {
          const d = resolvePath(denied).toLowerCase();
          if (lower === d || lower.startsWith(`${d}/`)) return "that file is one this session may not read";
        }
      } catch { /* a policy that cannot be drawn refuses nothing here; the tools' own fence still holds */ }
    }
    return undefined;
  });
}

export function replyFilesDepsFor(w: ReplyFilesWiring, caller: Caller, bot?: string): ReplyFilesDeps {
  return {
    locateTree(tree) {
      try {
        const at = w.tree.resolve(tree, caller);
        return { computer: at.computer, local: at.computer === w.self, ...(at.computer === w.self ? { path: at.path } : {}) };
      } catch {
        return undefined;
      }
    },
    treePathOf(realPath) {
      return w.tree.toTreePath(w.self, realPath) ?? w.tree.toDiskPath(w.self, realPath) ?? undefined;
    },
    refusal: (real) => replyRefusal(w, caller, bot, real),
    statTree: async (tree) => {
      try {
        const st = await w.tree.stat(tree, { as: caller });
        if (st === null) return "missing";
        if (st.type === "dir") return "folder";
        if (st.type !== "file") return "missing";
        return { size: st.size };
      } catch {
        return "offline";
      }
    },
  };
}

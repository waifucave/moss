// The daemon's seams for a session's reply-file checks (`reply-files.ts`), made in one place from what the
// daemon already holds: the folder tree resolves a place, the person's read rules and the engine's guarded
// files refuse, and the session's own fence policy refuses its bot's places. `refusal` here is the same judge
// the Read tool answers to, on this computer's files; a file on another computer is judged there when a door
// uses it. Nothing here reads a file: the stat off the link is the tree's own asynchronous one.
import { open } from "node:fs/promises";
import { basename, isAbsolute } from "node:path";
import type { Caller, ReplyFile } from "@waifucave/moss-protocol";
import { readDeniedByRuntime } from "../agent/stage-image";
import { policyAllows, type Fence } from "../contracts/fence";
import { personReadDenied, type PersonReadRules } from "../fence/person-reads";
import type { CoreTree } from "../tree/tree";
import { treeToLocal } from "./reply-file-door";
import type { ReplyFilesDeps } from "./reply-files";
import { heldNow, isOwnHeld } from "../computers/held-files";
import type { KeptFiles } from "./kept-files";
import type { Taking } from "./kept-files/store";
import type { OutOf } from "../links/away";
import { fileById, nothingKept, savedAs, type FileRecord } from "./file-by-id";

export interface ReplyFilesWiring {
  tree: Pick<CoreTree, "resolve" | "toTreePath" | "toDiskPath" | "stat" | "readPart">;
  /** The library's kept files; none: what is sent is only its path. */
  kept?(): KeptFiles | undefined;
  fence: Pick<Fence, "forCaller">;
  mossHome: string;
  userHome: string;
  self: string;
  personReads(): PersonReadRules | undefined;
  /** The session's own conversation, for the files it names by their ids; a copy's with the one it was made from. */
  records?(): readonly FileRecord[];
  /** Whether an environment was one of the person's and isn't any more. */
  out?: OutOf | undefined;
}

/** The disk path of a shown file's original, where it lies on this environment. */
const originalHere = (w: ReplyFilesWiring, e: ReplyFile): string | undefined =>
  e.treePath !== undefined ? treeToLocal({ computer: w.self, userHome: w.userHome, mossHome: w.mossHome }, e.treePath) : e.written !== undefined && isAbsolute(e.written) ? e.written : undefined;

/** Whether this session may read `real` on this computer, or why not in plain words that never say what the
 *  file is: the person's read rules first (a person's rule always wins), then the guarded files, then — for a
 *  bot's session — what its own fence policy answers for a read of it, as its sandbox applies it: the closed places
 *  of MOSS's home, and what is open to it in there (its own work folder, where a file the person sends it lies). A file a tool made for this
 *  very session that waits for room in its outputs folder is read as one there is: under the person's rules alone. */
export function replyRefusal(w: ReplyFilesWiring, caller: Caller, bot: string | undefined, real: string): Promise<string | undefined> {
  return Promise.resolve().then(async () => {
    try {
      if (personReadDenied(real, w.personReads(), { userHome: w.userHome }) !== undefined) {
        return "that file is one the person's read rules keep this session from reading";
      }
    } catch {
      return "its read rules could not be checked";
    }
    if (caller.kind === "session" && await isOwnHeld(w.mossHome, caller.sessionId, real)) return undefined;
    try {
      if (readDeniedByRuntime(real, w.mossHome)) return "that file is one of the engine's own guarded places";
    } catch { /* the guarded list is best-effort alone; the rules above already refused */ }
    if (bot !== undefined) {
      try {
        if (!policyAllows(w.fence.forCaller(caller).policy(), "read", real)) return "that file is one this session may not read";
      } catch { /* a policy that cannot be drawn refuses nothing here; the tools' own fence still holds */ }
    }
    return undefined;
  });
}

/** A piece of a file on another environment, as it is read for the library: judged there at each one, as the session's own Read is. */
const PIECE = 3 * 1024 * 1024;

export function replyFilesDepsFor(w: ReplyFilesWiring, caller: Caller, bot?: string): ReplyFilesDeps {
  const kept = w.kept?.();
  // A file that waited is named as the outputs folder is, by the folder tree: a session on another environment reads it here too.
  const now = async (path: string): Promise<string> => {
    if (caller.kind !== "session" || !isAbsolute(path)) return path;
    const at = await heldNow(w.mossHome, caller.sessionId, path);
    return at === path && !(await isOwnHeld(w.mossHome, caller.sessionId, path)) ? path : w.tree.toTreePath(w.self, at) ?? at;
  };
  const who = { ...(caller.kind === "session" ? { session: caller.sessionId } : {}), ...(bot === undefined ? {} : { bot }) };
  return {
    ...(kept === undefined ? {} : {
      keep: (at, f, o) => (o?.once === true && o.as === undefined ? kept.takeOnce.bind(kept) : (t: Taking, ms: number) => kept.take(t, ms, o?.as))({ name: f.name, by: "session", ...who, from: "real" in at ? { path: at.real } : {
        size: f.size,
        fill: async (part) => {
          const h = await open(part, "wx", 0o600);
          try {
            for (let n = 0; n < f.size; ) {
              const d = await w.tree.readPart(at.tree, { as: caller, encoding: "base64", offset: n, length: Math.min(PIECE, f.size - n) });
              const bytes = d.encoding === "base64" ? Buffer.from(d.data, "base64") : Buffer.from(d.text, "utf8");
              if (bytes.length === 0) throw new Error("it got shorter while it was read");
              await h.write(bytes, 0, bytes.length, n);
              n += bytes.length;
            }
          } finally { await h.close(); }
        },
      } }, 1_200),
      ...(caller.kind !== "session" || w.records === undefined ? {} : {
        byId: (id: string) => fileById({ kept, session: caller.sessionId, records: w.records!, real: (e) => originalHere(w, e), out: w.out, now }, id),
        promised: async (id: string) => { const path = savedAs(w.records!(), id); return path !== undefined && nothingKept(await kept.where(id)) ? await now(path) : undefined; },
        madeFrom: (id: string, entry: ReplyFile) => kept.madeFrom(id, entry),
      }),
      attach: (path) => {
        const at = /^(home|disk|bots)\//.test(path) ? treeToLocal({ computer: w.self, userHome: w.userHome, mossHome: w.mossHome }, path) : isAbsolute(path) ? path : undefined;
        return at === undefined ? undefined : kept.takeBehind({ from: { path: at, refused: (real) => replyRefusal(w, caller, bot, real) }, name: basename(at), by: "person", ...who });
      },
    }),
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

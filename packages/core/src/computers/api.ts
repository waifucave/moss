// What a plugin's `computers.*` and `files.*` calls do (spec §5.4: `computers.read`, `computers.control`, `files`; the
// plugin SDK's `ComputersApi` and `FilesApi`). The core's API router (lane B's `ApiRouter`, behind `guardApiRouter`
// and the capability table in `catalogs/api-calls.ts`) hands each call here with the plugin's id; nothing here checks
// capabilities.
//
// * `computers.*` reads the registry and, with `computers.control`, takes and releases holds, sets the user-working
//   mark and the action signal for opensky (§9.2). A refused hold is an answer, not an error: `held: false` with the
//   reason, as `ComputersApi.takeHold` says.
// * `files.*` is the tree, called as the plugin: fenced by the computer that holds the files (§5.4). A code session's
//   Files panel (lane F's `panel-files`, the owner's item 88) lists, reads and watches under the session's folder
//   with these, plus `files.watch` (lane J's addition, requested of lane B).
import type { Caller, ComputerView, HoldTarget, HoldView } from "@waifucave/moss-protocol";
import { ContractError, isContractError, type Unsubscribe } from "../contracts/common";
import type { ComputerRegistry } from "../contracts/computer-registry";
import { withOwnCommand } from "./own-command";
import { mayRelease, type HoldRouter } from "./holds";
import { strictText } from "../tree/holder";
import type { CoreTree } from "../tree/tree";
import type { TreeWatchEvent } from "../tree/watch";
import type { grantFiles } from "../fence/plugin-grants";
import { piecedWritesFor, type PiecedWrites } from "../files-pieced/pieced";
import { treePiecedBackend } from "../files-pieced/tree-backend";

/** One call's handler: the call's arguments, as the plugin passed them, and who made it. */
export type ApiRoute = (args: unknown[], ctx: { pluginId: string; caller: Caller }) => Promise<unknown>;

const s = (v: unknown, name: string): string => {
  if (typeof v !== "string" || v === "") throw new ContractError("invalid", `${name} is a string`);
  return v;
};
const opt = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {});
const target = (v: unknown): HoldTarget => {
  const t = opt(v);
  if (t.kind === "app" && typeof t.app === "string" && t.app !== "") return { kind: "app", app: t.app };
  if (t.kind === "window" && typeof t.app === "string" && t.app !== "" && typeof t.window === "string" && t.window !== "") return { kind: "window", app: t.app, window: t.window };
  throw new ContractError("invalid", "a hold's target is an app, or a window of one");
};

/** `holds` routes a hold to the computer whose screen it is (review minor 4); without it, holds are kept here. */
/** `command` is this engine's own command line (own-command.ts), put on this computer's row of an answer and nowhere else. */
export function computersApiRoutes(registry: ComputerRegistry, holds?: HoldRouter, command: () => string | undefined = () => undefined): Record<string, ApiRoute> {
  const answer = (c: ComputerView): ComputerView => withOwnCommand(c, registry.self().name, command);
  const must = (name: string): ComputerView => {
    const c = registry.get(name);
    if (!c) throw new ContractError("not_found", `no environment ${name}`);
    return c;
  };
  return {
    "computers.list": async () => registry.list().map(answer),
    "computers.get": async ([name]) => answer(must(s(name, "name"))),
    "computers.holds": async ([name]) => {
      const c = must(s(name, "computer"));
      if (holds) return holds.holds(c.name);
      return { holds: registry.holds(c.name), userWorking: registry.userWorking(c.name).length > 0 };
    },
    "computers.takeHold": async ([computer, t], { pluginId, caller }) => {
      // The hold's session is the one the router says made the call, never one the plugin names (review minor 3).
      const session = caller.kind === "session" || caller.kind === "peer" ? caller.sessionId : undefined;
      try {
        const req = { computer: s(computer, "computer"), target: target(t), pluginId, ...(session === undefined ? {} : { session }) };
        const hold: HoldView = holds ? await holds.takeHold(req) : registry.takeHold(req);
        return { held: true, hold };
      } catch (e) {
        if (isContractError(e, "held")) return { held: false, reason: "held-by-other", by: String(e.detail?.holder ?? "") };
        if (isContractError(e, "user_working")) return { held: false, reason: "user-working" };
        if (isContractError(e, "computer_offline")) return { held: false, reason: "computer-offline" };
        throw e;
      }
    },
    "computers.releaseHold": async ([id], { pluginId, caller }) => {
      // Ownership is the router's word: the plugin, and the session that made the call (#177's review).
      const session = caller.kind === "session" || caller.kind === "peer" ? caller.sessionId : undefined;
      const by = { pluginId, ...(session === undefined ? {} : { session }) };
      if (holds) return holds.releaseHold(s(id, "id"), by);
      const hold = registry.holds().find((h) => h.id === id);
      if (hold && !mayRelease(hold, by)) throw new ContractError("refused", "only the session that took a hold, or for a hold with no session the plugin that took it, releases it");
      if (hold) registry.releaseHold(hold.id);
    },
    "computers.setUserWorking": async ([computer, on, t]) => {
      const c = must(s(computer, "computer"));
      // The mark lifts only on the user's message or a card answer, never from a plugin (§9.2, helper 1.22.0).
      if (on !== true) throw new ContractError("refused", "the user's message or their answer to a card lifts the mark, not a plugin");
      registry.markUserWorking(c.name, target(t).app);
    },
    "computers.setActionRunning": async ([computer, running]) => {
      registry.setActionRunning(must(s(computer, "computer")).name, running === true);
    },
    "computers.mossWindows": async ([computer]) => registry.mossWindows(must(s(computer, "computer")).name),
  };
}

/** A path naming a file or folder the user picked in the plugin's page (`grant:<uuid>`, lane G's pickers): served from
 *  the plugin's own grant (`fence/plugin-grants.ts`), never the tree. */
const isGrantRef = (p: string) => p.startsWith("grant:");

/** `pieced`: the store of pieced writes (`files-pieced/pieced.ts`); by default the tree's own, which outlives these routes
 *  (they are made again for each call). */
export function filesApiRoutes(tree: CoreTree, picked?: () => ReturnType<typeof grantFiles> | undefined, pieced: PiecedWrites = piecedWritesFor(tree)): Record<string, ApiRoute> {
  const as = (ctx: { pluginId: string }): { as: Caller } => ({ as: { kind: "plugin", pluginId: ctx.pluginId } });
  const grant = () => {
    const g = picked?.();
    if (g === undefined) throw new ContractError("refused", "picked files aren't served on this environment");
    return g;
  };
  /** A call that takes no picked file: a `grant:` path is refused rather than read as a tree path. */
  const plain = (p: string): string => {
    if (isGrantRef(p)) throw new ContractError("refused", "this call doesn't take a picked file");
    return p;
  };
  const range = (o: Record<string, unknown>) => ({
    ...(typeof o.offset === "number" ? { offset: o.offset } : {}),
    ...(typeof o.length === "number" ? { length: o.length } : {}),
  });
  // `noFollow` (F-M3's review): no link anywhere on the way is followed, for a component that shows a file.
  // Passed on as given: the tree refuses a value other than true or false, never reads it as false (#234's check 2).
  const noFollow = (o: Record<string, unknown>) => (o.noFollow !== undefined ? { noFollow: o.noFollow as boolean } : {});
  return {
    "files.stat": async ([path, o], ctx) => {
      const p = s(path, "path");
      if (isGrantRef(p)) return grant().stat(ctx.pluginId, p);
      return tree.stat(p, { ...as(ctx), ...noFollow(opt(o)) });
    },
    // Text or a clear `not_text` (a NUL byte, or bytes that aren't UTF-8), one rule for a tree path and a picked file
    // alike; `files.readBytes` is the way for the rest. A part (`offset`, `length`) may start or end inside a character.
    "files.readText": async ([path, o], ctx) => {
      const p = s(path, "path");
      const r = range(opt(o));
      const cut = { cutStart: (r.offset ?? 0) > 0, cutEnd: r.length !== undefined };
      if (isGrantRef(p)) {
        const bytes = grant().read(ctx.pluginId, p, r);
        return strictText(bytes, p, bytes.length, cut);
      }
      const d = await tree.readPart(p, { ...as(ctx), ...r, ...noFollow(opt(o)), encoding: "base64" });
      const bytes = Buffer.from(d.encoding === "base64" ? d.data : d.text, d.encoding === "base64" ? "base64" : "utf8");
      return strictText(bytes, p, bytes.length, cut);
    },
    "files.readBytes": async ([path, o], ctx) => {
      if (isGrantRef(s(path, "path"))) return new Uint8Array(grant().read(ctx.pluginId, s(path, "path"), range(opt(o))));
      const d = await tree.readPart(s(path, "path"), { ...as(ctx), ...range(opt(o)), ...noFollow(opt(o)), encoding: "base64" });
      return new Uint8Array(Buffer.from(d.encoding === "base64" ? d.data : d.text, d.encoding === "base64" ? "base64" : "utf8"));
    },
    "files.write": async ([path, data, o], ctx) => {
      const p = s(path, "path");
      if (isGrantRef(p)) {
        const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : data instanceof Uint8Array ? Buffer.from(data) : undefined;
        if (bytes === undefined) throw new ContractError("invalid", "data is a string or bytes");
        return grant().write(ctx.pluginId, p, bytes, opt(o).createDirs === true ? { createDirs: true } : {});
      }
      if (typeof data === "string") return tree.write(p, { encoding: "utf8", text: data }, as(ctx));
      if (data instanceof Uint8Array) return tree.write(p, { encoding: "base64", data: Buffer.from(data).toString("base64") }, as(ctx));
      throw new ContractError("invalid", "data is a string or bytes");
    },
    // A file bigger than one call carries, in pieces, seen whole or not at all (`files-pieced/pieced.ts`).
    "files.writeBegin": async ([path, o], ctx) => {
      const p = s(path, "path");
      const q = opt(o);
      if (q.executable !== undefined && typeof q.executable !== "boolean") throw new ContractError("invalid", "executable is true or false");
      const w = { ...(q.createDirs === true ? { createDirs: true } : {}), ...(typeof q.executable === "boolean" ? { executable: q.executable } : {}) };
      const handle = await pieced.begin(ctx.pluginId, async () => {
        if (q.saveHandle !== undefined) {
          const g = grant(), save = s(q.saveHandle, "saveHandle");
          return g.saves.use(ctx.pluginId, p, save, async () => {
            const expectedHash = q.expectedHash === null ? null : s(q.expectedHash, "expectedHash");
            const backend = await g.pieced(ctx.pluginId, p, { ...w, expectedHash });
            return { ...backend, commit: (length: number) => g.saves.use(ctx.pluginId, p, save, () => backend.commit(length)) };
          });
        }
        return isGrantRef(p) ? grant().pieced(ctx.pluginId, p, w) : treePiecedBackend(tree, p, as(ctx).as, w);
      });
      return { handle };
    },
    "files.writePiece": async ([handle, data, offset], ctx) => {
      const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data instanceof Uint8Array ? data : undefined;
      if (bytes === undefined) throw new ContractError("invalid", "data is a string or bytes");
      if (typeof offset !== "number") throw new ContractError("invalid", "offset is a number");
      return pieced.piece(ctx.pluginId, s(handle, "handle"), offset, bytes);
    },
    "files.writeEnd": async ([handle, o], ctx) => {
      const commit = opt(o).commit;
      if (typeof commit !== "boolean") throw new ContractError("invalid", "commit is true or false");
      await pieced.end(ctx.pluginId, s(handle, "handle"), commit);
    },
    "files.list": async ([path], ctx) => (isGrantRef(s(path, "path")) ? grant().list(ctx.pluginId, s(path, "path")) : tree.list(s(path, "path"), as(ctx))),
    // The real path of a picked file, for the host half to hand to a program of its own (ffmpeg takes paths). The
    // catalog serves it to the host half only, never the page.
    "files.path": async ([path], ctx) => grant().path(ctx.pluginId, s(path, "path")),
    "files.folderSave": async ([folder, operation], ctx) => grant().saves.run(ctx.pluginId, s(folder, "folder"), opt(operation)),
    "files.remove": async ([path, o], ctx) => tree.remove(plain(s(path, "path")), { ...as(ctx), ...(opt(o).recursive === true ? { recursive: true } : {}) }),
    "files.move": async ([from, to], ctx) => tree.move(plain(s(from, "from")), plain(s(to, "to")), as(ctx)),
    "files.glob": async ([pattern, o], ctx) => {
      const p = opt(o);
      return tree.globAll(s(pattern, "pattern"), { ...as(ctx), cwd: plain(s(p.cwd, "cwd")), ...(typeof p.limit === "number" ? { limit: p.limit } : {}) });
    },
    "files.grep": async ([pattern, o], ctx) => {
      const p = opt(o);
      return tree.grepAll(s(pattern, "pattern"), {
        ...as(ctx), cwd: plain(s(p.cwd, "cwd")),
        ...(typeof p.glob === "string" ? { glob: p.glob } : {}), ...(typeof p.limit === "number" ? { limit: p.limit } : {}),
      });
    },
  };
}

/** `files.watch` (requested of lane B): change events under a folder, for a code session's Files panel. The router
 *  delivers each event to the plugin as its own live event; the plugin's unsubscribe ends it. */
export function filesWatch(tree: CoreTree, ctx: { pluginId: string }, path: string, fn: (e: TreeWatchEvent) => void): Promise<Unsubscribe> {
  return tree.watch(s(path, "path"), { as: { kind: "plugin", pluginId: ctx.pluginId } }, fn);
}

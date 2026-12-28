// A MOUNT'S REQUESTS ANSWERED BY THE HOLDER (lane XC's engine slice 3): each `mount.*` request becomes ONE call of the
// holder's `tree.*` code (`RemoteHolder` for another computer), so every request meets that computer's fence, peer
// floor and judge as a tool call does. The helper decides nothing.
//   * Paths: a mount path `a/b` is the tree path `home/<computer>/a/b`; the root is `home/<computer>`.
//   * The caller: the session the request is stamped as (`reach`): for a read, always the place's owner (`readerOf`), never
//     whichever session's command reads; for a change, the session of the grant it rides.
//   * Never a card: `noCard` on every call (a kernel waits on it); a refusal an answer would lift comes back as it is.
//   * A change rides the NARROWEST live grant covering every path it changes (`EngineGrants.forChange`); under none it
//     is refused here, EROFS, never left to the holder's ordinary judgement; either way it is kept for the note.
//   * An offline computer answers EIO at once (the tree's `computer_offline`, before anything is sent).
//   * A file without an `id` (the holder's store locked) can't be served: EIO.
import type { FileStat, MountAttr, MountMethod, TreeWalkEntry } from "@waifucave/moss-protocol";
import { MOUNT_CACHE, MOUNT_OPEN_INLINE } from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";
import type { Holder, HolderCall } from "../tree/holder";
import type { EngineGrants, RefusedChanges } from "./grants";
import { MountError, type MountRequests } from "./link";
import { mountTrace, mountTraceOn } from "./trace";

export interface MountRequestDeps {
  computer: string;
  /** The holder of `treePath` and the call it carries for `session` (the tree's reach: online check, levels). */
  reach(treePath: string, session: string, signal: AbortSignal): { holder: Holder; call: HolderCall };
  /** The sessions using this mount's place, earliest first. */
  sessions(): readonly string[];
  grants: EngineGrants;
  /** The running command that holds a lease (the key it took its grants under), for a change request that names the
   *  lease that opened its file (`as`, the security review's change 7); undefined: no command holds it now. A mount that
   *  names no leases (Linux and macOS now) leaves this out, and a change rides the narrowest grant of its sessions. */
  commandOfLease?(lease: string): string | undefined;
  /** A mount made for one command (Linux): the key it took its grants under. A change then rides that command's own grants, never another running one's. */
  command?: string;
  refused: RefusedChanges;
  /** Tests: the clock the kept attributes are aged by (ms). */
  now?: () => number;
}

/** The most files whose attributes a mount keeps for its reads at once (past it, the aged ones go first, then all). */
const KEPT_MAX = 256;

/** The attributes a computer's mounts keep for their reads (see `mountRequests`), and the count of changes begun and
 *  ended through any of them. */
interface KeptAttrs { files: Map<string, { st: FileStat; at: number }>; changes: number }

// Kept per engine (its wiring's `grants`, one per engine) and per computer, outside any one `mountRequests`: a Mac's
// helper has its handler made afresh for each request (daemon.ts), and what one request kept must reach the next. Every
// mount of that computer in this engine shares them, so a change through any of them drops them all.
const KEPT = new WeakMap<object, Map<string, KeptAttrs>>();

function keptFor(engine: object, computer: string): KeptAttrs {
  let byComputer = KEPT.get(engine);
  if (byComputer === undefined) KEPT.set(engine, (byComputer = new Map()));
  let k = byComputer.get(computer);
  if (k === undefined) byComputer.set(computer, (k = { files: new Map(), changes: 0 }));
  return k;
}

export function attrOf(st: FileStat | TreeWalkEntry): MountAttr {
  if (st.id === undefined) throw new MountError("EIO", "the other environment gives no file ids now");
  if (st.type === "other") throw new MountError("EPERM", "not a file, folder or link");
  const mode = st.type === "dir" ? 0o755 : st.type === "symlink" ? 0o777 : st.executable ? 0o755 : 0o644;
  return { id: st.id, type: st.type, size: st.type === "dir" ? 0 : st.size, mode, mtimeMs: st.modifiedAt, ctimeMs: st.modifiedAt, nlink: 1 };
}

const CHANGES = new Set<MountMethod>(["mount.write", "mount.create", "mount.mkdir", "mount.unlink", "mount.rmdir", "mount.rename", "mount.setattr", "mount.symlink"]);

export function mountRequests(d: MountRequestDeps): MountRequests {
  const root = `home/${d.computer}`;
  const now = d.now ?? Date.now;
  // A file's attributes from a read's stat, reused by the next reads of it for up to `MOUNT_CACHE.attrTtlMs` (the bound
  // the helper already keeps attributes for) in place of a tree.stat beside every piece. Aged from the moment its stat
  // was asked. Any change through a mount of this computer drops them all at once, and a stat that began before a change
  // is never kept (`state.changes` counts changes begun and ended). A read at the file's end, or a short one, always asks
  // a fresh stat. Shared by every `mountRequests` of this computer in this engine (`keptFor`).
  const state = keptFor(d.grants, d.computer);
  const kept = state.files;
  const keep = (path: string, st: FileStat, at: number) => {
    if (!kept.has(path) && kept.size >= KEPT_MAX) {
      for (const [k, v] of kept) if (now() - v.at >= MOUNT_CACHE.attrTtlMs) kept.delete(k);
      if (kept.size >= KEPT_MAX) kept.clear();
    }
    kept.set(path, { st, at });
  };
  const tree = (p: string) => (p === "" ? root : `${root}/${p}`);
  const rel = (t: string) => (t === root ? "" : t.slice(root.length + 1));
  const read = (path: string, signal: AbortSignal) => {
    const first = readerOf(d.sessions());
    if (first === undefined) throw new MountError("EIO", "no session uses this mount now");
    const r = d.reach(tree(path), first, signal);
    return { holder: r.holder, call: { ...r.call, noCard: true } as HolderCall };
  };
  const change = (paths: string[], signal: AbortSignal, as?: string) => {
    let g: ReturnType<EngineGrants["forChange"]>;
    // A mount that names leases judges every change by its opener: one that names none is refused, never judged by
    // the narrowest grant across the bot's sessions.
    if (d.commandOfLease !== undefined && as === undefined) throw new MountError("EACCES", "a change on this mount names no opener");
    if (as !== undefined && d.commandOfLease !== undefined) {
      // Judged by the command that opened the file, alone: a lease no running command holds changes nothing.
      const key = d.commandOfLease(as);
      if (key === undefined) throw new MountError("EACCES", "the command that opened this isn't running");
      g = d.grants.forCommand(key, d.computer, paths.map(tree));
    } else if (d.command !== undefined) g = d.grants.forCommand(d.command, d.computer, paths.map(tree));
    else g = d.grants.forChange(d.sessions(), d.computer, paths.map(tree));
    if (g === undefined) {
      // A COURTESY, NEVER A BOUNDARY (the security review): the holder would take this change at a level that lets a
      // peer's edit there (its own rule for a peer's edit, lane MQ's shell roots), and must, since a hostile or older
      // peer can send the same change as `tree.write` or `tree.move` with no mount at all. Refusing it here keeps a live
      // folder to the write grants its command settled; what keeps the holder's files safe is the holder's judgement.
      for (const s of d.sessions().slice(0, 1)) for (const p of paths) d.refused.add(s, { computer: d.computer, path: tree(p), why: "no_grant" });
      throw new MountError("EROFS", "no write grant covers this");
    }
    const r = d.reach(tree(paths[0]!), g.session, signal);
    return { holder: r.holder, call: { ...r.call, noCard: true, grant: g.id } as HolderCall, session: g.session };
  };
  return async (method, p, signal) => {
    let session: string | undefined;
    const paths = method === "mount.rename" ? [p["from"] as string, p["to"] as string] : [p["path"] as string];
    try {
      switch (method) {
        case "mount.getattr": {
          const { holder, call } = read(p["path"] as string, signal);
          const st = await holder.stat(tree(p["path"] as string), call);
          return { attr: st === null || st.type === "other" ? null : attrOf(st) };
        }
        case "mount.readdir": {
          const { holder, call } = read(p["path"] as string, signal);
          const r = await holder.walk(tree(p["path"] as string), { ...call, depth: 1, ...(p["cookie"] === undefined ? {} : { cookie: p["cookie"] as string }), ...(p["limit"] === undefined ? {} : { limit: p["limit"] as number }), ...(p["inlineMax"] === undefined ? {} : { inlineMax: p["inlineMax"] as number }) });
          const entries = r.entries.filter((e) => e.type !== "other" && e.id !== undefined).map((e) => ({
            name: e.path.slice(e.path.lastIndexOf("/") + 1), attr: attrOf(e), ...(e.data === undefined ? {} : { data: e.data }), ...(e.refused ? { refused: true as const } : {}),
          }));
          return r.cookie === undefined ? { entries } : { entries, cookie: r.cookie };
        }
        case "mount.tree": {
          const { holder, call } = read(p["path"] as string, signal);
          const r = await holder.walk(tree(p["path"] as string), { ...call, ...(p["depth"] === undefined ? {} : { depth: p["depth"] as number }), ...(p["cookie"] === undefined ? {} : { cookie: p["cookie"] as string }), ...(p["limit"] === undefined ? {} : { limit: p["limit"] as number }) });
          const entries = r.entries.filter((e) => e.type !== "other" && e.id !== undefined).map((e) => ({ path: rel(e.path), attr: attrOf(e) }));
          // No watch is armed on the holder yet: never `watched` (the helper keeps the short lifetimes).
          return { entries, ...(r.cookie === undefined ? {} : { cookie: r.cookie }), watched: false };
        }
        case "mount.open": {
          const { holder, call } = read(p["path"] as string, signal);
          const st = await holder.stat(tree(p["path"] as string), call);
          if (st === null) throw new MountError("ENOENT", "not there");
          if (st.type === "dir") throw new MountError("EISDIR", "a folder");
          const want = Math.min((p["length"] as number | undefined) ?? MOUNT_OPEN_INLINE, st.size);
          const data = want === 0 ? "" : base64Of(await holder.read(tree(p["path"] as string), { ...call, encoding: "base64", offset: 0, length: want }));
          return { attr: attrOf(st), data, eof: Buffer.byteLength(data, "base64") >= st.size };
        }
        case "mount.read": {
          const { holder, call } = read(p["path"] as string, signal);
          const offset = p["offset"] as number;
          // Measured only (the trace seam): each of the two holder calls on its own (they still run side by side), then
          // the answer's data made.
          const r0 = mountTraceOn ? performance.now() : 0;
          let statMs = 0, readMs = 0;
          const timed = <T>(q: Promise<T>, set: (ms: number) => void): Promise<T> => (mountTraceOn ? q.then((v) => { set(performance.now() - r0); return v; }) : q);
          const path = tree(p["path"] as string);
          const length = p["length"] as number;
          const stat = () => {
            const at = now(), before = state.changes;
            return timed(holder.stat(path, call), (ms) => { statMs = ms; }).then((st) => {
              if (st !== null && state.changes === before) keep(path, st, at);
              else kept.delete(path);
              return st;
            });
          };
          const k = kept.get(path);
          const fresh = k !== undefined && now() - k.at < MOUNT_CACHE.attrTtlMs ? k.st : undefined;
          const [st0, part] = await Promise.all([
            fresh ?? stat(),
            timed(holder.read(path, { ...call, encoding: "base64", offset, length }), (ms) => { readMs = ms; }),
          ]);
          let st = st0;
          const b0 = mountTraceOn ? performance.now() : 0;
          const data = base64Of(part);
          const bytes = Buffer.byteLength(data, "base64");
          // Kept attributes answer only a full piece short of the file's end; at the end, or short, the size is asked.
          if (fresh !== undefined && (bytes < length || offset + bytes >= fresh.size)) st = await stat();
          if (st === null) throw new MountError("ENOENT", "not there");
          if (mountTraceOn) mountTrace(`split engineReadCalls: stat ${statMs.toFixed(3)}, read ${readMs.toFixed(3)}, both ${(b0 - r0).toFixed(3)}, data ${(performance.now() - b0).toFixed(3)}, bytes ${bytes}, kept ${fresh !== undefined && st === fresh ? 1 : 0}`);
          return { data, eof: offset + bytes >= st.size, attr: attrOf(st) };
        }
        case "mount.readlink": {
          const { holder, call } = read(p["path"] as string, signal);
          return { target: await holder.readlink(tree(p["path"] as string), call) };
        }
        case "mount.fsync": {
          // WinFsp flushes are acknowledgements of its already durable writes.
          // That request has no opener in the contract and cannot take a new grant.
          if (d.commandOfLease !== undefined) return { ok: true };
          // A zero-byte writeAt on the existing file crosses the same door as its writes,
          // under the same grant. No create, truncate, attribute change or cached answer.
          const c = change(paths, signal);
          session = c.session;
          await c.holder.writeAt(tree(paths[0]!), 0, { encoding: "base64", data: "" }, c.call);
          return { ok: true };
        }
        case "mount.mounted": throw new MountError("EINVAL", "this mount isn't one a launcher reports");
        default: break;
      }
      if (!CHANGES.has(method)) throw new MountError("ENOTSUP", "no such request");
      // A change through this mount: every kept attribute goes now, and none asked before it ends is kept.
      state.changes++;
      kept.clear();
      const c0 = mountTraceOn && method === "mount.write" ? performance.now() : 0;
      const c = change(paths, signal, typeof p["as"] === "string" ? (p["as"] as string) : undefined);
      session = c.session;
      const { holder, call } = c;
      switch (method) {
        case "mount.write": {
          if (!mountTraceOn) return { attr: attrOf(await holder.writeAt(tree(p["path"] as string), p["offset"] as number, { encoding: "base64", data: p["data"] as string }, call)) };
          // Measured only (the trace seam): the grant and reach, and the holder's call whole (another computer's: the link).
          const w0 = performance.now();
          const st = await holder.writeAt(tree(p["path"] as string), p["offset"] as number, { encoding: "base64", data: p["data"] as string }, call);
          mountTrace(`split engineWrite: grant ${(w0 - c0).toFixed(3)}, holderCall ${(performance.now() - w0).toFixed(3)}`);
          return { attr: attrOf(st) };
        }
        case "mount.create": return { attr: attrOf(await holder.create(tree(p["path"] as string), { ...call, exclusive: p["exclusive"] as boolean, ...(p["executable"] === undefined ? {} : { executable: p["executable"] as boolean }) })) };
        case "mount.mkdir": {
          await holder.mkdir(tree(p["path"] as string), { ...call, exact: true });
          return { attr: await statAttr(holder, tree(p["path"] as string), call) };
        }
        case "mount.unlink": await holder.remove(tree(p["path"] as string), { ...call, kind: "file" }); return { ok: true };
        case "mount.rmdir": await holder.remove(tree(p["path"] as string), { ...call, kind: "dir" }); return { ok: true };
        case "mount.rename": await holder.move(tree(p["from"] as string), tree(p["to"] as string), { ...call, replace: p["noReplace"] !== true }); return { ok: true };
        case "mount.setattr": return {
          attr: attrOf(await holder.setattr(tree(p["path"] as string), {
            ...call, ...(p["size"] === undefined ? {} : { size: p["size"] as number }), ...(p["mtimeMs"] === undefined ? {} : { mtime: p["mtimeMs"] as number }),
            ...(p["atimeMs"] === undefined ? {} : { atime: p["atimeMs"] as number }), ...(p["executable"] === undefined ? {} : { executable: p["executable"] as boolean }),
          })),
        };
        case "mount.symlink": {
          await holder.symlink(tree(p["path"] as string), p["target"] as string, call);
          return { attr: await statAttr(holder, tree(p["path"] as string), call) };
        }
      }
      throw new MountError("ENOTSUP", "no such request");
    } catch (e) {
      // The holder refused a change under a grant (its fence, its peer floor, its level): kept for the note.
      if (session !== undefined && e instanceof ContractError && ["refused", "fenced", "held", "read_only"].includes(e.code)) {
        for (const x of paths) d.refused.add(session, { computer: d.computer, path: tree(x), why: "refused" });
      }
      throw e;
    } finally {
      if (CHANGES.has(method)) {
        state.changes++;
        kept.clear();
      }
    }
  };
}

async function statAttr(holder: Holder, path: string, call: HolderCall): Promise<MountAttr> {
  const st = await holder.stat(path, call);
  if (st === null) throw new MountError("ENOENT", "gone at once");
  return attrOf(st);
}

/** The session a read is stamped as, the same whichever session's command reads (the security review's should-fix):
 *  the place's owner, a bot's main session (`b_<bot>`) when it is attached, otherwise the first by id. Reads are fenced
 *  on the holder but never judged by a level, so no session's level ever rides another's read. */
export function readerOf(sessions: readonly string[]): string | undefined {
  if (sessions.length === 0) return undefined;
  const sorted = [...sessions].sort();
  return sorted.find((s) => s.startsWith("b_")) ?? sorted[0];
}

function base64Of(d: { encoding: "utf8"; text: string } | { encoding: "base64"; data: string }): string {
  return d.encoding === "base64" ? d.data : Buffer.from(d.text, "utf8").toString("base64");
}

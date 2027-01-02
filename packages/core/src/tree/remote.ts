import { actorField, type SessionActor } from "./session-level";
// Another computer's part of the tree, over the link (spec §9.1, §8.2; the owner's item 88). Every call is a `tree.*`
// request to the computer that holds the files, which stamps it as a `peer` itself, fences it and judges its changes
// (`service.ts`, `holder.ts`). This side never decides what the holder allows: it carries the calling session, the
// calling computer's level for the call and the user's signed answer where one was given (review N2).
//
// A computer that is off answers `computer_offline` at once: the link fails a request fast when no path reaches the
// peer, and a request in flight when the link drops fails the same way, never after a hang.
import { ASKED_MAX, type Caller, type FileStat, type TreePatchChange, type TreeWalkEntry, type TreeWas } from "@waifucave/moss-protocol";
import { fenceParam, type ActFence } from "./fencing";
import { ContractError, isContractError, type Unsubscribe } from "../contracts/common";
import type { LinkPriority, LinkTransport } from "../contracts/link-transport";
import type { TreeData } from "../contracts/tree";
import type { Holder, HolderCall } from "./holder";
import { askContextOf, withAnswer, type AnswerAsker, type AskContext } from "./judge";
import { olderForPatch, patchMayBeDone } from "./patch-words";
import type { TreeWatchEvent } from "./watch";

/** The notification a holder sends for a watch: `tree.changed`, with the watch's id. */
export interface TreeChangedNotice {
  watchId: string;
  paths?: string[];
  resync?: boolean;
}

/** Who is asked when the holder needs the person's answer for a read (`RemoteHolder.#call`): a session's own read; nobody for a mount's request, which a kernel waits on. */
const readAsk = (call: HolderCall): AskContext | undefined => (call.noCard === true || call.as.kind !== "session" ? undefined : askContextOf(call));

/** What travels with every call: whose session it is for, and for a change, the level and the answer. */
export function viaPeer(call: HolderCall): { actor?: SessionActor; session?: string; level?: HolderCall["level"]; answer?: HolderCall["answer"]; grant?: string } {
  const as = call.as;
  const session = as.kind === "session" ? as.sessionId : as.kind === "peer" ? as.sessionId : undefined;
  return {
    ...(session === undefined ? {} : { session, ...actorField(as) }),
    ...(call.level === undefined ? {} : { level: call.level }),
    ...(call.answer === undefined ? {} : { answer: call.answer }),
    ...(call.grant === undefined ? {} : { grant: call.grant }),
  };
}

/** What a session's running turn was asked, for a reviewer (`whatWasAsked`). */
export type AskedOf = (session: string) => string | undefined;

/** `asked` as a call to another environment carries it, for a session's own. */
export function askedParam(asked: AskedOf | undefined, as: Caller): { asked?: string } {
  let words: string | undefined;
  try { words = as.kind === "session" ? asked?.(as.sessionId) : undefined; } catch { /* the call goes without it */ }
  return words === undefined || words === "" ? {} : { asked: words.slice(0, ASKED_MAX).toWellFormed() };
}

/** The tree's calls that only read. */
const READS: ReadonlySet<string> = new Set(["tree.stat", "tree.list", "tree.read", "tree.readlink", "tree.glob", "tree.grep", "tree.walk", "tree.watch", "tree.unwatch", "tree.judge"]);

/** A link failure as the tree's: a peer that can't be reached is a computer that is offline. A call too large for one
 *  link message (`links/frames.ts` `frame`) is said as that, with the limit: the computer is still there. */
export function offlineAs(computer: string, err: unknown): unknown {
  if (isContractError(err, "offline") && err.detail?.method === "tool.run") {
    if (err.detail.notSent === true) return new ContractError("computer_offline", `The connection to ${computer} closed before the command was sent.`, { computer, notSent: true });
    if (err.detail.lostInFlight === true) return new ContractError("computer_offline", `The command may have run on ${computer}. Check before running it again.`, { computer, lostInFlight: true });
  }
  // A call already sent when the link was lost may have run; one that only reads changed nothing either way.
  if (err instanceof ContractError && err.code === "offline" && err.detail?.["lostInFlight"] === true && !READS.has(String(err.detail["method"]))) {
    return new ContractError("computer_offline", `the link to ${computer} was lost while the command ran; it may have run there; check before running it again`, { computer, lostInFlight: true });
  }
  if (err instanceof ContractError && (err.code === "offline" || err.code === "closed" || err.code === "computer_offline")) {
    return new ContractError("computer_offline", `${computer} is offline`, { computer });
  }
  const frameMax = err instanceof ContractError && err.code === "refused" ? /^a frame is at most (\d+) bytes$/.exec(err.message)?.[1] : undefined;
  if (frameMax !== undefined) {
    return new ContractError("invalid", `the call to ${computer} is larger than one link message carries (${frameMax} bytes); nothing was sent`, { computer, reason: "too_large", max: Number(frameMax) });
  }
  return err;
}

interface RemoteWatch {
  path: string;
  call: HolderCall;
  fn: (e: TreeWatchEvent) => void;
  /** The holder's id for it, while subscribed. */
  id?: string;
  closed: boolean;
  /** A subscription is being asked for now. */
  subscribing?: boolean;
  /** A link-up or hello arrived before the current subscription settled. */
  again?: boolean;
}

/** A watch's subscription turned away with one of these waits and asks again; any other refusal ends the watch. */
const WATCH_WAITS = ["busy", "computer_offline", "offline", "closed", "timeout"] as const;

export class RemoteHolder implements Holder {
  readonly #transport: LinkTransport;
  readonly #device: string;
  readonly #computer: () => string;
  readonly #watches = new Set<RemoteWatch>();
  #offNotify: Unsubscribe | null = null;
  #offLink: Unsubscribe | null = null;
  #offHello: Unsubscribe | null = null;
  #wasUp = true;
  #linkGeneration = 0;

  readonly #ask: AnswerAsker | undefined;

  /** `computer` names the holder in errors (it may be renamed while this object lives). `ask` shows the user the
   *  holder's card when its level needs their answer (R1). */
  readonly #fence: ActFence | undefined;
  readonly #asked: AskedOf | undefined;
  constructor(opts: { transport: LinkTransport; device: string; computer: () => string; ask?: AnswerAsker; fence?: ActFence; asked?: AskedOf }) {
    this.#fence = opts.fence;
    this.#asked = opts.asked;
    this.#transport = opts.transport;
    this.#device = opts.device;
    this.#computer = opts.computer;
    this.#ask = opts.ask;
  }

  /** Stops every watch this side holds. */
  close(): void {
    for (const w of this.#watches) w.closed = true;
    this.#watches.clear();
    this.#offNotify?.();
    this.#offLink?.();
    this.#offHello?.();
    this.#offNotify = this.#offLink = this.#offHello = null;
  }

  async watch(path: string, call: HolderCall, fn: (e: TreeWatchEvent) => void): Promise<Unsubscribe> {
    this.#listen();
    const w: RemoteWatch = { path, call, fn, closed: false };
    await this.#subscribe(w);
    this.#watches.add(w);
    return () => {
      if (w.closed) return;
      w.closed = true;
      this.#watches.delete(w);
      const id = w.id;
      if (id !== undefined) void this.#call("tree.unwatch", { watchId: id }).catch(() => {});
    };
  }

  async #subscribe(w: RemoteWatch): Promise<void> {
    const generation = this.#linkGeneration;
    const { watchId } = await this.#call<{ watchId: string }>("tree.watch", { ...viaPeer(w.call), path: w.path });
    if (generation !== this.#linkGeneration) throw new ContractError("offline", "the link changed while watching the folder");
    if (w.closed) {
      void this.#call("tree.unwatch", { watchId }).catch(() => {});
      return;
    }
    w.id = watchId;
  }

  /** One listener for the holder's notices, and one for the link: when it comes back, every watch subscribes again
   *  and hears `resync`, since changes made while it was down were never reported. */
  #listen(): void {
    if (this.#offNotify) return;
    this.#offNotify = this.#transport.onNotify("tree.changed", (params, from) => {
      if (from !== this.#device) return;
      const n = params as TreeChangedNotice;
      for (const w of this.#watches) {
        if (w.id !== n.watchId || w.closed) continue;
        w.fn(n.resync ? { type: "resync" } : { type: "changed", paths: n.paths ?? [] });
      }
    });
    this.#offLink = this.#transport.watch((view) => {
      if (view.peer !== this.#device) return;
      if (!view.up) {
        this.#wasUp = false;
        this.#linkGeneration++;
        for (const w of this.#watches) w.id = undefined;
        return;
      }
      if (this.#wasUp) return;
      this.#wasUp = true;
      for (const w of [...this.#watches]) this.#again(w);
    });
    // The link comes up before the other computer's folder tree does (its engine restarting: its links start before
    // its computer node), so a subscription asked for at the link-up can be turned away ("still starting"). Its
    // computer node says hello once it is up: a watch left without a subscription asks again then.
    this.#offHello = this.#transport.onNotify("computer.hello", (_params, from) => {
      if (from !== this.#device) return;
      for (const w of [...this.#watches]) if (w.id === undefined) this.#again(w);
    });
  }

  /** Subscribes a watch again, once at a time, and tells it to resync either way (what changed meanwhile was never reported). */
  #again(w: RemoteWatch): void {
    if (w.closed) return;
    if (w.subscribing) { w.again = true; return; }
    w.again = false;
    w.subscribing = true;
    const done = () => { w.subscribing = false; if (!w.closed) w.fn({ type: "resync" }); };
    void this.#subscribe(w).then(done, (e: unknown) => {
      // Turned away for good (the folder is gone, or the holder refuses it now): the watch ends here, and its last
      // resync has the watcher list the folder again, which says why (the events are `changed` and `resync` alone, the
      // plugin API's too). Only a wait (still starting, offline) keeps it, to ask again at the next hello or link-up.
      w.subscribing = false;
      if (w.closed) return;
      if (!WATCH_WAITS.some((code) => isContractError(e, code))) {
        w.closed = true;
        this.#watches.delete(w);
      } else if (w.again && this.#wasUp) this.#again(w);
      w.fn({ type: "resync" });
    });
  }

  /** `ask`: the caller, for the card when the holder needs the user's answer: a change's, or a session's read, listing or search (the holder asks for one of a
   *  place that keeps keys, where the level has no sandbox). A watch, a stat and a mount's own request never ask. */
  async #call<R>(method: string, params: Record<string, unknown>, priority: LinkPriority = "control", ask?: AskContext, sending?: (now: boolean) => void): Promise<R> {
    const asker = params.answer === undefined && ask !== undefined ? this.#ask : undefined;
    return withAnswer(asker, ask ?? { as: { kind: "core" } }, async (answer) => {
      try {
        sending?.(false);
        const link = await this.#transport.connect(this.#device);
        sending?.(true);
        // This computer's fencing token goes with every call (`fencing.ts`).
        // And what was asked, with a call the reviewer there may read: the ones the person could be asked about.
        const sent = { ...params, ...(ask === undefined ? {} : askedParam(this.#asked, ask.as)), ...fenceParam(this.#fence) };
        return await link.request<R>(method, answer ? { ...sent, answer } : sent, { priority });
      } catch (e) {
        throw offlineAs(this.#computer(), e);
      }
    });
  }

  async stat(path: string, call: HolderCall & { noFollow?: boolean }): Promise<FileStat | null> {
    const r = await this.#call<{ stat: FileStat | null; noFollow?: boolean }>("tree.stat", { ...viaPeer(call), path, ...(call.noFollow ? { noFollow: true } : {}) });
    if (call.noFollow) this.#confirmsNoFollow(r, path);
    return r.stat;
  }

  /** A `noFollow` answer must say it walked without following links: a computer on a build that drops the flag
   *  answers as if it weren't there, having followed them (#225's review). */
  #confirmsNoFollow(r: { noFollow?: unknown }, path: string): void {
    if (r.noFollow !== true) {
      throw new ContractError("refused", `${this.#computer()} can't read ${path} without following links (an older build); update MOSS there`, { reason: "unsupported" });
    }
  }

  async read(path: string, call: HolderCall & { encoding?: "utf8" | "base64"; offset?: number; length?: number; noFollow?: boolean }): Promise<TreeData> {
    const r = await this.#call<TreeData & { noFollow?: boolean }>("tree.read", {
      ...viaPeer(call), path, ...(call.noFollow ? { noFollow: true } : {}),
      ...(call.encoding === undefined ? {} : { encoding: call.encoding }),
      ...(call.offset === undefined ? {} : { offset: call.offset }),
      ...(call.length === undefined ? {} : { length: call.length }),
    }, "files", readAsk(call));
    if (!call.noFollow) return r;
    this.#confirmsNoFollow(r, path);
    const { noFollow: _n, ...data } = r;
    return data as TreeData;
  }

  async write(path: string, data: TreeData, call: HolderCall & { executable?: boolean; was?: TreeWas }): Promise<void> {
    await this.#call("tree.write", { ...viaPeer(call), path, data, createDirs: true, ...(call.executable === undefined ? {} : { executable: call.executable }), ...(call.was === undefined ? {} : { was: call.was }) }, "files", (call.noCard ? undefined : askContextOf(call)));
  }

  /** Tree 1.5. An environment whose MOSS is older says so (`unsupported`: nothing was sent). A link lost once the patch was on its way: it may
   *  have been done there, whole, and the same patch sent again finds out (`lostInFlight`). */
  async patch(changes: readonly TreePatchChange[], call: HolderCall): Promise<{ already: boolean }> {
    let sent = false;
    try {
      return await this.#call("tree.patch", { ...viaPeer(call), changes }, "files", call.noCard ? undefined : askContextOf(call), (now) => { sent = now; });
    } catch (e) {
      const computer = this.#computer();
      if (isContractError(e, "unsupported") || (isContractError(e, "not_found") && e.message.includes("serves no `tree.patch`"))) throw new ContractError("unsupported", olderForPatch(computer), { computer, reason: "older_holder" });
      if (sent && (isContractError(e, "computer_offline") || isContractError(e, "timeout"))) throw new ContractError("computer_offline", patchMayBeDone(computer), { computer, lostInFlight: true });
      throw e;
    }
  }

  // Tree 1.2, for a mount (`mount.ts`): a peer on 1.1 or older is never sent these (`unsupported`, `peerTakesTreeCall`).
  // A kernel waits on each, so none raises a card or waits for an answer (no ask context).
  async writeAt(path: string, offset: number, data: TreeData, call: HolderCall): Promise<FileStat> {
    return (await this.#call<{ stat: FileStat }>("tree.writeAt", { ...viaPeer(call), path, offset, data }, "files")).stat;
  }

  /** A mount's write grants for one command's folders here (`tree.grant`, tree 1.3): settled BEFORE the command, so this
   *  is where the holder's one card for them may be shown and answered (an ask context), never during a kernel request. */
  async grant(folders: readonly string[], command: string, call: HolderCall & { ttlMs?: number }): Promise<{ grants: { grant: string; folder: string; expiresAt: number }[] }> {
    return this.#call("tree.grant", { ...viaPeer(call), folders: [...folders], command, ...(call.ttlMs === undefined ? {} : { ttlMs: call.ttlMs }) }, "control", askContextOf(call));
  }

  /** A file's write grant (`tree.grant` with `file`, tree 1.4): a plugin's pieced write to `file` there, judged once
   *  (its one card shown and answered here, an ask context); each later call of the write carries it (`grant`). A
   *  computer on 1.3 or older answers `unsupported` (`peerTakesTreeCall`). */
  async grantFile(file: string, call: HolderCall & { createDirs?: boolean }): Promise<{ grant: string; expiresAt: number }> {
    const { grant: _g, ...via } = viaPeer(call);
    const r = await this.#call<{ grants: { grant: string; expiresAt: number }[] }>("tree.grant", { ...via, file, ...(call.createDirs === true ? { createDirs: true } : {}) }, "control", askContextOf(call));
    const g = r.grants[0];
    if (g === undefined) throw new ContractError("refused", `${this.#computer()} gave no grant for ${file}`);
    return { grant: g.grant, expiresAt: g.expiresAt };
  }

  async ungrant(grant: string): Promise<void> {
    await this.#call("tree.ungrant", { grant }, "control");
  }

  /** A background job of the grant's command still runs here: its expiry moved on (`tree.renew`), for the session it
   *  was given to. An older holder answers `not_found` (it serves no `tree.renew`); a grant it won't renew, `refused`. */
  async renew(grant: string, call: HolderCall): Promise<{ expiresAt: number }> {
    const { session } = viaPeer(call);
    if (session === undefined) throw new ContractError("invalid", "a grant is renewed for its session");
    return this.#call("tree.renew", { grant, session }, "control");
  }

  async walk(path: string, call: HolderCall & { depth?: number; cookie?: string; limit?: number; inlineMax?: number }): Promise<{ entries: TreeWalkEntry[]; cookie?: string }> {
    const extra: Record<string, unknown> = {};
    for (const k of ["depth", "cookie", "limit", "inlineMax"] as const) if (call[k] !== undefined) extra[k] = call[k];
    return this.#call("tree.walk", { ...viaPeer(call), path, ...extra }, "files");
  }

  async create(path: string, call: HolderCall & { exclusive: boolean; executable?: boolean }): Promise<FileStat> {
    return (await this.#call<{ stat: FileStat }>("tree.create", { ...viaPeer(call), path, exclusive: call.exclusive, ...(call.executable === undefined ? {} : { executable: call.executable }) }, "control")).stat;
  }

  async setattr(path: string, call: HolderCall & { size?: number; mtime?: number; atime?: number; executable?: boolean }): Promise<FileStat> {
    const extra: Record<string, unknown> = {};
    for (const k of ["size", "mtime", "atime", "executable"] as const) if (call[k] !== undefined) extra[k] = call[k];
    return (await this.#call<{ stat: FileStat }>("tree.setattr", { ...viaPeer(call), path, ...extra }, "control")).stat;
  }

  async mkdir(path: string, call: HolderCall & { exact?: boolean }): Promise<void> {
    await this.#call("tree.mkdir", { ...viaPeer(call), path, ...(call.exact === true ? { exact: true } : {}) }, "control", (call.noCard ? undefined : askContextOf(call)));
  }

  async list(path: string, call: HolderCall): Promise<FileStat[]> {
    return (await this.#call<{ entries: FileStat[] }>("tree.list", { ...viaPeer(call), path }, "control", readAsk(call))).entries;
  }

  async remove(path: string, call: HolderCall & { recursive?: boolean; kind?: "file" | "dir" }): Promise<void> {
    await this.#call("tree.remove", { ...viaPeer(call), path, ...(call.recursive === undefined ? {} : { recursive: call.recursive }), ...(call.kind === undefined ? {} : { kind: call.kind }) }, "control", (call.noCard ? undefined : askContextOf(call)));
  }

  async move(from: string, to: string, call: HolderCall & { replace?: boolean }): Promise<void> {
    await this.#call("tree.move", { ...viaPeer(call), from, to, ...(call.replace === true ? { replace: true } : {}) }, "control", (call.noCard ? undefined : askContextOf(call)));
  }

  async readlink(path: string, call: HolderCall): Promise<string> {
    return (await this.#call<{ target: string }>("tree.readlink", { ...viaPeer(call), path })).target;
  }

  async symlink(path: string, target: string, call: HolderCall): Promise<void> {
    await this.#call("tree.symlink", { ...viaPeer(call), path, target }, "control", (call.noCard ? undefined : askContextOf(call)));
  }

  async glob(pattern: string, call: HolderCall & { cwd: string; limit?: number }): Promise<{ paths: string[]; truncated: boolean }> {
    return this.#call("tree.glob", { ...viaPeer(call), pattern, cwd: call.cwd, ...(call.limit === undefined ? {} : { limit: call.limit }) }, "control", readAsk(call));
  }

  async grep(pattern: string, call: HolderCall & { cwd: string; glob?: string; ignoreCase?: boolean; limit?: number }): Promise<{ matches: { path: string; line: number; text: string }[]; truncated: boolean }> {
    return this.#call("tree.grep", {
      ...viaPeer(call), pattern, cwd: call.cwd,
      ...(call.glob === undefined ? {} : { glob: call.glob }),
      ...(call.ignoreCase === undefined ? {} : { ignoreCase: call.ignoreCase }),
      ...(call.limit === undefined ? {} : { limit: call.limit }),
    }, "control", readAsk(call));
  }
}

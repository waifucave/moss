import { holderLevel, SessionActor } from "./session-level";
// The holder's side of the link: what this computer serves to the others (spec §9.1, §8.2; the owner's items 88 and
// 89). Another computer's `tree.*` call reaches this computer's `LocalHolder` stamped as a `peer`, from the link and
// the call's `session`, never as the user or the core (review N2); `tool.run` runs a tool call (Bash) where its folder
// is, judged at the stricter of this computer's level and the call's.
//
// Methods served (`peer` role). Those marked * are lane J's additions, requested of lane B for the protocol:
//   tree.stat (+ `noFollow`*, echoed), tree.read (+ `noFollow`*, echoed), tree.write (+ `executable`*), tree.list, tree.remove, tree.move, tree.glob,
//   tree.grep (+ `ignoreCase`*), tree.mkdir* (+ `exact`), tree.readlink*, tree.symlink*, tree.watch*, tree.unwatch*,
//   tree 1.2 for a mount: tree.writeAt, tree.create, tree.setattr, `replace` on tree.move,
//   tree 1.5: tree.patch (several files, all or none),
//   tree.grant, tree.ungrant, tree.renew (a background job's grant kept past the 15-minute cap, `mount-grants.ts`),
//   tool.run, tool.follow (a background command whose link was lost, `kept-commands.ts`), tool.cancel (+ `session`*); every one with the calling computer's fencing token (`fence`, `fencing.ts`)
// Notifications sent: `tree.changed`* (a watch's changes), `tool_output` (a running call's output, + `session`*).
//
// Bulk calls (reads, writes, glob, grep, and the direct path's transfers) run at most `BULK_PER_DEVICE` at once per
// calling computer, with a short queue behind them, so one computer's burst can't fill this one's memory or disk
// (review minor 5, check 2's N3); one write carries at most `TREE_IO_MAX`. A running call is known by its device, session and call id (minor 7).
import { lstat, readdir, realpath } from "node:fs/promises";
import { basename, join, posix } from "node:path";
import { z } from "zod";
import {
  COMPUTERS_METHODS, FencingToken, Level, SessionId, SignedCardAnswer, TreePath,
  type Caller, type FileStat,
} from "@waifucave/moss-protocol";
import { strictestLevel, type AnswerDevices, type AnswerLedger, type CallCardRenderer } from "../contracts/approval-broker";
import type { Clock } from "../contracts/clock";
import { ContractError, type Unsubscribe } from "../contracts/common";
import type { LinkTransport } from "../contracts/link-transport";
import type { TreeChange } from "../contracts/tree";
import { checkNoFollow } from "../contracts/tree";
import { TREE_IO_MAX, type HolderCall, type LocalHolder } from "./holder";
import type { TreeChangedNotice } from "./remote";
import { judgePeer, needsAnswer, reviewerFor, type PeerPass, type PeerReviewer } from "./judge";
import { judgeOpenPeer, shellRefusal } from "./peer-open";
import { type CommandShell, harmlessHere } from "../approvals/harmless-command";
import { gitBashInstalled } from "../fence/git-bash";
import type { PersonReadRules } from "../fence/person-reads";
import { fencedReadOnlyCommand } from "../approvals/bot-check";
import type { ToolSettingAnswer } from "../approvals/tool-permissions";
import { pathKey } from "../fence/fold";
import type { PeerFolderDecision, PeerPassBy } from "../fence/peer-floor";
import { checkActFence, type ActFence } from "./fencing";
import type { StdinPort } from "../fence/spawn";
import { point } from "../loop-watch";
import { mountTrace, mountTraceOn } from "../mount/trace";
import { KeptCommand, type KeptTimes } from "./kept-commands";
import { TOOL_INPUT_CLOSED, ToolInput } from "./tool-input";
import { TOOL_INPUT_MAX_BYTES } from "@waifucave/moss-protocol";

const M = COMPUTERS_METHODS;
const Actor = { actor: SessionActor.optional() };
const Via = { ...Actor, session: SessionId.optional(), level: Level.optional(), asked: M.treeRead.params.shape.asked, answer: SignedCardAnswer.optional(), fence: FencingToken.optional(), grant: z.string().min(1).max(64).optional() };
const Fence = { fence: FencingToken.optional() };

/** What each served method takes: lane B's params, with lane J's additions marked in the header. */
export const TREE_PEER_PARAMS = {
  "tree.stat": M.treeStat.params.extend(Actor).extend({ noFollow: z.boolean().optional() }),
  "tree.read": M.treeRead.params.extend(Actor).extend({ noFollow: z.boolean().optional() }),
  "tree.write": M.treeWrite.params.extend(Actor).extend({ executable: z.boolean().optional() }),
  "tree.list": M.treeList.params.extend(Actor),
  "tree.remove": M.treeRemove.params.extend(Actor),
  "tree.move": M.treeMove.params.extend(Actor),
  "tree.patch": M.treePatch.params.safeExtend(Actor),
  "tree.writeAt": M.treeWriteAt.params.extend(Actor),
  "tree.create": M.treeCreate.params.extend(Actor),
  "tree.setattr": M.treeSetattr.params.extend(Actor),
  "tree.walk": M.treeWalk.params.extend(Actor),
  "tree.grant": M.treeGrant.params.safeExtend(Actor),
  "tree.ungrant": M.treeUngrant.params.extend(Actor),
  "tree.renew": M.treeRenew.params.extend(Actor),
  "tree.glob": M.treeGlob.params.extend(Actor),
  "tree.grep": M.treeGrep.params.extend(Actor).extend({ ignoreCase: z.boolean().optional() }),
  "tree.mkdir": z.object({ ...Via, path: TreePath, exact: z.boolean().optional() }),
  "tree.readlink": z.object({ ...Via, path: TreePath }),
  "tree.symlink": z.object({ ...Via, path: TreePath, target: z.string().min(1).max(4096) }),
  "tree.watch": z.object({ ...Via, path: TreePath }),
  "tree.unwatch": z.object({ watchId: z.string().min(1).max(128), ...Fence }),
  // `images: "inline"` (optional; an older computer never sends it): an MCP result's pictures come back as pictures too.
  // `pages`: who asked can be shown a tool's page, so its server is told (`mcp-apps/window-words.ts`).
  "tool.run": M.toolRun.params.extend(Actor).extend(Fence).extend({ images: z.literal("inline").optional(), pages: z.literal(true).optional() }),
  "tool.input": M.toolInput.params.extend(Fence),
  "tool.follow": M.toolFollow.params.extend(Fence),
  "tool.cancel": M.toolCancel.params.extend({ session: SessionId.optional(), ...Fence }),
} as const;

/** Bulk calls one computer runs here at once, and how many more may wait. */
export const BULK_PER_DEVICE = 4;
const BULK_QUEUE = 32;
const BULK_METHODS = new Set(["tree.read", "tree.write", "tree.patch", "tree.writeAt", "tree.walk", "tree.glob", "tree.grep"]);
/** The longest base64 text one write may carry. */
const WRITE_BASE64_MAX = Math.ceil(TREE_IO_MAX / 3) * 4;

/** One tool call to run here: Bash, in a folder of this computer's tree. */
export interface ToolRunContext {
  /** Who it is for: always a peer here (review N2). */
  as: Caller;
  session: string;
  callId: string;
  /** The folder it runs in: its real path, already resolved and fenced, and its tree path. */
  cwd: string;
  treeCwd: string;
  signal: AbortSignal;
  /** Output as it comes; it streams to the calling computer as `tool_output`. */
  output(chunk: string, stream: "stdout" | "stderr"): void;
  /** Present when the call asked for `stdin: true`: where the command's stdin writer goes (`fence/spawn.ts`). */
  stdin?: StdinPort;
  /** The call asked for `background: true`: it runs under no default timeout. */
  background?: boolean;
  /** What the folder it runs in gets (step 3b, `peerFolder`): write access, or none with why (the tool result says
   *  it). Absent: none, as before. */
  write?: { folder: string } | { why?: string };
  /** The level the call was let through at (the stricter of both computers'): what the folder it runs in holds of a `.git` follows it. */
  level?: Level;
  /** That level has no sandbox here (`peer-open.ts`): the command runs as the person's own. */
  open?: boolean;
}

/** What runs a tool call on this computer. In the daemon it is the runtime's own Bash under this computer's sandbox
 *  (lanes A and C); tests give a plain one. There is no default: nothing here runs a command unsandboxed. */
export interface ToolExecutor {
  run(tool: string, input: unknown, ctx: ToolRunContext): Promise<{ output: unknown; isError: boolean }>;
  /** What the folder a peer's command runs in gets here (fence/peer-floor.ts `peerFolderFor`); absent, none. */
  peerFolder?(o: { holder: string; folder: string; by: PeerPassBy; level: PeerPass["level"]; readOnly: boolean; verdict?: "safe" | "risky" | "unavailable" }): PeerFolderDecision;
}

/** What a Bash call's input says, for the holder: its command, and the folder it runs in. */
export const BashInput = z.object({
  command: z.string().min(1).max(100_000),
  /** A folder of the tree on this computer. */
  cwd: TreePath,
  timeoutMs: z.number().int().positive().max(24 * 3600 * 1000).optional(),
  /** Keep the command's stdin open for `tool.input` (an older holder ignores it). */
  stdin: z.boolean().optional(),
  /** No default timeout: it runs until it ends, is cancelled, or the link to its caller drops (an older holder runs it
   *  under its default timeout). */
  background: z.boolean().optional(),
  /** With `background`: a lost link doesn't end it (`kept-commands.ts`). Asked only of a holder whose hello names it. */
  keep: z.boolean().optional(),
  /** The call's own shell choice: PowerShell on a Windows environment (the holder refuses it elsewhere; an older
   *  holder ignores it and runs its default). */
  shell: z.enum(["bash", "powershell"]).optional(),
}).passthrough();


export interface TreeServiceOptions {
  /** Test builds only (the acceptance's slow-holder row): how long to wait before answering each call, read per call. */
  answerDelay?: () => number;
  /** This computer's guard for the fencing token on every call asked of it (`fencing.ts`). */
  fence?: ActFence;
  transport: LinkTransport;
  holder: LocalHolder;
  clock: Pick<Clock, "now">;
  /** Whether `device` may call at all: a paired computer, not revoked. */
  mayCall: (device: string) => boolean;
  /** This computer's level, which a peer's tool call is judged at. */
  level?: (actor?: SessionActor) => Level | undefined;
  answers?: { devices: AnswerDevices; ledger: AnswerLedger; render: CallCardRenderer };
  tools?: ToolExecutor;
  /** The per-computer bulk slots, shared with the direct path's transfers (`transfer.ts`). */
  bulk?: BulkSlots;
  /** Another computer's MCP call on this computer's host (`tool.run` with an `mcp__` tool; `McpRouter.serveHere`). */
  mcp?: (call: { tool: string; input: unknown; as: Caller; session: string; callId: string; signal: AbortSignal; images?: "inline"; pages?: true }) => Promise<{ output: unknown; isError: boolean }>;
  /** The person's choice for an MCP tool on THIS computer (Settings, Tools), for another computer's call of it (`run_tool`, a tool
   *  that follows an attached session) as for this computer's own: Always block refuses it, Always allow runs it with no card, and
   *  a connector's Ask needs the person's answer with no reviewer first. */
  mcpSetting?: (tool: string) => ToolSettingAnswer | undefined;
  /** Whether another computer's call of a tool here needs no card of its own, because the tool asks the person itself, app by app, and
   *  that computer shows those questions (approvals/app-access-link.ts). Told each call's level, the stricter of the two. */
  mcpPerApp?: (call: { tool: string; device: string; session: string; level: Level }) => boolean;
  /** This computer's reviewer for a peer's command at `ask-risky` (R1). */
  reviewer?: PeerReviewer;
  /** This environment's person's own read rules: a command that names a place they keep from bots is never plainly harmless. */
  personReads?: () => PersonReadRules | undefined;
  /** Tests shorten how long a kept command waits for its caller. */
  keptTimes?: KeptTimes;
}

interface Running {
  device: string;
  session: string;
  callId: string;
  abort: AbortController;
  /** The command's input, when it was started with `stdin: true`. */
  input?: ToolInput;
  /** Started with `keep: true`: it outlives its link, and stays here a while after its end. */
  kept?: KeptCommand;
}

/** Per-device slots for bulk calls. */
export class BulkSlots {
  readonly #running = new Map<string, number>();
  readonly #waiting = new Map<string, (() => void)[]>();

  async run<T>(device: string, fn: () => Promise<T>): Promise<T> {
    if ((this.#running.get(device) ?? 0) >= BULK_PER_DEVICE) {
      const q = this.#waiting.get(device) ?? [];
      if (q.length >= BULK_QUEUE) throw new ContractError("refused", "too many file calls from your environment at once; try again shortly");
      await new Promise<void>((resolve) => {
        q.push(resolve);
        this.#waiting.set(device, q);
      });
    } else {
      this.#running.set(device, (this.#running.get(device) ?? 0) + 1);
    }
    try {
      return await fn();
    } finally {
      const next = this.#waiting.get(device)?.shift();
      if (next) next(); // the slot passes on
      else {
        const n = (this.#running.get(device) ?? 1) - 1;
        if (n <= 0) this.#running.delete(device);
        else this.#running.set(device, n);
      }
    }
  }
}

export class TreeService {
  readonly #o: TreeServiceOptions;
  readonly #off: Unsubscribe[] = [];
  readonly #running = new Map<string, Running>();
  readonly #bulk: BulkSlots;
  /** Watches served, by id, with the device that holds each. */
  readonly #watches = new Map<string, { device: string; stop: Unsubscribe }>();
  #watchSeq = 0;
  /** The callers whose link went down and isn't up again. */
  readonly #down = new Set<string>();

  constructor(opts: TreeServiceOptions) {
    this.#o = opts;
    this.#bulk = opts.bulk ?? new BulkSlots();
    const t = opts.transport;
    const serve = <K extends keyof typeof TREE_PEER_PARAMS>(method: K, fn: (p: z.infer<(typeof TREE_PEER_PARAMS)[K]>, call: HolderCall, from: string) => unknown) => {
      this.#off.push(t.handle(method, async (raw, from) => {
        if (!opts.mayCall(from)) throw new ContractError("refused", "this environment isn't paired with yours");
        const p0 = mountTraceOn ? performance.now() : 0;
        const parsed = TREE_PEER_PARAMS[method].safeParse(raw);
        const schemaMs = mountTraceOn ? performance.now() - p0 : 0;
        if (!parsed.success) throw new ContractError("invalid", `${method}: ${parsed.error.issues[0]?.message ?? "bad params"}`);
        // The calling computer's fencing token, against this computer's own lease (`fencing.ts`).
        checkActFence(opts.fence, (parsed.data as { fence?: unknown }).fence, method, from);
        const p = parsed.data as { actor?: SessionActor; session?: string; level?: Level; answer?: z.infer<typeof SignedCardAnswer>; grant?: string; asked?: string };
        // The receiver stamps who the call is for (review N2): a peer, for the session it names, never the user.
        const as: Caller = { kind: "peer", device: from, ...(p.session === undefined ? {} : { sessionId: p.session }) };
        const call: HolderCall = {
          as, ...(p.session && p.actor ? { actor: p.actor } : {}), ...(p.level === undefined ? {} : { level: p.level }), ...(p.answer === undefined ? {} : { answer: p.answer }), ...(p.asked === undefined ? {} : { asked: p.asked }),
          // A mount's change rides its write grant; never on the grant call itself (that is what settles one).
          ...(p.grant === undefined || method === "tree.ungrant" || method === "tree.renew" ? {} : { grant: p.grant }),
        };
        if (opts.holder.settling !== undefined) await opts.holder.settling;
        const delay = opts.answerDelay?.() ?? 0;
        const t0 = Date.now();
        if (delay > 0) await new Promise((r) => setTimeout(r, delay));
        if (!mountTraceOn) {
          if (BULK_METHODS.has(method)) return this.#bulk.run(from, async () => fn(parsed.data as never, call, from));
          return fn(parsed.data as never, call, from);
        }
        let slotAt = Date.now();
        const s0 = performance.now();
        let slotP = s0;
        try {
          const r = BULK_METHODS.has(method)
            ? await this.#bulk.run(from, async () => { slotAt = Date.now(); slotP = performance.now(); return fn(parsed.data as never, call, from); })
            : await fn(parsed.data as never, call, from);
          mountTrace(`holder ${method}: delay ${delay} ms, slot after ${slotAt - t0} ms, answered after ${Date.now() - t0} ms`);
          // A live folder's write on this side (ms): the params' schema, the wait for a bulk slot, the handler whole.
          if (method === "tree.writeAt") mountTrace(`split linkIn: schema ${schemaMs.toFixed(3)}, slot ${(slotP - s0).toFixed(3)}, handler ${(performance.now() - slotP).toFixed(3)}`);
          return r;
        } catch (e) {
          mountTrace(`holder ${method}: delay ${delay} ms, slot after ${slotAt - t0} ms, refused after ${Date.now() - t0} ms: ${e instanceof ContractError ? e.code : "error"}`);
          throw e;
        }
      }));
    };
    const h = opts.holder;
    /** What a file grant's temp is now: its device, inode, change time and size. A file remade at its path (ext4 gives a
     *  freed inode number straight back) or changed after the writer's last write differs, and is never removed as it. */
    const identOf = async (real: string): Promise<string | undefined> => {
      const st = await lstat(real, { bigint: true }).catch(() => undefined);
      return st?.isFile() ? `${st.dev}:${st.ino}:${st.ctimeNs}:${st.size}` : undefined;
    };
    /** After a change to a file grant's temp under it (create, a piece, a cut): what it is now, recorded. */
    const changed = async (call: HolderCall, path: string, create: boolean) => {
      const temp = call.grant === undefined ? undefined : h.mountGrants.tempOf(call.grant, basename(path));
      if (temp === undefined) return;
      const ident = await identOf(temp);
      if (ident !== undefined) h.mountGrants.recordTemp(call.grant!, temp, ident, create);
    };
    /** A file grant's temp moved over its file or removed: nothing of it is left to clean up. */
    const settled = (call: HolderCall, path: string) => {
      const temp = call.grant === undefined ? undefined : h.mountGrants.tempOf(call.grant, basename(path));
      if (temp !== undefined) h.mountGrants.settleTemp(call.grant!, temp);
    };
    // A file grant's leftover temp (its write gone with its link): removed through this holder, as that computer's change
    // under a grant for it alone, only while it is still the regular file that was made.
    h.mountGrants.useRemover(async (g, real, ident) => {
      // A missed update (`changed`) only keeps the file.
      if ((await identOf(real)) !== ident) return;
      const once = h.mountGrants.add({ device: g.device, session: g.session, real: g.real, folder: g.folder, level: g.level, ...(g.file === undefined ? {} : { file: g.file }) }, undefined, { adopt: false });
      const as: Caller = { kind: "peer", device: g.device, ...(g.session === undefined ? {} : { sessionId: g.session }) };
      try {
        await h.remove(`${posix.dirname(g.folder)}/${basename(real)}`, { as, grant: once.id, kind: "file" });
      } finally {
        h.mountGrants.end(once.id, g.device).catch(() => {});
      }
    });
    // A `noFollow` answer says so (`noFollow: true`): the calling computer refuses one that doesn't, from a computer
    // whose build dropped the flag and followed links (#225's review).
    const echo = (p: { noFollow?: boolean | undefined }) => (p.noFollow ? { noFollow: true as const } : {});
    // A value other than true or false is refused, never read as false (#234's check 2).
    serve("tree.stat", async (p, call) => (checkNoFollow(p), { stat: await h.stat(p.path, { ...call, ...(p.noFollow ? { noFollow: true } : {}) }), ...echo(p) }));
    serve("tree.read", async (p, call) => (checkNoFollow(p), {
      ...(await h.read(p.path, {
        ...call, ...(p.noFollow ? { noFollow: true } : {}), ...(p.encoding === undefined ? {} : { encoding: p.encoding }),
        ...(p.offset === undefined ? {} : { offset: p.offset }), ...(p.length === undefined ? {} : { length: p.length }),
      })),
      ...echo(p),
    }));
    serve("tree.write", async (p, call) => {
      if (p.data.encoding === "base64" ? p.data.data.length > WRITE_BASE64_MAX : p.data.text.length > TREE_IO_MAX) {
        throw new ContractError("invalid", `${p.path}: a write carries at most ${TREE_IO_MAX} bytes`);
      }
      await h.write(p.path, p.data, { ...call, ...(p.executable === undefined ? {} : { executable: p.executable }), ...(p.was === undefined ? {} : { was: p.was }) });
      return { ok: true };
    });
    serve("tree.list", async (p, call) => ({ entries: await h.list(p.path, call) satisfies FileStat[] }));
    serve("tree.remove", async (p, call) => {
      await h.remove(p.path, { ...call, ...(p.recursive === undefined ? {} : { recursive: p.recursive }), ...(p.kind === undefined ? {} : { kind: p.kind }) });
      settled(call, p.path);
      return { ok: true };
    });
    serve("tree.move", async (p, call) => {
      await h.move(p.from, p.to, { ...call, ...(p.replace === true ? { replace: true } : {}) });
      settled(call, p.from);
      return { ok: true };
    });
    serve("tree.patch", (p, call) => h.patch(p.changes, call));
    // Tree 1.2, for a mount (`mount.ts`).
    serve("tree.writeAt", async (p, call) => {
      if (p.data.encoding === "base64" ? p.data.data.length > WRITE_BASE64_MAX : p.data.text.length > TREE_IO_MAX) {
        throw new ContractError("invalid", `${p.path}: a write carries at most ${TREE_IO_MAX} bytes`);
      }
      const stat = await h.writeAt(p.path, p.offset, p.data, call);
      if ((p.data.encoding === "base64" ? p.data.data : p.data.text) !== "") await changed(call, p.path, false);
      return { stat };
    });
    serve("tree.grant", (p, call, from) => this.#grant(p, call, from));
    // The write's end: a file grant's temps still there, and those it left when its link dropped, are removed now.
    serve("tree.ungrant", async (p, _call, from) => (await h.mountGrants.end(p.grant, from), { ok: true }));
    // A background job of the grant's command still runs on the calling computer: the same grant, its expiry moved to
    // now plus the cap, for the device and session it was given to; nothing judged, nothing widened (`MountGrants.renew`).
    serve("tree.renew", (p, call) => ({ expiresAt: h.mountGrants.renew(p.grant, call.as) }));
    serve("tree.walk", (p, call) => h.walk(p.path, {
      ...call, ...(p.depth === undefined ? {} : { depth: p.depth }), ...(p.cookie === undefined ? {} : { cookie: p.cookie }),
      ...(p.limit === undefined ? {} : { limit: p.limit }), ...(p.inlineMax === undefined ? {} : { inlineMax: p.inlineMax }),
    }));
    serve("tree.create", async (p, call) => {
      const stat = await h.create(p.path, { ...call, exclusive: p.exclusive, ...(p.executable === undefined ? {} : { executable: p.executable }) });
      // A pieced write's temp under its file grant: recorded with what it is, so one its write leaves is removed later.
      await changed(call, p.path, true);
      return { stat };
    });
    serve("tree.setattr", async (p, call) => {
      const stat = await h.setattr(p.path, {
        ...call, ...(p.size === undefined ? {} : { size: p.size }), ...(p.mtime === undefined ? {} : { mtime: p.mtime }),
        ...(p.atime === undefined ? {} : { atime: p.atime }), ...(p.executable === undefined ? {} : { executable: p.executable }),
      });
      await changed(call, p.path, false);
      return { stat };
    });
    serve("tree.glob", (p, call) => h.glob(p.pattern, { ...call, cwd: p.cwd, ...(p.limit === undefined ? {} : { limit: p.limit }) }));
    serve("tree.grep", (p, call) => h.grep(p.pattern, {
      ...call, cwd: p.cwd, ...(p.glob === undefined ? {} : { glob: p.glob }),
      ...(p.ignoreCase === undefined ? {} : { ignoreCase: p.ignoreCase }), ...(p.limit === undefined ? {} : { limit: p.limit }),
    }));
    serve("tree.mkdir", async (p, call) => {
      await h.mkdir(p.path, { ...call, ...(p.exact === true ? { exact: true } : {}) });
      return { ok: true };
    });
    serve("tree.readlink", async (p, call) => ({ target: await h.readlink(p.path, call) }));
    serve("tree.symlink", async (p, call) => {
      await h.symlink(p.path, p.target, call);
      return { ok: true };
    });
    serve("tree.watch", async (p, call, from) => {
      const watchId = `w_${++this.#watchSeq}`;
      const send = (n: TreeChangedNotice) => {
        void t.connect(from).then((link) => link.notify("tree.changed", n, { priority: "control" }), () => {});
      };
      const stop = await h.watch(p.path, call, (e) => send(e.type === "resync" ? { watchId, resync: true } : { watchId, paths: e.paths }));
      this.#watches.set(watchId, { device: from, stop });
      return { watchId };
    });
    serve("tree.unwatch", (p, _call, from) => {
      const w = this.#watches.get(p.watchId);
      if (w && w.device === from) {
        w.stop();
        this.#watches.delete(p.watchId);
      }
      return { ok: true };
    });
    serve("tool.run", (p, call, from) => this.#run(p, call, from));
    serve("tool.input", async (p, _call, from) => {
      // Only the computer and session that started the call: its key holds both, so another session's or computer's call
      // id, a call that ended and one that never was all refuse with the same line.
      const r = this.#running.get(runKey(from, p.session, p.callId));
      if (r === undefined || !r.input?.open) throw new ContractError("refused", TOOL_INPUT_CLOSED);
      const bytes = Buffer.from(p.data, "base64");
      if (bytes.length > TOOL_INPUT_MAX_BYTES) throw new ContractError("invalid", `tool.input carries at most ${TOOL_INPUT_MAX_BYTES} bytes; send it in pieces`);
      if (bytes.length > 0) await r.input.write(bytes);
      if (p.eof === true) r.input.eof();
      return { ok: true };
    });
    serve("tool.follow", (p, _call, from) => this.#running.get(runKey(from, p.session, p.callId))?.kept?.read(p.next) ?? { known: false });
    serve("tool.cancel", (p, _call, from) => {
      // By device, session and call id; a cancel that names no session reaches the call only when it is the one.
      if (p.session !== undefined) this.#running.get(runKey(from, p.session, p.callId))?.abort.abort();
      else {
        const mine = [...this.#running.values()].filter((r) => r.device === from && r.callId === p.callId);
        if (mine.length === 1) mine[0]!.abort.abort();
      }
      return { ok: true };
    });
    // A link that goes down takes its watches with it; the caller subscribes again when it comes back.
    this.#off.push(t.watch((view) => {
      // (A view is told for other changes too: only a link that went down or came back is one here.)
      if (view.up !== this.#down.has(view.peer)) { if (view.up) return; } else {
        if (view.up) this.#down.delete(view.peer);
        else this.#down.add(view.peer);
        for (const r of this.#running.values()) if (r.device === view.peer) r.kept?.wait();
      }
      if (view.up) return;
      // A link that goes down takes its mounts' write grants with it.
      h.mountGrants.dropDevice(view.peer);
      // Its commands end with the link: nothing is left running for a caller that can no longer hear it or send it input. But one it asked to keep.
      for (const r of this.#running.values()) if (r.device === view.peer && r.kept === undefined) r.abort.abort();
      h.closeKept(view.peer);
      for (const [id, w] of this.#watches) {
        if (w.device !== view.peer) continue;
        w.stop();
        this.#watches.delete(id);
      }
    }));
  }

  /** How many tool calls and watches are running here, for tests. */
  get counts(): { running: number; watches: number } {
    return { running: [...this.#running.values()].filter((r) => r.kept?.ended !== true).length, watches: this.#watches.size };
  }

  close(): void {
    for (const off of this.#off.splice(0)) off();
    for (const r of this.#running.values()) { r.abort.abort(); r.kept?.close(); }
    for (const w of this.#watches.values()) w.stop();
    this.#watches.clear();
    this.#o.holder.closeKept();
  }

  async #run(p: z.infer<(typeof TREE_PEER_PARAMS)["tool.run"]>, call: HolderCall, from: string): Promise<{ output: unknown; isError: boolean }> {
    if (p.tool.startsWith("mcp__")) return this.#runMcp(p, call, from);
    const tools = this.#o.tools;
    if (!tools) throw new ContractError("refused", "this environment runs no tool calls for others");
    if (p.tool !== "Bash") throw new ContractError("not_installed", `${p.tool} doesn't run on another environment yet`);
    const input = BashInput.safeParse(p.input);
    if (!input.success) throw new ContractError("invalid", `Bash: ${input.error.issues[0]?.message ?? "bad input"}`);
    // Where it runs: a folder of this computer's tree, fenced as the peer.
    const cwd = await this.#o.holder.realFolder(input.data.cwd, call);
    // The bot check's own read-only rule (a local bot's `ls` asks nothing at ask for risky actions): on the command
    // alone and the shell it runs in (PowerShell's own rule for `shell: "powershell"`, else Bash's), never on anything
    // else the caller sent.
    const open = tools.peerFolder === undefined ? undefined : this.#o.holder.openLevel(call);
    // Before anybody is asked about a command that can't run here.
    const noShell = open === undefined ? undefined : shellRefusal(input.data.shell, this.#o.holder.os);
    if (noShell !== undefined) return { output: { error: noShell }, isError: true };
    const readOnly = open === undefined && fencedReadOnlyCommand(input.data.shell === "powershell" ? "PowerShell" : "Bash", { command: input.data.command });
    const pass = open === undefined ? await this.#judge(p, call, readOnly) : await this.#judgeOpen(open, call, "tool.run", toolCallBinding(p.tool, p.input), input.data.command, cwd, input.data.shell ?? await this.#shellUnsaid());
    const write = open === undefined ? await this.#folder(p, call, pass, cwd, readOnly, tools) : undefined;
    const key = runKey(from, p.session, p.callId);
    if (this.#running.has(key)) throw new ContractError("conflict", `the call ${p.callId} is already running`);
    const abort = new AbortController();
    const pipe = input.data.stdin === true ? new ToolInput() : undefined;
    const entry: Running = { device: from, session: p.session, callId: p.callId, abort, ...(pipe === undefined ? {} : { input: pipe }) };
    const kept = input.data.keep !== true || input.data.background !== true ? undefined : new KeptCommand({
      ...this.#o.keptTimes, up: () => !this.#down.has(from), paired: () => this.#o.mayCall(from),
      drop: () => {
        abort.abort();
        if (this.#running.get(key) === entry) this.#running.delete(key);
      },
    });
    if (kept !== undefined) entry.kept = kept;
    this.#running.set(key, entry);
    // (The link may have dropped while the call was judged.)
    if (this.#down.has(from)) { if (kept === undefined) abort.abort(); else kept.wait(); }
    const t = this.#o.transport;
    let link: Awaited<ReturnType<LinkTransport["connect"]>> | null = null;
    t.connect(from).then((l) => (link = l), () => {});
    try {
      const answer = await tools.run(p.tool, input.data, {
        as: call.as, session: p.session, callId: p.callId, cwd, treeCwd: input.data.cwd, signal: abort.signal,
        ...(write === undefined ? {} : { write }),
        ...(pipe === undefined ? {} : { stdin: pipe }),
        ...(input.data.background === true ? { background: true } : {}),
        level: pass.level, ...(open === undefined ? {} : { open: true }),
        output: (chunk, stream) => {
          const n = kept?.push(chunk, stream);
          const send = (l: NonNullable<typeof link>) => l.notify("tool_output", { session: p.session, callId: p.callId, chunk, stream, ...(n === undefined ? {} : { n }) }, { priority: "tokens" });
          if (link) send(link);
          else void t.connect(from).then((l) => { link = l; send(l); }, () => {});
        },
      });
      kept?.end(answer);
      return answer;
    } catch (e) {
      kept?.end({ output: { error: e instanceof Error ? e.message : String(e) }, isError: true });
      throw e;
    } finally {
      pipe?.ended();
      // A kept one stays for a caller that didn't get this answer; it goes by itself (`KeptCommand.wait`).
      if (kept === undefined) this.#running.delete(key);
    }
  }

  /** An MCP call from another computer: judged as a command (R1), then run on this computer's host. */
  async #runMcp(p: z.infer<(typeof TREE_PEER_PARAMS)["tool.run"]>, call: HolderCall, from: string): Promise<{ output: unknown; isError: boolean }> {
    const mcp = this.#o.mcp;
    if (!mcp) throw new ContractError("not_installed", `${this.#o.holder.name} runs no MCP tools for others`);
    // The person's choice for this tool here (Settings, Tools), as this computer's own sessions meet it: Always block refuses it
    // with no card, Always allow runs it with none; Ask is judged at the level, a connector's without the reviewer.
    const set = this.#o.mcpSetting?.(p.tool);
    if (set?.setting === "deny") throw new ContractError("refused", set.message);
    // Told in any case: at read-only such a tool still only looks.
    const perApp = this.#o.mcpPerApp?.({ tool: p.tool, device: from, session: p.session, level: strictestLevel([holderLevel(call.as, this.#o.level?.(call.actor), call.actor), p.level])! }) === true;
    if (set?.setting !== "allow" && !perApp) await this.#judge(p, call, false, set?.setting === "ask");
    const key = runKey(from, p.session, p.callId);
    if (this.#running.has(key)) throw new ContractError("conflict", `the call ${p.callId} is already running`);
    const abort = new AbortController();
    this.#running.set(key, { device: from, session: p.session, callId: p.callId, abort });
    try {
      return await mcp({ tool: p.tool, input: p.input, as: call.as, session: p.session, callId: p.callId, signal: abort.signal, ...(p.images === undefined ? {} : { images: p.images }), ...(p.pages === undefined ? {} : { pages: p.pages }) });
    } finally {
      this.#running.delete(key);
    }
  }

  /** A peer's tool call, at the stricter of this computer's level and the call's (`judge.ts`, R1): the reviewer
   *  passes what isn't risky at `ask-risky`; the rest needs the user's answer bound to `tool.run` with its tool and
   *  input. */
  async #judge(p: z.infer<(typeof TREE_PEER_PARAMS)["tool.run"]>, call: HolderCall, readOnly = false, asksPerson = false): Promise<PeerPass> {
    return judgePeer({
      computer: this.#o.holder.name, ownLevel: this.#o.level?.(call.actor), actor: call.actor, callLevel: p.level, effect: "execute",
      method: "tool.run", params: toolCallBinding(p.tool, p.input), as: call.as, now: this.#o.clock.now(),
      ...(call.answer ? { answer: call.answer } : {}), ...(this.#o.reviewer && !asksPerson ? { reviewer: reviewerFor(this.#o.reviewer, call) } : {}),
      ...(this.#o.answers ? { answers: this.#o.answers } : {}), readOnly,
    });
  }

  /** The shell of a command that names none: this environment's own, on Windows Git Bash, and PowerShell where there is none (`fence/win-fenced.ts`). */
  async #shellUnsaid(): Promise<CommandShell> {
    if (this.#o.holder.os !== "windows") return "bash";
    return await gitBashInstalled(this.#o.holder.peerFloor.mossHome).catch(() => false) ? "bash" : "powershell";
  }

  /** A session's command where the level here has no sandbox (`peer-open.ts`). */
  async #judgeOpen(level: Level, call: HolderCall, method: string, params: unknown, command: string, cwd?: string, shell: CommandShell = "bash"): Promise<PeerPass> {
    const { userHome, mossHome, os } = this.#o.holder.peerFloor;
    const real = (p: string) => realpath(p).catch(() => p);
    const review = this.#o.reviewer === undefined ? undefined : reviewerFor(this.#o.reviewer, call);
    const harmless = level !== "automatic" && cwd !== undefined && harmlessHere(command, { shell, cwd, roots: [], userHome: await real(userHome), mossHome: await real(mossHome), os, reads: this.#o.personReads });
    return judgeOpenPeer(level, harmless, {
      computer: this.#o.holder.name, method, params, as: call.as, now: this.#o.clock.now(),
      ...(call.answer ? { answer: call.answer } : {}), ...(this.#o.answers ? { answers: this.#o.answers } : {}),
      ...(review === undefined ? {} : { reviewer: (c) => review({ ...c, open: cwd === undefined ? {} : { cwd } }) }),
    });
  }

  /** A mount's write grants (`mount-grants.ts`, tree 1.3): one command's folders on this computer judged ONCE together
   *  (one card naming them all, one answer), as this command running in each folder here would be (`tool.run` at the
   *  stricter level, then `peerFolderFor` on each folder), each grant bound to the caller's device and session. A folder
   *  the command wouldn't be let write gets no grant; with none let, the call is refused. */
  async #grant(p: z.infer<(typeof TREE_PEER_PARAMS)["tree.grant"]>, call: HolderCall, from: string): Promise<{ grants: { grant: string; folder: string; expiresAt: number }[] }> {
    if (p.file !== undefined) return this.#fileGrant(p.file, p.createDirs === true, p, call, from);
    if (p.folders === undefined || p.command === undefined) throw new ContractError("invalid", "a grant is for a command's folders or for one file's write");
    const folders = p.folders, command = p.command;
    if (call.as.kind !== "peer" || call.as.sessionId === undefined || p.session === undefined) throw new ContractError("invalid", "a write grant is for one session's command");
    if (p.level === undefined) throw new ContractError("invalid", "a peer's grant says its level");
    if (p.grant !== undefined) throw new ContractError("invalid", "a grant isn't asked under another grant");
    const tools = this.#o.tools;
    if (tools?.peerFolder === undefined) throw new ContractError("refused", "this environment gives no write grants to other environments' commands");
    const holder = this.#o.holder.name;
    const reals: string[] = [];
    point("live folder grant: resolving folders");
    for (const folder of folders) reals.push(await this.#o.holder.realFolder(folder, call));
    point("live folder grant: folders resolved");
    // Repeated or nested, judged on the folders themselves: their real paths (a link resolved), compared as this disk
    // compares names (`Proj` is `proj` where the volume folds case).
    const keys = reals.map((r) => pathKey(r, this.#o.holder.os));
    const sep = this.#o.holder.os === "windows" ? "\\" : "/";
    if (new Set(keys).size !== keys.length || keys.some((a) => keys.some((b) => a !== b && a.startsWith(b.endsWith(sep) ? b : `${b}${sep}`)))) {
      throw new ContractError("invalid", "a grant's folders repeat or one is inside another");
    }
    if (fencedReadOnlyCommand("Bash", { command: command })) {
      throw new ContractError("refused", "a read-only command needs no write grant", { reason: "read_only" });
    }
    const params = { folders: folders, command: command };
    point(call.answer ? "live folder grant: checking answer" : "live folder grant: judging request");
    const open = this.#o.holder.openLevel(call);
    const pass = open !== undefined ? await this.#judgeOpen(open, call, "tree.grant", params, command) : await judgePeer({
      computer: holder, ownLevel: this.#o.level?.(call.actor), actor: call.actor, callLevel: p.level, effect: "execute",
      method: "tree.grant", params, as: call.as, now: this.#o.clock.now(),
      ...(call.answer ? { answer: call.answer } : {}), ...(this.#o.reviewer ? { reviewer: reviewerFor(this.#o.reviewer, call) } : {}),
      ...(this.#o.answers ? { answers: this.#o.answers } : {}),
    });
    let verdict: "safe" | "risky" | "unavailable" | undefined;
    if (pass.by === "level" && open === undefined) {
      try {
        verdict = this.#o.reviewer ? await reviewerFor(this.#o.reviewer, call)({ computer: holder, method: "tree.grant", params, as: call.as, effect: "execute" }) : "unavailable";
      } catch { verdict = "unavailable"; }
    }
    point("live folder grant: checking folder policy");
    const ds: PeerFolderDecision[] = reals.map((real) => open !== undefined ? { folder: real } : tools.peerFolder!({ holder, folder: real, by: pass.by, level: pass.level, readOnly: false, ...(verdict === undefined ? {} : { verdict }) }));
    // One folder that needs the person: the one card, naming every folder, and their one answer for them all.
    const ask = ds.find((d) => "ask" in d);
    if (ask !== undefined && "ask" in ask) throw needsAnswer(holder, "tree.grant", params, this.#o.answers?.render, ask.ask);
    const grants: { grant: string; folder: string; expiresAt: number }[] = [];
    let why: string | undefined;
    ds.forEach((d, i) => {
      if (!("folder" in d)) { if ("why" in d) why ??= d.why; return; }
      const g = this.#o.holder.mountGrants.add({ device: from, session: p.session!, real: d.folder, folder: folders[i]!, level: pass.level }, p.ttlMs);
      grants.push({ grant: g.id, folder: folders[i]!, expiresAt: g.expiresAt });
    });
    if (grants.length === 0) throw new ContractError("refused", why ?? `${holder} gives this command no write grant`, { reason: "not_granted" });
    point("live folder grant: ready");
    return { grants };
  }

  /** A file's write grant (tree 1.4, `mount-grants.ts`): a plugin's pieced write to `file` here, judged ONCE as a write
   *  of that file is (`LocalHolder.judge`: the level, accept edits' folders, the reviewer, or the person's signed yes
   *  to the card naming the file), then each of its calls (the temp's create, pieces, cut, the move over the file, the
   *  temp's removal) rides the grant. Refused before any card when the file has other names (hard links), as the
   *  commit's move would be; the folders on the way are made after the answer, as a write's are, under that one card. */
  async #fileGrant(file: string, createDirs: boolean, p: { level?: Level; ttlMs?: number; grant?: string }, call: HolderCall, from: string): Promise<{ grants: { grant: string; folder: string; expiresAt: number }[] }> {
    if (call.as.kind !== "peer") throw new ContractError("invalid", "a file's write grant is another environment's");
    if (p.level === undefined) throw new ContractError("invalid", "a peer's grant says its level");
    if (p.grant !== undefined) throw new ContractError("invalid", "a grant isn't asked under another grant");
    const h = this.#o.holder;
    const cut = file.lastIndexOf("/");
    const dir = file.slice(0, cut), name = file.slice(cut + 1);
    if (cut <= 0 || name === "" || name === "." || name === "..") throw new ContractError("invalid", `${file} isn't a file's path`);
    const folderReal = async (): Promise<string | undefined> => {
      try { return await h.realFolder(dir, call); } catch (e) { if (createDirs && e instanceof ContractError && e.code === "not_found") return undefined; throw e; }
    };
    const refuseLinked = async (real: string) => {
      const st = await lstat(join(real, name)).catch(() => undefined);
      if (st?.isDirectory()) throw new ContractError("invalid", `${file} is a folder`, { errno: "EISDIR" });
      if (st?.isFile() && st.nlink > 1) throw new ContractError("refused", `${file} has other names (hard links)`, { errno: "EPERM" });
    };
    let real = await folderReal();
    if (real !== undefined) await refuseLinked(real);
    // The nearest folder that is there, when the file's own isn't yet (`createDirs`).
    let base = dir;
    let baseReal: string | undefined = real;
    while (baseReal === undefined) {
      const up = base.lastIndexOf("/");
      if (up <= 0) throw new ContractError("not_found", `${dir} doesn't exist`);
      base = base.slice(0, up);
      baseReal = await h.realFolder(base, call).catch((e: unknown) => { if (e instanceof ContractError && e.code === "not_found") return undefined; throw e; });
    }
    // The write fence on the file itself, as `tree.write` meets it: a file this computer keeps from other computers'
    // writes is refused here, before any card.
    h.mayLand(join(baseReal, ...dir.slice(base.length).split("/").filter((n) => n !== ""), name), call);
    const params = createDirs ? { file, createDirs: true } : { file };
    await h.judge(call, { method: "tree.grant", params } as unknown as TreeChange, "edit", [file]);
    if (real === undefined) {
      // The folders on the way, under the answer just given: a grant for this one mkdir, from the nearest folder that is
      // there, dropped at once.
      const once = h.mountGrants.add({ device: from, session: call.as.sessionId, real: baseReal, folder: base, level: p.level });
      try { await h.mkdir(dir, { ...call, grant: once.id }); } finally { h.mountGrants.drop(once.id, from); }
      real = await h.realFolder(dir, call);
    }
    const g = h.mountGrants.add({ device: from, session: call.as.sessionId, real, folder: file, level: p.level, file: await spellings(real, name) }, p.ttlMs);
    return { grants: [{ grant: g.id, folder: file, expiresAt: g.expiresAt }] };
  }

  /** What the folder a peer's command runs in gets (step 3b): the executor's rule (`peerFolderFor`) on how the call
   *  was let through. At fully automatic, where no card is ever raised, the reviewer is asked here for it (a command
   *  that isn't read-only); one that throws is taken as unable to judge. The card for the folder is the call's own
   *  card, so the person's answer to it lets the call through as `answer`. */
  async #folder(p: z.infer<(typeof TREE_PEER_PARAMS)["tool.run"]>, call: HolderCall, pass: PeerPass, cwd: string, readOnly: boolean, tools: ToolExecutor): Promise<ToolRunContext["write"]> {
    if (tools.peerFolder === undefined || call.as.kind !== "peer") return undefined;
    const holder = this.#o.holder.name;
    const params = toolCallBinding(p.tool, p.input);
    let verdict: "safe" | "risky" | "unavailable" | undefined;
    if (pass.by === "level" && !readOnly) {
      try {
        verdict = this.#o.reviewer ? await reviewerFor(this.#o.reviewer, call)({ computer: holder, method: "tool.run", params, as: call.as, effect: "execute" }) : "unavailable";
      } catch { verdict = "unavailable"; }
    }
    const d = tools.peerFolder({ holder, folder: cwd, by: pass.by, level: pass.level, readOnly, ...(verdict === undefined ? {} : { verdict }) });
    if ("ask" in d) throw needsAnswer(holder, "tool.run", params, this.#o.answers?.render, d.ask);
    return d;
  }
}

/** The real paths a file's write grant covers for `name` in folder `real`: as asked, and where the volume folds names
 *  (case, Unicode form) and the file is there under another spelling, as the disk spells it (the same file: its device
 *  and inode), which is what the holder's own resolve gives the commit's move. */
async function spellings(real: string, name: string): Promise<string[]> {
  const asked = join(real, name);
  const st = await lstat(asked).catch(() => undefined);
  if (st === undefined) return [asked];
  const entries = await readdir(real).catch(() => [] as string[]);
  if (entries.includes(name)) return [asked];
  const fold = (n: string) => n.normalize("NFC").toLowerCase();
  for (const e of entries) {
    if (fold(e) !== fold(name)) continue;
    const other = await lstat(join(real, e)).catch(() => undefined);
    if (other !== undefined && other.ino === st.ino && other.dev === st.dev) return [join(real, e), asked];
  }
  return [asked];
}

/** A running call's key: the calling device, its session and the call id (review minor 7). */
export function runKey(device: string, session: string, callId: string): string {
  return `${device}\n${session}\n${callId}`;
}

/** What a signed answer for a peer's tool call binds: the tool and its input, nothing about the session or level. */
export function toolCallBinding(tool: string, input: unknown): { tool: string; input: unknown } {
  return { tool, input };
}

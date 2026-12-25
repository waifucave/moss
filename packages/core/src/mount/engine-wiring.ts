// THE ENGINE'S MOUNT PIECES, WIRED FOR THE DAEMON (lane XC): what the bot driver gets for the other computers' live
// folders in a bot's shell, built from the engine's one `MountManager`, the node's folder tree and the sessions the
// driver factory made. NOTHING HERE ACTS WHILE THE SWITCH IS OFF (`mountSwitchOn`, off in production on every OS):
//   * support: the switch first; only with it on (Linux) is the launcher pair looked at (`moss-mount` beside the engine,
//     root's alone, then asked `--bwrap-paths`);
//   * writes (`MountWrites`): `on` = the switch AND the pinned agent runtime keeping the person's denies under a
//     per-command answer (`PER_COMMAND_RUNTIME_MIN`); off: nothing is asked or granted;
//   * the per-command sandbox (`commandSandboxHook`): with the switch on; Linux with a launcher pair, the descriptor
//     calls, and (inside the hook) per-command support and the runtime at the deny union; macOS with the helper's
//     session mounts (the answer re-opens a granted point and opens the helper's write lock, `macCommandSandboxFor`).
// A request through a mount, a grant and a stat for a grant's folders all reach the other computer as ANY tree call of
// that session does (`CoreTree.mountReach`): its caller, at the stricter of its level and the computers' levels, the
// computer online or `computer_offline` at once.
import { recordedHomeLiterals } from "./entry-records";
import type { MountInvalidators } from "./invalidators";
import type { Caller, Level, Os } from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";
import type { TreeCallOptions } from "../contracts/tree";
import type { Holder, HolderCall } from "../tree/holder";
import { REQUIRED_WINTER_AGENT_SDK, versionAtLeast } from "../runtime-sdk/versions";
import { commandSandboxHook, macCommandSandboxFor, MOUNT_WRITES_RUNTIME_MIN, PER_COMMAND_RUNTIME_MIN } from "./command-sandbox";
import { linuxLauncherPair, macosHelperPath, mountSwitchOn, realLauncherPairDeps, thisComputerMountSupport } from "./engine-mounts";
import { realFdOps, type FdOps, type formALink } from "./form-a";
import { EngineGrants } from "./grants";
import type { MountRequests } from "./link";
import type { MountManager, MountSupport } from "./manager";
import { mountRequests } from "./requests";
import { MountWrites, type GrantAsk } from "./writes";
import { setWindowsBackgroundWatch } from "../fence/win-shell-tools";
import { windowsMountHint, type windowsMountPiece } from "./windows-mounts";

/** A running session as a tree call carries it: its caller, and its level now (a side thread's own, else its
 *  computer's). */
export interface SessionCaller {
  as: Extract<Caller, { kind: "session" }>;
  level?: Level;
}

/** A holder that settles a mount's write grants (`RemoteHolder`, tree 1.3). */
interface Grantable {
  grant(folders: readonly string[], command: string, call: HolderCall): Promise<{ grants: { grant: string; folder: string; expiresAt: number }[] }>;
  ungrant(grant: string): Promise<void>;
  /** `tree.renew` (a background job's grant): absent on a holder object that predates it. */
  renew?(grant: string, call: HolderCall): Promise<{ expiresAt: number }>;
}

/** This computer's mount support, read before every command: the switch first, then (Linux) the launcher pair, (macOS)
 *  the helper beside the engine, (Windows) the helper beside the engine and WinFsp. */
export function mountSupportHere(os: Os, o: { pair?: () => ReturnType<typeof linuxLauncherPair>; log?: (line: string) => void; macosHelper?: () => string | undefined; windows?: () => ReturnType<typeof windowsMountPiece> } = {}): () => MountSupport {
  const pair = o.pair ?? (() => linuxLauncherPair(realLauncherPairDeps(o.log === undefined ? {} : { log: o.log })));
  const macos = o.macosHelper ?? (() => macosHelperPath());
  const windows = o.windows ?? windowsMountHint;
  return () => thisComputerMountSupport(os, { linux: pair, macos, windows });
}

export interface MountWiringOptions {
  os: Os;
  /** The MOSS home: every recorded entry's `home/` there (the engine's own records, `mount/entry-records.ts`) is write-denied in each command's
   *  answer, so an entry made after the turn's draw is held in the very next command. Required: it is the wiring's, never an injected hook. */
  mossHome: string;
  manager: Pick<MountManager, "folders" | "sessionsOf" | "prepare" | "attach" | "commandFailed" | "tell"> & Partial<Pick<MountManager, "state" | "holdWritable">>;
  /** The node's folder tree (`CoreTree`). */
  tree: { mountReach(path: string, opts: TreeCallOptions): { holder: Holder; call: HolderCall } };
  /** A session running here: its caller and level now (the bot driver factory's sessions); undefined: none. */
  callerOf: (session: string) => SessionCaller | undefined;
  /** Tests: the launcher pair (otherwise `moss-mount` beside the engine, asked only with the switch on). */
  pair?: () => ReturnType<typeof linuxLauncherPair>;
  /** Tests: the pinned agent runtime's version (otherwise `REQUIRED_WINTER_AGENT_SDK`). */
  runtime?: string;
  /** Tests: the descriptor calls (otherwise the real ones). */
  fds?: () => FdOps | undefined;
  /** Tests: the Form A link maker (otherwise `formALink`; a test wraps it to end a link mid-command). */
  link?: typeof formALink;
  now?: () => number;
  /** Each command's live mount, told to drop what its helper kept (a read rule changed on the other computer). */
  invalidators?: MountInvalidators;
  log?: (line: string) => void;
}

export interface MountWiring {
  support: () => MountSupport;
  writes: MountWrites;
  /** `BotDriverDeps.commandSandbox` (Linux). */
  commandSandbox: (session: { id: string; scratch: string }, base: Parameters<ReturnType<typeof commandSandboxHook>>[1], network?: Parameters<ReturnType<typeof commandSandboxHook>>[2]) => ReturnType<ReturnType<typeof commandSandboxHook>>;
  /** macOS: the live folders' part of a command's answer, for `combineCommandSandboxes` (undefined: none for this
   *  session now, or not macOS, or the switch off). */
  macCommandSandbox: (session: { id: string; scratch: string }, base: Parameters<ReturnType<typeof commandSandboxHook>>[1]) => ReturnType<typeof macCommandSandboxFor> | undefined;
  /** The answers for `computer`'s mount, for a command of `session` (tests; the per-command sandbox uses it). */
  requests: (computer: string, session: string, call?: { toolUseId?: string; command: string }) => MountRequests;
  /** Whether a change through `computer`'s mount may succeed for `session`'s bot now (hello's `writable`). */
  writable: (computer: string, session: string) => boolean;
  /** Windows: the write grants settled for exactly `command` of `session`, taken for the command (their key). */
  takeGrants: (session: string, command: string) => string | undefined;
  /** Windows: which command holds a sandbox account's lease now (its grants' key), undefined to clear. */
  holds: (account: string, key: string | undefined) => void;
}

export function mountWiring(o: MountWiringOptions): MountWiring {
  const log = o.log;
  const pair = o.pair ?? (() => linuxLauncherPair(realLauncherPairDeps(log === undefined ? {} : { log })));
  const support = mountSupportHere(o.os, { pair, ...(log === undefined ? {} : { log }) });
  const runtime = o.runtime ?? REQUIRED_WINTER_AGENT_SDK;
  const callOf = (session: string, signal?: AbortSignal, ask?: GrantAsk): TreeCallOptions => {
    const c = o.callerOf(session);
    if (c === undefined) throw new ContractError("closed", "that session isn't running on this environment");
    return { as: c.as, ...(c.level === undefined ? {} : { level: c.level }), ...(signal === undefined ? {} : { signal }), ...(ask?.origin === undefined ? {} : { origin: ask.origin }), ...(ask?.afterAnswer === undefined ? {} : { afterAnswer: ask.afterAnswer }) };
  };
  // The holder each live grant was settled on, by its id, for `tree.ungrant` (a grant always ends where it began).
  const grantHolders = new Map<string, Grantable>();
  const writes = new MountWrites({
    os: o.os,
    on: () => mountSwitchOn(o.os) && versionAtLeast(runtime, PER_COMMAND_RUNTIME_MIN),
    folders: (s) => o.manager.folders(s),
    isFolder: async (session, treePath) => {
      const r = o.tree.mountReach(treePath, callOf(session));
      const st = await r.holder.stat(treePath, { ...r.call, noCard: true });
      return st !== null && st.type === "dir";
    },
    grant: async (session, computer, folders, command, signal, ask) => {
      const r = o.tree.mountReach(`home/${computer}`, callOf(session, signal, ask));
      const h = r.holder as Partial<Grantable>;
      if (typeof h.grant !== "function" || typeof h.ungrant !== "function") throw new ContractError("unsupported", `${computer} can't settle write grants`);
      const out = await h.grant.call(r.holder, folders, command, r.call);
      for (const g of out.grants) if (folders.includes(g.folder)) grantHolders.set(g.grant, { grant: h.grant.bind(r.holder), ungrant: h.ungrant.bind(r.holder), ...(typeof h.renew === "function" ? { renew: h.renew.bind(r.holder) } : {}) });
      return out;
    },
    ungrant: async (_computer, grant) => {
      const h = grantHolders.get(grant);
      grantHolders.delete(grant);
      await h?.ungrant(grant);
    },
    // A background job's grant, renewed where it was settled, as the session's call (its caller and level now).
    renew: async (session, computer, grant) => {
      const h = grantHolders.get(grant);
      if (h?.renew === undefined) throw new ContractError("not_found", `${computer} serves no \`tree.renew\``);
      const r = o.tree.mountReach(`home/${computer}`, callOf(session));
      return h.renew(grant, r.call);
    },
    tell: (session, line) => o.manager.tell(session, line),
    now: o.now ?? Date.now,
    ...(log === undefined ? {} : { log }),
  });
  // Windows: the command holding each sandbox account's lease (a change names the lease that opened its file).
  const held = new Map<string, string>();
  const requests: MountWiring["requests"] = (computer, session, call) => mountRequests({
    computer, grants: writes.grants, refused: writes.refused,
    sessions: () => o.manager.sessionsOf(session),
    reach: (treePath, s, signal) => o.tree.mountReach(treePath, callOf(s, signal)),
    ...(call === undefined ? {} : { command: EngineGrants.key(session, call.toolUseId ?? "", call.command) }),
    ...(o.os === "windows" ? { commandOfLease: (lease: string) => held.get(lease.split("/")[0] ?? "") } : {}),
  });
  const writable = (computer: string, session: string) => writes.grants.anyLive(o.manager.sessionsOf(session), computer);
  const commandSandbox: MountWiring["commandSandbox"] = (session, base, network) => {
    // The switch and the OS first: with either off, nothing is looked at or run.
    if (o.os !== "linux" || !mountSwitchOn(o.os)) return undefined;
    // An install with no launcher a package put in place (an AppImage, a server install): its commands keep the session's
    // own settings, as before. Any other "not now" (bubblewrap's answer not in yet, the launcher's checks) is read again
    // at each command (`perCommand`), so the session gets its live folders at its next command once they can be had.
    const p = pair();
    if ("why" in p && p.noPackage === true) return undefined;
    const fds = (o.fds ?? realFdOps)();
    if (fds === undefined) return undefined;
    const now = (): { mossMount: string; bwrap: string } | undefined => { const q = pair(); return "why" in q ? undefined : q; };
    return commandSandboxHook({
      os: o.os, support, runtime,
      deps: {
        os: o.os, mounts: o.manager, perCommand: { pair: now, support }, requests, writable, fds,
        writes: { take: (s, id, c) => writes.take(s, id, c), whenReleased: (s, id, c, fn) => writes.whenReleased(s, id, c, fn) },
        entryHomes: () => recordedHomeLiterals(o.mossHome),
        ...(o.link === undefined ? {} : { link: o.link }),
        ...(o.invalidators === undefined ? {} : { invalidators: o.invalidators }),
        ...(log === undefined ? {} : { log }),
      },
    })(session, base, network);
  };
  const macCommandSandbox: MountWiring["macCommandSandbox"] = (session, base) => {
    // The switch, the OS and a runtime that re-opens a write inside a plain deny (0.0.102) first; then a session-scoped
    // mount support (the helper beside the engine).
    if (o.os !== "macos" || !mountSwitchOn(o.os) || !versionAtLeast(runtime, MOUNT_WRITES_RUNTIME_MIN)) return undefined;
    const m = o.manager;
    if (m.state === undefined || m.holdWritable === undefined) return undefined;
    const s = support();
    if (!("scope" in s) || s.scope !== "session") return undefined;
    return macCommandSandboxFor({ mounts: { state: (x) => m.state!(x), holdWritable: (x, c) => m.holdWritable!(x, c), tell: (x, l) => m.tell(x, l) }, writes: { take: (x, id, c) => writes.take(x, id, c), whenReleased: (x, id, c, fn) => writes.whenReleased(x, id, c, fn) } }, session, base);
  };
  const takeGrants = (session: string, command: string) => writes.takeFor(session, command);
  // Windows: a background job of the core's own shell keeps its command's write grants until the job itself ends (lane MR4).
  if (o.os === "windows") setWindowsBackgroundWatch({ started: (s, id, c) => writes.jobStarted(s, id, c), ended: (s, id) => { void writes.jobEnded(s, id); } });
  const holds = (account: string, key: string | undefined) => { if (key === undefined) held.delete(account); else held.set(account, key); };
  return { support, writes, commandSandbox, macCommandSandbox, requests, writable, takeGrants, holds };
}

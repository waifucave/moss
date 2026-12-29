// The fenced process (C-M2 part 2): a command run under the fence, for bots' Bash and, on macOS, a hook's command
// (spec §9.1; `spawn.ts`'s door). One sandbox per OS, built from the fence's `SandboxPolicy` at each run, so a
// development folder added or a plugin's data folder made since is in it:
//   macOS    Seatbelt (`sandbox-exec -p`, `macos-profile.ts`)
//   Linux    bubblewrap (`linux-bwrap.ts`), from its standard places only (`BWRAP_PATHS`); where unprivileged user namespaces are shut
//            (AppArmor's restriction on Ubuntu without bwrap's profile) the door says so and refuses
//   Windows  a pool principal through the pinned srt-win launcher (`win-fenced.ts`); without `moss-core sandbox setup`
//            the door says so and refuses
import { linksOnTheWay } from "./canonical";
import { realHomeRefusal } from "./real-home-guard";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, closeSync, existsSync, realpathSync, fchmodSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { constants as fsConstants } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { identOfPath, placeInWords, quoted, recordPutAway, sizeOf, type HeldChange, type PutAway } from "./quarantine-log.js";
import type { Os } from "@waifucave/moss-protocol";
import { autoRunPaths, fenceContextFor } from "../contracts/fence";
import { missingAncestorDenies, missingFolderKind, missingFolderSentence, runLaterExtras } from "./run-later";
import { makeAllowedHomeFolders } from "./home-record";
import type { MossFence } from "./fence";
import { pathWithin } from "./fold";
import { bwrapPlan, heldFolderNote } from "./linux-bwrap";
import { bwrapOptions } from "./linux-bwrap-options";
import { rm, type FileHandle } from "node:fs/promises";
import { inCompiledBinary, RELAY_ARG, SHIM_ARG } from "./linux-fence-args";
import { unixSocketNoteText } from "./unix-socket-note";
import { usernsRefusal } from "./linux-userns-hint";
import { BWRAP_PATHS, BwrapCheck, hostBwrap, sessionBusAddress, type BwrapState } from "./linux-host-checks";
import { unixSocketFilter } from "./seccomp";
import { BROKER_LIMITS, type CredentialPolicy, type SecretBackend, serveSandboxBus, sessionBusSecrets, unixBusPath } from "./linux-secret-broker";
import { SessionSockets, closeQuiet, sendAll, sessionSockets, socketPair } from "./socket-table";
import { BoundedPipeWriter, closeFd, linuxPipe, PipeReader, setNonBlocking } from "./relay-pipe";
import { PROCESS_HOLDER_FILE } from "../build-kind";
import { agentConfigDirs, agentConfigFiles, gitTemplateDir, globalHooksPathDirs, loginStartDirs, loginStartPaths, loginStartSafeFiles, loginStartUnsafeFiles, selfUpdateFiles } from "./layout";
import { probeSandboxMode, supervisorArch } from "./linux-supervisor";
import { type GitReading, parseGitConfigWatched, readAheadWithGit, revertWatchedGitChanges, watchedGitChanges } from "./git-config";
import { macFenceProfile } from "./macos-profile";
import { makeHolderFolders } from "./holder-folders";
import { callerPlaces } from "./per-caller";
import { runCommand, type FencedRun, type FencedRunResult, type FencedSpawner } from "./spawn";
import { winFencedSpawner, windowsDeps, type WinFencedDeps } from "./win-fenced";
import { currentUserSid } from "../platform/win-pipe";

export interface FencedProcessOptions {
  readonly fence: MossFence;
  readonly os?: Os;
  /** macOS: the process holder every command runs under (`DescendantEnd`), so all it starts ends with the run.
   *  Default: `moss-process-holder` beside the daemon's executable when it is there (lane M ships it); `null`, or
   *  none there, records the process tree while the run lasts instead. */
  readonly processHolder?: string | null;
  /** macOS's per-user temp folder; default from `getconf DARWIN_USER_TEMP_DIR`. */
  readonly perUserTemp?: () => string | null;
  /** Linux: bubblewrap's path (default: the first of `bwrapPaths` that exists, never a PATH search). */
  readonly bwrap?: string;
  /** Linux: the places bubblewrap is looked for, in order (default `BWRAP_PATHS`). A test passes its own. */
  readonly bwrapPaths?: readonly string[];
  /** Linux: the clock (ms) the check of bubblewrap is kept by (a failed check stands for 30 s); a test passes its own. */
  readonly now?: () => number;
  /** Linux: the sockets a session's commands have made (`socket-table.ts`); default the engine's own registry. A test passes its own. */
  readonly sockets?: SessionSockets;
  /** Linux: `names` makes nothing in the person's home (the supervisor holds every held name, present or not); `placeholders` is the older mode (holder folders, empty
   *  start files). Default: probed (`probeSandboxMode`: pidfd_open and pidfd_getfd are there). A test forces `placeholders` to keep that path exercised. */
  readonly sandboxMode?: "names" | "placeholders";
  /** Told of each put-away (the person's notice: the id and the restore command); the command's own output never carries them. */
  readonly onPutAway?: (e: PutAway) => void;
  /** Linux: a held name that came back a different file, or not at its name (`quarantinePlanted`), told to the person; the engine's notice channel. */
  readonly onHeldChange?: (e: HeldChange) => void;
  /** Windows: the launcher, the owner's install and the shells (`windowsDeps`, the machine's own, by default). */
  readonly windows?: WinFencedDeps;
}

let tempCache: string | null | undefined;
function darwinUserTemp(): string | null {
  if (tempCache !== undefined) return tempCache;
  tempCache = null;
  try {
    const raw = spawnSync("/usr/bin/getconf", ["DARWIN_USER_TEMP_DIR"], { encoding: "utf8" }).stdout?.trim();
    if (raw) tempCache = require("node:fs").realpathSync(raw.replace(/\/+$/, "")) as string;
  } catch { /* none */ }
  return tempCache;
}

const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

/** The macOS holder for `o`: the one named, else the one beside the daemon's executable when it is there. */
function holderFor(o: FencedProcessOptions): string | null {
  if (o.processHolder !== undefined) return o.processHolder !== null && existsSync(o.processHolder) ? o.processHolder : null;
  const beside = join(dirname(process.execPath), PROCESS_HOLDER_FILE);
  return existsSync(beside) ? beside : null;
}

/** Each session's watched git config files as its last run left them (after that run's revert), for `recheck`. */
class SessionConfigs {
  readonly #by = new Map<string, Map<string, string | null>>();
  /** A watched session's places, looked over again at each `recheck` for repos made since. */
  readonly #places = new Map<string, { home: string; cwd: string; writable: readonly string[] }>();
  /** A watched path that is a link: what it led to when last looked at (a dotfile manager's `~/.gitconfig`). */
  readonly #through = new Map<string, Map<string, string | null>>();
  /** Sessions already told this turn that the repo walk stopped at its budget: `<session>` and its turn. */
  readonly #told = new Map<string, string>();
  constructor(private readonly scan: (home: string, cwd: string, writable: readonly string[]) => { files: string[]; stopped: boolean } = sessionConfigFiles) {}
  /** After a run: what each watched file holds now is what the next look compares against. */
  settled(sessionId: string | undefined, paths: Iterable<string>): void {
    if (sessionId === undefined) return;
    const m = this.#by.get(sessionId) ?? new Map<string, string | null>();
    for (const p of paths) m.set(p, readIfFile(p));
    this.#by.set(sessionId, m);
  }
  /** A session whose commands run elsewhere (a bot's Bash in the runtime's own sandbox): its repo's configs and the
   *  global ones are watched from now, each as it is now; a file already watched keeps its baseline. */
  watch(sessionId: string, home: string, cwd: string, writable: readonly string[]): void {
    const m = this.#by.get(sessionId) ?? new Map<string, string | null>();
    const t = this.#through.get(sessionId) ?? new Map<string, string | null>();
    for (const p of this.scan(home, cwd, writable).files) if (!m.has(p)) { m.set(p, readIfFile(p)); t.set(p, readThroughLink(p)); }
    this.#by.set(sessionId, m);
    this.#through.set(sessionId, t);
    const was = this.#places.get(sessionId);
    this.#places.set(sessionId, { home, cwd, writable: [...new Set([...(was?.writable ?? []), ...writable])] });
  }
  /** Git's reading of what `recheck` compares, made ahead beside the event loop. */
  readAhead(sessionId: string): ReturnType<typeof readAheadWithGit> {
    return readAheadWithGit(comparedNow(this.#by.get(sessionId) ?? new Map()));
  }
  recheck(sessionId: string, opts: { end?: boolean; turn?: string } = {}, read?: (text: string) => GitReading): string | null {
    const m = this.#by.get(sessionId);
    if (m === undefined) return null;
    // A watched session's places looked over again: a repo made since (a `git init` or a clone in a scratch folder)
    // is watched as newly appeared, so a risky key it carries is reverted now.
    const at = this.#places.get(sessionId);
    let stopped = false;
    if (at !== undefined) {
      const found = this.scan(at.home, at.cwd, at.writable);
      for (const p of found.files) if (!m.has(p)) m.set(p, null);
      stopped = found.stopped;
    }
    // A link planted at a watched config (`.git/config` → a file it wrote) is never written through: inside the
    // session's writable folders, where nothing but a runner made it, the link is removed when what it leads to sets
    // a risky key it didn't; elsewhere it is reported.
    const t = this.#through.get(sessionId) ?? new Map<string, string | null>();
    const links: string[] = [];
    for (const p of m.keys()) {
      const now = readThroughLink(p);
      if (now === null) { t.delete(p); continue; }
      const before = t.get(p) ?? null;
      const changed = isTooBig(now) && now !== before ? [{ dotted: "a file too big to check" }] : watchedGitChanges(before, now, read);
      if (changed.length === 0) { t.set(p, now); continue; }
      const keys = changed.map((c) => c.dotted).join(", ");
      const mine = at !== undefined && at.writable.some((w) => under(p, w) && !under(w, p)); // strictly inside
      if (mine) {
        try { unlinkSync(p); links.push(`${p}: removed a link planted as a git config (risky git keys: ${keys})`); t.delete(p); }
        catch { links.push(`${p}: kept a link planted as a git config (risky git keys: ${keys}): could not remove it`); }
      } else links.push(`${p}: kept a link at a git config that now sets risky git keys (${keys})`);
    }
    this.#through.set(sessionId, t);
    const reverted = revertPlantedGitKeys(m, read);
    const linked = links.length === 0 ? null : `moss: a git config was a link to risky git keys; ${links.join("; ")}\n`;
    // The walk's stop is said once a turn (`turn`; without one, once a session): a repo past it isn't watched.
    const turn = opts.turn ?? "";
    const budget = stopped && this.#told.get(sessionId) !== turn
      ? `moss: the repo watch stopped after ${WATCH_REPO_BUDGET} folders in this session's writable folders; a repo past them isn't checked for risky git keys\n`
      : null;
    if (budget !== null) this.#told.set(sessionId, turn);
    const note = reverted === null && linked === null && budget === null ? null : `${reverted ?? ""}${linked ?? ""}${budget ?? ""}`;
    if (opts.end) { this.#by.delete(sessionId); this.#places.delete(sessionId); this.#through.delete(sessionId); this.#told.delete(sessionId); }
    else for (const p of m.keys()) m.set(p, readIfFile(p));
    return note;
  }
}

/** The holder folders a run's sandbox holds, made first where missing (`makeHolderFolders`): an agent's settings by
 *  their folder's parent. */
function makeHolders(fence: MossFence, policy: ReturnType<MossFence["policy"]>): void {
  const agent = fence.fencedSet().filter((i) => i.kind === "agent-installs").map((i) => i.path);
  const others = [...policy.denyWrite.filter((d) => !agent.includes(d)), ...(policy.holdLinks ?? [])];
  try { makeHolderFolders(others, policy.allowWrite, fence.mossHome, agent); } catch { /* best effort: the deny stands */ }
}

/** Whose command it was, in the engine's own words (ids from the engine, never from a command's output). */
function callerWords(c: FencedRun["who"]["caller"]): string {
  switch (c.kind) {
    case "session": return c.bot !== undefined ? `bot ${c.bot} (session ${c.sessionId})` : `session ${c.sessionId}`;
    case "peer": return `another environment's command${c.bot !== undefined ? ` (bot ${c.bot})` : ""}`;
    case "plugin": return `plugin ${c.pluginId}`;
    case "user": return "your own command";
    default: return "the engine";
  }
}

const sessionOf = (r: FencedRun): string | undefined => (r.who.caller.kind === "session" ? r.who.caller.sessionId : undefined);

/** At a run's start: the session's watched configs looked at again against what its last run left, before this run
 *  takes its own snapshot. */
async function recheckBefore(configs: SessionConfigs, r: FencedRun): Promise<string | null> {
  const id = sessionOf(r);
  return id === undefined ? null : configs.recheck(id, {}, await configs.readAhead(id));
}

/** The folders a command's own Unix sockets may live in (the supervisor's `bind` and `connect` rule): the runner's own scratch and outputs folders, and the
 *  `TMPDIR` the run was given when that is a folder of its own inside the fence's writable roots (never the shared temp folder itself, nor the home). Nothing else:
 *  not the shared `/tmp` (a user's agent sockets and X11's live there), not `/run`, not the MOSS home's `run/`. Empty: no Unix sockets for this run. */
export function socketRootsOf(caller: { ownScratch: string | null; ownOutputs: string | null }, env: Readonly<Record<string, string>>, fence: { home: string; temp: string }): string[] {
  const out = [caller.ownScratch, caller.ownOutputs].filter((p): p is string => p !== null && p.startsWith("/"));
  const tmp = env.TMPDIR;
  const clean = (p: string): boolean => p.startsWith("/") && !p.includes("\0") && p.split("/").every((x) => x !== ".." && x !== ".") && !p.endsWith("/");
  const strictlyInside = (p: string, f: string): boolean => p.startsWith(`${f.replace(/\/+$/, "")}/`);
  if (tmp !== undefined && clean(tmp) && tmp !== fence.temp && tmp !== fence.home && (strictlyInside(tmp, fence.temp) || strictlyInside(tmp, fence.home))) out.push(tmp);
  return [...new Set(out)];
}

export function fencedSpawner(o: FencedProcessOptions): FencedSpawner {
  const os = o.os ?? o.fence.os;
  const configs = new SessionConfigs();
  if (os === "macos") {
    if (!existsSync(SANDBOX_EXEC)) return closed("macOS's sandbox (sandbox-exec) isn't on this Mac");
    return {
      available: true,
      recheck: (sessionId, opts) => configs.recheck(sessionId, opts),
      watch: (sessionId, cwd, writable = []) => configs.watch(sessionId, o.fence.home, cwd, writable),
      run: async (r) => {
        const template = ensureGitTemplate(o.fence.mossHome);
        if (typeof template !== "string") return template;
        const ctx = o.fence.contextFor?.(r.who.caller) ?? fenceContextFor(r.who.caller);
        const policy = o.fence.policy(ctx);
        // mq-18: nothing is made in the home to hold a name, bar `~/.config`, `~/.local` and `~/.local/share` (recorded in the MOSS home). Instead the first folder MISSING above each held
        // path is denied as a literal: nothing below it can be made, by mkdir or by a staged tree renamed into place.
        makeAllowedHomeFolders(o.fence.home, o.fence.mossHome);
        const missingAbove = missingAncestorDenies(o.fence.home, [...policy.denyWrite, ...(policy.holdLinks ?? [])], existsNoFollow);
        const profile = macFenceProfile({ policy: missingAbove.length === 0 ? policy : { ...policy, denyWrite: [...policy.denyWrite, ...missingAbove] }, mossHome: o.fence.mossHome, home: o.fence.home, perUserTemp: (o.perUserTemp ?? darwinUserTemp)(), caller: callerPlaces(o.fence.mossHome, os, ctx) });
        // A key set since the session's last run ended is reverted first, so it never becomes this run's baseline
        // (#321's check 2).
        const between = await recheckBefore(configs, r);
        const configBefore = snapshotFiles(watchedConfigFiles(o.fence.home, r.cwd));
        // Everything the command starts ends with the run (#321's review): under the holder, or by its recorded tree,
        // a `set -m` job and a double fork included. Only then are the git keys looked at, so nothing is left to set
        // one after the revert.
        const holder = holderFor(o);
        const result = await runCommand(withGitTemplate(r, template), {
          shell: "sh", argv: [SANDBOX_EXEC, "-p", profile, "/bin/sh", "-c", r.command],
          descendants: holder !== null ? { kind: "holder", holder } : { kind: "tree" },
        });
        if (result.kind === "refused") return result;
        // Repos made during the run weren't on disk at snapshot time: watch their configs as newly appeared.
        for (const p of watchedConfigFiles(o.fence.home, r.cwd)) if (!configBefore.has(p)) configBefore.set(p, null);
        // A command that ran into a folder MOSS refused to make (`~/go` above `~/go/bin`): said in the person's words, with the command that makes it.
        const missingNotes = missingAbove.filter((m) => result.stderr.includes(m)).map((m) => `moss: ${missingFolderSentence(m, missingFolderKind(o.fence.home, m))}\n`);
        const notes = [between, await revertPlantedGitKeysLater(configBefore), ...missingNotes].filter((n): n is string => n !== null);
        configs.settled(sessionOf(r), configBefore.keys());
        return notes.length === 0 ? result : { ...result, stderr: result.stderr + notes.join("") };
      },
    };
  }
  if (os === "linux") {
    // Asked at each use: a bubblewrap installed, or an AppArmor advice followed, since the last look is found without restarting MOSS
    // (a success is kept, a failed check stands for 30 s: `BwrapCheck`).
    const check = o.bwrap === undefined && o.bwrapPaths === undefined && o.now === undefined ? hostBwrap : new BwrapCheck({ ...(o.bwrap === undefined ? {} : { path: o.bwrap }), ...(o.bwrapPaths === undefined ? {} : { paths: o.bwrapPaths }), ...(o.now === undefined ? {} : { now: o.now }) });
    let bwrap = o.bwrap ?? BWRAP_PATHS[0]!; // the one the last successful check found
    // Never on the event loop, which a bubblewrap that hangs would hold for its whole limit: a run waits for the answer and starts nothing before
    // it; `available` is the last answer, and no until there is one (`look` asks).
    const refusal = (s: BwrapState): string | null => {
      if (s.ok) { bwrap = s.path; return null; }
      if (s.missing) return `bubblewrap isn't installed (looked in ${(o.bwrap === undefined ? (o.bwrapPaths ?? BWRAP_PATHS) : [o.bwrap]).join(", ")}): install the bubblewrap package, and the next command runs without restarting MOSS`;
      return usernsRefusal({ said: s.said, mossHome: o.fence.mossHome });
    };
    return {
      get available() { return check.state().ok; },
      look: async () => { await check.look(); },
      recheck: (sessionId, opts) => configs.recheck(sessionId, opts),
      watch: (sessionId, cwd, writable = []) => configs.watch(sessionId, o.fence.home, cwd, writable),
      run: async (r) => {
        const why = refusal(await check.look());
        if (why !== null) return { kind: "refused", reason: `a fenced process can't be started here: ${why}` };
        // The home the view is built from is a plain folder: nothing else gets a tmpfs view.
        try {
          if (!lstatSync(o.fence.mossHome).isDirectory()) {
            return { kind: "refused", reason: `a fenced process can't be started here: ${o.fence.mossHome} isn't a plain folder` };
          }
        } catch {
          return { kind: "refused", reason: `a fenced process can't be started here: no MOSS home at ${o.fence.mossHome}` };
        }
        // Where the supervisor decides a command's `bind` and `connect` on Unix sockets (names mode, with folders of its own to keep them in), the filter lets a stream or
        // seqpacket Unix socket be made; anywhere else, as before, none can (`unixSocketFilter`).
        const ctx = o.fence.contextFor?.(r.who.caller) ?? fenceContextFor(r.who.caller);
        const caller = callerPlaces(o.fence.mossHome, os, ctx);
        const namesMode = (o.sandboxMode ?? probeSandboxMode().mode) === "names";
        const socketRoots = namesMode && supervisorArch() !== null ? socketRootsOf(caller, r.env, o.fence) : [];
        const filter = unixSocketFilter(undefined, { supervised: socketRoots.length > 0 });
        if (filter === null) return { kind: "refused", reason: `a fenced process can't be started here: no seccomp filter for ${process.arch}` };
        // The filter reaches bwrap as the child's fd 3, read from a file only this run uses.
        const dir = mkdtempSync(join(tmpdir(), "moss-seccomp-"));
        const file = join(dir, "filter.bpf");
        writeFileSync(file, filter, { mode: 0o600 });
        const fd = openSync(file, "r");
        const options: FileHandle[] = [];
        try {
          const template = ensureGitTemplate(o.fence.mossHome);
          if (typeof template !== "string") return template;
          // The runner's own folders exist before the sandbox hides everything else: a first write lands on the
          // disk, the way the macOS profile's allows do. Parents included, each 0700, as `makeBotFolders` makes
          // them; a folder that can't be made refuses the run rather than silently staying unbound.
          for (const p of [caller.ownOutputs, caller.ownScratch, caller.ownRoutines, caller.ownPluginData, caller.ownMemory, caller.ownBot]) {
            if (p === null) continue;
            try { mkdirSync(p, { recursive: true, mode: 0o700 }); }
            catch (e) { return { kind: "refused", reason: `a fenced process can't be started here: its own folder ${p} can't be made (${e instanceof Error ? e.message : String(e)})` }; }
          }
          // The session's own repo's hooks, when the run starts inside a repo under the home: made when missing
          // (best effort: a read-only checkout stays as it is) and bound read-only, so no run plants a hook that
          // fires later outside the sandbox. Other repos under the home are the known limit (bwrap can't match
          // patterns); the fence judges every tool call that reaches them.
          const repoHooks = ownRepoHooks(r.cwd, o.fence.home);
          if (repoHooks !== null) { try { mkdirNoLinks(repoHooks, o.fence.home); } catch { /* stays unbound: the belt still watches it */ } }
          // Missing fenced login-start folders and safe files are made now, empty and link-free (ruling 1 and 2):
          // the sandbox then binds them read-only instead of holding their parents, so ordinary new names stay
          // writable. MOSS's own browser partitions count too. A folder or file that can't be made refuses the
          // run rather than silently staying unbound (an existing link is the user's own: left alone).
          // The Linux branch (bubblewrap): the plain `startsWith` prefixes below are this OS's own comparison (`/` only,
          // names exact, MOSS's own absolute paths on both sides), so they stay off `pathWithin` (lane WS8's audit).
          const loginDirs = loginStartDirs(o.fence.home, o.fence.mossHome, "linux");
          const loginSafe = loginStartSafeFiles(o.fence.home, "linux");
          const browserProfiles = o.fence.fencedSet().filter((i) => i.kind === "browser-profiles").map((i) => i.path);
          // The user's configured global hooks folder, when under the home and missing: made empty and read-only
          // like the login-start folders, so it never holds its parent (outside the home it is fenced without a
          // mount, and the fence still judges it).
          const hooksDirs = globalHooksPathDirs(o.fence.home).filter((p) => p === o.fence.home || p.startsWith(`${o.fence.home}/`));
          // Lane M's self-update files live under the MOSS home, which the default-deny view already hides:
          // nothing is created for them, and they never hold anything. The supervisor still refuses plants by
          // identity, with the post-command belt behind it.
          // …and B's #234 plugin-load denies (`node_modules` above every folder plugin code loads from, `~/node_modules`
          // first): one that isn't there is supervised, never made and never held, so a missing `~/node_modules`
          // doesn't hold the home and ordinary new top-level names stay writable (the controller's ruling).
          const loadDenies = o.fence.policy(ctx).denyWrite.filter((d) => basename(d) === "node_modules" && d !== o.fence.mossHome && !d.startsWith(`${o.fence.mossHome}/`));
          // The coding agents' settings (#308): folders made empty like the login-start ones, files supervised, so a
          // missing `~/.claude.json` never holds the home either.
          const supervisedFiles = [...loginStartUnsafeFiles(o.fence.home, "linux"), ...selfUpdateFiles(o.fence.mossHome, "linux"), ...loadDenies,
            ...agentConfigFiles(o.fence.home, "linux")];
          // Every held NAME, existing or not, files and folders (mq-18): the supervisor refuses the creation of one, and a rename or link onto a folder above one.
          const heldNamesOf = (): string[] => [...new Set([...loginStartPaths(o.fence.home, o.fence.mossHome, "linux"), ...autoRunPaths("linux", o.fence.home, runLaterExtras("linux", o.fence.home)), ...browserProfiles, ...hooksDirs, ...agentConfigDirs(o.fence.home, "linux"), ...agentConfigFiles(o.fence.home, "linux"), ...(repoHooks === null ? [] : [repoHooks]),
            // names mode: every other fenced item under the home that is missing too (the legacy product folders' run folders, a `~/.ssh` …): supervised, so none freezes the home for new names
            ...(namesMode ? o.fence.policy(ctx).denyWrite.filter((d) => d.startsWith(`${o.fence.home}/`) && !d.startsWith(`${o.fence.mossHome}/`) && d !== o.fence.mossHome && existsNoFollow(d) === false) : [])])];
          try {
            // A place with a link on the way (a stow-managed `~/.vim`, `~/.config/git`) is the user's own: left alone, never made through the link. The fence holds
            // it by its canonical path and every hop (`holdLinks`), so the run goes on; before, one such link refused EVERY command here.
            const made = (path: string, make: () => void): void => {
              try { make(); } catch (e) {
                let linked = false;
                try { linked = linksOnTheWay(path).length > 0; } catch { linked = true; }
                if (!linked) throw e;
              }
            };
            // `names` mode: nothing is made in the home. The supervisor refuses the creation of every held name that is missing, so there is no placeholder to bind.
            if (!namesMode) {
              for (const d of [...loginDirs, ...browserProfiles, ...hooksDirs, ...agentConfigDirs(o.fence.home, "linux")]) made(d, () => mkdirNoLinks(d, o.fence.home));
              for (const f of loginSafe) made(f, () => ensureEmptyFile(f, o.fence.home));
            }
          } catch (e) {
            return { kind: "refused", reason: `a fenced process can't be started here: a login-start place can't be made (${e instanceof Error ? e.message : String(e)})` };
          }
          const beltBefore = new Map([...new Set([...supervisedFiles, ...heldNamesOf()])].map((p) => [p, existsNoFollow(p)]));
          // The identity (device and inode) of every such name that is there now: a name that is still there afterwards under ANOTHER identity was replaced (a folder above it moved aside and
          // another put in its place), which "it did not exist before" can never see.
          const beltIds = identitiesOf(beltBefore);
          const between = await recheckBefore(configs, r); // as on macOS: never a key set between two runs as a baseline
          const configBefore = snapshotFiles(watchedConfigFiles(o.fence.home, r.cwd));
          // Fail closed: no supervisor, no run. The shim exits 127 with a `(closed)` marker when it can't start
          // one; a command that prints the marker and exits 127 only refuses itself.
          if (supervisorArch() === null) {
            return { kind: "refused", reason: `a fenced process can't be started here: no user-notification supervisor on ${process.arch} (fail closed)` };
          }
          const policy = o.fence.policy(ctx);
          if (!namesMode) makeHolders(o.fence, policy); // #392's review
          // `heldNames` below is computed first: a held name that is missing is supervised (never made, never held), so it freezes no folder.
          const plan = bwrapPlan({ policy, mossHome: o.fence.mossHome, cwd: r.cwd, uid: process.getuid?.() ?? 0, seccompFd: 3, caller, repoHooks, supervised: [...supervisedFiles, ...heldNamesOf()] });
          // The supervisor watches the fenced files that don't exist yet (spec item 1116, #198 B1): it refuses
          // plants with EACCES. Its file list reaches the shim as JSON; the template dir rides GIT_TEMPLATE_DIR.
          const heldNames = heldNamesOf();
          const shimEnv: Record<string, string> = { ...r.env, GIT_TEMPLATE_DIR: template, MOSS_SUPERVISED_FILES: JSON.stringify(supervisedFiles), MOSS_HELD_NAMES: JSON.stringify({ home: o.fence.home, paths: heldNames }), MOSS_SOCKET_ROOTS: JSON.stringify(socketRoots) };
          // The credential broker (docs/linux-credential-broker.md): only when the run carries grants and the engine
          // has a session bus. The sandbox's mounts and filters are the same either way; the command then starts
          // under the bus relay, which reaches the engine through two pipes (the child's fds 4 and 5).
          // Source: `bun <file>.ts`. Compiled: this binary again with an internal first argument (`linux-fence-args.ts`), which
          // `packages/cli/src/main.ts` routes; a source path under `/$bunfs` is read by the binary as a plain argument (it printed its help).
          const compiled = inCompiledBinary();
          const shimCommand = compiled ? [process.execPath, SHIM_ARG] : [process.execPath, join(import.meta.dir, "linux-sandbox-shim.ts")];
          const relayCommand = compiled ? [process.execPath, RELAY_ARG] : [process.execPath, join(import.meta.dir, "linux-bus-relay.ts")];
          const wantsBroker = (r.credentials?.grants.length ?? 0) > 0;
          // A run with credential grants is never run without them: when the relay can't be started the run is refused, loudly.
          if (wantsBroker && !relayReachable(relayCommand, o.fence.mossHome)) {
            return { kind: "refused", reason: "a fenced process can't be started here: this run has credentials granted to it, and the bus relay that delivers them can't be started from this install (fail closed)" };
          }
          const prepared = await bwrapOptions(plan, dir, bwrap, wantsBroker, options);
          if ("reason" in prepared) return { kind: "refused", reason: prepared.reason };
          const broker = wantsBroker ? openBroker(r.credentials!) : null;
          // Nor is it run without them when there is nothing to read them from (no session bus) or the broker's pipes can't be made.
          if (wantsBroker && broker === null) {
            const noBus = unixBusPath(sessionBusAddress()) === null;
            return { kind: "refused", reason: noBus
              ? "a fenced process can't be started here: credentials were granted, but this environment has no session bus to read them from (DBUS_SESSION_BUS_ADDRESS isn't set and there is no bus socket at $XDG_RUNTIME_DIR/bus); the run is refused rather than run without them"
              : "a fenced process can't be started here: credentials were granted, but the pipes that carry them into the sandbox couldn't be made; the run is refused rather than run without them" };
          }
          const inner = ["/bin/sh", "-c", r.command];
          // Filter at 3, optional relay pipes at 4 and 5, then the options. Only those
          // descriptors pass through the shim. The startup and socket channels follow.
          const extraFds = broker === null ? [fd] : [fd, broker.childIn, broker.childOut];
          for (const handle of options) extraFds.push(handle.fd);
          shimEnv.MOSS_SANDBOX_EXTRA_FDS = extraFds.slice(1).map((_, i) => String(i + 4)).join(",");
          // The shim's proof that it, and not something that read its name as an argument, started (`reportReady`): a pipe end only the
          // shim holds, and a nonce it writes there before the command runs. Without it the run's output is never trusted.
          const ready = linuxPipe();
          if (ready === null) return { kind: "refused", reason: "a fenced process can't be started here: the start-up check's pipe can't be made (fail closed)" };
          const nonce = crypto.randomUUID();
          shimEnv.MOSS_SHIM_READY = `${3 + extraFds.length}:${nonce}`;
          extraFds.push(ready[1]);
          // Where the supervisor reports the path of a Unix socket it refused (only a run that is allowed sockets of its own has one).
          const refused = socketRoots.length === 0 ? null : linuxPipe();
          if (refused !== null) { shimEnv.MOSS_SOCKET_NOTES = String(3 + extraFds.length); extraFds.push(refused[1]); }
          // The session's table of sockets its commands made (`socket-table.ts`): what it holds goes to this command's supervisor down a socketpair, and each socket this
          // command's own bind makes comes back down it. Only a session's commands have one (anyone else's stays this command's alone).
          const owner = sessionOf(r);
          const table = owner === undefined || socketRoots.length === 0 ? null : (o.sockets ?? sessionSockets).table(owner, r.who.caller.kind === "session" ? r.who.caller.bot : undefined);
          const pair = table === null ? null : socketPair();
          if (table !== null && pair !== null) {
            sendAll(pair[0], table.fds());
            shimEnv.MOSS_SOCKET_TABLE = String(3 + extraFds.length);
            extraFds.push(pair[1]);
          }
          let result: FencedRunResult;
          try {
            result = await runCommand({ ...r, env: shimEnv }, {
              shell: "sh",
              // A broker run starts the relay as the sandbox's pid 1 (`--as-pid-1`): bwrap's own init, which would hold
              // the relay's pipe ends as an ordinary dumpable process the command can open through /proc, isn't there.
              argv: [...shimCommand, ...prepared.argv,
                ...(broker === null ? inner : [...relayCommand, "4", "5", ...inner])],
              extraFds,
            });
          } finally {
            await broker?.end();
            closeFd(ready[1]);
            if (refused !== null) closeFd(refused[1]);
            if (pair !== null) { closeQuiet(pair[1]); table?.drain(pair[0]); closeQuiet(pair[0]); }
          }
          const socketNote = refused === null ? null : unixSocketNote(readRefusals(refused[0]), socketRoots, result);
          if (refused !== null) closeFd(refused[0]);
          const reported = readReady(ready[0]);
          closeFd(ready[0]);
          if (options.length && result.kind === "exited" && result.code !== 0 && /^bwrap: .*?(?:Exceeded maximum number of arguments|No space left on device|Too many levels of symbolic links|No permissions to create new namespace|Creating new namespace failed)/i.test(result.stderr)) {
            return { kind: "refused", reason: "Linux could not set up all the read-rule mounts needed for this command. Check the system's mount and namespace limits." };
          }
          if (result.kind === "refused") return result;
          // The supervisor's marker, and the bus relay's (`RELAY_CLOSED_MARKER`: it couldn't make itself undumpable).
          if (result.kind === "exited" && result.code === 127 && result.stderr.includes("(closed)")) {
            return { kind: "refused", reason: `a fenced process can't be started here: ${result.stderr.trim().slice(0, 200)}` };
          }
          // The command's output is trusted only when the shim reported it started: a binary that printed its help for the shim's path, or
          // any other program in its place, never writes the nonce.
          if (result.kind === "exited" && reported !== nonce) {
            return { kind: "refused", reason: "a fenced process can't be started here: the sandbox's start-up program did not report that it started, so the command's output is not trusted (fail closed)" };
          }
          // Repos made during the run weren't on disk at snapshot time: watch their configs as newly appeared.
          for (const p of watchedConfigFiles(o.fence.home, r.cwd)) if (!configBefore.has(p)) configBefore.set(p, null);
          const notes = [
            between,
            heldFolderNote(result.stderr, plan.held),
            socketNote,
            quarantinePlanted(beltBefore, o.fence.mossHome, o.fence.home, undefined, callerWords(r.who.caller), o.onPutAway, beltIds, o.onHeldChange),
            await revertPlantedGitKeysLater(configBefore),
          ].filter((n): n is string => n !== null);
          configs.settled(sessionOf(r), configBefore.keys());
          return notes.length === 0 ? result : { ...result, stderr: result.stderr + notes.join("") };
        } finally {
          await Promise.allSettled(options.map(f => f.close()));
          closeSync(fd);
          await rm(dir, { recursive: true, force: true });
        }
      },
    };
  }
  return winFencedSpawner({ fence: o.fence, deps: o.windows ?? windowsDeps(o.fence.mossHome, { ownerSid: currentUserSid(), programData: process.env.ProgramData ?? null }) });
}

/** Whether the bus relay can start inside the sandbox: the engine's executable and the relay's file are real files
 *  outside the MOSS home (whose view hides everything else), never inside a compiled binary's own file system. When
 *  not, the run gets no broker and behaves as before. */
/** @internal exported for its test: whether the bus relay can be started from this install (a run with grants is refused when not). */
export function relayReachable(relay: readonly string[], mossHome: string): boolean {
  const inHome = (p: string) => p === mossHome || p.startsWith(`${mossHome}/`);
  // The engine's binary, and (from source) the relay's file; the compiled relay is the same binary.
  for (const p of [process.execPath, ...relay.slice(1).filter((x) => x.endsWith(".ts"))]) {
    if (p.startsWith("/$bunfs")) return false;
    try {
      const real = realpathSync(p);
      if (inHome(p) || inHome(real) || !lstatSync(real).isFile()) return false;
    } catch { return false; }
  }
  return true;
}

/** What the shim wrote on the start-up pipe (read once, after the run, with the engine's own write end already closed). */
/** What the supervisor reported refusing (`noteRefusal`): at most a few short lines, read to the end of the pipe (all its writers are gone by now, so it never waits). */
function readRefusals(readFd: number): { op: "bind" | "connect" | "move"; path: string }[] {
  const out: { op: "bind" | "connect" | "move"; path: string }[] = [];
  try {
    const buf = Buffer.alloc(8192);
    let text = "";
    for (let i = 0; i < 4; i++) {
      const n = readSync(readFd, buf, 0, buf.length, null);
      if (n <= 0) break;
      text += buf.subarray(0, n).toString("utf8");
    }
    for (const line of text.split("\n")) {
      const m = /^(bind|connect|move)\t(.{1,200})$/.exec(line);
      if (m !== null && out.length < 8) out.push({ op: m[1] as "bind" | "connect" | "move", path: m[2]! });
    }
  } catch { /* none read */ }
  return out;
}

/** The note a command gets when the sandbox refused its Unix socket and it failed (`unixSocketNoteText`). Nothing for a command that succeeded
 *  (a program's harmless probe of a socket is no news) or when nothing was refused. */
export function unixSocketNote(refusals: readonly { op: "bind" | "connect" | "move"; path: string }[], roots: readonly string[], result: FencedRunResult): string | null {
  if (result.kind !== "exited" || result.code === 0) return null;
  return unixSocketNoteText(refusals, roots);
}

function readReady(readFd: number): string | null {
  try {
    const buf = Buffer.alloc(80);
    const n = readSync(readFd, buf, 0, buf.length, null);
    return n > 0 ? buf.subarray(0, n).toString("utf8").trim() : null;
  } catch { return null; }
}

/** The credential broker's pipes and its server for one run (Linux), or null when there is no session bus to read the
 *  keyring from (the caller then refuses a run that has grants, never running it without them). `childIn`/`childOut` are the relay's ends, passed to the
 *  child; `end()` closes them, waits for the broker to drain and closes the engine's ends. */
function openBroker(policy: CredentialPolicy): { childIn: number; childOut: number; end(): Promise<void> } | null {
  // The address once, for the gate and the keyring read alike: DBUS_SESSION_BUS_ADDRESS, else the user's bus socket at $XDG_RUNTIME_DIR/bus
  // (a daemon started as a systemd user service has no address in its environment).
  const address = sessionBusAddress();
  if (unixBusPath(address) === null) return null;
  const toRelay = linuxPipe();
  if (toRelay === null) return null;
  const fromRelay = linuxPipe();
  if (fromRelay === null) { closeFd(toRelay[0]); closeFd(toRelay[1]); return null; }
  // The engine's write end never blocks and holds at most `unread` bytes the relay hasn't taken: a command that stops
  // the relay and leaves the pipe unread ends the run's broker, never the engine (Bun's own sink would buffer it all).
  if (!setNonBlocking(toRelay[1]) || !setNonBlocking(fromRelay[0])) { for (const fd of [...toRelay, ...fromRelay]) closeFd(fd); return null; }
  // The engine's read end is read by `PipeReader` alone, never under a Bun stream, so it is closed exactly once, by
  // `end()`; once the broker ends (an overflow, or the run's end) it keeps draining, so the relay never blocks writing.
  const reader = new PipeReader(fromRelay[0]);
  let server: ReturnType<typeof serveSandboxBus> | null = null;
  const writer = new BoundedPipeWriter(toRelay[1], BROKER_LIMITS.unread, () => { server?.close(); reader.discard(); });
  server = serveSandboxBus({
    input: reader,
    write: (b) => writer.write(b),
    policy,
    backend: () => sessionBusSecrets(address) ?? noKeyring,
  });
  const srv = server;
  let ended = false;
  return {
    childIn: toRelay[0],
    childOut: fromRelay[1],
    async end() {
      if (ended) return;
      ended = true;
      // The child is gone: closing our copies of its ends lets the broker's input end.
      closeFd(toRelay[0]);
      closeFd(fromRelay[1]);
      await Promise.race([srv.done, Bun.sleep(2000)]);
      srv.close();
      writer.close();
      closeFd(toRelay[1]);
      reader.close();
    },
  };
}

const noKeyring: SecretBackend = { search: async () => [], item: async () => null, secret: async () => null, close: () => {} };


/** MOSS's empty git template for the sandbox: made here if missing, read-only to runners, so `git init` and
 *  `git clone` install no hooks. A user's own `init.templateDir` in their git config is overridden by the env var
 *  inside the sandbox only. */
function ensureGitTemplate(mossHome: string): string | FencedRunResult {
  const template = gitTemplateDir(mossHome);
  try {
    mkdirSync(template, { recursive: true, mode: 0o700 });
    return template;
  } catch (e) {
    return { kind: "refused", reason: `a fenced process can't be started here: MOSS's git template ${template} can't be made (${e instanceof Error ? e.message : String(e)})` };
  }
}

/** The run with `GIT_TEMPLATE_DIR` pointed at MOSS's empty template. */
function withGitTemplate(r: FencedRun, template: string): FencedRun {
  return { ...r, env: { ...r.env, GIT_TEMPLATE_DIR: template } };
}

/** The most of a git config (or a `.git` file) read: past it the file is "too big" (#366's review). */
export const CONFIG_READ_CAP = 1024 * 1024;
const TOO_BIG = "\u0000moss:too-big:";
/** A file past `CONFIG_READ_CAP`, as a stamp that changes when it does (never a config's text: it starts with NUL). */
export const isTooBig = (text: string | null): boolean => text !== null && text.startsWith(TOO_BIG);

/** A regular file's text, read without blocking: opened non-blocking (a FIFO never waits for a writer), the opened
 *  file required to be a regular one (`fstat` on the descriptor, so nothing is swapped in between), and read up to
 *  `CONFIG_READ_CAP` (`/dev/zero` never stalls it); past it, a too-big stamp. Without `follow`, a link is refused
 *  (`O_NOFOLLOW`). Null when missing, not a regular file or unreadable. */
function readCapped(path: string, follow: boolean): string | null {
  let fd = -1;
  try {
    fd = openSync(path, fsConstants.O_RDONLY | fsConstants.O_NONBLOCK | fsConstants.O_NOCTTY | (follow ? 0 : fsConstants.O_NOFOLLOW));
    const st = fstatSync(fd);
    if (!st.isFile()) return null;
    const stamp = `${TOO_BIG}${st.dev}:${st.ino}:${st.size}:${st.mtimeMs}`;
    if (st.size > CONFIG_READ_CAP) return stamp;
    const buf = Buffer.alloc(CONFIG_READ_CAP + 1);
    let n = 0;
    for (;;) {
      const got = readSync(fd, buf, n, buf.length - n, null);
      if (got === 0) break;
      n += got;
      if (n > CONFIG_READ_CAP) return stamp;
    }
    return buf.toString("utf8", 0, n);
  } catch { return null; } finally {
    if (fd !== -1) { try { closeSync(fd); } catch { /* best effort */ } }
  }
}

/** What a watched path that is a link leads to, read through the link (`readCapped`); null when it isn't a link. */
function readThroughLink(path: string): string | null {
  try { if (!lstatSync(path).isSymbolicLink()) return null; } catch { return null; }
  return readCapped(path, true);
}

/** A file's text without following a link (`readCapped`), or null when it isn't a regular file. */
function readIfFile(path: string): string | null {
  return readCapped(path, false);
}

/** Snapshots file contents (null where missing) for the post-command checks, without following links. */
export function snapshotFiles(paths: readonly string[]): Map<string, string | null> {
  const m = new Map<string, string | null>();
  for (const p of paths) m.set(p, readIfFile(p));
  return m;
}

/** Makes a link-free empty file, 0600: parents first, then O_CREAT|O_EXCL|O_NOFOLLOW. An existing file or link
 *  is the user's own: left alone. Anything else fails the run, so nothing plants through a half-made path. */
export function ensureEmptyFile(path: string, home?: string): void {
  const refused = realHomeRefusal(path, home);
  if (refused !== undefined) throw new Error(refused);
  mkdirNoLinks(dirname(path), home);
  let fd: number;
  try {
    fd = openSync(path, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW, 0o600);
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === "EEXIST") return; // already there: leave it
    throw e; // ELOOP (a link) and the rest: fail closed
  }
  try { closeSync(fd); } catch { /* created: good enough */ }
}

/** Whether a path exists at all, without following a final link. */
function existsNoFollow(path: string): boolean {
  try { lstatSync(path); return true; } catch { return false; }
}

/** Quarantines files that appeared since the snapshot (spec item 1116's belt while the supervisor is new): moves
 *  each aside under the MOSS home (outside every runner view) and locks it down, without following links.
 *  Returns the report line, or null when nothing appeared. */
/** The identity (device:inode, no link followed) of each name in `before` that was there, for `quarantinePlanted`'s comparison afterwards. */
export function identitiesOf(before: ReadonlyMap<string, boolean>): Map<string, string> {
  const ids = new Map<string, string>();
  for (const [p, wasThere] of before) {
    if (!wasThere) continue;
    try { const st = lstatSync(p, { bigint: true }); ids.set(p, `${st.dev}:${st.ino}`); } catch { /* gone already */ }
    try { const st = lstatSync(dirname(p), { bigint: true }); ids.set(`${p}\0dir`, `${st.dev}:${st.ino}`); } catch { /* no folder */ }
  }
  return ids;
}

/** Where a held name's folder went when it was moved aside: the entry next to that folder's old place with the folder's old identity, joined with the name; undefined when not found. */
function whereMovedTo(held: string, identities: ReadonlyMap<string, string>): string | undefined {
  const dirId = identities.get(`${held}\0dir`);
  if (dirId === undefined) return undefined;
  const dir = dirname(held), above = dirname(dir);
  try {
    for (const name of readdirSync(above).slice(0, 500)) {
      const st = lstatSync(join(above, name), { bigint: true });
      if (`${st.dev}:${st.ino}` === dirId) return join(above, name, basename(held));
    }
  } catch { /* not findable */ }
  return undefined;
}

export function quarantinePlanted(before: Map<string, boolean>, mossHome: string, home?: string, now: () => Date = () => new Date(), by = "a command", onPutAway?: (e: PutAway) => void, identities?: ReadonlyMap<string, string>, onHeldChange?: (e: HeldChange) => void): string | null {
  const stamp = now().toISOString().replace(/[:.]/g, "-");
  const where: string[] = [];
  const moved: string[] = [];
  const replaced: string[] = [];
  for (const [p, wasThere] of before) {
    if (wasThere) {
      // A name that was there: still the same one, or not? With no identities given (an older caller) it is left alone, as before.
      const was = identities?.get(p);
      if (was === undefined) continue;
      let now_: string | null = null;
      try { const s2 = lstatSync(p, { bigint: true }); now_ = `${s2.dev}:${s2.ino}`; } catch { /* gone */ }
      if (now_ === null) {
        // Moved out of its place by the run: told, never put back by guessing. Where it went, when the folder above it was moved aside: an entry beside that folder with its old identity.
        moved.push(quoted(p));
        const movedTo = whereMovedTo(p, identities!);
        try { onHeldChange?.({ kind: "gone", original: p, by, place: placeInWords(p), ...(movedTo === undefined ? {} : { movedTo }) }); } catch { /* telling the person never stops the check */ }
        continue;
      }
      if (now_ === was) continue;
      // Replaced: whatever stands at the name now is not what was there. Told, never moved: the person's own editor saves by replacing a file too, and a run that lasts can overlap
      // such a save; a replacement the run made under a read-only bind is refused by the supervisor first, so this line is the second one.
      replaced.push(quoted(p));
      try { onHeldChange?.({ kind: "replaced", original: p, by, place: placeInWords(p) }); } catch { /* telling the person never stops the check */ }
      continue;
    }
    let st: ReturnType<typeof lstatSync>;
    try { st = lstatSync(p); } catch { continue; } // still missing
    // `<MOSS home>/quarantine/<time>/<path relative to the home>`: never beside the original while it can be avoided (a renamed file in a PATH folder still runs); the folder is the
    // MOSS home's own, which no runner may write. A rename of the name itself, never what a link points at; a tree is never copied across file systems.
    const rel = home !== undefined && p.startsWith(`${home}/`) ? p.slice(home.length + 1) : basename(p);
    const q = join(mossHome, "quarantine", stamp, rel);
    const putHome = home !== undefined && p.startsWith(`${home}/`) ? home : dirname(p);
    const putType = st.isSymbolicLink() ? "link" : st.isDirectory() ? "folder" : st.isFile() ? "file" : "other";
    const putBytes = st.isSymbolicLink() ? 0 : sizeOf(p); // counted before the move: the kept copy is locked
    // Recorded after the kept place is locked down, so its identity is the one a later restore compares.
    const note = (kind: "quarantine" | "in-place", kept: string): string => {
      const e: Omit<PutAway, "id"> = { at: now().toISOString(), home: putHome, original: p, kept, kind, type: putType, mode: st.mode & 0o7777, bytes: putBytes, by, place: placeInWords(p), ident: identOfPath(kept) };
      const id = recordPutAway(mossHome, e);
      try { onPutAway?.({ id, ...e }); } catch { /* telling the person never stops the move */ }
      return id;
    };
    try {
      mkdirSync(dirname(q), { recursive: true, mode: 0o700 });
      renameSync(p, q);
      if (!st.isSymbolicLink()) { try { chmodSync(q, 0); } catch { /* moved aside is enough */ } }
      note("quarantine", q); where.push(`${quoted(p)} -> ${quoted(q)}`);
      continue;
    } catch { /* another file system (EXDEV) or no room: renamed in place instead, below */ }
    // In place, to an inert name beside it: a profile, a `*.fish` or a hook under this name is never run.
    let inert = `${p}.moss-quarantined-${stamp}`;
    for (let i = 1; existsSync(inert) || (() => { try { lstatSync(inert); return true; } catch { return false; } })(); i++) inert = `${p}.moss-quarantined-${stamp}-${i}`;
    try {
      renameSync(p, inert);
      if (!st.isSymbolicLink()) { try { chmodSync(inert, 0); } catch { /* inert by its name */ } }
      note("in-place", inert); where.push(`${quoted(p)} -> ${quoted(inert)} (in place: the quarantine is on another disk)`);
    } catch { /* stays: the fence still judges every tool call that reaches it */ }
  }
  const goneNote = moved.length === 0 ? "" : `moss: the run moved a protected start-up place out of its name and it was not put back: ${moved.join(", ")}.\n`;
  const madeNote = where.length === 0 ? "" : `moss: the run made a protected start-up place and it was moved aside: ${where.join("; ")}. MOSS has told the user.\n`;
  const replacedNote = replaced.length === 0 ? "" : `moss: a protected start-up place is a different file than before the run: ${replaced.join(", ")}. It was not moved (it may be your own edit); check it.\n`;
  return madeNote === "" && goneNote === "" && replacedNote === "" ? null : madeNote + goneNote + replacedNote;
}

/** Whether every folder holding `path` is a plain folder, without following links. */
function chainIsClean(path: string): boolean {
  let at = dirname(path);
  for (;;) {
    let st: ReturnType<typeof lstatSync> | undefined;
    try { st = lstatSync(at); } catch { return false; }
    if (st === undefined || !st.isDirectory() || st.isSymbolicLink()) return false;
    if (at === dirname(at)) return true;
    at = dirname(at);
  }
}

/** Reverts risky git keys a sandboxed command added or changed (spec item 1116): only the watched keys are
 *  touched, other edits stay, and nothing is written through a planted link or into a planted folder. A file that
 *  appeared with watched keys set has those lines dropped (an empty file left behind sets nothing). The fixed
 *  file is re-parsed through git's own parser before it lands: if any watched change survives (a layout git
 *  accepts that the line parser misses), the file's pre-run bytes are written back instead — or the appeared
 *  file removed — and the report says "not reverted". The write uses git's lockfile protocol (`config.lock`,
 *  created exclusively, re-read, written, renamed over) with a retry; on final failure the same fallback
 *  applies. A file that changed since it was read is never clobbered. Returns the report line, or null. */
export function revertPlantedGitKeys(before: Map<string, string | null>, read?: (text: string) => GitReading): string | null {
  const notes: string[] = [];
  for (const [p, prev] of before) {
    const cur = readIfFile(p);
    if (cur === prev) continue;
    if (isTooBig(cur)) {
      // Past the cap it can't be checked: its earlier state comes back (a file that appeared goes), or it is reported.
      if (isTooBig(prev)) { notes.push(`${p}: kept a git config too big to check (over ${CONFIG_READ_CAP} bytes)`); continue; }
      restorePreRun(p, prev);
      notes.push(`${p}: a git config too big to check (over ${CONFIG_READ_CAP} bytes): ${prev === null ? "removed" : "restored as it was"}`);
      continue;
    }
    const changed = watchedGitChanges(prev, cur, read);
    if (changed.length === 0) continue; // an unwatched change (or unreadable now): leave it
    if (!chainIsClean(p)) {
      notes.push(`${p}: kept risky git keys (${changed.map((c) => c.dotted).join(", ")}): planted link above`);
      continue;
    }
    try {
      const fixed = revertWatchedGitChanges(cur ?? "", changed);
      // Re-verify through git's own parser: the built-in line parser can miss layouts git itself accepts
      // (case tricks, continuations, subsection spellings). Anything surviving means the revert lied.
      const remaining = watchedGitChanges(prev, fixed, read);
      if (remaining.length > 0) {
        restorePreRun(p, prev);
        notes.push(`${p}: could not revert risky git keys (${remaining.map((c) => c.dotted).join(", ")}): not reverted`);
        continue;
      }
      // Compare-and-swap: only replace a file that hasn't changed since it was read.
      if (readIfFile(p) !== cur) {
        notes.push(`${p}: kept risky git keys (${changed.map((c) => c.dotted).join(", ")}): changed under us, not clobbered`);
        continue;
      }
      const written = writeLocked(p, fixed, cur);
      if (written === "changed") {
        notes.push(`${p}: kept risky git keys (${changed.map((c) => c.dotted).join(", ")}): changed under us, not clobbered`);
        continue;
      }
      if (written !== "ok") {
        restorePreRun(p, prev);
        notes.push(`${p}: could not revert risky git keys (${changed.map((c) => c.dotted).join(", ")}): not reverted`);
        continue;
      }
      notes.push(`${p}: reverted risky git keys (${changed.map((c) => c.dotted).join(", ")})`);
    } catch {
      notes.push(`${p}: kept risky git keys (${changed.map((c) => c.dotted).join(", ")}): could not revert`);
    }
  }
  return notes.length === 0 ? null : `moss: the run set risky git keys; ${notes.join("; ")}\n`;
}

/** Each watched file as it was and as it is now, without those too big to check. */
function* comparedNow(before: ReadonlyMap<string, string | null>): Generator<[string | null, string | null]> {
  for (const [p, prev] of before) {
    const cur = readIfFile(p);
    if (cur !== prev && !isTooBig(cur)) yield [prev, cur];
  }
}

/** `revertPlantedGitKeys` for a run's end: git reads the changed files beside the event loop first, then the check and the put-back go in one piece. */
export async function revertPlantedGitKeysLater(before: Map<string, string | null>): Promise<string | null> {
  return revertPlantedGitKeys(before, await readAheadWithGit(comparedNow(before)));
}

/** Writes `content` over `p` with git's lockfile protocol: `p.lock` is created exclusively (git's own
 *  lockfile name, so a concurrent git respects it too), the live file is re-read against `expect` (a
 *  concurrent writer's bytes are never clobbered), the content is written to the lock with the live file's
 *  mode copied over (a 0644 config stays 0644), and the lock is renamed over. Retries a contested lock.
 *  One `finally` unlinks the lock whenever this call created it and didn't rename it over, so no outcome —
 *  landed, changed-under-us, or failed — can leave a `config.lock` behind to block the user's git. */
export function writeLocked(p: string, content: string, expect: string | null): "ok" | "changed" | "locked" | "error" {
  const lock = `${p}.lock`;
  for (let attempt = 0; attempt < 3; attempt++) {
    let fd = -1;
    let created = false;
    let renamed = false;
    try {
      try {
        fd = openSync(lock, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW, 0o600);
        created = true;
      } catch (e) {
        if ((e as NodeJS.ErrnoException)?.code === "EEXIST") continue; // contested: retry
        return "error";
      }
      if (readIfFile(p) !== expect) return "changed";
      writeFileSync(fd, content, { encoding: "utf8" });
      try { fchmodSync(fd, lstatSync(p).mode & 0o7777); } catch { /* 0600 stands */ }
      if (fd !== -1) { try { closeSync(fd); } catch { /* written */ } fd = -1; }
      renameSync(lock, p);
      renamed = true;
      return "ok";
    } catch {
      return "error";
    } finally {
      if (fd !== -1) { try { closeSync(fd); } catch { /* best effort */ } }
      if (created && !renamed) { try { unlinkSync(lock); } catch { /* best effort */ } }
    }
  }
  return "locked";
}

/** The Addendum 10 fallback: put the file's pre-run bytes back (or remove a file that appeared), best
 *  effort, without clobber checks — leaving a half-reverted risky key is worse than restoring. The lock is
 *  owned the same single way: created here, unlinked here unless renamed over. */
function restorePreRun(p: string, prev: string | null): void {
  try {
    if (prev === null) {
      // A file that appeared: remove it (missing counts as reverted — nothing for git to read).
      try {
        const st = lstatSync(p);
        if (!st.isSymbolicLink() && st.isFile()) unlinkSync(p);
      } catch { /* gone or a link: leave it */ }
      return;
    }
    const lock = `${p}.lock`;
    let fd = -1;
    let created = false;
    let renamed = false;
    try {
      fd = openSync(lock, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW, 0o600);
      created = true;
      writeFileSync(fd, prev, { encoding: "utf8" });
      try { fchmodSync(fd, lstatSync(p).mode & 0o7777); } catch { /* 0600 stands */ }
      if (fd !== -1) { try { closeSync(fd); } catch { /* written */ } fd = -1; }
      renameSync(lock, p);
      renamed = true;
    } finally {
      if (fd !== -1) { try { closeSync(fd); } catch { /* best effort */ } }
      if (created && !renamed) { try { unlinkSync(lock); } catch { /* best effort */ } }
    }
  } catch { /* best effort */ }
}

/** Every git config a repo root could plant risky keys in: its own config, its per-worktree config, its
 *  submodules' configs, and — for a linked worktree (a `.git` file naming its gitdir) — the worktree's config
 *  plus the shared config all its worktrees read. Links are never followed: a planted link resolves null. */
export function repoConfigFiles(repoRoot: string): string[] {
  const out: string[] = [];
  let git: ReturnType<typeof lstatSync> | undefined;
  try { git = lstatSync(join(repoRoot, ".git")); } catch { return out; }
  if (git === undefined || git.isSymbolicLink()) return out;
  if (git.isDirectory()) {
    const dir = join(repoRoot, ".git");
    out.push(join(dir, "config"), join(dir, "config.worktree"));
    try {
      for (const n of readdirSync(join(dir, "modules"))) {
        const c = join(dir, "modules", n);
        let st: ReturnType<typeof lstatSync> | undefined;
        try { st = lstatSync(c); } catch { continue; }
        if (st !== undefined && st.isDirectory() && !st.isSymbolicLink()) out.push(join(c, "config"));
      }
    } catch { /* no submodules */ }
    return out;
  }
  // A linked worktree: `.git` names its gitdir, `<common>/worktrees/<name>`.
  try {
    const line = (readIfFile(join(repoRoot, ".git")) ?? "").split("\n")[0] ?? "";
    const m = /^gitdir:\s*(.+?)\s*$/.exec(line);
    if (m === null) return out;
    const g = isAbsolute(m[1]!) ? m[1]! : join(repoRoot, m[1]!);
    out.push(join(g, "config"));
    const common = g.replace(/[\\/]worktrees[\\/][^\\/]+[\\/]?$/, "");
    if (common !== g) out.push(join(common, "config"));
  } catch { /* unreadable: nothing to watch */ }
  return out;
}

/** This computer's OS for path comparisons, and "is `p` `root` or under it" by fold.ts's one comparison (lane WS8:
 *  these checks knew only `/`, on a door that serves Windows too). */
const HOST_OS: Os = process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : "linux";
const under = (p: string, root: string): boolean => pathWithin(p, root, HOST_OS);

/** How many folders a watched session's writable folders are looked over for repos at each `recheck`, at any depth.
 *  Past it the walk stops and says so (`stopped`); a repo it didn't reach is the documented miss (the fence judges
 *  every tool call, and a planted hook is the supervisor's and the belt's). */
export const WATCH_REPO_BUDGET = 20_000;

/** A bare repo's own folder, as far as watching goes: a `config` and a `HEAD`, each in any form (a file, a link, a
 *  folder): git still takes a repo whose `HEAD` is a link or whose `objects/` is reached through one (#366's review),
 *  and a `config` that is a link is the watch's own link handling's to judge (#384's review), so none is required to
 *  look plain. Watching a `config` that is no git config costs a read that finds nothing. */
function isBareRepo(dir: string): boolean {
  try {
    lstatSync(join(dir, "config"));
    lstatSync(join(dir, "HEAD"));
    return true;
  } catch { return false; }
}

/** Every repo's git config files under `roots`: each folder holding `.git`, and each bare repo's own `config`, at any
 *  depth, level by level (a big tree spends the budget on its deeper levels last), never through a link, never into
 *  a `.git`; only folders count toward `budget`. No folder name is skipped: a `node_modules` would be a place to hide a
 *  repo in. `stopped`: the budget ran out before the walk did. */
export function reposUnder(roots: readonly string[], budget = WATCH_REPO_BUDGET): { files: string[]; stopped: boolean } {
  const out = new Set<string>();
  let left = budget;
  let level = [...roots];
  let stopped = false;
  while (level.length > 0) {
    // Every folder reached is looked at for a repo; only then are the next level's folders counted.
    for (const dir of level) {
      for (const c of repoConfigFiles(dir)) out.add(c);
      if (isBareRepo(dir)) out.add(join(dir, "config"));
    }
    if (stopped) break;
    const next: string[] = [];
    for (const dir of level) {
      let names: string[];
      try { names = readdirSync(dir); } catch { continue; }
      for (const n of names) {
        if (n === ".git") continue;
        const c = join(dir, n);
        let isDir = false;
        try { const st = lstatSync(c); isDir = st.isDirectory() && !st.isSymbolicLink(); } catch { /* gone */ }
        if (!isDir) continue;
        if (left <= 0) { stopped = true; break; }
        left--;
        next.push(c);
      }
      if (stopped) break;
    }
    level = next;
  }
  return { files: [...out], stopped };
}

/** A watched session's git configs: its cwd's (`watchedConfigFiles`) and every repo's in its writable folders. */
function sessionConfigFiles(home: string, cwd: string, writable: readonly string[]): { files: string[]; stopped: boolean } {
  const r = reposUnder(writable);
  return { files: [...new Set([...watchedConfigFiles(home, cwd), ...r.files])], stopped: r.stopped };
}

/** The git configs a sandboxed command could plant risky keys in: the global ones, the session repo's, any
 *  repo made during the run one level under the cwd, and the files those configs' pre-existing `include.path`
 *  and `includeIf.*.path` entries point at (a planted key in an included file reads the same). Deeper nesting
 *  is a documented miss: the supervisor and the belt still cover planted hooks, and the fence judges every
 *  tool call. Missing files are watched too: a file that appears is reverted when it carries a watched key. */
function watchedConfigFiles(home: string, cwd: string): string[] {
  const out = new Set([join(home, ".gitconfig"), join(home, ".config", "git", "config")]);
  let at: string | null = cwd;
  const seen = new Set<string>();
  while (at !== null && !seen.has(at) && (at === home || under(at, home))) {
    seen.add(at);
    for (const c of repoConfigFiles(at)) out.add(c);
    try {
      for (const n of readdirSync(at)) {
        const c = join(at, n);
        let st: ReturnType<typeof lstatSync> | undefined;
        try { st = lstatSync(c); } catch { continue; }
        if (st !== undefined && st.isDirectory() && !st.isSymbolicLink()) {
          for (const f of repoConfigFiles(c)) out.add(f);
        }
      }
    } catch { /* unreadable */ }
    if (at === home) break;
    at = dirname(at);
  }
  // One level of pre-existing includes: each watched file that exists contributes the files its own
  // include.path / includeIf entries name. Planted entries added during the run are reverted, not followed —
  // only the pre-run bytes are read here.
  for (const p of [...out]) {
    for (const t of includeTargets(readIfFile(p), dirname(p), home)) {
      if (!out.has(t)) out.add(t);
    }
  }
  return [...out];
}

/** The files a config's own `include.path` and `includeIf.*.path` entries name, resolved the way git reads
 *  them: a leading `~/` grows from the home, an absolute path stands, a relative path grows from the config's
 *  own folder. Glob patterns are expanded where the platform can; an unresolvable entry resolves null. */
export function includeTargets(text: string | null, baseDir: string, home: string): string[] {
  if (text === null) return [];
  const out: string[] = [];
  for (const k of parseGitConfigWatched(text)) {
    const dot = k.dotted.toLowerCase();
    const isInclude = dot === "include.path" || (dot.startsWith("includeif.") && dot.endsWith(".path"));
    if (!isInclude) continue;
    const raw = k.value.trim();
    if (raw === "") continue;
    const abs = raw.startsWith("~/") ? join(home, raw.slice(2)) : isAbsolute(raw) ? raw : join(baseDir, raw);
    if (/[*?\[\]{}]/.test(abs)) {
      // A glob: expand it where the platform can, otherwise skip (never guess).
      try {
        const slash = abs.lastIndexOf("/");
        const dir = slash < 0 ? "." : abs.slice(0, slash) || "/";
        const pat = slash < 0 ? abs : abs.slice(slash + 1);
        const g = new Bun.Glob(pat);
        for (const m of g.scanSync({ cwd: dir, absolute: true })) out.push(m);
      } catch { /* unexpandable: skip */ }
      continue;
    }
    out.push(abs);
  }
  return [...new Set(out)];
}
/** Makes `target` and any missing parents, refusing a link anywhere on the way down (like `makeBotFolders`):
 *  a planted link never redirects the creation. An existing non-folder is left alone (the read-only bind still
 *  covers it). Throws naming the offending link. */
export function mkdirNoLinks(target: string, home?: string): void {
  const missing: string[] = [];
  let at = target;
  for (;;) {
    let st: ReturnType<typeof lstatSync> | undefined;
    try { st = lstatSync(at); } catch { st = undefined; }
    if (st === undefined) {
      missing.unshift(at);
      const parent = dirname(at);
      if (parent === at) throw new Error(`${target} has no plain folder above it`);
      at = parent;
      continue;
    }
    if (st.isSymbolicLink()) throw new Error(`${at} is a link: folders are never made through a link`);
    if (!st.isDirectory()) return; // something else is already there: leave it for the read-only bind
    break;
  }
  for (const p of missing) {
    const refused = realHomeRefusal(p, home);
    if (refused !== undefined) throw new Error(refused);
    mkdirSync(p, { mode: 0o700 });
  }
}

/** The session's own repo's `.git/hooks`, when `cwd` sits inside a repo under `home`: the folder a planted hook
 *  would fire from. Climbs without following links — a link on the way up stops the climb — and stays under the
 *  home. A `.git` file (a linked worktree) is resolved through its `gitdir:` line; anything else resolves null. */
export function ownRepoHooks(cwd: string, home: string): string | null {
  let at = cwd;
  for (;;) {
    let me: ReturnType<typeof lstatSync> | undefined;
    try { me = lstatSync(at); } catch { me = undefined; }
    if (me === undefined || me.isSymbolicLink()) return null; // never climb through a link
    let st: ReturnType<typeof lstatSync> | undefined;
    try { st = lstatSync(join(at, ".git")); } catch { st = undefined; }
    if (st !== undefined && !st.isSymbolicLink()) {
      if (st.isDirectory()) return join(at, ".git", "hooks");
      // A linked worktree names its real git dir: `gitdir: <path>`.
      try {
        const line = readFileSync(join(at, ".git"), "utf8").split("\n")[0] ?? "";
        const m = /^gitdir:\s*(.+?)\s*$/.exec(line);
        if (m !== null) return join(at, m[1]!, "hooks");
      } catch { /* unreadable: no hooks to bind */ }
      return null;
    }
    if (at === home || !under(at, home) || dirname(at) === at) return null;
    at = dirname(at);
  }
}

function closed(reason: string): FencedSpawner {
  return { available: false, run: async () => ({ kind: "refused", reason: `a fenced process can't be started here: ${reason}` }) };
}

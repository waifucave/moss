// The computer node's Bash (the controller's wiring ruling, item 3; C-M2 part 2): a tool call on this computer's tree
// runs through lane C's fenced process (`fencedSpawner`): Seatbelt on macOS, bubblewrap on Linux, and the Windows fence
// (`win-fenced.ts`) on Windows, where every call is refused with the reason until that fence is set up.
// There is no fallback to a plain shell, and a spawner that can't start a fenced process here refuses
// each call. The daemon's parts build it over their one MossFence (lane XC). The one exception is a call the tree service
// says has no sandbox at the level here (`ctx.open`, `tree/peer-open.ts`): it runs as a bot's own command here.
//
// The run is the caller's (`who`): a bot's own session gets its bot's reach, a coding session its own. Another
// computer's call (a peer) gets never more than a bot here (fence/peer-floor.ts): a fresh temp folder of its own for
// the call, its one write root and its TMPDIR, removed after it; the user's secret places unread; the fence's set,
// closed doors and network rule as for anyone. The child's environment is built here, whole: a fixed PATH, the user's
// home and a temp folder (TMPDIR: a bot's own scratch folder for its own runs, the peer's own folder for a peer's,
// the fence's temp folder for the rest), nothing inherited from the daemon (no keys, no tokens).
//
// Step 3b: a peer's command may also write the folder it runs in, where the tree service says so (`ctx.write`, by
// `peerFolderFor`), under exactly the local bot sandbox's denies there (`peerFolderDenies`). Such runs go one at a
// time per folder (and with any run in a folder holding it or inside it), and the folder's real path is read again
// right before each: no other peer command can then swap it for a link between the service's check and the spawn (a
// temp-only one can't write its parent, and one granted a folder elsewhere can't reach it).
import { createHash } from "node:crypto";
import { chmodSync, lstatSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { blocking, during } from "../loop-watch";
import { join, win32 } from "node:path";
import type { Caller, Level, Os } from "@waifucave/moss-protocol";
import { fenceContextFor, ownFoldersOf } from "../contracts/fence";
import { mkdirNoLinks } from "../fence/fenced-process";
import { pathWithin } from "../fence/fold";
import { peerFolderDenies, peerFolderFor, peerFolderLookOffLoop, type PeerFloorOptions, type PeerOutsideDeps, type PeerWriteFolder } from "../fence/peer-floor";
import { windowsDriveHint } from "../fence/win-network-drive";
import { openEnv } from "../fence/open-env";
import { backgroundTimeoutMs } from "../fence/command-timeout";
import { OPEN_SPAWNER, type EndProblems, type FencedRunResult, type FencedSpawner } from "../fence/spawn";
import { shellRefusal } from "../tree/peer-open";
import type { ToolExecutor, ToolRunContext } from "../tree/service";

/** How long a Bash call runs when it doesn't say (Claude Code's default). */
export const BASH_DEFAULT_TIMEOUT_MS = 120_000;
/** The longest a Bash call may ask for (Claude Code's limit). */
export const BASH_MAX_TIMEOUT_MS = 600_000;

export interface FencedExecutorOptions {
  /** Lane C's fenced process for this computer (`fencedSpawner({ fence })`); never `FENCED_SPAWN_NOT_YET`. */
  spawner: FencedSpawner;
  /** The user's home folder: `HOME` in the child's environment. */
  home: string;
  /** The fence's temp folder (`MossFence`'s `temp`, which every caller may write): `TMPDIR` in the child's
   *  environment, so tools that make temp files don't fall back to a folder the sandbox refuses. A bot's own run gets
   *  its own scratch folder instead (with `mossHome`; the owner's ruling). */
  temp?: string;
  /** The MOSS home, for a bot's own scratch folder (`<home>/scratch/<bot>`, `ownFoldersOf`): a bot's session or
   *  side thread runs with it as `TMPDIR`. */
  mossHome?: string;
  os: Os;
  /** Another computer's call (a `peer`): the fenced process it runs on, built for its own fresh temp folder `root`, its
   *  one write root (`peerFence`, fence/peer-floor.ts). The folder is made under `temp` for the call and removed
   *  after it. Without it, a peer's command is refused here. */
  peerSpawner?: (root: string, folder?: PeerWriteFolder) => FencedSpawner;
  /** What a peer's folder is judged against here (step 3b, `peerFolderFor`): the homes, the OS and the PATH's folders
   *  now. Without it, a peer's command writes only its own temp folder, as before. */
  peerFloor?: PeerFloorOptions & { pathFolders: () => readonly string[]; /** A folder outside the ordinary ones is judged as a bot's RequestAccess judges it (macOS and Linux). */ outside?: PeerOutsideDeps };
  /** The holder's own notice for the PERSON here (not a card: shown, and kept in the log): a peer's command whose end
   *  left its folder not fully checked, or a path in it that couldn't be moved aside (`holderNoticeText`). At most one
   *  per folder per `HOLDER_NOTICE_WINDOW_MS`. */
  holderNotice?: (text: string, about: HolderNoticeAbout) => void;
  /** The calling computer's name from its device (this computer's registry), for that notice; none, plain words. */
  computerName?: (device: string) => string | undefined;
  /** The clock for that window (tests). */
  now?: () => number;
  /** The daemon's log (a peer call's temp folder that couldn't be removed). */
  log?: (line: string) => void;
}

/** What a holder's notice is about, beside its sentence: the calling computer's name and the folder, which the engine's notice
 *  (engine-notices/) keys on; `unchecked` when the end left more than MOSS could check, else a path it couldn't move aside. */
export interface HolderNoticeAbout { computer: string; folder: string; what: "unchecked" | "not-moved"; /** The path it couldn't move aside (`not-moved`). */ file?: string }

/** The callers the node's executor serves: another computer's calls, judged by the tree service first. */
export const EXECUTOR_CALLERS: ReadonlySet<Caller["kind"]> = new Set(["peer"]);

/** How often one folder may raise the holder's notice. */
export const HOLDER_NOTICE_WINDOW_MS = 60 * 60_000;

/** The holder's notice: MOSS's own fixed words for what a command from another computer left that MOSS couldn't check or move
 *  aside. No name of a computer, folder or file is inside the sentence (another computer or the command chose them): they go in
 *  the notice's `where` (`HolderNoticeAbout`), shown apart as names. */
export function holderNoticeText(p: EndProblems): string {
  const what = p.unswept.length > 0
    ? "left files MOSS couldn't check"
    : "left a file MOSS couldn't move aside";
  return `A command from another environment ${what}. Look there before you run git or open it in an editor.`;
}

/** The plain line the asking bot reads first when its call's folder wasn't left clean (the exit code stays). */
export const PEER_END_NOT_CLEAN = "[MOSS] This command's folder on this environment couldn't be fully checked after it ran (see the note); the person here has been told to look. Don't treat this run as a clean success.";

/** Where another computer's calls get their own folders: one parent per MOSS home (`moss-peer-<hash>` in the fence's
 *  temp folder), so a daemon on another home never sweeps them, and this daemon sweeps what a crash left
 *  (`sweepPeerFolders`). A local runner that may write the temp folder can reach them: it gains nothing it can't do
 *  already (a peer's folder holds only what that peer wrote for its call, and the peer is held to less than it). */
export function peerFolderParent(temp: string, mossHome?: string): string {
  return mossHome === undefined ? temp : join(temp, `moss-peer-${createHash("sha256").update(mossHome).digest("hex").slice(0, 12)}`);
}

/** Removes a peer call's own temp folder, and never throws: a folder in it the command left closed to its owner (a
 *  `chmod 000`, or a mode the sweep put back) is opened u+rwx, never through a link, and the removal tried again; what
 *  still can't go is left for the next start's sweep (`sweepPeerFolders`) and said in the log. */
export function removePeerRoot(root: string, log?: (line: string) => void): void {
  try { rmSync(root, { recursive: true, force: true }); return; } catch { /* below */ }
  const open = (dir: string): void => {
    let st;
    try { st = lstatSync(dir); } catch { return; }
    if (!st.isDirectory()) return; // a link or a file: never followed
    try { if ((st.mode & 0o700) !== 0o700) chmodSync(dir, (st.mode & 0o7777) | 0o700); } catch { return; }
    let names: string[] = [];
    try { names = readdirSync(dir); } catch { return; }
    for (const n of names) open(join(dir, n));
  };
  open(root);
  try { rmSync(root, { recursive: true, force: true }); } catch (e) {
    log?.(`[environments] another environment's call left its temp folder ${root} (${e instanceof Error ? e.message : String(e)}); the next start removes it`);
  }
}

/** Removes the peer folders a stopped daemon left behind (at start: no peer call runs yet). */
export function sweepPeerFolders(temp: string, mossHome: string): void {
  const parent = peerFolderParent(temp, mossHome);
  try { if (!lstatSync(parent).isDirectory()) return; } catch { return; }
  for (const name of readdirSync(parent)) if (name.startsWith("peer-")) removePeerRoot(join(parent, name));
}

/** The PATH a fenced Bash call sees: the system's standard places, never the daemon's own PATH. */
export function fencedPath(os: Os): string {
  return os === "macos" ? "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin" : "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";
}

/** The computer node's executor over `o.spawner`. */
export function fencedExecutor(o: FencedExecutorOptions): ToolExecutor {
  const base: Record<string, string> = { PATH: fencedPath(o.os), HOME: o.home, LANG: "en_US.UTF-8", TERM: "dumb" };
  /** The caller's TMPDIR: a bot's own scratch folder (made when missing, never through a link), else the fence's. */
  const tempFor = (as: Caller): string | undefined => {
    const scratch = o.mossHome === undefined ? undefined : ownFoldersOf(fenceContextFor(as), o.mossHome).ownScratch;
    if (scratch !== undefined) {
      try {
        // Never through a link, at any level on the way down (lane C's `mkdirNoLinks`, as the fenced paths make theirs).
        mkdirNoLinks(scratch);
        if (lstatSync(scratch).isDirectory()) return scratch;
      } catch { /* fall back to the fence's own temp folder */ }
    }
    return o.temp;
  };
  // Peer runs that write a folder go one at a time PER FOLDER, by its real path (the head comment): a build in one folder
  // never holds a run in another; a run in a folder inside another's, or holding it, waits for that one too, since it
  // could swap a link in there. Temp-only runs are never held.
  const folderRuns = new Map<string, Promise<unknown>>();
  const overlaps = (a: string, b: string) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`) || a.startsWith(`${b}\\`) || b.startsWith(`${a}\\`);
  const oneAtATime = <T>(folder: string, fn: () => Promise<T>): Promise<T> => {
    const before = [...folderRuns].filter(([f]) => overlaps(f, folder)).map(([, p]) => p);
    const next = Promise.allSettled(before).then(fn);
    const held = next.catch(() => {});
    folderRuns.set(folder, held);
    void held.then(() => { if (folderRuns.get(folder) === held) folderRuns.delete(folder); });
    return next;
  };
  // The homes by their real paths, as the folder is (the service's `realFolder`): a home reached through a link
  // (macOS's /var → /private/var) would otherwise read every folder in it as outside the home. The daemon's own folder
  // class does the same (`folderClass`).
  const realOr = (p: string) => { try { return realpathSync.native(p); } catch { return p; } };
  // The holder's notice, at most once per folder per window.
  const noticed = new Map<string, number>();
  const now = o.now ?? Date.now;
  const tellHolder = (as: Caller, folder: string, p: EndProblems): void => {
    if (o.holderNotice === undefined) return;
    const at = now();
    const last = noticed.get(folder);
    if (last !== undefined && at - last < HOLDER_NOTICE_WINDOW_MS) return;
    noticed.set(folder, at);
    // Its name here (the peer caller carries only its device), or plain words: never a device id (the security reviewer's item 4).
    let named: string | undefined;
    if (as.kind === "peer") { try { named = o.computerName?.(as.device); } catch { named = undefined; } }
    const computer = typeof named === "string" && named.trim() !== "" ? named.trim() : "another environment";
    try { o.holderNotice(holderNoticeText(p), { computer, folder, what: p.unswept.length > 0 ? "unchecked" : "not-moved", ...(p.unswept.length > 0 ? {} : { file: p.notMoved[0]!.path }) }); } catch { /* a notice never fails the call */ }
  };
  const floor = o.peerFloor === undefined ? undefined : { ...o.peerFloor, userHome: realOr(o.peerFloor.userHome), mossHome: realOr(o.peerFloor.mossHome) };
  /** The folder a peer's run may write, with its denies; or why not now. macOS (Seatbelt holds the denies by pattern
   *  as each path opens), Linux (the agent runtime's own sandbox holds them, as for a local bot: the peer spawner's
   *  `peerFolderSpawnerLinux`) and Windows (the fence stamps what exists and the peer spawner checks the folder by
   *  identity before and after the run, `peerFolderSpawnerWindows`, which says itself when the folder can't be given). */
  const prepare = (folder: string, level?: Level, heldLinks?: readonly string[]): { folder: PeerWriteFolder } | { why: string } => {
    const held = (os: Os | undefined) => os === "macos" || os === "linux" || os === "windows";
    if (floor === undefined || !held(floor.os) || !held(o.os) || floor.os !== o.os) return { why: `this environment gives another environment's commands no folder, so it ran without access to ${folder}` };
    let real: string;
    try { real = realpathSync.native(folder); } catch { real = ""; }
    if (real !== folder || !lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) return { why: `${folder} changed before the command started, so it ran without access to it` };
    const f = { ...floor, pathFolders: floor.pathFolders() };
    return { folder: { path: folder, denyWrite: peerFolderDenies(folder, f, level, heldLinks) } };
  };
  /** The look for repositories `prepare`'s denies make, made first off the event loop where `prepare` would draw them. */
  const prepareLook = (folder: string, level?: Level): Promise<string[] | undefined> => {
    if (floor === undefined || floor.os !== o.os || (floor.os !== "macos" && floor.os !== "linux" && floor.os !== "windows")) return Promise.resolve(undefined);
    return peerFolderLookOffLoop(folder, { ...floor, pathFolders: floor.pathFolders() }, level);
  };
  return {
    ...(floor === undefined ? {} : {
      peerFolder: (x: Parameters<NonNullable<ToolExecutor["peerFolder"]>>[0]) => peerFolderFor(x, { ...floor, pathFolders: floor.pathFolders() }),
    }),
    async run(tool, input, ctx) {
      // Only another computer's call, judged by this computer's tree service (tree/service.ts `#run`): a session of
      // this computer's runs its commands in its own shell under the runtime's sandbox, never here, where the level and
      // the secret places don't apply (lane XC's C). Any other caller is refused, fail closed.
      if (!EXECUTOR_CALLERS.has(ctx.as.kind)) return { output: { error: `refused: this environment's executor runs only another environment's commands, not a ${ctx.as.kind} caller's` }, isError: true };
      if (ctx.open === true) return runOnce(tool, input, ctx, undefined);
      const wants = ctx.as.kind === "peer" && ctx.write !== undefined && "folder" in ctx.write ? ctx.write.folder : undefined;
      if (wants !== undefined) return oneAtATime(realOr(wants), () => runOnce(tool, input, ctx, wants));
      return runOnce(tool, input, ctx, undefined);
    },
  };

  async function runOnce(tool: string, input: unknown, ctx: ToolRunContext, wants: string | undefined): Promise<{ output: unknown; isError: boolean }> {
      if (tool !== "Bash") return { output: { error: `${tool} doesn't run through this environment's executor; only Bash does` }, isError: true };
      const i = (typeof input === "object" && input !== null ? input : {}) as { command?: unknown; timeoutMs?: unknown; shell?: unknown };
      if (typeof i.command !== "string" || i.command.length === 0) return { output: { error: "Bash: no command" }, isError: true };
      // The call's own shell choice (`shell: "powershell"`): only Windows has PowerShell; on a Mac or Linux
      // environment it is refused here, in one plain line, before anything runs. No choice: as before (bash).
      const shell = i.shell === undefined ? undefined : i.shell === "bash" || i.shell === "powershell" ? i.shell : null;
      if (shell === null) return { output: { error: `refused: a shell of ${JSON.stringify(String(i.shell))} isn't one this environment runs; name "bash" or "powershell"` }, isError: true };
      const noShell = shellRefusal(shell, o.os);
      if (noShell !== undefined) return { output: { error: noShell }, isError: true };
      const background = (i as { background?: unknown }).background === true && ctx.background === true;
      const asked = typeof i.timeoutMs === "number" && Number.isInteger(i.timeoutMs) && i.timeoutMs > 0 ? i.timeoutMs : BASH_DEFAULT_TIMEOUT_MS;
      // A background run is under no default timeout (it ends, is cancelled, or the link to its caller drops).
      const timeoutMs = background ? backgroundTimeoutMs(i.timeoutMs) : Math.min(asked, BASH_MAX_TIMEOUT_MS);
      // A run that keeps its stdin open or runs long streams as it goes, and holds nothing more for the caller than the
      // result's own capped copy; any other run gives its output once, at its end, as before.
      let streamed = { stdout: false, stderr: false };
      const live = ctx.stdin !== undefined || background;
      if (ctx.signal.aborted) return { output: { stdout: "", stderr: "", code: null, aborted: true }, isError: true };
      let r: FencedRunResult;
      // Another computer's call: its own fresh temp folder, its only write root (fence/peer-floor.ts), gone after it;
      // and the folder it runs in, when the service gave it (step 3b) and it is still that folder now.
      let peerRoot: string | undefined;
      let note: string | undefined = ctx.write !== undefined && "why" in ctx.write ? ctx.write.why : undefined;
      let ready: ReturnType<typeof prepare> | undefined;
      try {
        let spawner = o.spawner;
        let tmp: string | undefined;
        // No sandbox at the level here (`tree/peer-open.ts`): as a bot's own command here, with what the person's signed-in tools are found by.
        const open = ctx.open === true;
        // (Windows: the fence's own way for a command as the person, `FencedRun.network`.)
        if (open) { if (o.os !== "windows") spawner = OPEN_SPAWNER; }
        else if (ctx.as.kind === "peer") {
          if (o.peerSpawner === undefined || o.temp === undefined) return { output: { error: "refused: this environment runs no commands for other environments" }, isError: true };
          const parent = peerFolderParent(o.temp, o.mossHome);
          blocking("peer command: check temp parent", () => mkdirNoLinks(parent));
          // Windows can spend seconds creating even an empty directory on
          // a busy volume. Await creation before handing the root to the fence.
          peerRoot = await during("peer command: create temp folder", () => mkdtemp(join(parent, "peer-")));
          // The look's held-link targets, handed to this command's draw as a value, once: the draw reads no link.
          const heldLinks = wants === undefined ? undefined : await prepareLook(wants, ctx.level);
          ready = wants === undefined ? undefined : prepare(wants, ctx.level, heldLinks);
          if (ready !== undefined && "why" in ready) note = ready.why;
          const folder = ready !== undefined && "folder" in ready ? ready.folder : undefined;
          spawner = folder === undefined ? o.peerSpawner(peerRoot) : o.peerSpawner(peerRoot, folder);
          tmp = peerRoot;
        } else tmp = tempFor(ctx.as);
        const env = open ? { ...openEnv(), HOME: o.home, TERM: "dumb" } : { ...base, ...(tmp === undefined ? {} : { TMPDIR: tmp }) };
        r = await spawner.run({
          command: i.command, cwd: ctx.cwd, env, timeoutMs, signal: ctx.signal, who: { caller: ctx.as }, ...(shell === undefined ? {} : { shell }), ...(open && o.os === "windows" ? { network: true } : {}),
          ...(ctx.stdin === undefined ? {} : { stdinPort: ctx.stdin }),
          ...(live ? { onOutput: (text: string, stream: "stdout" | "stderr") => { streamed = { ...streamed, [stream]: true }; ctx.output(text, stream); } } : {}),
        });
      } catch (e) {
        // A spawner that throws ran nothing we can vouch for: refused, with the reason.
        return { output: { error: `this environment's fenced process failed to start: ${e instanceof Error ? e.message : String(e)}` }, isError: true };
      } finally {
        if (peerRoot !== undefined) {
          const root = peerRoot;
          // Finish cleanup before returning the command's result. Keep the
          // existing no-link recovery for a folder left closed to its owner.
          try { await during("peer command: remove temp folder", () => rm(root, { recursive: true, force: true })); }
          catch { blocking("peer command: recover temp folder", () => removePeerRoot(root, o.log)); }
        }
      }
      // The sandbox's own word on the run's end (what it moved aside, a folder it couldn't fully check) joins the note,
      // never the command's output: a command can't print it, and its output can't push it out.
      const runNote = r.kind !== "refused" ? r.note : undefined;
      // The folder granted is the one the command started in, never more (the owner's ruling, kept narrow): a command
      // that met a refused write is told which folder that was, and how to ask for another one.
      const granted = ready !== undefined && "folder" in ready && r.kind === "exited" && r.code !== 0 && WRITE_REFUSED.test(r.stderr) ? grantedOnlyNote(ctx.treeCwd) : undefined;
      const drive = o.os === "windows" && ctx.open && r.kind !== "refused" ? windowsDriveHint(i.command, r.stderr) : undefined;
      const allNotes = [note, runNote, granted, drive].filter((n): n is string => n !== undefined && n.length > 0).join("\n");
      const noted = allNotes.length === 0 ? {} : { note: allNotes };
      if (r.kind === "refused") return { output: { error: `refused: ${r.reason}`, ...noted }, isError: true };
      // A peer's folder the end couldn't fully check, or a path in it it couldn't move aside: the PERSON here is told (the
      // holder's notice), and the asking bot's result is marked: its plain line first, an error, the exit code kept.
      // Only what is in the folder: the call's own temp root is removed after it anyway.
      // A root that isn't a path ("(the sweep)": the sweep failed) checked nothing, so it counts.
      // On Windows by the fence's own compare (case, either separator, a device prefix): a path spelled otherwise is still in it.
      const inFolder = (x: string) => wants !== undefined && (o.os === "windows" ? pathWithin(x, realOr(wants), "windows") : overlaps(x, realOr(wants)) && x.length >= realOr(wants).length);
      const isPath = (x: string) => (o.os === "windows" ? win32.isAbsolute(x) : x.startsWith("/"));
      const p = r.endProblems === undefined ? undefined : { unswept: r.endProblems.unswept.filter((u) => inFolder(u.root) || !isPath(u.root)), notMoved: r.endProblems.notMoved.filter((n) => inFolder(n.path)) };
      const notClean = ctx.as.kind === "peer" && wants !== undefined && p !== undefined && (p.unswept.length > 0 || p.notMoved.length > 0);
      if (notClean) tellHolder(ctx.as, wants!, p!);
      const stderr = notClean ? `${PEER_END_NOT_CLEAN}\n${r.stderr}` : r.stderr;
      // The fenced process gives its output at the end; it goes to the caller's stream once, in order.
      if (r.stdout && !streamed.stdout) ctx.output(r.stdout, "stdout");
      if (stderr && !streamed.stderr) ctx.output(stderr, "stderr");
      if (r.kind === "timeout") return { output: { stdout: r.stdout, stderr, code: null, timedOut: true, aborted: ctx.signal.aborted, ...noted }, isError: true };
      return { output: { stdout: r.stdout, stderr, code: r.code, aborted: ctx.signal.aborted, ...noted, ...(notClean ? { notClean: true } : {}) }, isError: r.code !== 0 || ctx.signal.aborted || notClean };
  }
}

/** What a sandbox says of a write it refused (Seatbelt and most tools: "Operation not permitted"; bubblewrap's
 *  read-only binds: "Read-only file system"; a file's own mode or Windows: "Permission denied", "Access is denied"). */
export const WRITE_REFUSED = /Operation not permitted|Read-only file system|Permission denied|Access is denied/i;

/** The line a peer's command gets when a write it tried was refused while it had its folder: which folder the card's
 *  yes granted (the one it started in, by its tree path) and how to ask for another (a command started in that one,
 *  which raises this computer's card for it). No folder is ever widened on its own. */
export function grantedOnlyNote(treeCwd: string): string {
  return `This command could write only in ${treeCwd}, the folder it was started in (never a .git or a setting that runs later there); a write anywhere else is refused. To write in another folder, start a command in that folder (cd <that folder> && …): this environment then asks for that folder.`;
}

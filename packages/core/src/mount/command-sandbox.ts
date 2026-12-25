// ONE COMMAND'S SANDBOX (lane XC's engine slice 2; the runtime's per-command `sandboxFor` callback, clover-sdk PR 107):
// the runtime asks the host before each sandboxed spawn of a bot's Bash and uses the WHOLE settings it gets for that
// spawn only (the file tools and the permission check keep the session's). This builds them from the session's own:
//   * Linux: one OUTER launcher stage per live point (Form A, `form-a.ts`: a fresh socketpair and token pipe for THIS
//     spawn; foreground, background and every retry make their own), and `launcher.bwrap`, the runtime's own
//     bubblewrap path, which must be one `moss-mount --bwrap-paths` accepts (otherwise there is no live folder on this
//     computer at all: the manager's support says so before any command).
//   * Linux, a command holding a write grant on a point, runtime 0.0.102+: that point re-opened for writes
//     (`withWritesThrough`, condition 25); below 0.0.102 read-only and the bot told.
//   * macOS (`macCommandSandboxFor`): the mount is the session's (the helper, started before the command), so the answer
//     carries no launcher: the session's settings, and for a command holding a write grant on a live point that point
//     re-opened for writes (`withWritesThrough`) and the helper's write lock opened while the command runs
//     (`mount.writable`), until the command's grants are let go (a background job it left running keeps them, and the
//     lock with them). Combined with the bot's socket disk into one answer (`combineCommandSandboxes`).
// EVERYTHING THE CALLBACK RECEIVES IS UNTRUSTED (the command text, the cwd the model moves with `cd`, `background`,
// `attempt`; `toolUseId` comes from the provider): no authority is keyed on any of it. Which points get a stage is the
// session's own state (`MountManager`), never the call's.
// A mount that never comes (the launcher's link ended without `mount.mounted`) makes that computer's place unavailable
// (`commandFailed`): the runtime refuses the run (its ready byte never came) and the bot is told once, in plain words;
// the next command runs without that mount.
import { closeSync, fstatSync, openSync, realpathSync } from "node:fs";
import { posix } from "node:path";
import type { SandboxSettingsConfig } from "@waifucave/clover-agent-sdk";
import type { Os } from "@waifucave/moss-protocol";
import { formALink, LAUNCHER_LINK_CLOSED, type FdOps, type FormALink, type LauncherStage } from "./form-a";
import type { SessionNetworkFacts } from "../fence/session-network";
import type { MountInvalidators } from "./invalidators";
import type { MountRequests } from "./link";
import type { MountManager, MountSupport } from "./manager";
import { mountTrace, mountTraceOn } from "./trace";
import { REQUIRED_WINTER_AGENT_SDK, versionAtLeast } from "../runtime-sdk/versions";
import { isOpenSandbox, openSandbox } from "../fence/open-level";
import { touchesLiveFolders } from "./grant-folders";

/** The first agent runtime that keeps the session's non-host denies under a per-command answer (clover-sdk PR 120). */
export const PER_COMMAND_RUNTIME_MIN = "0.0.101";

/** The first agent runtime that re-opens a write root inside a plain deny the host names (`filesystem.allowWriteWithin`,
 *  0.0.102): below it a granted command's live folder stays READ-ONLY in its shell (bubblewrap's read-only bind of the
 *  denied `home/` covers the mount under it), and the bot is told so. */
export const MOUNT_WRITES_RUNTIME_MIN = "0.0.102";

/** Why a live folder's point stayed closed to a granted command's writes: the runtime's `WriteNotReopenedCode`
 *  (0.0.102), and the engine's own `runtime` (below `MOUNT_WRITES_RUNTIME_MIN`) and `deny-around` (a plain deny in the
 *  DRAWN settings around the point, other than the own `home/` literal: the engine cannot know whose it is from its own
 *  draw, so its line names no cause; the runtime's structured `floor` is what names settings). */
export type WriteClosedCode = "runtime" | "deny-around" | "denied-path-itself" | "floor" | "unnamed-deny" | "protected" | "pattern" | "link" | "missing";

/** The bot's one line for a point a granted command can't write through, BY ITS CODE (never by the runtime's text). */
export function writeClosedLine(computer: string, code: WriteClosedCode): string {
  const where = `home/${computer}`;
  const way = `Change files there with \`cd ${where}/…\` (the command then runs on ${computer}) or the copy commands (\`cp\`, \`mv\` between home/<Environment>/ paths).`;
  switch (code) {
    case "runtime": return `${where} was read-only to this command although it may write there: this environment's agent runtime can't open a live folder for writing yet. ${way}`;
    case "deny-around": return `${where} was read-only to this command: a deny around this folder keeps it read-only, and MOSS never lifts one. ${way}`;
    case "floor": return `${where} was read-only to this command: your settings deny writes there (a deny of yours, a permission rule or the managed policy covers it), and MOSS never lifts one. ${way}`;
    case "missing": return `${where} was read-only to this command: the live folder wasn't there when the command started. The next command tries again.`;
    case "protected": return `${where} was read-only to this command: it lies in a place this environment's sandbox always protects. ${way}`;
    case "link": return `${where} was read-only to this command: its place goes through a link, which a write is never re-opened through. ${way}`;
    case "pattern": return `${where} was read-only to this command: a sandbox pattern covers it, which a write is never re-opened under. ${way}`;
    case "unnamed-deny": return `${where} was read-only to this command: another deny around it wasn't one MOSS could open. ${way}`;
    case "denied-path-itself": return `${where} was read-only to this command: the folder itself is denied. ${way}`;
  }
}

/** The bot's one line (said once per session) when a command with a live folder couldn't be given the session's own
 *  network: it ran with a network of its own, so a server another command of this session started on 127.0.0.1 isn't
 *  reachable from it. */
export const NETWORK_KEPT_APART_LINE = "A command with another environment's live folder ran in a network of its own this time, not this session's: a server your earlier commands started on 127.0.0.1 or localhost wasn't reachable from it. Run what needs that server in a command that doesn't use home/<Environment>/, or copy the files you need here first.";

/** The bot's one line when a command's live folder dropped while it ran (its link died). */
export function liveFolderDroppedLine(computer: string, why: string): string {
  return `The live folder for ${computer} dropped while that command ran (${why.replace(/[\u0000-\u001f\u007f-\u009f]/g, "?").slice(0, 200)}), so the command was stopped; the next command gets it anew.`;
}

type Fs = NonNullable<SandboxSettingsConfig["filesystem"]> & { allowWriteWithin?: string[] };
const GLOB = /[*?[]/;
const within = (p: string, root: string) => p === root || p.startsWith(root.endsWith("/") ? root : `${root}/`);
const strictlyWithin = (p: string, root: string) => p !== root && within(p, root);

/** Whether the runtime's glob `pattern` (`*` one segment, `**` any number, `[[]` a literal `[`) matches `path`. */
function globMatches(pattern: string, path: string): boolean {
  const seg = (s: string) => new RegExp(`^${s.split(/(\[\[\]|\*|\?)/).map((t) => t === "*" ? "[^/]*" : t === "?" ? "[^/]" : t === "[[]" ? "\\[" : t.replace(/[.+^${}()|[\]\\]/g, "\\$&")).join("")}$`);
  const ps = pattern.split("/").filter((s) => s !== ""), xs = path.split("/").filter((s) => s !== "");
  const go = (i: number, j: number): boolean => {
    if (i === ps.length) return j === xs.length;
    if (ps[i] === "**") { for (let k = j; k <= xs.length; k++) if (go(i + 1, k)) return true; return false; }
    return j < xs.length && seg(ps[i]!).test(xs[j]!) && go(i + 1, j + 1);
  };
  return go(0, 0);
}

/**
 * CONDITION 25 (writes through a live folder, per command; runtime 0.0.102's `allowWriteWithin`): the answer for a
 * command holding a write grant on these points. The session's drawn settings write-deny every scratch's `home/` by
 * PATTERN (`scratch/*\/home`) and its own by literal path too. The runtime never re-opens a root under a pattern deny
 * that matches it, so the answer drops the ONE pattern that matches the session's own `home/` and keeps the literal
 * deny of its own `home/` (added if the draw lacked it), names THAT literal alone in `allowWriteWithin` (any other plain
 * deny around a point is the person's or the policy's: the point stays closed, told), and adds the points to
 * `allowWrite`.
 * Why dropping that pattern opens nothing else to WRITES: no other scratch folder's `home/` lies under this bot's write
 * roots unguarded. Its roots hold no `scratch/` whole (the MOSS home is taken out of every root, `sandboxSettingsOf`);
 * the other scratch folders that ARE roots (open access lists each one there at the draw) have their `home/` denied by
 * literal path in the same draw; a bot's scratch folder made later is no root of this session; and the botless pattern
 * (`scratch/_/*\/home`, which guards `scratch/_`, a root) is kept. A botless session's own `home/` (whose pattern is
 * that one) gets no re-opening. Reads are untouched.
 * Returns the answer's filesystem and, for each point that can't be re-opened, why (by code); never throws.
 */
export function withWritesThrough(fs: Fs, o: { scratch: string; /** The scratch folder's other spelling, when the daemon's path to it goes through a link (`scratch` is then the canonical one, where the points lie and the sandbox matches). */ literalScratch?: string; points: readonly { computer: string; point: string }[]; exists: (path: string) => boolean }): { fs: Fs; closed: { computer: string; code: WriteClosedCode }[] } {
  const closed: { computer: string; code: WriteClosedCode }[] = [];
  const ownHome = posix.join(o.scratch, "home");
  const scratchRoot = posix.dirname(o.scratch);
  if (posix.basename(scratchRoot) === "_" || posix.basename(scratchRoot) !== "scratch") {
    return { fs, closed: o.points.map((p) => ({ computer: p.computer, code: "pattern" as const })) };
  }
  // The one pattern matching the own `home/`: `<MOSS home, its [ escaped>/scratch/*/home`.
  const ownPattern = `${scratchRoot.replace(/\[/g, "[[]")}/*/home`;
  // The daemon's own spelling of this scratch folder, when it goes through a link: a pattern drawn on it names the same folder
  // (the runtime resolves a glob's fixed folder), so it drops too. A plain deny drawn on it stays as drawn (denies only ever
  // grow) and is not added to: the runtime resolves it to the canonical own `home/` literal named below.
  const lit = o.literalScratch !== undefined && o.literalScratch !== o.scratch && posix.basename(posix.dirname(o.literalScratch)) === "scratch" ? o.literalScratch : undefined;
  const ownPatterns = lit === undefined ? [ownPattern] : [ownPattern, `${posix.dirname(lit).replace(/\[/g, "[[]")}/*/home`];
  const denyWrite = [...(fs.denyWrite ?? []).filter((d) => !ownPatterns.includes(d))];
  if (!denyWrite.includes(ownHome)) denyWrite.push(ownHome);
  const open: string[] = [];
  for (const { computer, point } of o.points) {
    if (!strictlyWithin(point, ownHome)) { closed.push({ computer, code: "denied-path-itself" }); continue; }
    if (!o.exists(point)) { closed.push({ computer, code: "missing" }); continue; }
    // What the runtime would refuse, said by the engine itself before it answers (so a change to the drawn denies
    // closes nothing silently): a pattern that still matches the point or a folder above it.
    const chain: string[] = [];
    for (let p = point; strictlyWithin(p, scratchRoot); p = posix.dirname(p)) chain.push(p);
    if (denyWrite.some((d) => GLOB.test(d) && chain.some((c) => globMatches(d, c)))) { closed.push({ computer, code: "pattern" }); continue; }
    if (denyWrite.some((d) => !GLOB.test(d) && d === point)) { closed.push({ computer, code: "denied-path-itself" }); continue; }
    // ONLY the own `home/` literal is ever named: it is the one plain deny MOSS draws around a point (the row over the
    // real drawn settings pins it). Any other plain deny around it is the person's or the policy's (one that reached
    // the drawn settings), and MOSS never lifts it: the point stays closed and the bot is told so.
    if (denyWrite.some((d) => !GLOB.test(d) && d !== ownHome && strictlyWithin(point, d))) { closed.push({ computer, code: "deny-around" }); continue; }
    open.push(point);
  }
  if (open.length === 0) return { fs, closed };
  return {
    fs: { ...fs, denyWrite, allowWrite: [...new Set([...(fs.allowWrite ?? []), ...open])], allowWriteWithin: [...new Set([...(fs.allowWriteWithin ?? []), ownHome])] },
    closed,
  };
}

/** The runtime's word on a spawn's writes, when it hands the host one (`sandboxForEnded(settings, report)`; NOT in
 *  0.0.102, which says it only in Bash's own note): read defensively, by code only. */
export function writeNotReopenedOf(report: unknown): { path: string; code: WriteClosedCode }[] {
  const list = report !== null && typeof report === "object" ? (report as { writeNotReopened?: unknown }).writeNotReopened : undefined;
  if (!Array.isArray(list)) return [];
  const codes = new Set<WriteClosedCode>(["denied-path-itself", "floor", "unnamed-deny", "protected", "pattern", "link", "missing"]);
  const out: { path: string; code: WriteClosedCode }[] = [];
  for (const e of list.slice(0, 64)) {
    const path = (e as { path?: unknown } | null)?.path, code = (e as { code?: unknown } | null)?.code;
    if (typeof path === "string" && typeof code === "string" && codes.has(code as WriteClosedCode)) out.push({ path, code: code as WriteClosedCode });
  }
  return out;
}

/** What the runtime passes the callback (all of it untrusted). */
export interface CommandCall {
  toolUseId?: string;
  command: string;
  cwd: string;
  background: boolean;
  attempt: number;
}

/** The settings for one spawn: the session's, with the launcher (Linux) the runtime's PR 107 adds. */
export type CommandSandbox = SandboxSettingsConfig & {
  launcher?: { outer?: LauncherStage[]; inner?: LauncherStage[]; bwrap?: string; unixSockets?: "host"; fdsOwned?: boolean; networkNamespace?: "joined" };
};

export interface CommandSandboxDeps {
  os: Os;
  mounts: Pick<MountManager, "prepare" | "attach" | "commandFailed" | "tell">;
  /** The pinned agent runtime's version (tests; otherwise `REQUIRED_WINTER_AGENT_SDK`). */
  runtime?: string;
  /** Whether a point is there now (tests; otherwise an lstat, no link followed: a folder). */
  exists?: (path: string) => boolean;
  /** Linux: `moss-mount` and the bubblewrap path both the launcher and the runtime accept; undefined: no Form A. */
  linux?: { mossMount: string; bwrap: string };
  /** Linux: the launcher pair and this computer's support, read again at EACH command (so a session whose runtime opened
   *  before support was there gets its live folders at its next command, with no reopen). Given, they replace `linux`
   *  and the hook's one reading at the open; a command with no pair or no per-command support runs as without a mount. */
  perCommand?: { pair: () => { mossMount: string; bwrap: string } | undefined; support: () => MountSupport };
  /** The holder's answers for `computer`'s mount, for this one call of `session` (slice 3): it writes there by its own grants alone. */
  requests: (computer: string, session: string, call: Pick<CommandCall, "toolUseId" | "command">) => MountRequests;
  writable: (computer: string, session: string) => boolean;
  fds?: FdOps;
  log?: (line: string) => void;
  /** Tests: the link maker. */
  link?: typeof formALink;
  /** Tests: a new descriptor on the same open file (default: the file opened again through `/proc/self/fd/<n>`, which works for a namespace's). */
  dupFd?: (fd: number) => number;
  /** The write grants settled for exactly this call in the driver's PreToolUse (`mount/writes.ts`): taken here, they are
   *  live for its mount's requests. Keyed by the call's tool-use id and command text: they FIND the grants, they grant
   *  nothing (what was judged, on the holder, is that command text). */
  writes?: {
    take(session: string, toolUseId: string | undefined, command: string): readonly { computer: string }[];
    /** `fn` once this call's grants are let go (its end, or its background tasks' end: `MountWrites.whenReleased`);
     *  false when it holds none now. Absent: at the spawn's end, as before. */
    whenReleased?(session: string, toolUseId: string | undefined, command: string, fn: () => void): boolean;
  };
  /** Every recorded entry's `home/` now (`mount/entry-records.ts`, one literal each, from the engine's records and never from
   *  a listing), added to EVERY answer's `denyWrite` so an entry made after the turn's draw is held in the next command. The
   *  answer merges with the person's floor and denies only grow. */
  entryHomes?: () => readonly string[];
  /** Each command's live mount, told to drop what its helper kept when a read rule changes on the other computer. */
  invalidators?: MountInvalidators;
}

/** `settings` with `homes` added to its `denyWrite` (none: as it is). */
export function withEntryHomes(settings: SandboxSettingsConfig, homes: readonly string[]): SandboxSettingsConfig {
  if (homes.length === 0) return settings;
  const fs = (settings.filesystem ?? {}) as NonNullable<SandboxSettingsConfig["filesystem"]>;
  return { ...settings, filesystem: { ...fs, denyWrite: [...new Set([...(fs.denyWrite ?? []), ...homes])] } };
}

/** The session's network stage for ONE command (`fence/session-network.ts`): when the session's launcher carries `networkNamespace: "joined"`, the
 *  command's own launcher must carry that stage and that option too, or its commands lose the session's namespace (and a mount stage alone under
 *  `joined` is exit 125 in the runtime's check). The stage's descriptors are the SESSION's, kept open for its whole life; a per-command answer
 *  is `fdsOwned`, so the runtime closes every stage descriptor after the spawn: the command gets its own copies of them (a new descriptor on the
 *  same open namespace), never the session's numbers.
 *
 *  A copy is made from a NUMBER, and a number can be closed and reused between the draw and the copy: each copy is checked against the identity
 *  (device and inode) the engine recorded for that very descriptor when it opened it (`facts`, kept beside the launcher, never in it: the runtime
 *  is not told of it), and a copy that is not the same open file is closed and refused. The session launcher must hold exactly ONE stage (the
 *  network stage). Undefined, with the reason logged once per session: the session has none, or it can't be given here (more or fewer than one
 *  stage, no identities, another bubblewrap than the mount launcher names, a copy that failed or is not what it should be); the command then runs
 *  with its mount alone and a network namespace of its own. */
export function networkStageFor(sessionLauncher: CommandSandbox["launcher"], bwrap: string, dup: (fd: number) => number, facts: SessionNetworkFacts | undefined, log?: (line: string) => void): LauncherStage[] | undefined {
  if (sessionLauncher?.networkNamespace !== "joined") return undefined;
  const stages = sessionLauncher.outer ?? [];
  const refuse = (why: string): undefined => { log?.(`${why}: the command keeps its mount alone and a network namespace of its own`); return undefined; };
  if (stages.length !== 1 || (sessionLauncher.inner ?? []).length > 0) return refuse(`the session's launcher holds ${stages.length} outer stage(s) and ${(sessionLauncher.inner ?? []).length} inner, not the one network stage`);
  const stage = stages[0]!;
  const fds = stage.fds ?? [];
  if (sessionLauncher.bwrap !== bwrap) return refuse(`the session's namespace and the mount name different bubblewrap paths (${String(sessionLauncher.bwrap)}, ${bwrap})`);
  if (facts === undefined || facts.identities.length !== fds.length || fds.length === 0) return refuse("the session's namespace has no recorded identity for its descriptors");
  const copies: number[] = [];
  const closeCopies = (): void => { for (const c of copies) { try { closeSync(c); } catch { /* closed */ } } };
  try {
    for (const [i, fd] of fds.entries()) {
      const c = dup(fd);
      copies.push(c);
      const st = fstatSync(c), want = facts.identities[i]!;
      if (st.dev !== want.dev || st.ino !== want.ino) { closeCopies(); return refuse(`descriptor ${fd} of the session's namespace is no longer the file the engine opened (it was closed and reused)`); }
    }
    return [{ ...stage, fds: copies }];
  } catch (err) {
    closeCopies();
    return refuse(`the session's namespace could not be handed to a command (${err instanceof Error ? err.message : String(err)})`);
  }
}

export const dupDescriptor = (fd: number): number => openSync(`/proc/self/fd/${fd}`, "r");

/** What the runtime accepts as a per-command answer: one that keeps the command in the sandbox. A bot conversation's own
 *  settings allow an approved escape (`allowUnsandboxedCommands: true`), and the runtime REFUSES an answer that carries it
 *  (or `excludedCommands`, or `hostFenced`: `perCommandFloorProblem`), so every answer states none and says
 *  `allowUnsandboxedCommands: false`. Whether a call runs outside the sandbox is decided before this callback is asked
 *  (the session's own settings), never by it. */
export function sandboxedOnly(s: SandboxSettingsConfig): SandboxSettingsConfig {
  const { allowUnsandboxedCommands: _a, excludedCommands: _e, hostFenced: _h, ...rest } = s as SandboxSettingsConfig & { hostFenced?: boolean };
  return { ...rest, allowUnsandboxedCommands: false };
}

/** A folder as the disk resolves it (its own spelling when it can't be resolved). */
const canonicalFolder = (path: string): string => { try { return realpathSync.native(path); } catch { return path; } };

/** Whether a live point the manager holds is there: answered from the manager's own state (the point came from a "live"
 *  mount, which the manager made and holds), never by a look at it: a look at a live folder from the engine's own thread
 *  waits on the other computer. Tests pass their own `exists`. */
const livePointThere = (_point: string): boolean => true;

/** The engine's side of the runtime's per-command callback for one bot session on Linux (Form A's launcher stages). */
export function commandSandboxFor(deps: CommandSandboxDeps, session: { id: string; scratch: string }, base: () => SandboxSettingsConfig, network?: SessionNetworkFacts) {
  const links = new Set<FormALink>();
  /** Each answer's own links, by the very answer object (the runtime's `sandboxForEnded` hands it back once its spawn
   *  is over: ended, refused, late, never spawned). Keyed by the engine's own object, never by anything the call says. */
  const byAnswer = new WeakMap<object, FormALink[]>();
  /** Links the engine itself ended before their mount came (the command ended, was refused or never spawned; the
   *  session stopped): no launcher failure, so the place stays as it is and the next command mounts anew. */
  const endedHere = new WeakSet<FormALink>();
  /** Each answer's re-opened points, by computer (the runtime's report, when it hands one, names them by path). */
  const reopenedBy = new WeakMap<object, Map<string, string>>();
  /** Each answer's call (its tool-use id and command): a link of a call whose grants a background job keeps ends with
   *  them, not with the spawn (a job its shell left running still writes through it). */
  const callBy = new WeakMap<object, CommandCall>();
  /** `computer\0code` lines already told this session (each said once). */
  const told = new Set<string>();
  const tell = (computer: string, code: WriteClosedCode) => {
    const k = `${computer}\0${code}`;
    if (told.has(k)) return;
    told.add(k);
    deps.mounts.tell(session.id, writeClosedLine(computer, code));
  };
  /** Computers whose live folder's drop was told and not followed by a fresh mount yet. */
  const dropTold = new Set<string>();
  const writesOn = versionAtLeast(deps.runtime ?? REQUIRED_WINTER_AGENT_SDK, MOUNT_WRITES_RUNTIME_MIN);
  // Why a command could not be given the session's network stage: said once per session (every command meets the same reason).
  let said = false;
  const networkSaid = (line: string): void => {
    if (said) return;
    said = true;
    deps.log?.(`[local-ports] ${line}`);
    // The bot is told too, once, in plain words: its command kept the live folder and lost the session's network.
    deps.mounts.tell(session.id, NETWORK_KEPT_APART_LINE);
  };
  const sandboxFor = async (call: CommandCall): Promise<CommandSandbox> => {
    // A session with no sandbox (`fence/open-level.ts`): the answer says so again and carries only the mount's stage, for a command that looks into `home/`
    // (the runtime puts a bubblewrap that holds nothing back behind it). Whether it may write there is the holder's word, as below.
    const drawn = base(), open = isOpenSandbox(drawn);
    const settings = open ? openSandbox() : withEntryHomes(sandboxedOnly(drawn), deps.entryHomes?.() ?? []);
    // The computers this very call holds a write grant on (settled in its PreToolUse): only those points are re-opened.
    const granted = new Set((deps.writes?.take(session.id, call.toolUseId, call.command) ?? []).map((g) => g.computer));
    // The launcher pair as it is NOW (read at each command when the wiring gives it so), else the one read at the open.
    const linux = deps.perCommand === undefined ? deps.linux : (() => { const s = deps.perCommand.support(); return "scope" in s && s.scope === "command" ? deps.perCommand.pair() : undefined; })();
    if (deps.os !== "linux" || linux === undefined || deps.fds === undefined) return settings;
    if (open && !touchesLiveFolders(call.command, call.cwd, [session.scratch, canonicalFolder(session.scratch)])) return settings;
    deps.mounts.attach(session.id, session.scratch);
    const points = await deps.mounts.prepare(session.id);
    if (points.length === 0) return settings;
    const outer: LauncherStage[] = [];
    const mine: FormALink[] = [];
    const writePoints: { computer: string; point: string }[] = [];
    for (const { computer, point, expect } of points) {
      if (expect === undefined) {
        deps.mounts.commandFailed(session.id, computer, "the live folder's place couldn't be read");
        continue;
      }
      let l: FormALink;
      try {
        l = await (deps.link ?? formALink)({
          mossMount: linux.mossMount, computer, point, expect, fds: deps.fds,
          requests: deps.requests(computer, session.id, call), writable: () => deps.writable(computer, session.id),
        });
      } catch (err) {
        // The descriptors couldn't be had: this command runs without that mount, and the place says why once.
        deps.mounts.commandFailed(session.id, computer, `the live folder's link couldn't be made (${err instanceof Error ? err.message : String(err)})`);
        continue;
      }
      links.add(l);
      mine.push(l);
      if (deps.invalidators !== undefined) { const off = deps.invalidators.add(computer, () => l.invalidate?.()); void l.closed.then(off); }
      let up = false;
      void l.mounted.then((ok) => {
        up = ok;
        // A fresh mount: a later drop is told again.
        if (ok) dropTold.delete(computer);
        if (!ok && !endedHere.has(l)) deps.mounts.commandFailed(session.id, computer, l.failure() ?? "the mount launcher could not start");
      });
      void l.closed.then((why) => {
        links.delete(l);
        // THE LINK DIED MID-COMMAND (the engine dropped it: a broken frame, a deadline; or it was ended under the command):
        // the launcher then kills the command and its mount goes with its namespace (lane FS: a read in flight gets EIO,
        // nothing stays mounted on the host). Told ONCE per drop; the next command mounts anew. A launcher that simply
        // exits closes with `LAUNCHER_LINK_CLOSED`, which is also every command's normal end: the engine can't tell a
        // launcher killed mid-command from it until the runtime reports the spawn's end (0.0.103's report).
        if (!up || endedHere.has(l) || why === LAUNCHER_LINK_CLOSED || dropTold.has(computer)) return;
        dropTold.add(computer);
        deps.mounts.tell(session.id, liveFolderDroppedLine(computer, why));
      });
      outer.push(l.stage);
      if (granted.has(computer)) writePoints.push({ computer, point });
    }
    if (outer.length === 0) return settings;
    // Writes through a live folder: only a command holding a grant there, and only on a runtime that can re-open them.
    let fs = settings.filesystem as Fs | undefined;
    const reopened = new Map<string, string>();
    if (open) { /* nothing to re-open */ }
    else if (writePoints.length > 0 && !writesOn) for (const p of writePoints) tell(p.computer, "runtime");
    else if (writePoints.length > 0) {
      // The points lie under the scratch folder as the disk resolves it (the manager makes every point there: the launcher refuses
      // a link in the path, and the sandbox matches real paths); the bot reaches them by its usual spelling.
      const w = withWritesThrough(fs ?? {}, { scratch: canonicalFolder(session.scratch), literalScratch: session.scratch, points: writePoints, exists: deps.exists ?? livePointThere });
      fs = w.fs;
      for (const c of w.closed) tell(c.computer, c.code);
      for (const p of writePoints) if (!w.closed.some((c) => c.computer === p.computer)) reopened.set(p.point, p.computer);
    }
    // `fdsOwned`: the runtime owns each stage's descriptors (the link's other end, the token pipe) from here and closes
    // them once, after the spawn or on any refusal; the engine keeps only its own end, so a launcher that dies closes
    // the link and the engine sees it.
    // The session's own launcher (a network stage and `joined`, when it has local ports) is NOT dropped by this answer: its stage comes first
    // (a mount stage creates its own user namespace, which only works from inside the one the network stage joined, and a user namespace
    // that is a sibling of the session's cannot be joined afterwards), with descriptors of its own for this command.
    const net = networkStageFor(settings.launcher as CommandSandbox["launcher"], linux.bwrap, deps.dupFd ?? dupDescriptor, network, networkSaid);
    const answer: CommandSandbox = { ...settings, ...(fs === undefined ? {} : { filesystem: fs }), launcher: net === undefined ? { outer, bwrap: linux.bwrap, fdsOwned: true } : { outer: [...net, ...outer], bwrap: linux.bwrap, fdsOwned: true, networkNamespace: "joined" } };
    byAnswer.set(answer, mine);
    if (granted.size > 0) callBy.set(answer, call);
    if (reopened.size > 0) reopenedBy.set(answer, reopened);
    return answer;
  };
  return {
    sandboxFor,
    /** The runtime's `sandboxForEnded`: the spawn this answer was for is over, so its links end now (a launcher that
     *  never started, or a command refused before it ran, leaves no link waiting). Any other object: nothing. */
    ended(settings: object, report?: unknown): void {
      // A runtime that hands the host its report (not 0.0.102): a re-opened point it kept closed, told by its code.
      const reopened = reopenedBy.get(settings);
      reopenedBy.delete(settings);
      if (reopened !== undefined) for (const n of writeNotReopenedOf(report)) { const c = reopened.get(n.path); if (c !== undefined) tell(c, n.code); }
      const mine = byAnswer.get(settings);
      const call = callBy.get(settings);
      callBy.delete(settings);
      if (mine === undefined) return;
      byAnswer.delete(settings);
      // Only a link still open (one the session's end, or its own close, let go already is left alone).
      // A link whose launcher already ended by itself (a refusal) closed with its own reason, said to the place.
      const endLinks = () => { for (const l of mine) if (links.delete(l)) { if (l.failure() === undefined) endedHere.add(l); l.end("the command ended"); } };
      // A granted call's links end when its grants are let go: at its PostToolUse, or when the background job it left
      // running ends (the session's end, `end`, ends any still open).
      if (call !== undefined && deps.writes?.whenReleased?.(session.id, call.toolUseId, call.command, endLinks) === true) return;
      endLinks();
    },
    /** The session stopped: every command's link still open ends. */
    end(reason: string): void { for (const l of links) { if (l.failure() === undefined) endedHere.add(l); l.end(reason); } links.clear(); },
    /** Open links (tests). */
    get open(): number { return links.size; },
  };
}

/** What the macOS per-command answer needs: the session's live mounts and their write locks, and the grants this very
 *  call settled in its PreToolUse. */
export interface MacCommandDeps {
  mounts: Pick<MountManager, "state" | "holdWritable" | "tell">;
  writes: {
    take(session: string, toolUseId: string | undefined, command: string): readonly { computer: string }[];
    /** `fn` once this call's grants are let go (its end, or its background tasks' end: `MountWrites.whenReleased`);
     *  false when it holds none now. Absent: at the spawn's end, as before. */
    whenReleased?(session: string, toolUseId: string | undefined, command: string, fn: () => void): boolean;
  };
  /** Tests: whether a point is there now (otherwise an lstat, no link followed: a folder). */
  exists?: (path: string) => boolean;
}

/** Settings with neither `allowUnsandboxedCommands` nor `excludedCommands` (nor `hostFenced`): the runtime refuses a
 *  per-command answer that carries them, and a bot's conversation carries its outside-the-sandbox card on (a command
 *  that runs outside the sandbox never asks for an answer). The same object when it has none of them. */
export function withoutOutside(s: SandboxSettingsConfig): SandboxSettingsConfig {
  if (!("allowUnsandboxedCommands" in s) && !("excludedCommands" in s) && !("hostFenced" in s)) return s;
  const { allowUnsandboxedCommands: _a, excludedCommands: _e, hostFenced: _h, ...rest } = s as SandboxSettingsConfig & { hostFenced?: boolean };
  return rest as SandboxSettingsConfig;
}

/** The macOS per-command answer for one session. `answerOver` takes the settings the command would otherwise get (the
 *  session's, or the socket disk's answer) and returns them as they are unless the call holds a write grant on a live
 *  point: then that point is re-opened (`withWritesThrough`) and the helper's write lock opened until the spawn ends. */
export function macCommandSandboxFor(deps: MacCommandDeps, session: { id: string; scratch: string }, base: () => SandboxSettingsConfig) {
  const holdsBy = new WeakMap<object, (() => void)[]>();
  /** Each answer's call: the write lock a granted call holds is let go with its grants (a background job keeps them). */
  const callBy = new WeakMap<object, CommandCall>();
  const open = new Set<() => void>();
  const told = new Set<string>();
  const tell = (computer: string, code: WriteClosedCode) => {
    const k = `${computer}\0${code}`;
    if (told.has(k)) return;
    told.add(k);
    deps.mounts.tell(session.id, writeClosedLine(computer, code));
  };
  const answerOver = (given: SandboxSettingsConfig, call: CommandCall): SandboxSettingsConfig => {
    const settings = withoutOutside(given);
    const granted = new Set((deps.writes.take(session.id, call.toolUseId, call.command) ?? []).map((g) => g.computer));
    if (granted.size === 0) return settings;
    const points: { computer: string; point: string }[] = [];
    for (const [computer, st] of deps.mounts.state(session.id)) if (st.kind === "live" && granted.has(computer)) points.push({ computer, point: st.point });
    if (points.length === 0) return settings;
    // No sandbox: nothing to re-open, only the helper's lock below.
    const w = isOpenSandbox(settings) ? { fs: undefined, closed: [] } : withWritesThrough((settings.filesystem ?? {}) as Fs, { scratch: canonicalFolder(session.scratch), literalScratch: session.scratch, points, exists: deps.exists ?? livePointThere });
    for (const c of w.closed) tell(c.computer, c.code);
    const holds: (() => void)[] = [];
    for (const p of points) {
      if (w.closed.some((c) => c.computer === p.computer)) continue;
      const release = deps.mounts.holdWritable(session.id, p.computer);
      if (release !== undefined) { holds.push(release); open.add(release); }
    }
    if (holds.length === 0) return settings;
    const answer = (w.fs === undefined ? { ...settings } : { ...settings, filesystem: w.fs }) as SandboxSettingsConfig;
    holdsBy.set(answer, holds);
    callBy.set(answer, call);
    return answer;
  };
  const release = (answer: object) => {
    const hs = holdsBy.get(answer);
    if (hs === undefined) return;
    holdsBy.delete(answer);
    const call = callBy.get(answer);
    callBy.delete(answer);
    const free = () => { for (const h of hs) if (open.delete(h)) h(); };
    // Open until the call's grants are let go: its PostToolUse, or the end of the background job it left running (the
    // last holder closes the helper's lock; the session's end, `end`, closes what is left).
    if (call !== undefined && deps.writes.whenReleased?.(session.id, call.toolUseId, call.command, free) === true) return;
    free();
  };
  return {
    sandboxFor: async (call: CommandCall): Promise<SandboxSettingsConfig> => {
      if (!mountTraceOn) return answerOver(base(), call);
      // Measured only (the trace seam): the live folders' answer for this command, as a duration.
      const t0 = performance.now();
      const answer = answerOver(base(), call);
      mountTrace(`split commandSandbox: disk 0.000, mount ${(performance.now() - t0).toFixed(3)}`);
      return answer;
    },
    answerOver,
    ended(settings: object): void { release(settings); },
    end(_reason?: string): void { for (const h of open) h(); open.clear(); },
  };
}

/** One per-command hook, as the bot driver takes it. */
export type CommandSandboxHook = (session: { id: string; scratch: string; bot?: string; stop?: () => void }, base: () => SandboxSettingsConfig, network?: SessionNetworkFacts) => {
  sandboxFor: (call: CommandCall) => Promise<SandboxSettingsConfig>;
  ended?: (settings: object) => void;
  end(reason: string): void;
} | undefined;

/** macOS: ONE per-command answer that carries both the bot's socket disk (`disk`, its answer first) and the live folders'
 *  writes (`mount`, applied over the disk's answer). Either may be absent for a session; with neither, no hook. Each
 *  answer's end reaches both (the disk's by the answer it gave). */
export function combineCommandSandboxes(disk: CommandSandboxHook | undefined, mount: ((session: { id: string; scratch: string }, base: () => SandboxSettingsConfig) => ReturnType<typeof macCommandSandboxFor> | undefined) | undefined): CommandSandboxHook | undefined {
  if (disk === undefined) return mount;
  if (mount === undefined) return disk;
  return (session, base, network) => {
    const d = disk(session, base, network);
    const m = mount(session, base);
    if (d === undefined) return m;
    if (m === undefined) return d;
    const diskAnswerOf = new WeakMap<object, object>();
    return {
      sandboxFor: async (call: CommandCall) => {
        const t0 = mountTraceOn ? performance.now() : 0;
        // The bot's socket disk is for its sandbox: with none there is only the live folders' lock.
        const drawn = base();
        const first = isOpenSandbox(drawn) ? drawn : await d.sandboxFor(call);
        const t1 = mountTraceOn ? performance.now() : 0;
        const answer = m.answerOver(first, call);
        diskAnswerOf.set(answer, first);
        // Measured only (the trace seam): the socket disk's answer, then the live folders' over it, as durations.
        if (mountTraceOn) mountTrace(`split commandSandbox: disk ${(t1 - t0).toFixed(3)}, mount ${(performance.now() - t1).toFixed(3)}`);
        return answer;
      },
      ended: (settings: object) => {
        const first = diskAnswerOf.get(settings) ?? settings;
        diskAnswerOf.delete(settings);
        m.ended(settings);
        d.ended?.(first);
      },
      end: (reason: string) => { m.end(reason); d.end(reason); },
    };
  };
}

/**
 * Whether a bot session's shell gets the per-command sandbox at all (`BotDriverDeps.commandSandbox`), read when its
 * runtime opens. NONE, so the runtime keeps the session's own settings for every command, unless ALL of these hold:
 *   * not macOS (its answer is `macCommandSandboxFor`'s, combined with the socket disk), and
 *   * this computer's mount support is per command (Linux's launcher), and the launcher's deps are given, and
 *   * the pinned agent runtime keeps the person's own denies under an answer (`PER_COMMAND_RUNTIME_MIN`, 0.0.101): 0.0.98
 *     to 0.0.100 take an answer WHOLE, so it would drop the person's settings-file denies, their permission-rule denies
 *     and the managed policy for that command. Checked HERE, so wiring the deps can't turn it on early.
 * The daemon wires it behind the mount switch (`mount/engine-wiring.ts`).
 */
export function commandSandboxHook(o: { os: Os; support: () => MountSupport; deps?: CommandSandboxDeps; runtime?: string }) {
  const runtime = o.runtime ?? REQUIRED_WINTER_AGENT_SDK;
  return (session: { id: string; scratch: string }, base: () => SandboxSettingsConfig, network?: SessionNetworkFacts): ReturnType<typeof commandSandboxFor> | undefined => {
    if (!versionAtLeast(runtime, PER_COMMAND_RUNTIME_MIN)) return undefined;
    // macOS: `macCommandSandboxFor`, combined with the socket disk (`combineCommandSandboxes`); never this hook.
    if (o.os === "macos" || o.deps === undefined) return undefined;
    // Read at each command instead (`perCommand`): installed now, whatever the support at the open.
    if (o.deps.perCommand !== undefined) return commandSandboxFor({ ...o.deps, runtime }, session, base, network);
    if (o.deps.linux === undefined) return undefined;
    const s = o.support();
    if (!("scope" in s) || s.scope !== "command") return undefined;
    return commandSandboxFor({ ...o.deps, runtime }, session, base, network);
  };
}

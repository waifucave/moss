// THE SESSION-SCOPED STARTER (Form B, macOS's NFS helper; lane XC's engine slice 2): one mount per place, the helper
// spawned by the engine itself (`MountStarter` for the manager).
//   1. A mount id (unguessable: 16 random bytes) and a 32-byte token (64 hex characters).
//   2. The channel opened (`channel.ts`) BEFORE the helper starts, its expected pid the child's while no exit of it has
//      been seen.
//   3. The helper spawned with the socket's path, the mount point and its ready descriptor on argv, and NOTHING secret
//      there or in its environment: the token is written to its STDIN with a newline, and stdin closed.
//   4. Live once the link's hello is accepted AND the helper writes its ready byte (it mounted), within `readyMs`;
//      otherwise the helper is killed, the channel closed, and the start throws with a plain reason (its stderr's first
//      line, clamped, or the deadline). The manager then reads the mount back itself (`verify`) before it counts.
//   5. Gone when the link is lost or the helper exits, whichever first (the other is then ended too). `end` says
//      `mount.end` on the link and waits for the helper to unmount and exit, then kills it if it hasn't.
//   6. CONDITION 13 (the security review of the helper): a helper that is gone leaves its NFS mount pointing at a
//      loopback port nobody holds; any local process could bind it, answer the kernel with any file and receive the
//      person's writes (NFSv3 has no server identity, and a server that answers never times out), while the mount
//      table still reads right. So the moment the helper exits or its link closes, the engine takes the mount down
//      ITSELF, by force: it runs the helper's own `--unmount` mode (lane FS: the same walk of the scratch folder and
//      `home` with no link followed, the entry found by type, source and the `f_fsid` recorded when it mounted, unmounted
//      by name from inside `home`), never waiting for the next command. And before every command a session mount
//      counts as live only with its helper running AND its link open (`alive`) AND the mount table's check.
//   What outlives an engine that is itself killed: its helpers, each with a dead link; a helper whose link dies
//   unmounts and exits by itself (lane FS's row: the same `moss_unmount` it runs for `--unmount`). What the NEXT engine
//   does with a MOSS mount it finds at a point: never adopts it; it unmounts it with the same mode before making its
//   own (`clearLeftover`).
// The helper's command line on macOS is lane FS's to settle (its Linux form is `--socket`, `--mount`, `--ready-fd`; this
// uses the same).
import { spawn as nodeSpawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { realpathSync } from "node:fs";
import type { Readable, Writable } from "node:stream";
import { MOUNT_DEADLINE } from "@waifucave/moss-protocol";
import { openChannel } from "./channel";
import { MountLink, type MountRequests } from "./link";
import { mountTrace, mountTraceOn } from "./trace";
import { isMossNfs, mountTable, volumeOf, type MountEntry } from "./macos-mounts";
import type { MountHandle, MountStarter } from "./manager";

/** What the helper's `--unmount` mode said: 0 gone, 3 nothing of ours there, 125 (or anything else) refused with its
 *  first stderr line (`moss-mount: <reason>`), e.g. something else stacked over ours. */
export type UnmountOutcome = "gone" | "none" | { refused: string };

/** One forced unmount: the point, the scratch folder's and `home`'s identities, and the entry as recorded. */
export interface UnmountOrder { point: string; expect: string; fsid: [number, number]; from: string }

/** The helper's `--unmount` command line (lane FS's flags, agreed 2026-12-02). */
export function unmountArgv(helper: string, o: UnmountOrder): string[] {
  return [helper, "--unmount", "--mount", o.point, "--expect", o.expect, "--fsid", `${o.fsid[0]}:${o.fsid[1]}`, "--from", o.from];
}

/** Runs the helper's `--unmount` (no secret, an empty environment), killed past `ms`. */
export async function runUnmount(argv: readonly string[], ms = 10_000): Promise<UnmountOutcome> {
  const child = nodeSpawn(argv[0]!, argv.slice(1), { stdio: ["ignore", "ignore", "pipe"], env: {} });
  let err = "";
  (child.stderr as Readable | null)?.on("data", (b: Buffer) => { if (err.length < 4096) err += b.toString("utf8"); });
  child.on("error", () => { /* a spawn that fails exits */ });
  let t: ReturnType<typeof setTimeout> | undefined;
  const code = await Promise.race([
    new Promise<number | null>((r) => child.once("exit", (c) => r(c))),
    new Promise<"late">((r) => { t = setTimeout(() => r("late"), ms); }),
  ]);
  if (t !== undefined) clearTimeout(t);
  if (code === "late") { try { child.kill("SIGKILL"); } catch { /* gone */ } return { refused: "the unmount didn't finish in time" }; }
  if (code === 0) return "gone";
  if (code === 3) return "none";
  return { refused: firstLine(err) ?? `the unmount helper exited (${code ?? "signal"})` };
}

/** A spawned helper, as the starter needs it (tests fake it). */
export interface SpawnedHelper {
  readonly pid: number | undefined;
  /** No exit of it seen yet. */
  running(): boolean;
  /** Settles with its exit code (null when a signal ended it). */
  readonly exit: Promise<number | null>;
  /** The token on stdin, then stdin closed. */
  giveToken(line: string): void;
  /** Settles when the helper writes its ready byte; never when it doesn't. */
  readonly ready: Promise<void>;
  /** Its stderr so far (clamped), for the reason a start failed. */
  stderr(): string;
  /** Its last stderr line so far (a running helper's own reason for ending comes last, after any notes). */
  lastLine?(): string | undefined;
  /** Each whole stderr line from now on (the helper's "served:" counts go to the engine's log). */
  onLine?(fn: (line: string) => void): void;
  kill(): void;
}

export function spawnHelper(argv: readonly string[]): SpawnedHelper {
  const child = nodeSpawn(argv[0]!, argv.slice(1), { stdio: ["pipe", "ignore", "pipe", "pipe"], env: {}, detached: false });
  let err = "";
  let tail = "";
  let partial = "";
  const lineFns: ((line: string) => void)[] = [];
  (child.stderr as Readable | null)?.on("data", (b: Buffer) => {
    const text = b.toString("utf8");
    if (err.length < 4096) err += text;
    tail = (tail + text).slice(-2048);
    if (lineFns.length === 0) return;
    const lines = (partial + text).split("\n");
    partial = (lines.pop() ?? "").slice(-4096);
    for (const l of lines) for (const fn of lineFns) { try { fn(l); } catch { /* a listener's own trouble */ } }
  });
  const exit = new Promise<number | null>((r) => child.once("exit", (code) => r(code)));
  const ready = new Promise<void>((r) => { (child.stdio[3] as Readable | null)?.once("data", () => r()); });
  child.on("error", () => { /* a spawn that fails exits: `exit` settles */ });
  return {
    pid: child.pid,
    running: () => child.exitCode === null && child.signalCode === null,
    exit, ready,
    giveToken: (line) => { const s = child.stdin as Writable | null; s?.end(line); },
    stderr: () => err,
    onLine: (fn) => { lineFns.push(fn); },
    lastLine: () => tail.split("\n").map((l) => l.trim()).filter((l) => l !== "").pop(),
    kill: () => { try { child.kill("SIGKILL"); } catch { /* gone */ } },
  };
}

export interface HelperStarterOptions {
  /** `<MOSS home>/run`. */
  runDir: string;
  /** The helper for this OS, or undefined while there is none (the manager's support says "none" then). */
  helperPath: () => string | undefined;
  /** The holder's answers for `computer`'s mount at `point`, for the sessions using it (slice 3; the sessions as they
   *  were at its start: a caller that wants the place's sessions at each request reads them by `point`). */
  requests: (computer: string, sessions: readonly string[], point: string) => MountRequests;
  /** Whether any write may succeed (writes stay off until the per-command sandbox exists). */
  writable: (computer: string) => boolean;
  readyMs?: number;
  /** How long `end` waits for the helper to exit before it is killed. */
  endMs?: number;
  uid?: number;
  log?: (line: string) => void;
  spawn?: (argv: readonly string[]) => SpawnedHelper;
  /** The kernel's mount table, read without waiting (macOS: `getfsstat` MNT_NOWAIT). */
  table?: () => MountEntry[] | undefined;
  /** Runs one forced unmount (default: the helper's `--unmount` mode, `runUnmount`). */
  unmount?: (o: UnmountOrder) => Promise<UnmountOutcome>;
  /** Told to the PERSON (the engine's notices), once per point: a forced unmount that was refused or timed out leaves
   *  the kernel mount there, pointing at a loopback port nobody holds now. */
  tellPerson?: (text: string) => void;
}

/** Why `point` can't be mounted on now (macOS, the review's item 4), or undefined: the volume covering it (the longest
 *  mount-table entry above it) must be the one covering MOSS's home (its `run/` folder, as it resolves) and APFS or Mac
 *  OS Extended. A table that can't be read leaves it to the engine's own guard (which refuses then). */
export function pointVolumeProblem(point: string, runDir: string, table: () => MountEntry[] | undefined): string | undefined {
  const t = table();
  if (t === undefined) return undefined;
  let home = runDir;
  try { home = realpathSync(runDir); } catch { /* as given */ }
  const at = volumeOf(point, () => t), mine = volumeOf(home, () => t);
  const shown = `home/${point.split("/").pop() ?? ""} in your scratch folder`;
  if (at?.on !== mine?.on) return `${shown} is on another volume (${at?.on ?? "unknown"}) than MOSS's home folder; remove what is attached there and the live folder comes back`;
  if (at !== undefined && at.fstype !== "apfs" && at.fstype !== "hfs") return `${shown} is on a ${at.fstype} volume, which can't keep live folders apart`;
  return undefined;
}

/** What the person is told when a live folder couldn't be taken down (`forceDown`). */
export function stuckMountLine(computer: string, point: string): string {
  return `MOSS couldn't take down the live folder for ${computer} (${point}). Nothing serves it now, but it stays attached until this Mac restarts: restart this Mac to remove it.`;
}

/** The reason a helper gave: its first line that is not a test build's `moss-mount trace:` line (those come first there). */
const firstLine = (s: string) => s.split("\n").map((l) => l.trim()).find((l) => l !== "" && !l.startsWith("moss-mount trace:"))?.slice(0, 200);
const named = (point: string) => `home/${point.split("/").pop() ?? ""} in your scratch folder`;

export class HelperStarter implements MountStarter {
  /** The helper mounts by handle: `--expect` names the three folders it must find (lane FS; the review's condition 1). */
  readonly byHandle = true;
  /** Points whose stuck mount the person was told of (`stuckMountLine`). */
  readonly #toldStuck = new Set<string>();
  constructor(private readonly o: HelperStarterOptions) {}

  #table(): MountEntry[] | undefined {
    return (this.o.table ?? mountTable)();
  }

  #unmount(o: UnmountOrder): Promise<UnmountOutcome> {
    if (this.o.unmount !== undefined) return this.o.unmount(o);
    const helper = this.o.helperPath();
    if (helper === undefined) return Promise.resolve({ refused: "no mount helper for this computer" });
    return runUnmount(unmountArgv(helper, o));
  }

  /** A MOSS mount found on `point` before a mount is made there is never adopted: taken down first (see the header). */
  async clearLeftover(o: { point: string; expect: string }): Promise<true | string> {
    const table = this.#table();
    if (table === undefined) return process.platform === "darwin" ? "the mount table can't be read" : true;
    const on = table.filter((e) => e.on === o.point);
    if (on.length === 0) return true;
    if (on.length > 1 || !isMossNfs(on[0]!) || on[0]!.fsid === undefined) return `something MOSS didn't make is mounted at ${named(o.point)}; ask the person to restart this computer or remove it`;
    const e = on[0]!;
    const r = await this.#unmount({ point: o.point, expect: o.expect, fsid: e.fsid!, from: e.from });
    if (r === "gone" || r === "none") {
      this.o.log?.(`mount: an earlier live folder at ${o.point} taken down before a new one (${r})`);
      return true;
    }
    return `an earlier live folder at ${named(o.point)} couldn't be taken down (${r.refused})`;
  }

  async start(s: { computer: string; point: string; expect: string; sessions: readonly string[] }): Promise<MountHandle> {
    const helper = this.o.helperPath();
    if (helper === undefined) throw new Error("no mount helper for this computer");
    // The point must be on the volume MOSS's home is on (checked at engine start for the home), now, for this mount: a
    // volume attached inside a scratch folder (at the scratch folder, its `home/` or the point) would carry the point
    // off the volume whose identities and permissions the rest of the checks rely on.
    const vol = pointVolumeProblem(s.point, this.o.runDir, () => this.#table());
    if (vol !== undefined) throw new Error(vol);
    const mountId = `m_${randomBytes(12).toString("base64url")}`; // 96 bits: unguessable, and short enough for a socket path
    const token = randomBytes(32).toString("hex");
    let child: SpawnedHelper | undefined;
    let link: MountLink | undefined;
    let helloed!: () => void;
    const hello = new Promise<void>((r) => { helloed = r; });
    let lostWhy!: (why: string) => void;
    const lost = new Promise<string>((r) => { lostWhy = r; });
    const channel = openChannel({
      runDir: this.o.runDir, mountId, ...(this.o.uid === undefined ? {} : { uid: this.o.uid }), ...(this.o.log ? { log: this.o.log } : {}),
      expectedPid: () => (child !== undefined && child.running() ? child.pid : undefined),
      link: (io) => {
        link = new MountLink({
          token, expect: { os: "macos", mechanism: "nfs3" },
          // The long wait (the mount's timeo and dead timeout are above it): a slow other computer is waited for while its link is up.
          deadlineMs: MOUNT_DEADLINE.macEngineMs,
          facts: () => ({ mountId, computer: s.computer, writable: this.o.writable(s.computer), watch: "none" }),
          handle: this.o.requests(s.computer, s.sessions, s.point), onHello: helloed, ...io,
        });
        return link;
      },
      onLost: (why) => lostWhy(why),
    });
    if ("why" in channel) throw new Error(channel.why);
    const spawn = this.o.spawn ?? spawnHelper;
    try {
      // The test trace seam only (`MOSS_TEST_MOUNT_TRACE=1` in a test build): the helper's own per-call lines, as Windows' helper's.
      child = spawn([helper, "--socket", channel.path, "--mount", s.point, "--expect", s.expect, "--ready-fd", "3", ...(mountTraceOn ? ["--trace"] : [])]);
    } catch {
      channel.close();
      throw new Error("the mount helper could not start");
    }
    child.giveToken(`${token}\n`);
    const c = child;
    // Where the mount's time goes, from the helper itself (its NFS procedures served, counts and mean times).
    c.onLine?.((line) => {
      if (line.startsWith("moss-mount: served: ")) this.o.log?.(`mount: ${s.computer} ${line.slice("moss-mount: ".length).slice(0, 600)}`);
      else if (mountTraceOn && line.startsWith("moss-mount trace: ")) mountTrace(`helper ${line.slice("moss-mount trace: ".length).slice(0, 2000)}`);
    });
    // The scratch folder's and `home`'s identities: what `--unmount` walks to (the point itself is the mount).
    const above = s.expect.split(",").slice(0, 2).join(",");
    /** Our entry on the point now, if the table shows exactly ours (its source names this mount's id). */
    const ours = (): MountEntry | undefined => {
      const on = (this.#table() ?? []).filter((e) => e.on === s.point);
      return on.length === 1 && isMossNfs(on[0]!) && on[0]!.from.includes(mountId) && on[0]!.fsid !== undefined ? on[0] : undefined;
    };
    let recorded: MountEntry | undefined;
    let forcing: Promise<void> | undefined;
    /** Takes the mount down by force, once: the entry as recorded when it mounted (or found now), by its fsid. */
    const forceDown = (why: string): Promise<void> => {
      forcing ??= (async () => {
        const e = recorded ?? ours();
        if (e === undefined || e.fsid === undefined) return;
        const r = await this.#unmount({ point: s.point, expect: above, fsid: e.fsid, from: e.from }).catch((err: unknown) => ({ refused: err instanceof Error ? err.message : String(err) }));
        this.o.log?.(`mount: ${s.computer} at ${s.point} taken down (${why}): ${typeof r === "string" ? r : `refused: ${r.refused}`}`);
        // Refused or timed out: the kernel mount stays, at a port nobody holds (any local process outside a sandbox
        // could take it). The person is told, once for this point, with the one thing that removes it.
        if (typeof r !== "string" && !this.#toldStuck.has(s.point)) {
          this.#toldStuck.add(s.point);
          try { this.o.tellPerson?.(stuckMountLine(s.computer, s.point)); } catch { /* told in the log */ }
        }
      })();
      return forcing;
    };
    const failed = async (why: string): Promise<never> => {
      c.kill();
      link?.lost(why);
      channel.close();
      // A helper that mounted and then failed (late, its link lost) leaves no mount behind either.
      await forceDown(why);
      throw new Error(why);
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const outcome = await Promise.race([
      Promise.all([hello, c.ready]).then(() => "ready" as const),
      c.exit.then((code) => ({ exited: code })),
      lost.then((why) => ({ lost: why })),
      new Promise<"late">((r) => { timer = setTimeout(() => r("late"), this.o.readyMs ?? 10_000); }),
    ]);
    if (timer !== undefined) clearTimeout(timer);
    if (outcome === "late") return failed("the mount helper didn't mount in time");
    if (typeof outcome === "object" && "exited" in outcome) return failed(firstLine(c.stderr()) ?? `the mount helper exited (${outcome.exited ?? "signal"})`);
    if (typeof outcome === "object" && "lost" in outcome) {
      // A helper that gives up closes its link as it exits: its own reason (stderr's first line) when it says one soon.
      await Promise.race([c.exit, new Promise((r) => setTimeout(r, 1_000))]);
      return failed(firstLine(c.stderr()) ?? `the mount helper's link ended: ${outcome.lost}`);
    }
    // The one connection is taken; the socket is gone already. Nothing else listens.
    channel.close();
    // Recorded now, as it mounted: the fsid and source the forced unmount names (`verify` reads the same table).
    recorded = ours();
    let ending = false;
    let linkOpen = true;
    void lost.then(() => { linkOpen = false; });
    const gone = Promise.race([lost, c.exit.then((code) => `the mount helper exited (${code ?? "signal"})`)]).then(async (bare) => {
      linkOpen = false;
      link?.lost(bare);
      if (ending) return bare;
      // The helper's own reason (its last stderr line), so a live folder that ended is read, not guessed: a helper
      // that closed its link is given a moment to exit and say it.
      let t: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([c.exit, new Promise<void>((r) => { t = setTimeout(r, 1_000); })]);
      if (t !== undefined) clearTimeout(t);
      const said = c.lastLine?.();
      const why = said === undefined ? bare : `${bare}; the helper said: ${said.slice(0, 300)}`;
      // Gone by itself: the helper goes too, and the mount is taken down AT ONCE (condition 13), before anyone is told.
      c.kill();
      await forceDown(why);
      return why;
    });
    const endMs = this.o.endMs ?? 5_000;
    // The second lock (protocol `mount.ts`, WRITES): open only while a command holding a write grant here runs.
    let holds = 0;
    return {
      mountId, gone,
      alive: () => c.running() && linkOpen,
      invalidate: () => { link?.notify("mount.invalidate", { paths: [], all: true }); },
      holdWritable: () => {
        if (holds++ === 0) link?.notify("mount.writable", { writable: true });
        let done = false;
        return () => {
          if (done) return;
          done = true;
          if (--holds === 0) link?.notify("mount.writable", { writable: false });
        };
      },
      end: async (reason: string) => {
        ending = true;
        // `mount.end`, the link kept open while the helper unmounts (it may still ask), then closed.
        link?.end(reason, true);
        let t: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([c.exit, new Promise<void>((r) => { t = setTimeout(r, endMs); })]);
        if (t !== undefined) clearTimeout(t);
        if (c.running()) { c.kill(); await c.exit; }
        link?.lost(reason);
        // A helper that didn't take its mount down (killed late, or already gone): the engine does, by force.
        if (ours() !== undefined) await forceDown(reason);
      },
    };
  }
}

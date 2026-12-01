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
// The helper's command line on macOS is lane FS's to settle (its Linux form is `--socket`, `--mount`, `--ready-fd`; this
// uses the same).
import { spawn as nodeSpawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import type { Readable, Writable } from "node:stream";
import { openChannel } from "./channel";
import { MountLink, type MountRequests } from "./link";
import type { MountHandle, MountStarter } from "./manager";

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
  kill(): void;
}

export function spawnHelper(argv: readonly string[]): SpawnedHelper {
  const child = nodeSpawn(argv[0]!, argv.slice(1), { stdio: ["pipe", "ignore", "pipe", "pipe"], env: {}, detached: false });
  let err = "";
  (child.stderr as Readable | null)?.on("data", (b: Buffer) => { if (err.length < 4096) err += b.toString("utf8"); });
  const exit = new Promise<number | null>((r) => child.once("exit", (code) => r(code)));
  const ready = new Promise<void>((r) => { (child.stdio[3] as Readable | null)?.once("data", () => r()); });
  child.on("error", () => { /* a spawn that fails exits: `exit` settles */ });
  return {
    pid: child.pid,
    running: () => child.exitCode === null && child.signalCode === null,
    exit, ready,
    giveToken: (line) => { const s = child.stdin as Writable | null; s?.end(line); },
    stderr: () => err,
    kill: () => { try { child.kill("SIGKILL"); } catch { /* gone */ } },
  };
}

export interface HelperStarterOptions {
  /** `<MOSS home>/run`. */
  runDir: string;
  /** The helper for this OS, or undefined while there is none (the manager's support says "none" then). */
  helperPath: () => string | undefined;
  /** The holder's answers for `computer`'s mount, for the sessions using it (slice 3). */
  requests: (computer: string, sessions: readonly string[]) => MountRequests;
  /** Whether any write may succeed (writes stay off until the per-command sandbox exists). */
  writable: (computer: string) => boolean;
  readyMs?: number;
  /** How long `end` waits for the helper to exit before it is killed. */
  endMs?: number;
  uid?: number;
  log?: (line: string) => void;
  spawn?: (argv: readonly string[]) => SpawnedHelper;
}

const firstLine = (s: string) => s.split("\n").map((l) => l.trim()).find((l) => l !== "")?.slice(0, 200);

export class HelperStarter implements MountStarter {
  /** The helper mounts by handle: `--expect` names the three folders it must find (lane FS; the review's condition 1). */
  readonly byHandle = true;
  constructor(private readonly o: HelperStarterOptions) {}

  async start(s: { computer: string; point: string; expect: string; sessions: readonly string[] }): Promise<MountHandle> {
    const helper = this.o.helperPath();
    if (helper === undefined) throw new Error("no mount helper for this computer");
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
          facts: () => ({ mountId, computer: s.computer, writable: this.o.writable(s.computer), watch: "none" }),
          handle: this.o.requests(s.computer, s.sessions), onHello: helloed, ...io,
        });
        return link;
      },
      onLost: (why) => lostWhy(why),
    });
    if ("why" in channel) throw new Error(channel.why);
    const spawn = this.o.spawn ?? spawnHelper;
    try {
      child = spawn([helper, "--socket", channel.path, "--mount", s.point, "--expect", s.expect, "--ready-fd", "3"]);
    } catch {
      channel.close();
      throw new Error("the mount helper could not start");
    }
    child.giveToken(`${token}\n`);
    const c = child;
    const failed = async (why: string): Promise<never> => {
      c.kill();
      link?.lost(why);
      channel.close();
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
    if (typeof outcome === "object" && "lost" in outcome) return failed(`the mount helper's link ended: ${outcome.lost}`);
    // The one connection is taken; the socket is gone already. Nothing else listens.
    channel.close();
    let ending = false;
    const gone = Promise.race([lost, c.exit.then((code) => `the mount helper exited (${code ?? "signal"})`)]).then((why) => {
      link?.lost(why);
      // Gone by itself: the helper goes too. (An end the engine asked for lets it unmount and exit on its own first.)
      if (!ending) c.kill();
      return why;
    });
    const endMs = this.o.endMs ?? 5_000;
    return {
      mountId, gone,
      end: async (reason: string) => {
        ending = true;
        // `mount.end`, the link kept open while the helper unmounts (it may still ask), then closed.
        link?.end(reason, true);
        let t: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([c.exit, new Promise<void>((r) => { t = setTimeout(r, endMs); })]);
        if (t !== undefined) clearTimeout(t);
        if (c.running()) { c.kill(); await c.exit; }
        link?.lost(reason);
      },
    };
  }
}

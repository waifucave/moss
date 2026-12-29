// What MOSS asks of a Linux machine before it runs a bot's command: where bubblewrap is, whether it can make its
// namespaces right now, and where the person's session bus is. One place, so the fenced process and the in-process
// agents answer alike.
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { answerOf } from "../platform/program-answer";

/** The places bubblewrap is taken from, in this order, never a PATH search: the agent runtime's own list
 *  (`BWRAP_SYSTEM_PATHS`), which the cross-computer mount launcher accepts too (`native/mount/src/linux/bwrap.rs`
 *  `CANDIDATES`; the engine compares the two). */
export const BWRAP_PATHS: readonly string[] = ["/usr/bin/bwrap", "/bin/bwrap", "/usr/local/bin/bwrap"];

/** The first of `paths` that exists, or null. */
export function findBwrap(paths: readonly string[] = BWRAP_PATHS, exists: (path: string) => boolean = existsSync): string | null {
  for (const p of paths) if (exists(p)) return p;
  return null;
}

/** The arguments of the check: bubblewrap makes the same namespaces a bot's command gets, and runs `true` in them. */
export const BWRAP_CHECK_ARGS: readonly string[] = ["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--unshare-net", "--unshare-pid", "/bin/true"];

/** How long a failed check stands before bubblewrap is tried again: a person who installs it, or follows the
 *  AppArmor advice, gets their bots' commands without restarting MOSS, and a machine where it can't work isn't
 *  asked every time something looks. */
export const BWRAP_FAILURE_MS = 30_000;

/** The most the check may take: a bubblewrap that gives no answer by then is ended and has failed. */
export const BWRAP_CHECK_MS = 10_000;

/** What the check found: it works, it isn't installed (no place of the list holds it), or it ran and couldn't make its namespaces. */
export type BwrapState =
  | { readonly ok: true; readonly path: string }
  | { readonly ok: false; readonly missing: true }
  | { readonly ok: false; readonly missing: false; readonly path: string; readonly said: string };

/** What one run of the check said. */
export interface BwrapRun { readonly status: number | null; readonly stderr?: string | null; readonly error?: { readonly message: string } }

export interface BwrapCheckOptions {
  /** One place only (a test, or an install that names it); default the list. */
  readonly path?: string;
  /** The places to look, in order; default `BWRAP_PATHS`. */
  readonly paths?: readonly string[];
  /** A test seam: the clock (ms), the check's run, and its limit. */
  readonly now?: () => number;
  readonly run?: (path: string) => BwrapRun | Promise<BwrapRun>;
  readonly limitMs?: number;
}

/** Whether bubblewrap can run here. `look` asks, at each use and never on the engine's event loop: a success is kept (bubblewrap doesn't stop
 *  working); a missing bubblewrap is never kept (looking is three stats); a bubblewrap that ran and failed is kept for `BWRAP_FAILURE_MS`; whoever
 *  asks while a check runs waits for that one. `state` is what the last look found, for a reader that can't wait: until a check has worked it says no. */
export class BwrapCheck {
  readonly #o: BwrapCheckOptions;
  #worked: string | undefined;
  #failed: { path: string; said: string; at: number } | undefined;
  #running: { path: string; answer: Promise<BwrapState> } | undefined;

  constructor(o: BwrapCheckOptions = {}) {
    this.#o = o;
  }

  #place(): string | null {
    return this.#o.path !== undefined ? (existsSync(this.#o.path) ? this.#o.path : null) : findBwrap(this.#o.paths);
  }

  async look(): Promise<BwrapState> {
    if (this.#worked !== undefined) return { ok: true, path: this.#worked };
    const path = this.#place();
    if (path === null) return { ok: false, missing: true };
    const f = this.#failed;
    if (f !== undefined && f.path === path && (this.#o.now ?? Date.now)() - f.at < BWRAP_FAILURE_MS) return { ok: false, missing: false, path, said: f.said };
    if (this.#running?.path === path) return this.#running.answer;
    const running = { path, answer: this.#ask(path) };
    this.#running = running;
    try { return await running.answer; } finally { if (this.#running === running) this.#running = undefined; }
  }

  state(): BwrapState {
    if (this.#worked !== undefined) return { ok: true, path: this.#worked };
    const path = this.#place();
    if (path === null) return { ok: false, missing: true };
    return { ok: false, missing: false, path, said: this.#failed?.path === path ? this.#failed.said : "it hasn't answered yet" };
  }

  async #ask(path: string): Promise<BwrapState> {
    let r: BwrapRun;
    try { r = await (this.#o.run ?? ((p: string) => runCheck(p, this.#o.limitMs ?? BWRAP_CHECK_MS)))(path); } catch (e) { r = { status: null, error: { message: e instanceof Error ? e.message : String(e) } }; }
    if (r.status === 0) {
      this.#failed = undefined;
      return { ok: true, path: (this.#worked = path) };
    }
    const said = (r.stderr || r.error?.message || `exit ${r.status}`).trim().slice(0, 200);
    this.#failed = { path, said, at: (this.#o.now ?? Date.now)() };
    return { ok: false, missing: false, path, said };
  }
}

/** This computer's own bubblewrap, in the usual places: one check for all who ask (the bots' commands, the in-process agents), so it runs once. */
export const hostBwrap = new BwrapCheck();

async function runCheck(path: string, limitMs: number): Promise<BwrapRun> {
  const child = Bun.spawn([path, ...BWRAP_CHECK_ARGS], { stdin: "ignore", stdout: "ignore", stderr: "pipe" });
  const answer = answerOf({ exited: child.exited, stdout: new Blob().stream(), stderr: child.stderr }, "the bubblewrap check").then((r): BwrapRun => ({ status: child.signalCode === null ? r.code : null, stderr: r.stderr }));
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Ended at the limit, and not waited for after that: a program stuck in the kernel doesn't leave when it is told to. One that has ended by
  // then (this thread was busy meanwhile) is heard.
  const late = new Promise<BwrapRun>((done) => {
    timer = setTimeout(() => {
      if (child.exitCode !== null) { done(answer); return; }
      child.kill("SIGKILL");
      child.unref();
      done({ status: null, error: { message: `it gave no answer in ${limitMs / 1000} s; MOSS checks it again with the next command after ${BWRAP_FAILURE_MS / 1000} s` } });
    }, limitMs);
  });
  try { return await Promise.race([answer, late]); } finally { clearTimeout(timer); }
}

/** The places the person's session bus is told to be reached at: `DBUS_SESSION_BUS_ADDRESS` when it is set, else the
 *  socket the user's own systemd (or any desktop session) keeps at `$XDG_RUNTIME_DIR/bus` when that is a socket. A
 *  daemon started as a systemd user service or on a server has no address in its environment but the bus is there. */
export function sessionBusAddress(env: Record<string, string | undefined> = process.env): string | undefined {
  const named = env.DBUS_SESSION_BUS_ADDRESS;
  if (named !== undefined && named !== "") return named;
  const run = env.XDG_RUNTIME_DIR;
  if (run === undefined || run === "" || !run.startsWith("/")) return undefined;
  const path = join(run, "bus");
  try {
    if (!statSync(path).isSocket()) return undefined;
  } catch {
    return undefined;
  }
  // The address syntax separates on `,` `;` and `=`: the path is given percent-encoded (`unixBusPath` decodes it).
  return `unix:path=${path.split("/").map(encodeURIComponent).join("/")}`;
}

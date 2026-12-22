// What MOSS asks of a Linux machine before it runs a bot's command: where bubblewrap is, whether it can make its
// namespaces right now, and where the person's session bus is. One place, so the fenced process and the in-process
// agents answer alike.
import { spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";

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

/** What the check found: it works, it isn't installed (no place of the list holds it), or it ran and couldn't make its namespaces. */
export type BwrapState =
  | { readonly ok: true; readonly path: string }
  | { readonly ok: false; readonly missing: true }
  | { readonly ok: false; readonly missing: false; readonly path: string; readonly said: string };

export interface BwrapCheckOptions {
  /** One place only (a test, or an install that names it); default the list. */
  readonly path?: string;
  /** The places to look, in order; default `BWRAP_PATHS`. */
  readonly paths?: readonly string[];
  /** A test seam: the clock (ms), and the check's run. */
  readonly now?: () => number;
  readonly run?: (path: string) => { status: number | null; stderr?: string | null; error?: { message: string } };
}

/** Whether bubblewrap can run here, asked at each use. A success is kept (bubblewrap doesn't stop working); a missing
 *  bubblewrap is never kept (looking is three stats); a bubblewrap that ran and failed is kept for `BWRAP_FAILURE_MS`. */
export class BwrapCheck {
  readonly #o: BwrapCheckOptions;
  #worked: string | undefined;
  #failed: { path: string; said: string; at: number } | undefined;

  constructor(o: BwrapCheckOptions = {}) {
    this.#o = o;
  }

  state(): BwrapState {
    if (this.#worked !== undefined) return { ok: true, path: this.#worked };
    const path = this.#o.path !== undefined ? (existsSync(this.#o.path) ? this.#o.path : null) : findBwrap(this.#o.paths);
    if (path === null) return { ok: false, missing: true };
    const now = (this.#o.now ?? Date.now)();
    const f = this.#failed;
    if (f !== undefined && f.path === path && now - f.at < BWRAP_FAILURE_MS) return { ok: false, missing: false, path, said: f.said };
    const r = (this.#o.run ?? runCheck)(path);
    if (r.status === 0) {
      this.#failed = undefined;
      return { ok: true, path: (this.#worked = path) };
    }
    const said = (r.stderr || r.error?.message || `exit ${r.status}`).trim().slice(0, 200);
    this.#failed = { path, said, at: now };
    return { ok: false, missing: false, path, said };
  }
}

function runCheck(path: string): { status: number | null; stderr?: string | null; error?: { message: string } } {
  const r = spawnSync(path, [...BWRAP_CHECK_ARGS], { encoding: "utf8", timeout: 10_000 });
  return { status: r.status, stderr: r.stderr, ...(r.error === undefined ? {} : { error: r.error }) };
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

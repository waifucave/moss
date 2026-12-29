// What a plugin's long-running outside programs share, whether the plugin frames the pages a server serves
// (`outside-servers.ts`) or talks to a program through its input and output (`outside-spawns.ts`): starting a process as the
// person (and on Windows a `.cmd`'s whole tree ended with it; a server's whole tree everywhere: its own process group on Linux and macOS,
// `taskkill /T` on Windows), ending one (SIGTERM, a grace, SIGKILL), the ring of its last
// output lines the log gets when it ends without being asked, and the rules for starting one again after such an end.
// Nothing here knows what a program is for.
import { join } from "node:path";
import { HELPER_CRASH_LIMIT, HELPER_CRASH_WINDOW_MS, HELPER_RESTART_DELAYS_MS } from "../../registry/plugin-helper";
import type { RestartRules } from "../../registry/restarts";
import { programPlan } from "../../agents/program-path";
import { blocking } from "../../loop-watch";

/** How many of a program's last output lines are kept for the log. */
export const SERVER_RING_LINES = 40;
const RING_LINE_MAX = 400;
/** How long a stopped program has between SIGTERM and SIGKILL. */
export const SERVER_STOP_GRACE_MS = 5_000;

/** The pipe into a program's standard input (a spawn's): `write` resolves once the pipe took the bytes (a program that doesn't
 *  read keeps it waiting), `end` closes the input. */
export interface ChildInput {
  write(bytes: Uint8Array): Promise<void>;
  end(): void;
}

/** A process the engine started for a server or a spawn. */
export interface ServerChild {
  readonly pid: number;
  readonly stdout: ReadableStream<Uint8Array> | null;
  readonly stderr: ReadableStream<Uint8Array> | null;
  /** Its standard input, when it was started with a pipe to it. */
  readonly stdin?: ChildInput;
  /** Resolves with its exit code (null when a signal ended it). */
  readonly exited: Promise<number | null>;
  /** The signal that ended it, once it has ended (null when none did). */
  readonly exitSignal?: () => string | null;
  kill(signal: NodeJS.Signals): void;
  /** A server's (started with `group`) on Linux and macOS: `signal` to its whole process group, which holds what it started and
   *  nothing else (its own group, made at its start). For what it leaves behind once it has ended. */
  killGroup?(signal: NodeJS.Signals): void;
}

const taskkillTree = (pid: number): void => {
  try { blocking("taskkill (child process)", () => Bun.spawnSync([join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe"), "/PID", String(pid), "/T", "/F"], { stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: true, timeout: 10_000 })); } catch { /* the kill after it is the fallback */ }
};

/** Starts `argv` as the person: `stdin` is "ignore" (a server's) or "pipe" (a spawn's). Windows: a `.cmd` or `.bat` (an npm
 *  bin's shim) runs through `cmd.exe` (`programPlan`); anything else as it is. `group` (a server's, lane CE12): what it starts goes
 *  with it. On Linux and macOS it leads a process group of its own (`detached`: setsid), which each signal reaches whole; on
 *  Windows (never `detached` there: it can give the program a console of its own) its tree is ended with `taskkill /T /F`. A
 *  server's children otherwise outlived it: the MOSS Editor's server ended on SIGTERM and left two of its node processes running. */
export function spawnChild(argv: readonly string[], o: { cwd: string; env: Record<string, string>; stdin: "ignore" | "pipe"; group?: boolean }): ServerChild {
  const plan = programPlan(argv[0]!, argv.slice(1), o.env);
  const win = process.platform === "win32";
  const posixGroup = o.group === true && !win;
  const child = Bun.spawn([plan.file, ...plan.args], {
    cwd: o.cwd, env: o.env, stdin: o.stdin, stdout: "pipe", stderr: "pipe", windowsVerbatimArguments: plan.verbatim,
    ...(posixGroup ? { detached: true } : {}),
    ...(win && o.group === true ? { windowsHide: true } : {}),
  });
  let ended = false;
  void child.exited.then(() => { ended = true; }, () => { ended = true; });
  // Its own group's id is its pid. A group id isn't given to a new process while any member of the group lives, and a group with no
  // member left answers ESRCH, so this reaches what this program started and nothing else.
  const signalGroup = (signal: NodeJS.Signals): boolean => {
    if (!posixGroup || child.pid <= 0) return false;
    try { process.kill(-child.pid, signal); return true; } catch { return false; }
  };
  const sink = o.stdin === "pipe" ? (child.stdin as unknown as { write(b: Uint8Array): number | Promise<number>; flush(): number | Promise<number>; end(): number | Promise<number> }) : undefined;
  return {
    pid: child.pid,
    stdout: child.stdout,
    stderr: child.stderr,
    ...(sink !== undefined
      ? {
        stdin: {
          // The bytes are given to the sink and flushed: the promise settles once the pipe has taken them all, so a program that
          // doesn't read keeps the writer waiting (the engine acknowledges the writer's bytes only after this).
          async write(bytes) {
            sink.write(bytes);
            await sink.flush();
          },
          end() {
            try { void Promise.resolve(sink.end()).catch(() => {}); } catch { /* the program's input is already closed */ }
          },
        } satisfies ChildInput,
      }
      : {}),
    exited: child.exited.then((code) => (child.signalCode !== null && child.signalCode !== undefined ? null : code)),
    exitSignal: () => (typeof child.signalCode === "string" ? child.signalCode : null),
    kill: (signal) => {
      // A `.cmd` plan's process is `cmd.exe`: ending it alone leaves the program under it running, so its whole tree
      // is ended first (`taskkill /T /F`), as is a server's on Windows, then the process itself as everywhere else. A process
      // that has already ended is never signalled (its pid may be another's by now).
      if (ended) return;
      if (win && (plan.verbatim || o.group === true) && child.pid > 0) taskkillTree(child.pid);
      if (signalGroup(signal)) return;
      child.kill(signal);
    },
    ...(posixGroup ? { killGroup: (signal: NodeJS.Signals) => { signalGroup(signal); } } : {}),
  };
}

/** Whether a process group still has a member (its id is its old leader's pid, kept while any member lives). */
const groupAlive = (pid: number): boolean => {
  try { process.kill(-pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
};

/** SIGTERM to the process the engine started (a server's whole group or tree), and SIGKILL after the grace if it hasn't ended.
 *  Once it has ended, SIGKILL to what is left of its group (a child that didn't go with it). Only what the engine started is
 *  signalled, never anything by name. Settles once the process — and what is left of its group — is actually gone (within
 *  the grace again after the SIGKILL, bounded): sending SIGKILL is not being gone, and the engine's stop waits for it, so
 *  nothing it started is found still alive after the engine reports closed. */
export async function endChild(child: ServerChild, graceMs: number = SERVER_STOP_GRACE_MS): Promise<void> {
  let ended = false;
  const exit = child.exited.then(() => { ended = true; }, () => { ended = true; });
  try { child.kill("SIGTERM"); } catch { /* it already ended */ }
  let t: ReturnType<typeof setTimeout> | undefined;
  const grace = new Promise<void>((r) => { t = setTimeout(r, graceMs); });
  await Promise.race([exit, grace]);
  if (t !== undefined) clearTimeout(t);
  if (!ended) try { child.kill("SIGKILL"); } catch { /* it already ended */ }
  else try { child.killGroup?.("SIGKILL"); } catch { /* nothing of it is left */ }
  let t2: ReturnType<typeof setTimeout> | undefined;
  const again = new Promise<void>((r) => { t2 = setTimeout(r, graceMs); });
  await Promise.race([exit, again]);
  if (t2 !== undefined) clearTimeout(t2);
  if (child.killGroup !== undefined && child.pid > 0) {
    const until = Date.now() + graceMs;
    while (groupAlive(child.pid) && Date.now() < until) await Bun.sleep(20);
  }
}

/** The last lines a program wrote, kept for the log. */
export class Ring {
  readonly #lines: string[] = [];

  get lines(): readonly string[] {
    return this.#lines;
  }

  clear(): void {
    this.#lines.length = 0;
  }

  /** Keeps the lines of `text` (the last SERVER_RING_LINES, each cut at 400 characters). */
  keep(text: string): void {
    for (const line of text.split(/\r?\n/)) {
      if (line === "") continue;
      this.#lines.push(line.slice(0, RING_LINE_MAX));
      if (this.#lines.length > SERVER_RING_LINES) this.#lines.shift();
    }
  }
}

/** Reads `stream` to its end into `ring`, a line at a time; `onText` sees each piece as text first (a server's ready line). */
export async function readInto(ring: Ring, stream: ReadableStream<Uint8Array> | null, onText?: (text: string) => void): Promise<void> {
  if (stream === null) return;
  const decoder = new TextDecoder();
  let partial = "";
  try {
    for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) {
      const text = decoder.decode(chunk, { stream: true });
      onText?.(text);
      const lines = (partial + text).split("\n");
      partial = lines.pop() ?? "";
      if (partial.length > RING_LINE_MAX) partial = partial.slice(-RING_LINE_MAX);
      ring.keep(lines.join("\n"));
    }
  } catch { /* the stream ended with the process */ }
  if (partial !== "") ring.keep(partial);
}

/** The rules for starting a program again after an end nobody asked for: the helper's, unless a test gives its own. */
export function restartRulesOf(o: Partial<RestartRules> | undefined): RestartRules {
  return {
    delaysMs: o?.delaysMs ?? HELPER_RESTART_DELAYS_MS,
    crashLimit: o?.crashLimit ?? HELPER_CRASH_LIMIT,
    crashWindowMs: o?.crashWindowMs ?? HELPER_CRASH_WINDOW_MS,
  };
}

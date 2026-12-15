// What a plugin's long-running outside programs share, whether the plugin frames the pages a server serves
// (`outside-servers.ts`) or talks to a program through its input and output (`outside-spawns.ts`): starting a process as the
// person (and on Windows a `.cmd`'s whole tree ended with it), ending one (SIGTERM, a grace, SIGKILL), the ring of its last
// output lines the log gets when it ends without being asked, and the rules for starting one again after such an end.
// Nothing here knows what a program is for.
import { join } from "node:path";
import { HELPER_CRASH_LIMIT, HELPER_CRASH_WINDOW_MS, HELPER_RESTART_DELAYS_MS } from "../../registry/plugin-helper";
import type { RestartRules } from "../../registry/restarts";
import { spawnPlan } from "../../agents/process/spawn-plan";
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
}

/** Starts `argv` as the person: `stdin` is "ignore" (a server's) or "pipe" (a spawn's). Windows: a `.cmd` or `.bat` (an npm
 *  bin's shim) runs through `cmd.exe` (`spawnPlan`); anything else as it is. */
export function spawnChild(argv: readonly string[], o: { cwd: string; env: Record<string, string>; stdin: "ignore" | "pipe" }): ServerChild {
  const plan = spawnPlan(argv[0]!, argv.slice(1));
  const child = Bun.spawn([plan.file, ...plan.args], { cwd: o.cwd, env: o.env, stdin: o.stdin, stdout: "pipe", stderr: "pipe", windowsVerbatimArguments: plan.verbatim });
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
      // is ended first (`taskkill /T /F`), then the process itself as everywhere else. Every other program is signalled as before.
      if (plan.verbatim && child.pid > 0) {
        try { blocking("taskkill (child process)", () => Bun.spawnSync([join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe"), "/PID", String(child.pid), "/T", "/F"], { stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: true, timeout: 10_000 })); } catch { /* the kill below is the fallback */ }
      }
      child.kill(signal);
    },
  };
}

/** SIGTERM to the process the engine started, and SIGKILL after the grace if it hasn't ended. Only that process is signalled,
 *  never anything by name. */
export function endChild(child: ServerChild, graceMs: number = SERVER_STOP_GRACE_MS): void {
  let ended = false;
  void child.exited.then(() => { ended = true; }, () => { ended = true; });
  try { child.kill("SIGTERM"); } catch { /* it already ended */ }
  const t = setTimeout(() => {
    if (!ended) try { child.kill("SIGKILL"); } catch { /* it already ended */ }
  }, graceMs);
  (t as { unref?: () => void }).unref?.();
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

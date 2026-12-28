// Watches the child a service harness spawned (test/node/serve.mjs under Node, which runs the Worker on wrangler's
// local runtime), for the harnesses that start one from Bun: handshake, accounts and cloud beside it, and the
// forwarder's two inline copies. Both of the child's streams are read to their end, always: a pipe nobody reads
// fills, and what the Worker wrote there (wrangler's and workerd's own logs go to stdout) is lost with it, which is
// how a Worker could end on a Windows runner with nothing in the log saying when or why. The last lines are kept
// (cut where a secret-like value starts) for the report.
//
// When the child ends on its own — before `stop()` is called — the watcher says so at once: to stderr (exit code
// or signal, how long it lived, its last lines), to `failure()`, and to every promise a row passed through
// `guard()`, so the row that is running fails with that reason instead of waiting out its own time. The child is
// never started again: a dead Worker stays a failure, only an honest and quick one. A child the test itself
// closed (`stop()`) is not reported.

/** The part of a Bun subprocess the watcher uses; a test's fake child implements the same shape. */
export interface SpawnedChild {
  pid?: number;
  stdin: {
    end(): Promise<unknown> | unknown;
    write?(data: string | Uint8Array): unknown;
    flush?(): Promise<unknown> | unknown;
  };
  stdout: ReadableStream<Uint8Array> | null;
  stderr: ReadableStream<Uint8Array> | null;
  exited: Promise<number>;
  exitCode: number | null;
  /** The signal that ended it, by name or number as the subprocess reports it, or null if it exited instead. */
  signalCode: string | number | null;
  /** Asks the child to end now (the watcher's last resort in `stop()`); Bun's takes an optional signal or exit code. */
  kill(): unknown;
}

export interface WorkerWatchOptions {
  /** Names the harness in its reports, as its ready line does: "handshake", "accounts", … */
  label: string;
  /** The child's stderr also goes to this process's stderr as it arrives (the default, as an inherited stderr did). */
  echoStderr?: boolean;
  /** The child's stdout also goes to this process's stderr as it arrives. Its protocol lines still reach `nextLine()`. */
  echoStdout?: boolean;
  /** How long `stop()` waits for the child to end on its stdin closing before it kills it. */
  stopTimeoutMs?: number;
  /** The clock; a test's fake child fixes it, so "lived" is exact. */
  now?: () => number;
}

export interface WorkerWatch {
  /** The watched child, for stdin writes (a harness's commands) and its pid. */
  readonly child: SpawnedChild;
  /** The next whole stdout line, buffered if it arrived early; rejects with the child's end if there is no line to give. */
  nextLine(): Promise<string>;
  /**
   * `promise`, unless the child ends on its own first: then it rejects at once with why. A promise already
   * rejected when the child is dead rejects with why. The losing promise is left to settle on its own, unheard.
   */
  guard<T>(promise: Promise<T>): Promise<T>;
  /** Why the child ended on its own, or null while it runs (and after a `stop()` the test asked for). */
  failure(): Error | null;
  /** The child's last lines (stdout and stderr together, at most 40, each cut at 300 characters or at a secret-like value). */
  lastLines(): string[];
  /** Prints `lastLines()` to stderr under a heading naming why; a harness calls it when a row or its start failed otherwise. */
  report(why: string): void;
  /** Ends the child's stdin, waits `stopTimeoutMs` for it to end, then kills it. Expected, so never reported. */
  stop(): Promise<void>;
}

export function watchWorkerChild(child: SpawnedChild, options: WorkerWatchOptions): WorkerWatch {
  const label = options.label;
  const now = options.now ?? Date.now;
  const started = now();
  const ring = new LineRing();
  let stopping = false;
  let failureError: Error | null = null;
  let ended = false;

  let rejectDead!: (err: Error) => void;
  const dead = new Promise<never>((_, reject) => (rejectDead = reject));
  dead.catch(() => undefined); // a death nobody is guarding through must not become an unhandled rejection

  const queuedLines: string[] = [];
  const lineWaiters: { resolve: (line: string) => void; reject: (err: Error) => void }[] = [];
  let stdoutEnded = false;

  function pushLine(line: string, fromStdout: boolean): void {
    ring.add(line);
    if (!fromStdout) return;
    const waiter = lineWaiters.shift();
    if (waiter) waiter.resolve(line);
    else queuedLines.push(line);
  }

  // Stream end only marks the end: the waiters are rejected from the exit path below, where the failure (its
  // code and last lines) is already known. The stdout stream ending first would reject them with "it ended"
  // and lose the why.
  function endStdout(): void {
    const err = failureError ?? new Error(`the ${label} harness ended before it said more`);
    for (const waiter of lineWaiters.splice(0)) waiter.reject(err);
  }

  async function drain(stream: ReadableStream<Uint8Array> | null, fromStdout: boolean, echo: boolean): Promise<void> {
    if (!stream) {
      if (fromStdout) stdoutEnded = true;
      return;
    }
    const decoder = new TextDecoder();
    let pending = "";
    try {
      const reader = stream.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const text = decoder.decode(value, { stream: true });
        if (echo) process.stderr.write(text);
        pending += text;
        let newline: number;
        while ((newline = pending.indexOf("\n")) >= 0) {
          pushLine(pending.slice(0, newline), fromStdout);
          pending = pending.slice(newline + 1);
        }
      }
    } catch {
      // The stream ended with the process.
    }
    if (pending) pushLine(pending, fromStdout);
    if (fromStdout) stdoutEnded = true;
  }

  void drain(child.stdout, true, options.echoStdout ?? false);
  void drain(child.stderr, false, options.echoStderr ?? true);

  void child.exited.then(
    (code) => {
      if (ended) return;
      ended = true;
      const exitCode = child.exitCode ?? (typeof code === "number" ? code : null);
      const signal = child.signalCode;
      if (!stopping) {
        const lived = now() - started;
        const how = signal !== null ? `signal ${signal}` : `exit code ${exitCode ?? "unknown"}`;
        const lines = ring.lines();
        const pid = child.pid !== undefined ? `, pid ${child.pid}` : "";
        failureError = new Error(
          `the ${label} harness ended on its own (${how}, lived ${lived} ms${pid})` +
            (lines.length > 0 ? `\nits last lines:\n${lines.map((line) => `  | ${line}`).join("\n")}` : ""),
        );
        process.stderr.write(
          `${label} harness: the Worker ended on its own — ${how}, lived ${lived} ms${pid}\n` +
            `${lines.map((line) => `  | ${line}`).join("\n")}${lines.length > 0 ? "\n" : ""}`,
        );
        rejectDead(failureError);
      }
      endStdout();
    },
    () => {
      // A subprocess's `exited` does not reject; a fake child's might. An end is an end either way.
      if (ended) return;
      ended = true;
      if (!stopping) {
        failureError = new Error(`the ${label} harness ended on its own (no exit code, lived ${now() - started} ms)`);
        rejectDead(failureError);
      }
      endStdout();
    },
  );

  let stopPromise: Promise<void> | null = null;
  const watch: WorkerWatch = {
    child,
    nextLine(): Promise<string> {
      const line = queuedLines.shift();
      if (line !== undefined) return Promise.resolve(line);
      if (failureError) return Promise.reject(failureError);
      if (stdoutEnded) return Promise.reject(new Error(`the ${label} harness ended before it said more`));
      return new Promise<string>((resolve, reject) => lineWaiters.push({ resolve, reject }));
    },
    guard<T>(promise: Promise<T>): Promise<T> {
      if (failureError) return Promise.reject(failureError);
      promise.catch(() => undefined);
      return Promise.race([promise, dead]);
    },
    failure(): Error | null {
      return failureError;
    },
    lastLines(): string[] {
      return ring.lines();
    },
    report(why: string): void {
      const lines = ring.lines();
      process.stderr.write(
        `${label} harness: the Worker's last ${lines.length} lines (${why})\n${lines.map((line) => `  | ${line}`).join("\n")}\n`,
      );
    },
    stop(): Promise<void> {
      if (stopPromise) return stopPromise;
      stopping = true;
      stopPromise = (async () => {
        try {
          await child.stdin.end();
        } catch {
          // Already dead: nothing to close.
        }
        const exited = await Promise.race([child.exited.then(() => true, () => true), after(options.stopTimeoutMs ?? 10_000, false)]);
        if (!exited) {
          try {
            child.kill();
          } catch {
            // Already dead.
          }
          await Promise.race([child.exited.then(() => undefined, () => undefined), after(5_000, undefined)]);
        }
      })();
      return stopPromise;
    },
  };
  return watch;
}

/** A wait that does not hold the process open on its own once the race it loses is over. */
function after<T>(ms: number, value: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = setTimeout(() => resolve(value), ms) as { unref?: () => void };
    timer.unref?.();
  });
}

/** A value that would be a secret if it were one: a token, a bearer header, a long key-like run, or key=value for a secret's name. */
const secretLike = /eyJ[\w-]{8,}|bearer\s+\S+|[\w-]{40,}|(?:secret|token|password|passwd|api[_-]?key|anon[_-]?key|jwks|private)["']?\s*[:=]\s*\S+/i;

/** The last lines of a child's output: 40 at most, a line cut at 300 characters or at its first secret-like value. */
class LineRing {
  static readonly maxLines = 40;
  static readonly maxChars = 300;
  #kept: string[] = [];

  lines(): string[] {
    return [...this.#kept];
  }

  add(raw: string): void {
    const line = raw.replace(/\r$/, "");
    const hit = secretLike.exec(line);
    const shown = hit ? `${line.slice(0, hit.index)}[cut: a secret-like value follows]` : line;
    this.#kept.push(shown.length > LineRing.maxChars ? `${shown.slice(0, LineRing.maxChars)}...` : shown);
    if (this.#kept.length > LineRing.maxLines) this.#kept.shift();
  }
}

// The Linux sandbox's supervisor worker: installs the user-notification filter on its own thread, spawns the
// sandboxed command under it, and reports back. The main thread never installs the filter, so spawning never
// deadlocks against it; both threads share the fd table, so no fd passing is needed and the listener applies
// process-wide. Runs via `new Worker` from the sandbox shim; talks to it only through the shared flag word.
import { buildUserNotifFilter, installUserNotifFilter, openSupervisorLib } from "./linux-supervisor";

export interface SupervisorRequest {
  /** bwrap and its arguments, run with stdio ["inherit","inherit","inherit",seccompFd]. */
  readonly argv: readonly string[];
  /** Environment for the command. */
  readonly env: Record<string, string>;
  /** bwrap's `--seccomp` fd number in this process (3, passed through from runCommand); -1 when the program is not bwrap (inside the runtime's sandbox). */
  readonly seccompFd: number;
  /** More fds passed through to bwrap at the same numbers after the seccomp fd (the credential broker's pipes). */
  readonly extraFds?: readonly number[];
  /** Trap `bind` and `connect` too (the run lets a command use Unix sockets of its own, `MOSS_SOCKET_ROOTS`). */
  readonly sockets?: boolean;
  /** With `sockets`: trap only the Unix socket calls and the calls that move or link a name (the belt: a socket of the person's is never moved or linked in), not the other path calls (inside the agent runtime's own sandbox). */
  readonly socketsOnly?: boolean;
  /** Shared flag word: [state, exitCode, listener, the command's pid]. The listener fd is process-wide, so no fd passing is needed. */
  readonly shared: SharedArrayBuffer;
}

/** States in shared[0]: waiting, the filter is on and the command runs, the supervisor is unavailable, done.
 *  shared[1] carries the command's exit code, shared[2] the listener fd. */
export const SupervisorState = { Waiting: 0, Running: 1, Unsupported: 2, Done: 3 } as const;

declare const self: {
  onmessage: ((e: { data: SupervisorRequest }) => void) | null;
};

self.onmessage = (e: { data: SupervisorRequest }) => {
  void run(e.data).catch(() => {
    try {
      const flag = new Int32Array(e.data.shared);
      Atomics.store(flag, 0, SupervisorState.Unsupported);
      Atomics.notify(flag, 0);
    } catch { /* main falls back to belt-only */ }
  });
};

async function run(r: SupervisorRequest): Promise<void> {
  const flag = new Int32Array(r.shared);
  const fail = () => {
    Atomics.store(flag, 0, SupervisorState.Unsupported);
    Atomics.notify(flag, 0);
  };
  const lib = openSupervisorLib();
  if (lib === null) return fail();
  const filter = buildUserNotifFilter(undefined, { sockets: r.sockets === true, ...(r.socketsOnly === true ? { paths: false, belt: true } : {}) });
  if (filter === null) return fail();
  const listener = installUserNotifFilter(lib, filter);
  if (listener === null) return fail();
  // The filter is on this thread from here: publish the listener (process-wide fd, no passing needed), signal,
  // and spawn bwrap under it. Our own spawn-time traps are answered by the supervisor; nothing here needs disk.
  Atomics.store(flag, 2, listener);
  Atomics.store(flag, 0, SupervisorState.Running);
  Atomics.notify(flag, 0);
  const child = Bun.spawn(r.argv as string[], { stdio: (r.seccompFd < 0 ? ["inherit", "inherit", "inherit"] : ["inherit", "inherit", "inherit", r.seccompFd, ...(r.extraFds ?? [])]) as never, env: r.env });
  Atomics.store(flag, 3, child.pid);
  const code = await child.exited;
  Atomics.store(flag, 1, typeof code === "number" ? code : 128);
  Atomics.store(flag, 0, SupervisorState.Done);
  Atomics.notify(flag, 0);
}

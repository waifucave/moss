// The helper as a process: the engine starts `moss-screen` and speaks the wire on its stdin and stdout. Only the
// program that comes with this engine is ever started (`binary.ts`), with an empty environment and no arguments.
import type { HelperExit, HelperIo, HelperProcess } from "./helper";

/** How long a helper told to stop (SIGTERM) has to exit before it is killed (SIGKILL): it may be letting go of what a viewer held
 *  down, but a helper stuck with its capture running must never stay up. */
export const HELPER_KILL_AFTER_MS = 2000;

/** Starts the helper at `binary`, its output going to `io.data` and its end to `io.exit`. Throws when it can't start. */
export function spawnHelperProcess(binary: string, io: HelperIo): HelperProcess {
  return spawnProcess([binary], io);
}

/** The process behind `spawnHelperProcess`, by its command line (tests start a stand-in): `kill()` sends SIGTERM and, if the
 *  process hasn't exited `killAfterMs` later, SIGKILL. */
export function spawnProcess(argv: string[], io: HelperIo, killAfterMs: number = HELPER_KILL_AFTER_MS): HelperProcess {
  const proc = Bun.spawn(argv, { stdin: "pipe", stdout: "pipe", stderr: "ignore", env: {} });
  let ended = false;
  const finish = (exit: HelperExit): void => {
    if (ended) return;
    ended = true;
    io.exit(exit);
  };
  void (async () => {
    try {
      for await (const chunk of proc.stdout) io.data(chunk);
    } catch {
      // The pipe broke: the exit below says the rest.
    }
    const code = await proc.exited.catch(() => null);
    finish({ code, ...(proc.signalCode ? { signal: String(proc.signalCode) } : {}) });
  })();
  return {
    write(bytes) {
      if (ended) return;
      try {
        proc.stdin.write(bytes);
        void Promise.resolve(proc.stdin.flush()).catch(() => undefined);
      } catch {
        // The helper is gone: its exit says so.
      }
    },
    kill() {
      if (ended) return;
      try {
        proc.kill();
      } catch {
        // Already gone.
      }
      const hard = setTimeout(() => {
        if (ended) return;
        try {
          proc.kill("SIGKILL");
        } catch {
          // Already gone.
        }
      }, killAfterMs);
      (hard as { unref?: () => void }).unref?.();
      void proc.exited.then(() => clearTimeout(hard), () => clearTimeout(hard));
    },
  };
}

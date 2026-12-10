// The helper as a process: the engine starts `moss-screen` and speaks the wire on its stdin and stdout. Only the
// program that comes with this engine is ever started (`binary.ts`), with an empty environment and no arguments.
import type { HelperExit, HelperIo, HelperProcess } from "./helper";

/** Starts the helper at `binary`, its output going to `io.data` and its end to `io.exit`. Throws when it can't start. */
export function spawnHelperProcess(binary: string, io: HelperIo): HelperProcess {
  const proc = Bun.spawn([binary], { stdin: "pipe", stdout: "pipe", stderr: "ignore", env: {} });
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
      try {
        proc.kill();
      } catch {
        // Already gone.
      }
    },
  };
}

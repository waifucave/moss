// The helper as a process: the engine starts `moss-screen` and speaks the wire on its stdin and stdout. Only the
// program that comes with this engine is ever started (`binary.ts`), with an empty environment and no arguments.
//
// It is started through the engine's spawn trampoline (`registry/plugin-fence.ts`'s `SPAWN_TRAMPOLINE_SOURCE`, the run file
// `spawn.mjs`) on the plugin Bun: the trampoline replaces itself with the helper (`posix_spawn` with `POSIX_SPAWN_SETEXEC`) with
// the engine's responsibility disclaimed, so the helper is its own responsible process, MOSS Screen, and holds the macOS grants
// (Screen Recording, Accessibility) itself; the engine holds neither. The pid stays the one the engine started, the wire stays on
// stdin and stdout, and the stop and the kill below reach the helper. There is no direct start of the helper: a helper started
// by the engine itself would be judged as the engine.
import { dirname } from "node:path";
import type { HelperExit, HelperIo, HelperProcess } from "./helper";

/** What starts the helper through the trampoline: the plugin Bun and the trampoline's run file. */
export interface HelperLaunch {
  /** The plugin Bun (`moss-plugin-bun`). */
  bun: string;
  /** The spawn trampoline's run file (`spawn.mjs`), in the run folder `ensurePluginRunFiles` made. */
  trampoline: string;
}

/** The command that starts the helper at `binary` through the trampoline: the Bun's argv, its environment (the trampoline's three
 *  inputs: the helper's own environment, which is empty; the descriptors it keeps, the wire's three; and a PATH for nothing but
 *  the Bun itself) and its folder (the run folder, whose own bunfig the Bun reads). A pure function: it starts nothing. */
export function trampolineCommand(binary: string, launch: HelperLaunch): { argv: string[]; env: Record<string, string>; cwd: string } {
  return {
    argv: [launch.bun, launch.trampoline, binary],
    env: { MOSS_SPAWN_ENV: "{}", MOSS_SPAWN_FDS: "0,1,2", PATH: "/usr/bin:/bin" },
    cwd: dirname(launch.trampoline),
  };
}

/** How long a helper told to stop (SIGTERM) has to exit before it is killed (SIGKILL): it may be letting go of what a viewer held
 *  down, but a helper stuck with its capture running must never stay up. */
export const HELPER_KILL_AFTER_MS = 2000;

/** Starts the helper at `binary` through the trampoline (`launch`), its output going to `io.data` and its end to `io.exit`. Throws when it can't start. */
export function spawnHelperProcess(binary: string, io: HelperIo, launch: HelperLaunch): HelperProcess {
  const command = trampolineCommand(binary, launch);
  return spawnProcess(command.argv, io, HELPER_KILL_AFTER_MS, { env: command.env, cwd: command.cwd });
}

/** The process behind `spawnHelperProcess`, by its command line (tests start a stand-in): `kill()` sends SIGTERM and, if the
 *  process hasn't exited `killAfterMs` later, SIGKILL. `start` is the process's environment (empty by default) and folder. */
export function spawnProcess(argv: string[], io: HelperIo, killAfterMs: number = HELPER_KILL_AFTER_MS, start: { env?: Record<string, string>; cwd?: string } = {}): HelperProcess {
  const proc = Bun.spawn(argv, { stdin: "pipe", stdout: "pipe", stderr: "ignore", env: start.env ?? {}, ...(start.cwd !== undefined ? { cwd: start.cwd } : {}) });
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

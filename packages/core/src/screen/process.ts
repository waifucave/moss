// The helper as a process: the engine starts `moss-screen` and speaks the wire on its stdin and stdout. Only the
// program that comes with this engine is ever started (`binary.ts`), with an empty environment and no arguments.
//
// It is started through the engine's spawn trampoline (`registry/plugin-fence.ts`'s `SPAWN_TRAMPOLINE_SOURCE`, the run file
// `spawn.mjs`) on the plugin Bun: the trampoline replaces itself with the helper (`posix_spawn` with `POSIX_SPAWN_SETEXEC`) with
// the engine's responsibility disclaimed, so the helper is its own responsible process, MOSS Screen, and holds the macOS grants
// (Screen Recording, Accessibility) itself; the engine holds neither. The pid stays the one the engine started, the wire stays on
// stdin and stdout, and the stop and the kill below reach the helper. On macOS there is no direct start of the helper: a helper started
// by the engine itself would be judged as the engine.
//
// On Windows and Linux there is no such responsibility to hand over (nothing there is granted to a program by who started it), so
// the engine starts the helper directly as its own child (`spawnHelperDirect`): the wire on its three descriptors, no shell, no
// window. The child ends with the engine: on Windows it stays inside the engine's job object, on Linux inside its unit's group.
import { dirname, posix, win32 } from "node:path";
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
export function trampolineCommand(binary: string, launch: HelperLaunch, args: readonly string[] = []): { argv: string[]; env: Record<string, string>; cwd: string } {
  return {
    argv: [launch.bun, launch.trampoline, binary, ...args],
    env: { MOSS_SPAWN_ENV: "{}", MOSS_SPAWN_FDS: "0,1,2", PATH: "/usr/bin:/bin" },
    cwd: dirname(launch.trampoline),
  };
}

/** What the helper started directly gets as its environment, and where it starts. */
export interface DirectStart {
  env: Record<string, string>;
  cwd: string;
  /** No console window on Windows. */
  windowsHide: boolean;
}

/** The variables a helper started on Windows gets: SystemRoot and nothing else. Media Foundation and DXGI load their parts from
 *  the system folder through it; no row has shown a need for another variable, and one is added here only when a row does. */
export function windowsHelperEnv(env: Readonly<Record<string, string | undefined>> = process.env): Record<string, string> {
  return { SystemRoot: env.SystemRoot ?? env.SYSTEMROOT ?? env.windir ?? "C:\\Windows" };
}

/** The command that starts the helper at `binary` directly: its own file is the whole argv, `env` is its whole environment, and its
 *  folder is the one it sits in. A pure function: it starts nothing. */
export function directCommand(binary: string, platform: "win32" | "linux", env: Record<string, string>): { argv: string[] } & DirectStart {
  return { argv: [binary], env, cwd: platform === "win32" ? win32.dirname(binary) : posix.dirname(binary), windowsHide: platform === "win32" };
}

/** Starts the helper at `binary` as the engine's own child (Windows and Linux only; never on macOS). Throws when it can't start. */
export function spawnHelperDirect(binary: string, io: HelperIo, platform: "win32" | "linux", env: Record<string, string>): HelperProcess {
  const c = directCommand(binary, platform, env);
  return spawnProcess(c.argv, io, HELPER_KILL_AFTER_MS, { env: c.env, cwd: c.cwd, windowsHide: c.windowsHide, logStderr: true });
}

/** How long a helper told to stop (SIGTERM) has to exit before it is killed (SIGKILL): it may be letting go of what a viewer held
 *  down, but a helper stuck with its capture running must never stay up. */
export const HELPER_KILL_AFTER_MS = 2000;

/** Starts the helper at `binary` through the trampoline (`launch`), its output going to `io.data` and its end to `io.exit`. Throws when it can't start. */
export function spawnHelperProcess(binary: string, io: HelperIo, launch: HelperLaunch, args: readonly string[] = []): HelperProcess {
  const command = trampolineCommand(binary, launch, args);
  return spawnProcess(command.argv, io, HELPER_KILL_AFTER_MS, { env: command.env, cwd: command.cwd });
}

/** The process behind `spawnHelperProcess`, by its command line (tests start a stand-in): `kill()` sends SIGTERM and, if the
 *  process hasn't exited `killAfterMs` later, SIGKILL. `start` is the process's environment (empty by default) and folder. */
export function spawnProcess(argv: string[], io: HelperIo, killAfterMs: number = HELPER_KILL_AFTER_MS, start: { env?: Record<string, string>; cwd?: string; windowsHide?: boolean; logStderr?: boolean } = {}): HelperProcess {
  const proc = Bun.spawn(argv, { stdin: "pipe", stdout: "pipe", stderr: start.logStderr === true ? "pipe" : "ignore", env: start.env ?? {}, ...(start.cwd !== undefined ? { cwd: start.cwd } : {}), ...(start.windowsHide === true ? { windowsHide: true } : {}) });
  let ended = false;
  const finish = (exit: HelperExit): void => {
    if (ended) return;
    ended = true;
    io.exit(exit);
  };
  if (start.logStderr === true && io.stderr !== undefined) {
    const say = io.stderr;
    void (async () => {
      let rest = "";
      try {
        for await (const chunk of proc.stderr as ReadableStream<Uint8Array>) {
          rest += new TextDecoder().decode(chunk, { stream: true });
          let nl: number;
          while ((nl = rest.indexOf("\n")) >= 0) {
            const line = rest.slice(0, nl).trim();
            rest = rest.slice(nl + 1);
            if (line !== "") say(line);
          }
          if (rest.length > 4096) rest = rest.slice(-4096);
        }
        if (rest.trim() !== "") say(rest.trim());
      } catch {
        // The pipe broke: the exit says the rest.
      }
    })();
  }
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

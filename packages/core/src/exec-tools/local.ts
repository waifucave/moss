// How a command is started on THIS computer, behind the table's `CommandStarter`:
//   * macOS and Linux: the agent runtime's own sandboxed run (`@waifucave/clover-agent-runtime/sandbox` `runCommand`, 0.0.117's `stdin`
//     pipe), the very one a MOSS Code session's Bash gets, under the settings the session's folder is given (`settings`). The fence is
//     the runtime's: Seatbelt on macOS, bubblewrap on Linux; no second implementation.
//   * Windows: the runtime has no sandbox there, so a command goes through MOSS's own fenced spawner (`fence/spawn.ts` `FencedSpawner`,
//     the one a bot's Bash and a MOSS Code session's Bash use there: `fence/win-shell-tools.ts`) with its `stdinPort`.
// Both give the table the same thing: output as it comes, input, a stop, and one end.
import type { Caller } from "@waifucave/moss-protocol";
import { isOpenSandbox } from "../fence/open-level";
import { OPEN_SPAWNER, type FencedRun, type FencedSpawner, type StdinPort, type StdinWriter } from "../fence/spawn";
import { CORE_BRAND } from "../runtime-sdk/brand";
import { realpath } from "node:fs/promises";
import type { CommandEnd, CommandHandle, CommandStarter } from "./table";

type SandboxEntry = typeof import("@waifucave/clover-agent-runtime/sandbox");
type HostInputs = Parameters<SandboxEntry["buildHostSandboxRunInputs"]>[0];

/** A command has no time limit of its own: it runs until it exits, is stopped, or its session closes. The runners want a number, so this is the
 *  largest a timer holds (about 24.8 days), which no command reaches. */
export const NO_TIME_LIMIT_MS = 2_147_483_647;

/** What a starter is asked to run. */
export interface LocalRun {
  session: string;
  command: string;
  /** A real folder on this computer. */
  cwd: string;
  /** Windows: the shell it runs in (`FencedRun.shell`: Git Bash, or Windows PowerShell). macOS and Linux run `/bin/sh` and get none. */
  shell?: "bash" | "powershell";
}

/** Starts commands on this computer. */
export type LocalStarter = (run: LocalRun) => CommandStarter;

export interface RuntimeStarterDeps {
  /** The runtime's sandbox settings the session's commands run under (the same a MOSS Code session in that folder gets); undefined: the
   *  session isn't here (it ended), and no command is run for it. */
  settings(session: string): HostInputs["settings"] | undefined;
  /** More folders a command may write besides the settings' own: its scratch folder (`TMPDIR`), and the ones its session works in. */
  writable?(session: string): readonly string[];
  /** The command's whole environment. */
  env(session: string): Record<string, string>;
  /** The person's home folder, and the MOSS home. */
  home: string;
  mossHome: string;
  /** Test seam: the runtime's sandbox entry. */
  entry?: () => Promise<SandboxEntry>;
}

const loadEntry = (): Promise<SandboxEntry> => import("@waifucave/clover-agent-runtime/sandbox");

type StartReport = import("@waifucave/clover-agent-runtime/sandbox").RunCommandStartReport;

/** Linux: why a command can't write in the very folder it runs in, or undefined. (Its sandbox leaves out a folder it couldn't look through for protected
 *  files, or that wasn't there as it was drawn.) */
function readOnlyFolder(cwd: string, real: string, r: StartReport | undefined): string | undefined {
  const here = (p: string): boolean => p === cwd || p === real;
  if (r?.notWritable?.some(here) === true) return "This folder is read-only to this command: its sandbox couldn't look through all of it for protected files.";
  if (r?.writeRootsLeftOut?.some((x) => here(x.path)) === true || r?.writeRootsReadOnly?.some((x) => here(x.path)) === true) return "This folder is read-only to this command.";
  return undefined;
}

const leftOutLine = (left: NonNullable<StartReport["writeRootsLeftOut"]>, path: (p: string) => string): string =>
  left.length === 0 ? "" : `[sandbox] left out of this command's writable folders (read-only to it): ${left.map((n) => `${path(n.path)} (${n.reason})`).join(", ")}`;

/** macOS and Linux: the agent runtime's own sandboxed run. */
export function runtimeLocalStarter(d: RuntimeStarterDeps): LocalStarter {
  return (run) => async (ctx) => {
    // A level that has no sandbox (`fence/open-level.ts`): the runtime's own run always insists on one, so this is the plain one, as the person's own would be.
    if (isOpenSandbox(d.settings(run.session))) return await fencedLocalStarter({ spawner: OPEN_SPAWNER, caller: (sessionId) => ({ kind: "session", sessionId, sessionKind: "agent" }), env: d.env })(run)(ctx);
    let e: SandboxEntry;
    try {
      e = await (d.entry ?? loadEntry)();
    } catch {
      throw new Error("this environment's sandbox for a command isn't installed (agent runtime 0.0.117 or later)");
    }
    const settings = d.settings(run.session);
    if (process.platform === "linux" && settings?.enabled !== false && !e.linuxSandboxReady()) throw new Error(e.sandboxUnavailableMessage());
    if (settings === undefined) throw new Error("this session has no sandbox in this environment (it has ended)");
    const inputs = e.buildHostSandboxRunInputs({
      cwd: run.cwd, env: { ...d.env(run.session) }, settings, writableRoots: [...(settings.filesystem?.allowWrite ?? []), ...(d.writable?.(run.session) ?? [])], home: d.home,
      winterHome: d.mossHome, brand: CORE_BRAND,
    });
    const real = await realpath(run.cwd).catch(() => run.cwd);
    return await new Promise<CommandHandle>((resolve, reject) => {
      let finish!: (end: CommandEnd) => void;
      const done = new Promise<CommandEnd>((r) => { finish = r; });
      let spawned = false;
      e.runCommand({
        ...inputs, command: run.command, timeoutMs: NO_TIME_LIMIT_MS, signal: ctx.signal, stdin: true,
        onStdout: (c) => ctx.onOutput(c, "stdout"),
        onStderr: (c) => ctx.onOutput(c, "stderr"),
        onSpawned: (info) => {
          spawned = true;
          const why = readOnlyFolder(run.cwd, real, info.startReport);
          resolve({
            ...(why === undefined ? {} : { readOnlyFolder: why }),
            input: async (data, eof) => {
              if (data.length > 0) {
                if (info.writeStdin === undefined) throw new Error("this command has no input to write to");
                await info.writeStdin(data);
              }
              if (eof) info.closeStdin?.();
            },
            stop: () => { try { info.stopOwnedProcess?.(); } catch { /* gone */ } },
            done,
          });
        },
      }).then(
        (res) => {
          if (res.spawnError !== undefined) {
            if (!spawned) reject(new Error(`the command couldn't start: ${res.spawnError}`));
            else finish({ code: null, why: "refused", note: `the command couldn't start: ${res.spawnError}` });
            return;
          }
          // What it could not write, or not see, as the session's Bash is told: a write there fails with nothing that says why.
          const notes = [e.notWritableLine(res.notWritable ?? []), e.maskedForReadsLine(res.unfinishedReadWalks ?? []), leftOutLine(res.writeRootsLeftOut ?? [], e.notePath)].filter((l) => l !== "");
          // What it left running ends with it: a harness's command is one step of its turn, not a service of this computer's.
          if (res.leftBehind !== undefined) { res.leftBehind.stop(); notes.push("what the command left running was stopped"); }
          const moved = e.movedAsideNote(res.quarantined ?? [], res.quarantineRoot, { notMoved: res.notMoved ?? [], unswept: res.unswept ?? [] });
          if (moved.length > 0) notes.push(moved);
          const end: CommandEnd = res.timedOut ? { code: null, why: "timeout" } : res.aborted ? { code: null, why: "stopped" } : { code: res.exitCode ?? null, why: "exited" };
          finish(notes.length > 0 ? { ...end, note: notes.join("\n") } : end);
        },
        (err: unknown) => {
          const message = err instanceof Error ? err.message.slice(0, 300) : "this environment's sandbox refused the command";
          if (!spawned) reject(new Error(message));
          else finish({ code: null, why: "refused", note: message });
        },
      );
    });
  };
}

export interface FencedStarterDeps {
  spawner: FencedSpawner;
  /** Whose run it is (the fence's set and the network rule are this caller's). */
  caller(session: string): Caller;
  env(session: string): Record<string, string>;
  /** The runtime sandbox settings this run is held to (`FencedRun.sandbox`). */
  sandbox?(session: string): FencedRun["sandbox"];
}

/** Input that may be written before the process has attached its writer: queued, then sent in order. */
class QueuedInput implements StdinPort {
  #w: StdinWriter | undefined;
  #queue: Array<{ data: Uint8Array; eof: boolean }> = [];
  #chain: Promise<void> = Promise.resolve();

  attach(w: StdinWriter): void {
    this.#w = w;
    for (const q of this.#queue.splice(0)) this.#send(w, q.data, q.eof);
  }

  send(data: Uint8Array, eof: boolean): Promise<void> {
    if (this.#w === undefined) {
      this.#queue.push({ data, eof });
      return Promise.resolve();
    }
    return this.#send(this.#w, data, eof);
  }

  #send(w: StdinWriter, data: Uint8Array, eof: boolean): Promise<void> {
    const next = this.#chain.then(async () => {
      if (data.length > 0) await w.write(data);
      if (eof) w.end();
    });
    this.#chain = next.catch(() => {});
    return next;
  }
}

/** Windows: a command through MOSS's fenced spawner, with the fence's own sandbox and an input port. Where the session has no sandbox at its level it runs as the
 *  person (`FencedRun.network`), as its Bash and PowerShell do, and needs none set up. */
export function fencedLocalStarter(d: FencedStarterDeps): LocalStarter {
  return (run) => async (ctx) => {
    const sandbox = d.sandbox?.(run.session), open = isOpenSandbox(sandbox);
    if (!open && !d.spawner.available) throw new Error("a fenced process can't be started in this environment");
    const port = new QueuedInput();
    const enc = new TextEncoder();
    const result = d.spawner.run({
      command: run.command, cwd: run.cwd, env: d.env(run.session), timeoutMs: NO_TIME_LIMIT_MS, signal: ctx.signal, stdinPort: port,
      ...(run.shell === undefined ? {} : { shell: run.shell }),
      onOutput: (text, stream) => ctx.onOutput(text, stream),
      ...(sandbox === undefined ? {} : { sandbox }), ...(open ? { network: true } : {}),
      who: { caller: d.caller(run.session) },
    });
    const done = result.then(
      (r): CommandEnd => (r.kind === "refused" ? { code: null, why: "refused", note: r.reason } : r.kind === "timeout" ? { code: null, why: "timeout" } : { code: r.code, why: "exited", ...(r.note === undefined ? {} : { note: r.note }) }),
      (err: unknown): CommandEnd => ({ code: null, why: "refused", note: err instanceof Error ? err.message.slice(0, 300) : "the fenced process failed" }),
    );
    return { input: (data, eof) => port.send(enc.encode(data), eof), stop: () => {}, done };
  };
}

// An engine for the rows that talk to one, and a command line for those that look at what it said: started before the rows, in a time of their
// own. A busy machine takes several seconds for a start, and within a row that is counted against the row's few (red twice on 26 December, on a
// Mac with a load of 30). Over their time they say what didn't happen; a row waits for what it is about.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileSecretStore, startDaemon, type RunningDaemon } from "@waifucave/moss-core";

/** How long one start may take, and the hook it runs in: longer, so that it is the start that says so. */
export const START_MS = 90_000;
export const startHook = (starts = 1): number => starts * START_MS + 30_000;

async function within<T>(coming: Promise<T>, ms: number, otherwise: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([coming, new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error(`${otherwise} within ${ms / 1000} s`)), ms); })]);
  } finally { clearTimeout(timer); }
}

export interface Engine { home: string; daemon: RunningDaemon }

/** An engine on a throwaway home of its own. */
export async function startEngine(o: Omit<NonNullable<Parameters<typeof startDaemon>[0]>, "home" | "secrets"> & { settings?: Record<string, unknown> } = {}, ms = START_MS): Promise<Engine> {
  const { settings, ...rest } = o, home = mkdtempSync(join(tmpdir(), "moss-cli-"));
  if (settings !== undefined) writeFileSync(join(home, "settings.json"), JSON.stringify(settings));
  const coming = startDaemon({ ...rest, home, secrets: new FileSecretStore(join(home, "test-secrets")) });
  try { return { home, daemon: await within(coming, ms, "the engine didn't start") }; } catch (e) {
    // One that comes up after all is not left behind.
    void coming.then((late) => late.stop(), () => {});
    throw e;
  }
}

export interface Said { code: number; stdout: string; stderr: string }

/** One command, to its end. */
export async function runToEnd(cmd: string[], o: { cwd?: string; env?: Record<string, string | undefined>; stdin?: Uint8Array }, ms = START_MS): Promise<Said> {
  const proc = Bun.spawn(cmd, { ...(o.cwd === undefined ? {} : { cwd: o.cwd }), ...(o.env === undefined ? {} : { env: o.env }), stdin: o.stdin ?? "ignore", stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr] = [new Response(proc.stdout).text(), new Response(proc.stderr).text()];
  try { return { code: await within(proc.exited, ms, `\`${cmd.join(" ").slice(0, 200)}\` didn't end`), stdout: await stdout, stderr: await stderr }; } catch (e) { proc.kill("SIGKILL"); throw e; }
}

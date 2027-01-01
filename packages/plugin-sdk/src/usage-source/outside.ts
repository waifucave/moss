import type { OutsideApi } from "../api/plugin-api";

// Running the user's own program through `api.outside.run` (P5): the daemon starts it, no shell, with the user's own
// access; its output comes back as text once it ends. This turns the door's answer into the few outcomes a source
// judges.

/** What a source runs programs through: `api.outside`'s `run` (a test hands its own). */
export type Outside = Pick<OutsideApi, "run">;

export type OutsideOutcome =
  | { kind: "exited"; code: number | null; stdout: string }
  | { kind: "timeout"; stdout: string }
  | { kind: "spawn-failed" }
  | { kind: "not-installed" }
  /** macOS still has to ask the person about it, so it wasn't started (the source answers `failure: "not-opened"`). */
  | { kind: "not-opened" }
  | { kind: "too-large" };

/** `outside.run` refuses a program it does not find on the PATH with a message that says so; that is "not installed". */
const NOT_ON_PATH = /isn't on your PATH/;
/** It refuses one macOS still has to ask about the same way (the engine's `notOpenedYet`). */
const NOT_OPENED = /\bmacOS still asks about /;

export async function runOutside(outside: Outside, program: string, args: readonly string[], opts: { timeoutMs: number; input?: string; closeInputAfter?: string }): Promise<OutsideOutcome> {
  try {
    const r = await outside.run(program, args, { timeoutMs: opts.timeoutMs, ...(opts.input === undefined ? {} : { input: opts.input }), ...(opts.closeInputAfter === undefined ? {} : { closeInputAfter: opts.closeInputAfter }) });
    if (r.truncated === true) return { kind: "too-large" };
    if (r.timedOut === true) return { kind: "timeout", stdout: r.stdout };
    return { kind: "exited", code: r.code, stdout: r.stdout };
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    return { kind: NOT_ON_PATH.test(why) ? "not-installed" : NOT_OPENED.test(why) ? "not-opened" : "spawn-failed" };
  }
}

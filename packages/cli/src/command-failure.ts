// What a command says when it can't do its work: one sentence on stderr and a failing exit code. Bun's own report of an error
// nobody caught is a piece of this source with a stack under it, which tells a person at a terminal nothing.

import { CORE_VERSION } from "@waifucave/moss-core";

export const NOT_RUNNING = "MOSS isn't running on this environment: start it, then try again";
export const TOKEN_UNREADABLE = "this terminal can't reach MOSS: its token isn't readable";

/** An engine that is there and says nothing: stopped, or busy past the wait. */
export const NO_ANSWER = "MOSS did not answer in time";

/** The engine stopped, or let this command go, while the command was following it. */
export const LOST = "MOSS closed the connection";

/** The version of the engine this command said hello to last. */
let engineVersion: string | undefined;
export function heardHello(hello: unknown): void {
  const v = (hello as { serverVersion?: unknown } | null | undefined)?.serverVersion;
  if (typeof v === "string") engineVersion = v;
}

/** An answer this command can't read: the engine is of another version (an update that hasn't restarted it, or an older command). */
export class OtherVersion extends Error {
  constructor(engine = engineVersion, own: string = CORE_VERSION) {
    super(engine === own ? `This command can't read MOSS's answer, though both are version ${own}`
      : `This command can't read MOSS's answer: MOSS is another version (${engine ?? "not known"}) than this command (${own}). Restart MOSS, or update it, then try again`);
  }
}

/** What the engine answered, read by the method's own schema. What it holds is never part of the failure. */
export function answered<T>(schema: { safeParse(v: unknown): { success: boolean; data?: T } }, answer: unknown): T {
  const r = schema.safeParse(answer);
  if (!r.success) throw new OtherVersion();
  return r.data as T;
}

/** A connection refused because no engine is behind the socket (or the pipe): there is none, or it crashed and left its file. */
export function nobodyListens(err: unknown): boolean {
  const code = (err as { code?: unknown } | undefined)?.code;
  return code === "ECONNREFUSED" || code === "ENOENT";
}

/** The sentence for an error. The older client puts the JSON-RPC number after the engine's own sentence; it is not a person's to read.
 *  A fault in this program itself keeps its stack: it is what a report of it needs. */
export function failureText(err: unknown): string {
  if (err instanceof TypeError || err instanceof ReferenceError) return err.stack ?? err.message;
  const said = err instanceof Error ? err.message : String(err);
  return said.replace(/ \(code -?\d+\)$/, "") || "MOSS could not complete the request.";
}

/** From here on an error no command caught ends it with its sentence and exit code 1. */
export function sayFailuresPlainly(): void {
  const end = (err: unknown): void => {
    console.error(failureText(err));
    process.exit(1);
  };
  process.on("uncaughtException", end);
  process.on("unhandledRejection", end);
}

// What the engine does with a promise that was rejected and that nothing handled.
//
// Bun ends a process on one unless the process has a handler for it, and the engine's own thread had none: a stray
// rejection anywhere took down every bot and session of the person. The engine's process entries (`daemon run`, the
// compiled `moss-core`, a source run of daemon.ts) install this guard first. It says one line (what the error was,
// credential-shaped text scrubbed, nothing but the error's own name, message and stack), counts it for `status` and
// the doctor, and goes on.
//
// `startDaemon` does not install it: a test that starts a daemon in its own process must still fail on a stray
// rejection, or it would hide the fault. A row that wants the guard installs and removes it itself.
import { sanitizeDetail } from "./projector/errors";

/** How many frames of the stack the line carries at most. */
const STACK_FRAMES = 12;

let count = 0;
let installed: ((reason: unknown) => void) | undefined;

/** Rejections nobody handled since this process started (a guard that was installed counted each one). */
export function unhandledErrorCount(): number {
  return count;
}

/** The one line for a rejection: its kind, message and stack frames, each run through the credential scrub and bounded.
 *  Never a request body, a header, a token or an environment value: only what the error itself says of itself. */
export function describeUnhandledRejection(reason: unknown): string {
  if (reason instanceof Error) {
    const name = sanitizeDetail(reason.name) ?? "Error";
    const message = sanitizeDetail(reason.message) ?? "(no message)";
    const frames = (reason.stack ?? "").split("\n").filter((l) => /^\s+at /.test(l)).slice(0, STACK_FRAMES).map((l) => sanitizeDetail(l.trim()) ?? "at (hidden)");
    return `unhandled rejection: ${name}: ${message}${frames.length > 0 ? ` | ${frames.join(" <- ")}` : ""}`;
  }
  // Not an error: its kind, and its text only when it is a plain string.
  const kind = reason === null ? "null" : typeof reason;
  return `unhandled rejection: a value that is not an error (${kind})${typeof reason === "string" ? `: ${sanitizeDetail(reason) ?? "(hidden)"}` : ""}`;
}

/** Installs the guard on this process; calling it again changes nothing. `log` is where the line goes (the engine's
 *  own log: stderr, which the daemon's log file takes). */
export function installUnhandledRejectionGuard(log: (line: string) => void = (line) => console.error(line)): void {
  if (installed !== undefined) return;
  installed = (reason: unknown) => {
    count++;
    let line: string;
    try {
      line = describeUnhandledRejection(reason);
    } catch {
      line = "unhandled rejection: (it could not be described)";
    }
    try {
      log(line.replace(/\s*\n\s*/g, " "));
    } catch {
      // A log that cannot be written never ends the engine.
    }
  };
  process.on("unhandledRejection", installed);
}

/** Takes the guard off again (a row that installed it). */
export function uninstallUnhandledRejectionGuard(): void {
  if (installed === undefined) return;
  process.off("unhandledRejection", installed);
  installed = undefined;
}

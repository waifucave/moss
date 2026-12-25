// What a short program prints, asked for so that the answer always comes back.
//
// Read through a pipe, a blocking call ends when the pipe closes, not when the program does. On Windows a program that another thread starts in the same moment
// inherits the pipe and holds it for as long as it lives: a thread that asked git stood still for good while the plugins started beside it (measured on a
// Windows runner, 2026-12-25: 3 of 110 such calls, none of 614 through a file). So the answer goes to a file, which nobody waits for, and a program that
// gives none in its time is ended. On the engine's main thread `programAnswerLater`, which blocks nothing.
import { spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface ProgramAnswer {
  /** Its exit code; null when it couldn't be started or was ended at its limit. */
  code: number | null;
  stdout: string;
  /** It was ended at its limit: no answer, which is another thing than a program that isn't there. */
  late?: true;
}
export interface ProgramAsk { cwd?: string; env?: Readonly<Record<string, string | undefined>>; limitMs: number }

/** A file of its own for the answer, or undefined when the temp folder can't be written (the pipe then, with the limit). */
function answerFile(): { folder: string; file: string; fd: number } | undefined {
  let folder: string | undefined;
  try {
    folder = mkdtempSync(join(tmpdir(), "moss-answer-"));
    const file = join(folder, "out");
    return { folder, file, fd: openSync(file, "w", 0o600) };
  } catch {
    if (folder !== undefined) try { rmSync(folder, { recursive: true, force: true }); } catch { /* empty */ }
    return undefined;
  }
}

const ended = (r: { status: number | null; error?: Error }, stdout: string): ProgramAnswer =>
  ({ code: r.error === undefined ? r.status : null, stdout, ...((r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT" ? { late: true as const } : {}) });

/** Blocking: for a thread that isn't the engine's main one, a program's own start, and the command line. */
export function programAnswer(command: string, args: readonly string[], o: ProgramAsk): ProgramAnswer {
  const shared = { ...(o.cwd !== undefined ? { cwd: o.cwd } : {}), ...(o.env !== undefined ? { env: { ...o.env } } : {}), timeout: o.limitMs, killSignal: "SIGKILL" as const, windowsHide: true };
  const to = answerFile();
  try {
    if (to === undefined) {
      const r = spawnSync(command, [...args], { ...shared, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
      return ended(r, `${r.stdout ?? ""}`);
    }
    const r = spawnSync(command, [...args], { ...shared, stdio: ["ignore", to.fd, "ignore"] });
    return ended(r, readFileSync(to.file, "utf8"));
  } finally {
    if (to !== undefined) {
      try { closeSync(to.fd); } catch { /* closed */ }
      try { rmSync(to.folder, { recursive: true, force: true }); } catch { /* a program left behind still holds it (Windows): the system cleans its temp folder */ }
    }
  }
}

/** The same without blocking. Never rejects. */
export async function programAnswerLater(command: string, args: readonly string[], o: ProgramAsk): Promise<ProgramAnswer> {
  const to = answerFile();
  if (to === undefined) return { code: null, stdout: "" };
  try {
    const child = Bun.spawn([command, ...args], { stdio: ["ignore", to.fd, "ignore"], ...(o.cwd !== undefined ? { cwd: o.cwd } : {}), ...(o.env !== undefined ? { env: { ...o.env } } : {}), windowsHide: true });
    let late = false;
    const limit = setTimeout(() => { late = true; child.kill("SIGKILL"); }, o.limitMs);
    const code = await child.exited;
    clearTimeout(limit);
    return { code: late || child.signalCode !== null ? null : code, stdout: await readFile(to.file, "utf8"), ...(late ? { late: true as const } : {}) };
  } catch {
    return { code: null, stdout: "" };
  } finally {
    try { closeSync(to.fd); } catch { /* closed */ }
    await rm(to.folder, { recursive: true, force: true }).catch(() => { /* as above */ });
  }
}

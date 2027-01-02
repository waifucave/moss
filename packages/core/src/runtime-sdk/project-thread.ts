// The same compiled worker serves session startup and interrupted project saves.
// Keep its client independent of run-home and settings, which also read saved files.
import { fileURLToPath } from "node:url";
import { inCompiledBinary } from "../fence/linux-fence-args";
import type { ProjectKeys } from "./project-keys";
import type { MemberFiles, ProjectKeysAnswer, ProjectRecovery } from "./project-keys-worker";

/** The `compile:core` entry the Worker is reached by in a compiled engine (packages/cli/src/project-keys-worker.ts). */
export const COMPILED_PROJECT_KEYS_WORKER_ENTRY = "./project-keys-worker.ts";

/** The Worker could not be made or never loaded (a build fault), as opposed to one that started and then failed. */
export class ProjectKeysWorkerUnavailable extends Error {
  constructor(readonly entry: string, why: string) {
    super(`the project keys' worker entry ${entry} couldn't be loaded (${why})`);
    this.name = "ProjectKeysWorkerUnavailable";
  }
}

export class AllSilent extends Error {}

/** The thread's entry, in a compiled engine and from source. */
export function projectWorkerEntry(): string {
  return inCompiledBinary() ? COMPILED_PROJECT_KEYS_WORKER_ENTRY : fileURLToPath(new URL("./project-keys-worker.ts", import.meta.url));
}

/** What a caller that asks another beside it needs of a Worker: whether it has loaded, and its end. */
export interface Asked { loaded: boolean; stop(): void }

/** One question to a fresh Worker. */
export function askWorker(cwd: string, asked: Asked, override?: string): Promise<ProjectKeys>;
export function askWorker(files: MemberFiles, asked: Asked, override?: string): Promise<void>;
export function askWorker(file: { note: string }, asked: Asked): Promise<ProjectRecovery>;
export function askWorker(request: string | MemberFiles | { note: string }, asked: Asked, override?: string): Promise<ProjectKeys | void | ProjectRecovery> {
  const entry = override ?? projectWorkerEntry();
  let w: Worker;
  try {
    w = new Worker(entry);
  } catch (err) {
    return Promise.reject(new ProjectKeysWorkerUnavailable(entry, err instanceof Error ? err.message : String(err)));
  }
  return new Promise<ProjectKeys | void | ProjectRecovery>((resolvePromise, reject) => {
    let ready = false;
    let settled = false;
    const done = (f: () => void): void => {
      if (settled) return;
      settled = true;
      try { w.terminate(); } catch { /* already gone */ }
      f();
    };
    asked.stop = () => done(() => {});
    w.onmessage = (e: MessageEvent) => {
      const m = e.data as { ready?: boolean } & ProjectKeysAnswer;
      if (m.ready === true) { ready = true; asked.loaded = true; w.postMessage(typeof request === "string" ? { cwd: request } : request); return; }
      if (typeof request !== "string" && "note" in request) {
        done(() => m.ok && m.recovery ? resolvePromise(m.recovery) : reject(new Error(m.error ?? "Could not finish the project save.")));
        return;
      }
      if (typeof request !== "string") {
        done(() => m.ok && m.prepared ? resolvePromise() : reject(new Error("Could not prepare the member's session files.")));
        return;
      }
      if (m.ok && m.keys !== undefined) done(() => resolvePromise(m.keys!));
      else done(() => reject(new (m.slow === true ? AllSilent : Error)(m.error ?? "its thread answered without keys")));
    };
    w.onerror = (e: ErrorEvent) => {
      // The first line, without the runtime's "error:" (the stack is not the person's to read).
      const said = e.message || "";
      const thrown = (e as ErrorEvent & { error?: unknown }).error;
      const why = (thrown instanceof Error ? thrown.message : /(?:^|\n)\s*(?:uncaught\s+)?error:\s*([^\n]+)/i.exec(said)?.[1] ?? said.split("\n")[0] ?? "").trim() || "its thread failed";
      e.preventDefault?.();
      done(() => reject(ready ? new Error(why) : new ProjectKeysWorkerUnavailable(entry, why)));
    };
    w.addEventListener("close", () => done(() => reject(ready ? new Error("its thread ended without an answer") : new ProjectKeysWorkerUnavailable(entry, "it ended before it loaded"))));
  });
}

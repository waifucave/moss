import { fileURLToPath } from "node:url";
import { isCompiledBinary } from "../build-kind";
import type { ProfileRequest, ProfileResult } from "./win-profile-worker";

export const COMPILED_PROFILE_WORKER_ENTRY = "./win-profile-worker.ts";

/** Only the existing protected launcher, its profile argv and the minimal child
 * environment cross this boundary. A failed worker never replays the operation. */
export function runProfile(launcher: string, args: string[], env: Record<string, string>, timeoutMs: number): Promise<ProfileResult> {
  const deadline = Date.now() + timeoutMs;
  const entry = workerEntry();
  return new Promise((resolve, reject) => {
    const worker = new Worker(entry, { env });
    let settled = false;
    const finish = (result?: ProfileResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(start);
      try { worker.terminate(); } catch { /* already stopped */ }
      if (result) resolve(result);
      else reject(new Error("The Windows profile worker stopped without a result."));
    };
    const start = setTimeout(() => finish(), Math.max(0, deadline - Date.now()));
    worker.addEventListener("close", () => finish());
    worker.onerror = (e: ErrorEvent) => { e.preventDefault(); finish(); };
    worker.onmessage = (e: MessageEvent) => {
      const message = e.data as ProfileResult | { ready: true };
      if (settled) return;
      if ("ready" in message) {
        clearTimeout(start);
        try { worker.postMessage({ launcher, args, env, deadline } satisfies ProfileRequest); }
        catch { finish(); }
      } else finish(message);
    };
  });
}

function workerEntry(): string {
  const compiled = isCompiledBinary() || import.meta.url.includes("$bunfs") || import.meta.url.includes("~BUN/");
  return compiled ? COMPILED_PROFILE_WORKER_ENTRY : fileURLToPath(new URL("./win-profile-worker.ts", import.meta.url));
}

// One outstanding open at a time. Never terminate the worker while it owns
// an unclaimed handle. Keep it warm through the pool's half-second polls.
let opener: Worker | undefined;
let idle: ReturnType<typeof setTimeout> | undefined;
let previous = Promise.resolve();
export function openLeaseLater(lockPath: string): Promise<bigint> {
  const next = previous.then(() => new Promise<bigint>((resolve, reject) => {
    clearTimeout(idle);
    const fresh = !opener;
    const worker = opener ??= new Worker(workerEntry(), { env: {} });
    const stop = () => {
      if (opener !== worker) return;
      opener = undefined;
      worker.terminate();
      reject(new Error("The Windows pool file worker stopped."));
    };
    worker.addEventListener("close", stop, { once: true });
    worker.onerror = (e: ErrorEvent) => { e.preventDefault(); stop(); };
    const send = () => {
      try { worker.postMessage({ lockPath }); } catch { stop(); }
    };
    worker.onmessage = (e: MessageEvent) => {
      if (e.data?.ready === true) { send(); return; }
      if (typeof e.data !== "bigint") { stop(); return; }
      worker.removeEventListener("close", stop);
      resolve(e.data);
      idle = setTimeout(() => {
        if (opener === worker) { opener = undefined; worker.terminate(); }
      }, 2000);
      idle.unref();
    };
    if (!fresh) send();
  }));
  previous = next.then(() => {}, () => {});
  return next;
}

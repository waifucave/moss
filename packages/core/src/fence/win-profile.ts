import { fileURLToPath } from "node:url";
import { isCompiledBinary } from "../build-kind";
import { threadThatLoads, type Thread } from "../loaded-thread";
import type { HelperReply, HelperRequest, HostKill, HostNews, HostRequest, ProfileRequest, ProfileResult } from "./win-profile-worker";

export const COMPILED_PROFILE_WORKER_ENTRY = "./win-profile-worker.ts";

// Keep at most one idle worker. Concurrent operations still have independent
// workers and deadlines. Do not retain a caller's environment in the worker.
type ProfileThread = Thread;
let forTests: { entry: string; silentMs: number; answerMs: number } | undefined;
/** Tests: another thread in the place of the real one, how long it may be silent before it has loaded, and how much longer than its time an answer is waited for. */
export function setProfileThreadForTests(t?: { entry: string; silentMs: number; answerMs: number }): void {
  forTests = t;
  if (warm !== undefined) retire(warm);
  if (helpers !== undefined) stopHelpers(helpers);
  if (keeper !== undefined) loseKeeper(keeper);
  opener?.terminate();
  opener = undefined;
}
/** One that never loads is replaced (`loaded-thread.ts`): nothing was sent to it. */
const newThread = (): ProfileThread => threadThatLoads(() => new Worker(forTests?.entry ?? workerEntry(), { env: {} }), {
  loaded: (m) => (m as { ready?: boolean } | null)?.ready === true, ...(forTests === undefined ? {} : { silentMs: forTests.silentMs }), said: (line) => console.error(`[win-fence] ${line}`),
});
let warm: ProfileThread | undefined;
let expiry: ReturnType<typeof setTimeout> | undefined;
function retire(worker: Worker): void {
  if (warm === worker) { warm = undefined; clearTimeout(expiry); }
  try { worker.terminate(); } catch { /* already stopped */ }
}

/** Only the existing protected launcher, its profile argv and the minimal child
 * environment cross this boundary. A failed worker never replays the operation. */
export function runProfile(launcher: string, args: string[], env: Record<string, string>, timeoutMs: number): Promise<ProfileResult> {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const reuse = warm;
    warm = undefined;
    clearTimeout(expiry);
    const worker = reuse ?? newThread();
    if (reuse) worker.ref();
    else worker.addEventListener("close", () => {
      if (warm === worker) { warm = undefined; clearTimeout(expiry); }
    }, { once: true });
    let settled = false;
    const finish = (result?: ProfileResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(start);
      worker.removeEventListener("close", closed);
      worker.onmessage = null;
      worker.onerror = null;
      if (!result || warm) retire(worker);
      else {
        warm = worker;
        worker.unref();
        expiry = setTimeout(() => { if (warm === worker) retire(worker); }, 60_000);
        expiry.unref();
      }
      if (result) resolve(result);
      else reject(new Error("The Windows profile worker stopped without a result."));
    };
    const closed = () => finish();
    let start = setTimeout(closed, Math.max(0, deadline - Date.now()));
    const send = () => {
      clearTimeout(start);
      // The worker ends the program at the deadline; one that says nothing even then isn't waited for.
      start = setTimeout(closed, Math.max(0, deadline - Date.now()) + (forTests?.answerMs ?? HELPER_ANSWER_SLACK_MS));
      try { worker.postMessage({ launcher, args, env, deadline } satisfies ProfileRequest); }
      catch { finish(); }
    };
    worker.addEventListener("close", closed);
    worker.onerror = (e: ErrorEvent) => { e.preventDefault(); finish(); };
    worker.onmessage = (e: MessageEvent) => {
      const message = e.data as ProfileResult | { ready: true };
      if (settled) return;
      if ("ready" in message) send();
      else finish(message);
    };
    if (reuse) send();
  });
}

function workerEntry(): string {
  const compiled = isCompiledBinary() || import.meta.url.includes("$bunfs") || import.meta.url.includes("~BUN/");
  return compiled ? COMPILED_PROFILE_WORKER_ENTRY : fileURLToPath(new URL("./win-profile-worker.ts", import.meta.url));
}

// The engine's short system helpers (`reg`, `icacls`, `schtasks`, the launcher's grants and stamps): one worker serves them
// all, each with its own answer and deadline, and goes a minute after the last. Starting a program holds the thread that
// starts it for as long as the disk takes to read the program, so none of them starts on the engine's main thread.
let helpers: ProfileThread | undefined;
let helpersIdle: ReturnType<typeof setTimeout> | undefined;
let helperId = 0;
const asked = new Map<number, (r: ProfileResult) => void>();
/** What the worker is sent only once it listens. */
let unsent: HelperRequest[] | undefined;
/** How long past its deadline a helper's answer is waited for: the worker ends the program at the deadline itself. */
const HELPER_ANSWER_SLACK_MS = 5_000;

function stopHelpers(worker: ProfileThread): void {
  if (helpers !== worker) return;
  helpers = undefined;
  unsent = undefined;
  clearTimeout(helpersIdle);
  try { worker.terminate(); } catch { /* already stopped */ }
  const waiting = [...asked.values()];
  asked.clear();
  // Never replayed: the program may have run.
  for (const answer of waiting) answer({ code: 1, stdout: "", stderr: "The Windows helper worker stopped." });
}

/** Runs `argv` to its end off the main thread and answers its exit code and output; a start that fails is code 1 with the
 *  reason, and one that ran out of time says `timedOut`, whatever its code. `env` is the program's whole environment (the engine's own when left out). */
export function runHelper(argv: readonly string[], o: { env?: Record<string, string>; stdin?: string; timeoutMs: number }): Promise<ProfileResult> {
  return new Promise((resolve) => {
    clearTimeout(helpersIdle);
    let worker = helpers;
    if (worker === undefined) {
      const made = worker = helpers = newThread();
      unsent = [];
      made.addEventListener("close", () => stopHelpers(made), { once: true });
      made.onerror = (e: ErrorEvent) => { e.preventDefault(); stopHelpers(made); };
      made.onmessage = (e: MessageEvent) => {
        if (helpers !== made) return;
        const m = e.data as HelperReply | { ready: true };
        if ("ready" in m) {
          const first = unsent ?? [];
          unsent = undefined;
          for (const r of first) made.postMessage(r);
        } else asked.get(m.helper)?.(m.result);
      };
    }
    const at = worker;
    const id = ++helperId;
    const answer = (r: ProfileResult): void => {
      clearTimeout(late);
      asked.delete(id);
      resolve(r);
      if (asked.size > 0 || helpers !== at) return;
      at.unref();
      helpersIdle = setTimeout(() => stopHelpers(at), 60_000);
      helpersIdle.unref();
    };
    const late = setTimeout(() => answer({ code: 1, stdout: "", stderr: `no answer within ${o.timeoutMs} ms`, timedOut: true }), o.timeoutMs + HELPER_ANSWER_SLACK_MS);
    at.ref();
    asked.set(id, answer);
    const request: HelperRequest = {
      helper: id, argv: [...argv], env: o.env ?? Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined)),
      ...(o.stdin === undefined ? {} : { stdin: o.stdin }), deadline: Date.now() + o.timeoutMs,
    };
    if (unsent !== undefined) unsent.push(request);
    else at.postMessage(request);
  });
}

// The plugin host processes: one worker of their own starts them and holds them for as long as they run, and goes a minute after
// the last one ended (`runHelper` for why no program is started on the engine's main thread).
interface Keeper {
  thread: ProfileThread;
  /** What it is sent only once it listens. */
  unsent: (HostRequest | HostKill)[] | undefined;
  kept: Map<number, (news: HostNews) => void>;
  idle?: ReturnType<typeof setTimeout>;
  over: boolean;
}
let keeper: Keeper | undefined;
let hostId = 0;
/** How long a program may take to be running. The thread that starts it is held by the start itself; one that hangs there is asked for nothing
 *  more: the next start gets a fresh thread, and what the old one already holds stays with it. */
const HOST_RUNS_MS = 30_000;

function loseKeeper(k: Keeper): void {
  if (k.over) return;
  k.over = true;
  if (keeper === k) keeper = undefined;
  clearTimeout(k.idle);
  try { k.thread.terminate(); } catch { /* already stopped */ }
  // Whoever has one ends its link, and a host process ends with its link.
  for (const [host, tell] of [...k.kept]) { tell({ host, exited: true }); tell({ host, failed: "The Windows helper worker stopped." }); }
}

function tellKeeper(k: Keeper, m: HostRequest | HostKill): void {
  if (k.over) return;
  if (k.unsent !== undefined) k.unsent.push(m);
  else k.thread.postMessage(m);
}

function newKeeper(): Keeper {
  const k: Keeper = { thread: newThread(), unsent: [], kept: new Map(), over: false };
  k.thread.addEventListener("close", () => loseKeeper(k), { once: true });
  k.thread.onerror = (e: ErrorEvent) => { e.preventDefault(); loseKeeper(k); };
  k.thread.onmessage = (e: MessageEvent) => {
    if (k.over) return;
    const m = e.data as HostNews | { ready: true };
    if ("host" in m) {
      const tell = k.kept.get(m.host);
      if (tell !== undefined) tell(m);
      // It runs after all, and nobody waits for it any more.
      else if ("pid" in m) tellKeeper(k, { host: m.host, kill: "SIGKILL" });
      return;
    }
    const first = k.unsent ?? [];
    k.unsent = undefined;
    for (const r of first) k.thread.postMessage(r);
  };
  return k;
}

/** Starts a plugin host process off the main thread, and tells `on` what becomes of it: `pid` once it runs, or `failed` with the
 *  reason; then its output's lines and its end (once; its last lines may come after it). */
export function startBeside(o: Omit<HostRequest, "host">, on: { pid(pid: number): void; failed(why: string): void; line(line: string): void; exited(): void }): { kill(sig: "SIGTERM" | "SIGKILL"): void } {
  const at = (keeper ??= newKeeper());
  clearTimeout(at.idle);
  const host = ++hostId;
  const gone = (): void => {
    clearTimeout(slow);
    at.kept.delete(host);
    if (at.kept.size > 0 || at.over) return;
    at.thread.unref();
    at.idle = setTimeout(() => loseKeeper(at), 60_000);
    at.idle.unref();
  };
  const within = forTests?.answerMs ?? HOST_RUNS_MS;
  const slow = setTimeout(() => {
    if (keeper === at) keeper = undefined;
    gone();
    on.failed(`its program didn't start within ${within / 1000} seconds`);
  }, within);
  at.kept.set(host, (news) => {
    if (!at.kept.has(host)) return;
    if ("pid" in news) { clearTimeout(slow); return on.pid(news.pid); }
    if ("line" in news) return on.line(news.line);
    if ("exited" in news) return on.exited();
    gone();
    if ("failed" in news) on.failed(news.failed);
  });
  at.thread.ref();
  tellKeeper(at, { host, ...o });
  return { kill: (sig) => { if (at.kept.has(host)) tellKeeper(at, { host, kill: sig }); } };
}

// One outstanding open at a time. Keep it warm through the pool's half-second polls. An open that
// gets no answer ends that worker and fails: at worst one handle stays open, with no lock on it.
const OPEN_ANSWER_MS = 15_000;
let opener: Worker | undefined;
let idle: ReturnType<typeof setTimeout> | undefined;
let previous = Promise.resolve();
export function openLeaseLater(lockPath: string): Promise<bigint> {
  const next = previous.then(() => new Promise<bigint>((resolve, reject) => {
    clearTimeout(idle);
    const fresh = !opener;
    const worker = opener ??= newThread();
    let late: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      clearTimeout(late);
      if (opener !== worker) return;
      opener = undefined;
      worker.terminate();
      reject(new Error("The Windows pool file worker stopped."));
    };
    worker.addEventListener("close", stop, { once: true });
    worker.onerror = (e: ErrorEvent) => { e.preventDefault(); stop(); };
    const send = () => {
      late = setTimeout(stop, forTests?.answerMs ?? OPEN_ANSWER_MS);
      try { worker.postMessage({ lockPath }); } catch { stop(); }
    };
    worker.onmessage = (e: MessageEvent) => {
      if (e.data?.ready === true) { send(); return; }
      if (typeof e.data !== "bigint") { stop(); return; }
      clearTimeout(late);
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

// A SESSION'S PROJECT KEYS: the agent SDK's `compatibilityKeys` (its transcripts', its memory's and its temp folder's key)
// and MOSS's own memory root (`repoRootFor`), worked out once when MOSS starts a session's runtime child and kept in memory
// for that child's life; a new child (a resume, a restart, a respawn) works them out again. Nothing is stored. The runtime
// keeps its own key the same way (once per child module), so the two sides agree for the child's whole life: a `git init`
// in the folder during a session changes neither until the next start.
//
// The answer can wait on the disk (git, or the files git reads) for seconds, so it is never worked out on the engine's
// main thread: each start asks a fresh Worker (`project-keys-worker.ts`), and the start waits for it with the loop free.
// No key is ever made up in its place (it would hide the folder's memory). After 2 s, and every 2 s after, the start's
// log says what it waits for. A Worker still silent after 10 s may never answer (seen once on Windows:
// the session's messages waited behind it for good), so a fresh one is asked beside it, three at most: the first answer
// counts, the slow one's too. With no answer from any in 60 s, or none from git in its own time (`GitSlow`), the start is refused, and the next one asks again; the
// question isn't asked on the engine's own thread then, which could wait there just as long. A Worker that started and then died or failed is tried once more in
// a fresh one; when that fails too, the start fails with one plain sentence naming the folder and the reason, nothing is
// kept under any key, and the next start asks again. A Worker that could not be made at all (a build without its entry)
// is a build fault: the start works the keys out directly, as before, and says so in one error line.
//
// A cwd in a live folder (another computer's files, `fence/live-folder.ts`) never reaches the Worker: no repository
// question is asked through the mount, and its keys come from its path alone, spelled the same however the cwd was
// written: the live folder's own path (its mount point and the rest), never resolved through the mount.
import { compatibilityKeys, transcriptProjectKey } from "@waifucave/clover-agent-sdk";
import { existsSync, realpathSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { knowRepoRoot, repoRootFor, repoRootKnown, setLiveFolderRoot } from "../agent/memory-dir";
import { inCompiledBinary } from "../fence/linux-fence-args";
import { liveMounts, type LiveMounts } from "../fence/live-mounts";
import { THREADS_MOST } from "../loaded-thread";
import { during } from "../loop-watch";
import { askGitTop } from "./git-top";
import { gitRootKnown, knowGitRoot } from "./run-home-input";
import { windowsMountTreePath } from "../mount/windows-mounts";
import { hostOs } from "../tree/names";
import type { MemberFiles, ProjectKeysAnswer } from "./project-keys-worker";

export interface ProjectKeys {
  transcriptProjectKey: string;
  memoryProjectKey: string;
  tempProjectKey: string;
  /** The folder MOSS files the session's memory under (`memoryProjectKeyFor`'s root). */
  mossMemoryRoot: string;
  /** The folder's own git top (`gitRootFor`'s answer: the project tier's and the local scope's root), null outside git. */
  gitTop: string | null;
}

/** The `compile:core` entry the Worker is reached by in a compiled engine (packages/cli/src/project-keys-worker.ts). */
export const COMPILED_PROJECT_KEYS_WORKER_ENTRY = "./project-keys-worker.ts";

/** The Worker could not be made or never loaded (a build fault), as opposed to one that started and then failed. */
export class ProjectKeysWorkerUnavailable extends Error {
  constructor(readonly entry: string, why: string) {
    super(`the project keys' worker entry ${entry} couldn't be loaded (${why})`);
    this.name = "ProjectKeysWorkerUnavailable";
  }
}

/** A start that couldn't get its keys: its one sentence is what the person is told. */
export class ProjectKeysRefusal extends Error {
  /** `silent`: no thread answered in time, as opposed to one that failed. */
  constructor(readonly cwd: string, readonly reason: string, readonly silent = false) {
    super(`this session can't start: MOSS couldn't work out the folder keys for ${cwd} (${reason}); nothing was written, and starting it again tries again`);
    this.name = "ProjectKeysRefusal";
  }
}

/** A Worker silent this long gets a fresh one beside it (the slowest that answered took 7 s, on a busy Windows runner). */
const ASK_BESIDE_MS = 10_000;
const SILENT_FOR_GOOD_MS = 60_000;

let entryForTests: string | undefined;
let besideMs = ASK_BESIDE_MS, longestMs = SILENT_FOR_GOOD_MS;
/** Tests: the Worker entry (a file path) in place of the real one, how long it may be silent, and how long all of them; none puts them back. */
export function setProjectKeysWorkerEntryForTests(entry?: string, silentMs = ASK_BESIDE_MS, allMs = SILENT_FOR_GOOD_MS): void {
  entryForTests = entry;
  besideMs = silentMs;
  longestMs = allMs;
}

function workerEntry(): string {
  if (entryForTests !== undefined) return entryForTests;
  return inCompiledBinary() ? COMPILED_PROJECT_KEYS_WORKER_ENTRY : fileURLToPath(new URL("./project-keys-worker.ts", import.meta.url));
}

/** A project member's first files, written by a Worker. One that is silent is ended before a fresh one is asked: two never
 *  write beside each other, and the fresh one takes what the first had finished for its own (`again`). */
export function prepareMemberFiles(files: MemberFiles, said: (line: string) => void = (line) => console.error(line)): Promise<void> {
  return during("project member: prepare session files", async () => {
    for (let n = 1; n <= THREADS_MOST; n++) {
      const asked: Asked = { loaded: false, stop: () => {} };
      let timer: ReturnType<typeof setTimeout> | undefined;
      const silent = new Promise<"silent">((r) => { timer = setTimeout(() => r("silent"), besideMs); });
      try {
        if (await Promise.race([askWorker(n === 1 ? files : { ...files, again: true }, asked), silent]) !== "silent") return;
      } finally { clearTimeout(timer); }
      asked.stop();
      said(`[project member] ${files.daemon.sessionId}: the thread writing its files has been silent for ${besideMs / 1000} s (${asked.loaded ? "it loaded, and gave no answer" : "it hasn't loaded"})${n < THREADS_MOST ? "; asking a fresh one" : ""}`);
    }
    throw new Error("Could not prepare the member's session files.");
  });
}

/** What a caller that asks another beside it needs of a Worker: whether it has loaded, and its end. */
interface Asked { loaded: boolean; stop(): void }

/** One question to a fresh Worker. */
function askWorker(cwd: string, asked: Asked): Promise<ProjectKeys>;
function askWorker(files: MemberFiles, asked: Asked): Promise<void>;
function askWorker(request: string | MemberFiles, asked: Asked): Promise<ProjectKeys | void> {
  const entry = workerEntry();
  let w: Worker;
  try {
    w = new Worker(entry);
  } catch (err) {
    return Promise.reject(new ProjectKeysWorkerUnavailable(entry, err instanceof Error ? err.message : String(err)));
  }
  return new Promise<ProjectKeys | void>((resolvePromise, reject) => {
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

/** No answer in time, from any thread or from git: refused at once, and not asked again on the engine's thread. */
class AllSilent extends Error {}

/** The first answer of a Worker and of those asked beside it while it is silent. A failure counts once no other is still out. */
function askKeys(cwd: string, said: (line: string) => void): Promise<ProjectKeys> {
  return new Promise<ProjectKeys>((resolvePromise, reject) => {
    const all: Asked[] = [];
    let out = 0;
    let over = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const end = (f: () => void): void => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      clearTimeout(longest);
      for (const a of all) a.stop();
      f();
    };
    const longest = setTimeout(() => end(() => reject(new AllSilent(`no answer in ${longestMs / 1000} s`))), longestMs);
    const ask = (): void => {
      const mine: Asked = { loaded: false, stop: () => {} };
      all.push(mine);
      out += 1;
      askWorker(cwd, mine).then((keys) => end(() => resolvePromise(keys)), (err: unknown) => {
        out -= 1;
        if (out === 0) end(() => reject(err));
      });
      if (all.length === THREADS_MOST) return;
      timer = setTimeout(() => {
        said(`[project keys] ${cwd}: the thread working them out has been silent for ${besideMs / 1000} s (${mine.loaded ? "it loaded, and gave no answer" : "it hasn't loaded"}); asking a fresh one beside it`);
        ask();
      }, besideMs);
    };
    ask();
  });
}

/** A Worker's answer, asked once more in a fresh one after any failure (one that died while loading too). What the
 *  second failure was decides: a Worker that couldn't be made or loaded again is a build fault (worked out here, one
 *  error line), any other failure is the start's refusal. */
async function askWorkerTwice(cwd: string, said: (line: string) => void): Promise<ProjectKeys> {
  const fallBack = (err: ProjectKeysWorkerUnavailable): ProjectKeys => {
    console.error(`[project keys] ${err.message}: worked out on the engine's thread instead (a build fault)`);
    return keysHere(cwd);
  };
  try {
    return await during("project keys: worked out off the loop", () => askKeys(cwd, said));
  } catch (first) {
    if (first instanceof AllSilent) throw new ProjectKeysRefusal(cwd, first.message, true);
    said(`[project keys] ${cwd}: the thread working them out failed (${(first as Error).message}); asking a fresh one`);
    try {
      return await during("project keys: worked out off the loop", () => askKeys(cwd, said));
    } catch (second) {
      if (second instanceof ProjectKeysWorkerUnavailable) return fallBack(second);
      throw new ProjectKeysRefusal(cwd, (second as Error).message, second instanceof AllSilent);
    }
  }
}

/** Today's direct answer, on this thread. */
function keysHere(cwd: string): ProjectKeys {
  const k = compatibilityKeys(cwd);
  return { transcriptProjectKey: k.transcriptProjectKey, memoryProjectKey: k.memoryProjectKey, tempProjectKey: k.tempProjectKey, mossMemoryRoot: repoRootFor(cwd), gitTop: askGitTop(cwd) };
}

/** A cwd in a live folder: its keys from its path alone, spelled as the live folder's own path (the mount point and the
 *  rest), whatever spelling it came in (through a link, `..`, another case where the volume folds case, `home\<Computer>`
 *  on Windows). The walk that finds it stops at the mount point: nothing under it is looked at. */
export function liveFolderKeys(cwd: string, live: Pick<LiveMounts, "treePathOf" | "points"> = liveMounts, os = hostOs()): ProjectKeys | undefined {
  if (live.points().length === 0) return undefined;
  let tree: string | undefined;
  try { tree = windowsMountTreePath(live, os, cwd); } catch { tree = undefined; }
  if (tree === undefined) return undefined;
  const [, computer, ...rest] = tree.split("/");
  const fold = (x: string): string => (os === "linux" ? x : x.toLowerCase());
  const point = live.points().find((p) => fold(p.split(/[\\/]/).at(-1) ?? "") === fold(computer ?? ""));
  const own = point === undefined ? resolve(cwd) : rest.length === 0 ? point : join(point, ...rest);
  const key = transcriptProjectKey(own);
  return { transcriptProjectKey: key, memoryProjectKey: key, tempProjectKey: key, mossMemoryRoot: own, gitTop: own };
}

// Every project root the engine reads (repoRootFor, gitRootFor, projectScopeRootFor: the saved rules' key, the project
// tier, the fence's project paths) takes a live folder's from its path too: git is never asked through a mount. The
// answer is kept per folder until a live folder is added or removed (the walk that finds it reads the disk here).
const liveRoots = new Map<string, string | undefined>();
let liveRootsAt = -1;
setLiveFolderRoot((cwd) => {
  if (liveMounts.points().length === 0) return undefined;
  if (liveRootsAt !== liveMounts.revision) { liveRoots.clear(); liveRootsAt = liveMounts.revision; }
  if (liveRoots.has(cwd)) return liveRoots.get(cwd);
  const root = liveFolderKeys(cwd)?.mossMemoryRoot;
  liveRoots.set(cwd, root);
  return root;
});

/** What each child's start worked out, by session; and the newest for each folder, for a caller that names no session. */
const bySession = new Map<string, { cwd: string; keys: ProjectKeys }>();
const byCwd = new Map<string, ProjectKeys>();
const toldHere = new Set<string>();

/** Keeps a start's keys for its child (replacing the last child's). */
export function keepProjectKeys(sessionId: string | undefined, cwd: string, keys: ProjectKeys): void {
  if (sessionId !== undefined) bySession.set(sessionId, { cwd, keys });
  byCwd.set(cwd, keys);
}

/** Forgets what was kept (tests). */
export function forgetProjectKeys(): void {
  bySession.clear();
  byCwd.clear();
  toldHere.clear();
  liveRoots.clear();
}

/** Forgets what a session's child started with (the session's driver left the table: its next start works them out). */
export function forgetSessionProjectKeys(sessionId: string): void {
  bySession.delete(sessionId);
}

/** For a caller that can't wait: the keys this session's child started with, else the newest start's for the folder.
 *  A live folder's from its path. With neither, worked out here as before, and said once per folder: no start kept them. */
export function keptProjectKeys(cwd: string, sessionId?: string): ProjectKeys {
  const mine = sessionId === undefined ? undefined : bySession.get(sessionId);
  if (mine !== undefined && mine.cwd === cwd) return mine.keys;
  const kept = byCwd.get(cwd);
  if (kept !== undefined) return kept;
  const live = liveFolderKeys(cwd);
  if (live !== undefined) return live;
  if (!toldHere.has(cwd)) {
    toldHere.add(cwd);
    console.error(`[project keys] ${cwd}: worked out on the engine's thread (no start kept them)`);
  }
  return keysHere(cwd);
}

/** The session's temp folder's key, which asks no repository question (`compatibilityKeys`' cwd key: the folder's real
 *  path): what its child started with, else a live folder's from its path, else from the folder's real path here. */
export function tempProjectKeyFor(cwd: string, sessionId?: string): string {
  const mine = sessionId === undefined ? undefined : bySession.get(sessionId);
  if (mine !== undefined && mine.cwd === cwd) return mine.keys.tempProjectKey;
  const kept = byCwd.get(cwd);
  if (kept !== undefined) return kept.tempProjectKey;
  const live = liveFolderKeys(cwd);
  if (live !== undefined) return live.tempProjectKey;
  let real = resolve(cwd);
  try { real = realpathSync(real); } catch { /* as written, as the SDK takes it */ }
  return transcriptProjectKey(process.platform === "darwin" ? real.normalize("NFC") : real);
}

/** Every second this long, while a start waits for its keys, the log says so (tests shorten it). */
const WAIT_SAID_EVERY_MS = 2_000;

/** A start's keys, worked out off the loop (see the head of this file); kept for `sessionId`'s child once known. */
export async function projectKeysForStart(cwd: string, o: { sessionId?: string; log?: (line: string) => void; saidEveryMs?: number } = {}): Promise<ProjectKeys> {
  const live = liveFolderKeys(cwd);
  if (live !== undefined) {
    keepProjectKeys(o.sessionId, cwd, live);
    return live;
  }
  const log = o.log ?? ((line: string) => console.error(line));
  const started = Date.now();
  const every = o.saidEveryMs ?? WAIT_SAID_EVERY_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const say = (): void => {
    log(`[project keys] working out the project's keys for ${cwd} (${Math.round((Date.now() - started) / 1000)} s so far)`);
    timer = setTimeout(say, every);
  };
  timer = setTimeout(say, every);
  try {
    const keys = await askWorkerTwice(cwd, log);
    keepProjectKeys(o.sessionId, cwd, keys);
    seedRoots(cwd, keys);
    return keys;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** A start's answers kept as `repoRootFor`'s and `gitRootFor`'s, so the engine's thread asks git nothing for the folder. */
function seedRoots(cwd: string, keys: ProjectKeys): void {
  try { knowRepoRoot(cwd, keys.mossMemoryRoot); } catch { /* its folder can't be resolved: repoRootFor answers for itself */ }
  knowGitRoot(cwd, keys.gitTop);
}

/** Keys for a list of folders, off the loop, each once (the memory-key migration, the boot's record backfill): no
 *  session keeps them, and each folder's repository root is seeded so `repoRootFor` on the engine's thread asks git
 *  nothing for it afterwards. A folder the Worker fails twice for throws (`ProjectKeysRefusal`). */
export async function projectKeysOffLoop(cwds: Iterable<string>, said: (line: string) => void = (line) => console.error(line)): Promise<Map<string, ProjectKeys>> {
  const out = new Map<string, ProjectKeys>();
  for (const cwd of new Set(cwds)) {
    const live = liveFolderKeys(cwd);
    if (live !== undefined) { out.set(cwd, live); continue; }
    const keys = await askWorkerTwice(cwd, said);
    seedRoots(cwd, keys);
    out.set(cwd, keys);
  }
  return out;
}

// A burst of starts in one folder can all arrive before the first root is known. Share only the
// work of filling those same two caches. A runtime child's own fresh keys are still asked separately.
const fillingRoots = new Map<string, Promise<void>>();

/** Before a caller reads a folder's project roots on the engine's thread (`repoRootFor`, `gitRootFor`): a folder no start
 *  has seen yet (an RPC that names it, a coding agent's start) has them worked out off the loop first and seeded. A live
 *  folder, one already known, or anything that isn't an existing absolute folder: nothing to do. A folder its thread failed
 *  twice for is said, and the caller works it out itself; one that no thread answered for in time is refused (`silent`). */
export async function projectRootsOffLoop(cwd: unknown): Promise<void> {
  if (typeof cwd !== "string" || !isAbsolute(cwd)) return;
  if (repoRootKnown(cwd) && gitRootKnown(cwd)) return;
  const pending = fillingRoots.get(cwd);
  if (pending !== undefined) return pending;
  if (!existsSync(cwd)) return;
  const filling = fillRoots(cwd).finally(() => { fillingRoots.delete(cwd); });
  fillingRoots.set(cwd, filling);
  return filling;
}

async function fillRoots(cwd: string): Promise<void> {
  try {
    await projectKeysOffLoop([cwd]);
  } catch (err) {
    if (err instanceof ProjectKeysRefusal && err.silent) throw err;
    console.error(`[project keys] ${cwd}: its project roots weren't worked out off the loop (${err instanceof Error ? err.message : String(err)}); read on the engine's thread`);
  }
}

// A plugin process's sandbox profile (`plugin-fence.ts`), worked out apart from the engine's main thread. It asks the disk for some 350 places, one after the
// other: 0.05 s on a quiet Mac, and 0.3 to 0.8 s where the disk was busy (2027-01-02, as the engine and its plugins start), in which the engine answered nobody.
//
// The thread is the one that works a session's project keys out (`runtime-sdk/project-keys-worker.ts`), one of its own here, kept for a minute after the last
// profile. What the engine alone knows goes with each question: its environment, the live folders (whose walk stops before them) and the person's read rules.
// Nothing is kept between two profiles, as before: each asks the disk anew.
import { liveMounts } from "../fence/live-mounts";
import { threadThatLoads, type Thread } from "../loaded-thread";
import { during } from "../loop-watch";
import { projectWorkerEntry } from "../runtime-sdk/project-thread";
import { personReadDenies, pluginFenceProfile, type PluginFenceInput } from "./plugin-fence";

export interface ProfileAsked { profile: number; fence: PluginFenceInput; env: Record<string, string>; live: string[] }
export type ProfileAnswer = { profile: number } & ({ text: string } | { error: string });

/** How long a profile is waited for: a disk that takes longer fails this start, which is tried again as after a crash. */
const ANSWER_MS = 30_000;
const IDLE_MS = 60_000;

let forTests: { entry: string; answerMs: number } | undefined;
/** Tests: another thread in the place of the real one, and how long its answer is waited for. */
export function setProfileThreadForTests(t?: { entry: string; answerMs: number }): void {
  forTests = t;
  if (kept !== undefined) lose(kept, "its thread was ended");
}

interface Kept { thread: Thread; loaded: boolean; asked: Map<number, { done(text: string): void; failed(why: string, here: boolean): void }>; idle?: ReturnType<typeof setTimeout> }
let kept: Kept | undefined;
let last = 0;
const envNow = (): Record<string, string> => Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined));

function lose(k: Kept, why: string): void {
  if (kept === k) kept = undefined;
  clearTimeout(k.idle);
  const waiting = [...k.asked.values()];
  k.asked.clear();
  try { k.thread.terminate(); } catch { /* already ended */ }
  for (const w of waiting) w.failed(why, !k.loaded);
}

function thread(): Kept {
  if (kept !== undefined) return kept;
  const isLoaded = (m: unknown): boolean => (m as { ready?: boolean } | null)?.ready === true;
  const k: Kept = {
    thread: threadThatLoads(() => new Worker(forTests?.entry ?? projectWorkerEntry(), { env: envNow() } as WorkerOptions), { loaded: isLoaded, said: (line) => console.error(`[plugin-fence] ${line}`) }),
    loaded: false, asked: new Map(),
  };
  k.thread.onmessage = (e: MessageEvent) => {
    if (isLoaded(e.data)) { k.loaded = true; return; }
    const m = e.data as ProfileAnswer;
    const w = k.asked.get(m.profile);
    if (w === undefined) return;
    k.asked.delete(m.profile);
    if ("text" in m) w.done(m.text); else w.failed(m.error, false);
  };
  k.thread.onerror = (e: ErrorEvent) => { e.preventDefault?.(); lose(k, e.message || "its thread failed"); };
  k.thread.addEventListener("close", () => lose(k, "its thread ended"), { once: true });
  return (kept = k);
}

/** `pluginFenceProfile(fence)`, worked out on the thread. Only a thread that can't be made or never loads (a build fault) has it worked out here, and says so. */
export function pluginFenceProfileApart(fence: PluginFenceInput): Promise<string> {
  const person = personReadDenies();
  const asked = { fence: { ...fence, denyRead: [...(fence.denyRead ?? []), ...person] }, live: liveMounts.points(), env: envNow() };
  return during("plugin host: its sandbox's profile worked out (off the loop)", () => new Promise<string>((resolve, reject) => {
    const here = (why: string): void => {
      console.error(`[plugin-fence] the thread for a plugin's sandbox profile couldn't be had (${why}): worked out on the engine's own (a build fault)`);
      try { resolve(pluginFenceProfile(fence)); } catch (err) { reject(err); }
    };
    let k: Kept;
    try { k = thread(); } catch (err) { here(err instanceof Error ? err.message : String(err)); return; }
    clearTimeout(k.idle);
    k.thread.ref();
    const id = ++last;
    const over = (): void => {
      clearTimeout(late);
      if (k.asked.size > 0 || kept !== k) return;
      k.thread.unref();
      k.idle = setTimeout(() => lose(k, "it was idle"), IDLE_MS);
      (k.idle as { unref?(): void }).unref?.();
    };
    const ms = forTests?.answerMs ?? ANSWER_MS;
    const late = setTimeout(() => {
      // It stands in a call to the disk: nothing more is asked of it, and the next start gets a fresh one.
      k.asked.delete(id);
      reject(new Error(`its sandbox's profile wasn't worked out within ${ms / 1000} seconds: the disk doesn't answer`));
      lose(k, "its thread stood still");
    }, ms);
    k.asked.set(id, {
      done: (text) => { over(); resolve(text); },
      failed: (why, build) => { over(); if (build) here(why); else reject(new Error(`its sandbox's profile couldn't be worked out: ${why}`)); },
    });
    k.thread.postMessage({ profile: id, ...asked } satisfies ProfileAsked);
  }));
}

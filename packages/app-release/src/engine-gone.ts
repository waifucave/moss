// When an app may install its update: the engine has gone. It takes no new connection from the first moment of its stop and closes its stores after that, so
// an endpoint that doesn't answer is not yet an engine that has ended: an install then replaced files under one still writing, and the new app's engine found
// the home held. So the process its lock names must have ended too.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export interface EngineGoneDeps {
  home: string;
  /** Whether something answers on the engine's endpoint now. */
  answers(): Promise<boolean>;
  log(line: string): void;
  platform?: NodeJS.Platform;
  alive?(pid: number): boolean;
  now?(): number;
  wait?(ms: number): Promise<void>;
}

const LOOK_MS = 250;

/** The process that holds the home (packages/core/src/lock.ts writes it: into the lock, on Windows beside it), or undefined. */
function holderOf(home: string, platform: NodeJS.Platform): number | undefined {
  try {
    const { pid } = JSON.parse(readFileSync(join(home, "run", platform === "win32" ? "core.pid" : "core.lock"), "utf8")) as { pid?: unknown };
    return typeof pid === "number" && Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined; // none holds it
  }
}

/** Asks only: no signal is delivered. */
function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** True once the engine answers no more and its process has ended. A timeout is not permission to install. */
export async function engineGone(d: EngineGoneDeps, maxMs = 15_000): Promise<boolean> {
  const platform = d.platform ?? process.platform, alive = d.alive ?? processAlive, now = d.now ?? Date.now;
  const wait = d.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const until = now() + maxMs;
  // Kept from the first look on: the engine clears its name a moment before it ends.
  let holder = holderOf(d.home, platform);
  let answering = true;
  while (now() < until) {
    answering = await d.answers();
    holder ??= holderOf(d.home, platform);
    if (!answering && (holder === undefined || !alive(holder))) return true;
    await wait(LOOK_MS);
  }
  d.log(`updater: the engine was still ${answering ? "answering" : "closing"} after ${maxMs / 1000} s; update deferred`);
  return false;
}

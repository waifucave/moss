// Linux: the one place the engine may ask a locked keyring to unlock, and only when something uses a key that the shut keyring holds.
//
// The engine never asks at start and never from a re-check (the 10 s contract-store check and the 5 to 30 s token check read the keyring's
// `Locked` property only: `secret-service-state.ts`). A USE that needs a key only the shut keyring holds (the secrets file sealed under it,
// a saved login an older version left in it) asks it once, through the normal read, when the session has a display, so the system's own
// unlock prompt can appear on the person's desktop:
//
//   * it runs off the start path and never blocks serving: the caller that waits is the use itself, for at most `limitMs` (60 s), and the
//     boot's token read is already raced against its own start limit;
//   * one ask at a time: a second use while the prompt is up shares it and raises no second prompt;
//   * a prompt dismissed, refused or left unanswered is not asked again for `backoffMs` (10 min): the uses in that window are told at
//     once "Your saved keys are locked: unlock your keyring";
//   * no display (no DISPLAY or WAYLAND_DISPLAY in the engine's environment, none in the session manager's either): never asks.
//
// A read that outlives its limit is left to finish by itself: if the person unlocks later, the re-checks see the open keyring and the keys
// come back without a restart.
import { AsyncLocalStorage } from "node:async_hooks";
import type { SecretServiceState } from "./secret-service-state";

/** What a use is told while the keyring stays shut and nothing may be asked. */
export const KEYS_LOCKED = "Your saved keys are locked: unlock your keyring";
export const KEYRING_ASK_LIMIT_MS = 60_000;
export const KEYRING_ASK_BACKOFF_MS = 10 * 60_000;
/** How long "this session has no display" is remembered before the session manager is asked again. */
const NO_DISPLAY_MEMORY_MS = 30_000;

/** `answered`: the keyring is open now. `recheck`: a re-check asked, and re-checks never prompt. `no-display`, `backoff` (a recent ask was
 *  dismissed or timed out) and `declined` (this ask was) leave the keyring shut. */
export type KeyringAsk = "answered" | "recheck" | "no-display" | "backoff" | "declined";

export interface KeyringAsker { ask(): Promise<KeyringAsk> }

export interface KeyringAskerOptions {
  /** The normal read that raises the system's unlock prompt on a shut keyring. */
  read: () => Promise<unknown>;
  /** The keyring's state after the read, without a prompt (`secretServiceState`). */
  stateAfter: () => Promise<SecretServiceState>;
  /** Whether the session has a display (`sessionHasDisplay` by default). */
  display?: () => Promise<boolean>;
  limitMs?: number;
  backoffMs?: number;
  now?: () => number;
  log?: (line: string) => void;
}

const rechecks = new AsyncLocalStorage<true>();

/** The engine is starting: every read of the saved keys until its socket serves is a re-check, whichever store it goes through (the boot reads the
 *  presence of its credentials and moves older ones, none of them under one call to wrap). A count, so a second daemon of a test process cannot
 *  clear the first's; the one flag is not an async-local one because callbacks that start during the boot would inherit that and keep it. */
let booting = 0;
export function markBoot(): () => void {
  booting++;
  let ended = false;
  return () => { if (!ended) { ended = true; booting--; } };
}

/** How long the contract store waits before it looks at a shut keyring again: 10 s, doubling up to 60 s while it stays shut, and 10 s again once
 *  it opened (each look is a new connection to the session bus). */
export function reopenBackoff(first = 10_000, max = 60_000): { next(): number; reset(): void } {
  let wait = first;
  return { next: () => { const w = wait; wait = Math.min(wait * 2, max); return w; }, reset: () => { wait = first; } };
}

/** Run a periodic re-check: any ask made inside it is `recheck`, never a prompt. */
export function asRecheck<T>(fn: () => T): T { return rechecks.run(true, fn); }

/** DISPLAY or WAYLAND_DISPLAY in the engine's own environment, else in the session manager's (`systemctl --user show-environment`, what the
 *  desktop login imports them into: an engine started by `systemd --user` before the login has none of its own). */
export async function sessionHasDisplay(env: Readonly<Record<string, string | undefined>> = process.env, run: () => Promise<string> = showEnvironment): Promise<boolean> {
  if (env.DISPLAY || env.WAYLAND_DISPLAY) return true;
  try { return /^(DISPLAY|WAYLAND_DISPLAY)=\S/m.test(await run()); } catch { return false; }
}

async function showEnvironment(): Promise<string> {
  const p = Bun.spawn(["systemctl", "--user", "show-environment"], { stdout: "pipe", stderr: "ignore", stdin: "ignore" });
  const timer = setTimeout(() => p.kill(), 3_000);
  try { return await new Response(p.stdout).text(); } finally { clearTimeout(timer); }
}

export function keyringAsker(o: KeyringAskerOptions): KeyringAsker {
  const now = o.now ?? (() => Date.now());
  const display = o.display ?? (() => sessionHasDisplay());
  const limitMs = o.limitMs ?? KEYRING_ASK_LIMIT_MS;
  const backoffMs = o.backoffMs ?? KEYRING_ASK_BACKOFF_MS;
  const log = o.log ?? ((l: string) => console.error(l));
  let blockedUntil = 0;
  let noDisplayUntil = 0;
  let inflight: Promise<KeyringAsk> | undefined;
  // The read that raised the prompt, until it ends: one that outlived its limit is still waiting on the person, and a later ask awaits it
  // rather than starting a second read, which would stack a second prompt.
  let pending: Promise<"read" | "refused"> | undefined;
  return {
    ask(): Promise<KeyringAsk> {
      if (rechecks.getStore() === true || booting > 0) return Promise.resolve("recheck");
      if (inflight !== undefined) return inflight;
      const t = now();
      if (t < blockedUntil) return Promise.resolve("backoff");
      if (t < noDisplayUntil) return Promise.resolve("no-display");
      inflight = (async (): Promise<KeyringAsk> => {
        if (!(await display().catch(() => false))) { noDisplayUntil = now() + NO_DISPLAY_MEMORY_MS; return "no-display"; }
        log("[secrets] the keyring is locked and something needs a saved key: asking it to unlock (the system's prompt on the desktop)");
        let timer: ReturnType<typeof setTimeout> | undefined;
        const read = pending ??= o.read().then(() => "read" as const, () => "refused" as const).finally(() => { pending = undefined; });
        const ended = await Promise.race([read, new Promise<"timeout">((r) => { timer = setTimeout(() => r("timeout"), limitMs); timer.unref?.(); })]);
        if (timer !== undefined) clearTimeout(timer);
        const after = await o.stateAfter().catch((): SecretServiceState => "unknown");
        if (after === "unlocked") return "answered";
        blockedUntil = now() + backoffMs;
        log(`[secrets] the keyring stayed locked (${ended === "timeout" ? "no answer in time" : "the prompt was dismissed or refused"}): not asking again for ${Math.round(backoffMs / 60_000)} minutes`);
        return "declined";
      })().finally(() => { inflight = undefined; });
      return inflight;
    },
  };
}

const shared = new Map<string, KeyringAsker>();

/** The process's one asker for a keyring service, so the contract store and the flat-name store share one prompt and one back-off. */
export function sharedKeyringAsker(service: string, make: () => KeyringAsker): KeyringAsker {
  let a = shared.get(service);
  if (a === undefined) { a = make(); shared.set(service, a); }
  return a;
}

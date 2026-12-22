// A test that has let go of a disk image and then asserts the image is gone from the disk table must give the system
// time to finish the detach: a hosted macOS runner under load has listed a mount 12.9 s after it was let go. This waits
// until the listing is empty, up to a bound, and when it is not says what is still listed and how long it waited.

/** How long a detach is waited for. Measured: a runner listed an image 12.9 s after the scan let go of it; four times that, so a slow runner is not red and a mount that never goes still is. */
export const DETACH_WAIT_MS = 50_000;
/** How often the table is asked. */
export const DETACH_POLL_MS = 500;

export interface UntilDetachedOptions {
  /** The longest wait in ms. */
  boundMs?: number;
  pollMs?: number;
  /** Test seams: the clock (ms) and the sleep. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** Resolves once `listed()` answers nothing (an empty list); the number of ms it waited. Throws, naming what is still listed and the wait, when the bound passes. */
export async function untilDetached(listed: () => readonly string[] | Promise<readonly string[]>, what: string, o: UntilDetachedOptions = {}): Promise<number> {
  const bound = o.boundMs ?? DETACH_WAIT_MS;
  const poll = o.pollMs ?? DETACH_POLL_MS;
  const now = o.now ?? (() => performance.now());
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const t0 = now();
  for (;;) {
    const left = await listed();
    const waited = Math.round(now() - t0);
    if (left.length === 0) {
      if (waited > 0) console.log(`DETACH ${what}: gone from the disk table after ${waited} ms`);
      return waited;
    }
    if (waited >= bound) throw new Error(`${what}: still attached after waiting ${waited} ms (bound ${bound} ms): ${left.join(" | ")}`);
    await sleep(Math.min(poll, bound - waited));
  }
}

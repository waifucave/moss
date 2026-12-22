// A network change or a wake, for the links' re-dial (`networkChanged()`, lane H; spec §8.2). Portable and cheap: the
// interfaces' addresses are compared every fifteen seconds, and a wake shows as the timer firing far later than asked
// (the machine slept through it). One timer, unref'd, so it never keeps the daemon up. There is no portable network
// event to take instead (no Node API on any platform the engine runs), so the comparison is the watch; at fifteen
// seconds an address change is noticed within that long, and a wake within one interval past the sleep itself.
import { networkInterfaces } from "node:os";

export interface NetworkWatchOptions {
  everyMs?: number;
  /** How late a tick may be before it counts as a wake. */
  wakeAfterMs?: number;
  now?: () => number;
  /** Test seam: the current addresses. */
  addresses?: () => string;
}

function fingerprint(): string {
  const out: string[] = [];
  for (const [name, list] of Object.entries(networkInterfaces())) {
    for (const a of list ?? []) if (!a.internal) out.push(`${name}=${a.address}`);
  }
  return out.sort().join(",");
}

/** Calls `onChange(reason)` on an address change or a wake; returns the stop. */
export function watchNetwork(onChange: (reason: "addresses" | "wake") => void, o: NetworkWatchOptions = {}): () => void {
  const every = o.everyMs ?? 15_000;
  const wakeAfter = o.wakeAfterMs ?? 5_000;
  const now = o.now ?? Date.now;
  const read = o.addresses ?? fingerprint;
  let last = read();
  let at = now();
  const timer = setInterval(() => {
    const t = now();
    const late = t - at > every + wakeAfter;
    at = t;
    const next = read();
    if (late) { last = next; onChange("wake"); return; }
    if (next !== last) { last = next; onChange("addresses"); }
  }, every);
  (timer as { unref?: () => void }).unref?.();
  return () => clearInterval(timer);
}

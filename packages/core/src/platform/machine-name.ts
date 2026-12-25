// This machine's own name (`hostname`). On Windows the system reads it from the registry, which waits whenever Windows writes its records, and it changes
// only with a restart: there it is asked once, at the engine's start, and kept. Elsewhere it can change while the engine runs, and asking is free.
import { hostname } from "node:os";

let kept: string | undefined;
export function machineName(o: { platform?: NodeJS.Platform; ask?: () => string } = {}): string {
  const ask = o.ask ?? hostname;
  if ((o.platform ?? process.platform) !== "win32") return ask();
  return o.ask === undefined ? (kept ??= ask()) : ask();
}

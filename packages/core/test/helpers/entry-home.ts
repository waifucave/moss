// A scratch entry's `home/` as a TEST makes it, on any system: the engine's own maker (`ensureEntryHome`) makes it on Linux only,
// through a handle; rows that need the folder there (a deny literal is drawn only for a `home/` that exists) make it directly.
import { mkdirSync } from "node:fs";
import { join } from "node:path";

export function makeEntryHome(entry: string): void {
  mkdirSync(join(entry, "home"), { recursive: true, mode: 0o700 });
}

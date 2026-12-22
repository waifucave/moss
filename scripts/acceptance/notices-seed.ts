// The notice an acceptance run gives its engine before the engine first starts. A helper of the driver (run.ts), kept out of the cards
// unit's step file so that file stays the cards unit's own (scripts/ci/acceptance-scope.ts: a name the driver takes from a step file
// beyond its rows and runner makes that file every unit's helper).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The one notice the run's engine is given (the Notices pill needs one on every system; only Windows raises one by itself): written into the
 *  run's own throwaway home as `notices.json` before its first daemon starts, which loads it as its list (engine-notices/store.ts), unseen
 *  but an hour old so the island draws no line for it. Nothing in the engine or the app is changed. */
export function seedNotice(home: string): void {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const at = Date.now() - 3_600_000;
  const notice = { id: "acceptance-notice-1", kind: "acceptance-seed", text: "A notice the acceptance run gave this engine, so the Notices pill has something to show.", first: at, at, count: 1, seen: false };
  writeFileSync(join(home, "notices.json"), `${JSON.stringify({ v: 1, notices: [notice] })}\n`, { mode: 0o600 });
}

// The notice an acceptance run gives its engine before the engine first starts. A helper of the driver (run.ts), kept out of the cards
// unit's step file so that file stays the cards unit's own (scripts/ci/acceptance-scope.ts: a name the driver takes from a step file
// beyond its rows and runner makes that file every unit's helper).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Notices the run's engine is given (the Notices pill needs one on every system; only Windows raises one by itself): written into the
 *  run's own throwaway home as `notices.json` before its first daemon starts, which loads it as its list (engine-notices/store.ts), unseen
 *  but an hour old so the island draws no line for it. Nothing in the engine or the app is changed. */
export function seedNotice(home: string): void {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const at = Date.now() - 3_600_000;
  const notice = { id: "acceptance-notice-1", kind: "acceptance-seed", text: "A notice the acceptance run gave this engine, so the Notices pill has something to show.", first: at, at, count: 1, seen: false };
  const notices = [notice];
  if (process.platform === "win32") {
    // The pair of records a Windows command leaves. The button must clear the record as well as the notice.
    const path = join(home, "folder-to-check");
    mkdirSync(path, { recursive: true });
    mkdirSync(join(home, "run"), { recursive: true });
    writeFileSync(join(home, "run", "peer-roots.json"), JSON.stringify({ version: 1, roots: [], unchecked: [{ path, why: "Check this folder.", at }] }), { flag: "wx" });
    const folder = { ...notice, id: "folder-notice", kind: "peer-folder-unchecked", text: "A command from another environment left files MOSS couldn't check.", where: { folder: path }, at: at + 1 };
    notices.unshift(folder);
  }
  writeFileSync(join(home, "notices.json"), `${JSON.stringify({ v: 1, notices })}\n`, { mode: 0o600 });
}

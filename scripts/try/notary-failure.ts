// A notarized try's build failed: what the notary said, read from the build's log, so the try's last lines name the file it
// refused (or say the network dropped, or that no answer came in time) instead of leaving it somewhere in a long log.
//
//   bun scripts/try/notary-failure.ts <build log>
//
// Two sources, both in the log: electron-builder's own submission of each app (its error carries the submission and the
// log @electron/notarize fetched), and release/build.ts's submission of each dmg (its `release/build: notary: ` lines).
// Prints nothing when the build failed for another reason. Always exits 0: the try stops on the build's own failure.
import { readFileSync } from "node:fs";
import { electronNotaryFailure } from "../release/lib";

export function notaryFailureFromLog(log: string): string[] {
  const own = log.split("\n").flatMap((l) => {
    const at = l.indexOf("release/build: notary: ");
    return at >= 0 ? [l.slice(at + "release/build: notary: ".length)] : [];
  });
  return [...(electronNotaryFailure(log) ?? []), ...own];
}

if (import.meta.main) {
  const path = process.argv[2];
  if (path === undefined) {
    console.error("usage: bun scripts/try/notary-failure.ts <build log>");
    process.exit(2);
  }
  let log = "";
  try { log = readFileSync(path, "utf8"); } catch { /* no log: nothing to say */ }
  const lines = notaryFailureFromLog(log);
  if (lines.length > 0) console.log(["try: the notary's answer:", ...lines.map((l) => `  ${l}`)].join("\n"));
}

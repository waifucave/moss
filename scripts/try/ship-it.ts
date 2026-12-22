// What the test twin's update leaves outside the try's folders, and the check before it is made (scripts/try/run.sh's feed step).
// macOS's updater (Squirrel.Mac, inside Electron) names two things after the running app's bundle id: a launchd job in the
// user's domain, `<id>.ShipIt`, which it removes and submits again for each install, and its state and staging folder,
// `~/Library/Caches/<id>.ShipIt` (the account's own home, whatever HOME says). The twin carries its own id
// (scripts/test-build.ts TEST_TWIN_IDENTIFIERS), so both are the twin's alone; the try removes exactly these two, by their full
// literal names below, at its end and when it fails. Before the first install step it checks that the app it is about to update
// carries the twin's id and no real MOSS id, so neither name can be an installed app's; if not, it stops.
//
//   bun scripts/try/ship-it.ts ready <old twin's MOSS Code.app>   `ready: ...` (exit 0), or `not run: ...` (exit 1)
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { FEED_SEAM_STRINGS, TEST_TWIN_IDENTIFIERS } from "../test-build";

/** The twin's Squirrel job, by its full literal name (run.sh removes the same literal). */
export const TWIN_SHIPIT_LABEL = "com.waifucave.moss-test-twin.code.ShipIt";
/** The twin's Squirrel folder under the account's `Library/Caches`, by its full literal name. */
export const TWIN_SHIPIT_FOLDER = "com.waifucave.moss-test-twin.code.ShipIt";

/** Every bundle or signing id of MOSS's real installs: the apps, the host, the screen helper and the engine, dist and dev. */
export const REAL_MOSS_IDS: readonly string[] = [
  "com.waifucave.moss", "com.waifucave.moss.dev", "com.waifucave.moss.code", "com.waifucave.moss.code.dev",
  "com.waifucave.moss.host", "com.waifucave.moss.host.dev", "com.waifucave.moss.screen", "com.waifucave.moss.screen.dev",
  "com.waifucave.moss.core", "com.waifucave.moss.core.dev",
];

/** Whether a job's or folder's name carries a real MOSS id: the id itself, or the id followed by a dot and more. */
export function carriesRealId(name: string): boolean {
  return REAL_MOSS_IDS.some((id) => name === id || name.startsWith(`${id}.`));
}

/** Squirrel's two names for an app with this bundle id. */
export function shipItNames(bundleId: string): { label: string; folder: string } {
  return { label: `${bundleId}.ShipIt`, folder: `${bundleId}.ShipIt` };
}

/** Why the feed step must not update an app with this id, or undefined: it is the twin's, and neither of Squirrel's names
 *  carries a real MOSS id. */
export function shipItRefusal(bundleId: string | undefined): string | undefined {
  if (bundleId === undefined) return "the old twin's bundle id can't be read";
  const { label, folder } = shipItNames(bundleId);
  if (carriesRealId(bundleId) || carriesRealId(label) || carriesRealId(folder)) return `the old twin carries a real MOSS id (${bundleId}): the updater's job and folder would be an installed app's`;
  if (bundleId !== TEST_TWIN_IDENTIFIERS.code) return `the old twin's bundle id is ${bundleId}, not the test twin's ${TEST_TWIN_IDENTIFIERS.code}`;
  if (label !== TWIN_SHIPIT_LABEL || folder !== TWIN_SHIPIT_FOLDER) return `the updater would use ${label}, not the twin's ${TWIN_SHIPIT_LABEL}`;
  return undefined;
}

/** An app bundle's id, from its Info.plist. */
export function bundleIdOf(app: string): string | undefined {
  try {
    return /<key>CFBundleIdentifier<\/key>\s*<string>([^<]+)<\/string>/.exec(readFileSync(join(app, "Contents", "Info.plist"), "utf8"))?.[1];
  } catch {
    return undefined;
  }
}

/** Whether an app carries the feed seam (its app.asar names the seam's variable). */
export function hasFeedSeam(app: string): boolean {
  const asar = join(app, "Contents", "Resources", "app.asar");
  if (!existsSync(asar)) return false;
  return readFileSync(asar).includes(Buffer.from(FEED_SEAM_STRINGS[0], "utf8"));
}

/** Whether the feed step runs on this old twin: `ready` with the reason, or `not run` with it. */
export function feedReadiness(app: string): { ready: boolean; why: string } {
  if (!hasFeedSeam(app)) return { ready: false, why: "the old twin has no feed seam" };
  const refused = shipItRefusal(bundleIdOf(app));
  if (refused !== undefined) return { ready: false, why: refused };
  return { ready: true, why: `the old twin carries the feed seam and its own id ${TEST_TWIN_IDENTIFIERS.code}` };
}

if (import.meta.main) {
  const [verb, app] = process.argv.slice(2);
  if (verb !== "ready" || app === undefined) { console.error("usage: ship-it.ts ready <old twin's MOSS Code.app>"); process.exit(2); }
  const r = feedReadiness(app);
  console.log(`${r.ready ? "ready" : "not run"}: ${r.why}`);
  process.exit(r.ready ? 0 : 1);
}

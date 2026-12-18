// The kept test twin of the previous try (scripts/try/run.sh --keep-twin / --kept-twin): whether the upgrade pair may use it in place of
// building the previous try's twin again (about 26 minutes). It may when the folder's BUILD-COMMIT (line 1: the commit the twin was built
// from, written by the try that kept it) is the previous try's commit, and both kept apps are signed by MOSS's team. A kept folder
// never holds the try's feed key (scripts/try/test-feed-key.ts): a file of that name anywhere in it, or the private half's bytes in
// a file beside the apps, refuses it, and `--no-private` checks just that (the keeping try runs it on the folder it kept).
//
//   bun scripts/try/kept-twin.ts <kept folder> <previous try's full commit> <MOSS's team id>
//   bun scripts/try/kept-twin.ts --no-private <kept folder>
// Prints one line, `take: ...` / `clean: ...` (exit 0) or `refused: ...` (exit 1), with the reason either way.
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { parseCodesignDisplay } from "../release/lib";
import { PKCS8_ED25519_PREFIX, PRIVATE_FILE } from "./test-feed-key";

/** The two apps a kept folder holds. */
export const KEPT_APPS = ["MOSS Code.app", "MOSS.app"] as const;

/** What was read of a kept folder: its BUILD-COMMIT's text (undefined when there is none), and each app's TeamIdentifier (undefined when the
 *  app is missing or carries none). */
export interface KeptTwinFacts {
  buildCommit: string | undefined;
  teams: Readonly<Record<string, string | undefined>>;
  /** Files in the kept folder that are, or hold, the try's private feed key (`privateKeyFiles`). */
  privateKeys?: readonly string[];
}

/** The private half's marks in base64, as a text file would hold it. */
const PKCS8_BASE64 = PKCS8_ED25519_PREFIX.toString("base64").slice(0, 20);

/** The files in `dir` that are or hold the try's private feed key: any file named like the key file at any depth (names only),
 *  and any file beside the apps (not inside them) whose bytes carry an Ed25519 private key's PKCS#8 header, raw or in base64. */
export function privateKeyFiles(dir: string): string[] {
  const found: string[] = [];
  const walk = (at: string) => {
    let names: string[];
    try { names = readdirSync(at); } catch { return; }
    for (const name of names) {
      const path = join(at, name);
      let st;
      try { st = lstatSync(path, { throwIfNoEntry: false }); } catch { continue; }
      if (st === undefined) continue;
      if (st.isDirectory()) { walk(path); continue; }
      if (name === PRIVATE_FILE || name.startsWith("feed-key")) { found.push(relative(dir, path)); continue; }
      if (at === dir && st.isFile() && st.size < 16 * 1024 * 1024) {
        const bytes = readFileSync(path);
        if (bytes.includes(PKCS8_ED25519_PREFIX) || bytes.includes(Buffer.from(PKCS8_BASE64, "utf8"))) found.push(relative(dir, path));
      }
    }
  };
  walk(dir);
  return found.sort();
}

/** Whether the kept twin is taken: the commit it was built from is the one wanted, and both apps are signed by `team`. */
export function keptTwinDecision(wantCommit: string, team: string, facts: KeptTwinFacts): { take: boolean; why: string } {
  if (facts.buildCommit === undefined) return { take: false, why: "the kept folder has no BUILD-COMMIT" };
  const built = facts.buildCommit.split("\n")[0]?.trim() ?? "";
  if (built === "") return { take: false, why: "the kept folder's BUILD-COMMIT is empty" };
  if (built !== wantCommit) return { take: false, why: `the kept twin was built from ${built.slice(0, 12)}, not ${wantCommit.slice(0, 12)}` };
  if ((facts.privateKeys ?? []).length > 0) return { take: false, why: `the kept folder holds a private feed key (${facts.privateKeys!.join(", ")}): a kept twin never does` };
  for (const app of KEPT_APPS) {
    const seen = facts.teams[app];
    if (seen === undefined) return { take: false, why: `${app} is missing or carries no team in the kept folder` };
    if (seen !== team) return { take: false, why: `${app} is signed by team ${seen}, not MOSS's ${team}` };
  }
  return { take: true, why: `built from ${built.slice(0, 12)}, both apps signed by team ${team}` };
}

/** Reads a kept folder: its BUILD-COMMIT and each app's team (`codesign -dv`, which writes to stderr). */
export function readKeptTwin(dir: string): KeptTwinFacts {
  const file = join(dir, "BUILD-COMMIT");
  const teams: Record<string, string | undefined> = {};
  for (const app of KEPT_APPS) {
    const path = join(dir, app);
    teams[app] = existsSync(path) ? parseCodesignDisplay((() => { const r = spawnSync("codesign", ["-dv", path], { encoding: "utf8" }); return `${r.stdout ?? ""}${r.stderr ?? ""}`; })()).teamId : undefined;
  }
  return { buildCommit: existsSync(file) ? readFileSync(file, "utf8") : undefined, teams, privateKeys: privateKeyFiles(dir) };
}

if (import.meta.main && process.argv[2] === "--no-private") {
  const dir = process.argv[3];
  if (dir === undefined) { console.error("usage: kept-twin.ts --no-private <kept folder>"); process.exit(2); }
  const found = privateKeyFiles(dir);
  console.log(found.length === 0 ? "clean: the kept folder holds no private feed key" : `refused: the kept folder holds a private feed key (${found.join(", ")})`);
  process.exit(found.length === 0 ? 0 : 1);
} else if (import.meta.main) {
  const [dir, want, team] = process.argv.slice(2);
  if (dir === undefined || want === undefined || team === undefined) { console.error("usage: kept-twin.ts <kept folder> <commit> <team>"); process.exit(2); }
  const d = keptTwinDecision(want, team, readKeptTwin(dir));
  console.log(`${d.take ? "take" : "refused"}: ${d.why}`);
  process.exit(d.take ? 0 : 1);
}

// Every file under a folder and its SHA-256, as one JSON object keyed by the `/`-separated path in the folder: the
// `files` of a build file's ci-artifact entry (scripts/release/plugin-staging.ts) for the artifact made of that folder.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/** The folder's files (sorted by path) and their SHA-256. */
export function digests(dir: string): Record<string, string> {
  const out: [string, string][] = [];
  const walk = (rel: string) => {
    for (const name of readdirSync(join(dir, rel)).sort()) {
      const r = rel === "" ? name : `${rel}/${name}`;
      if (statSync(join(dir, r)).isDirectory()) walk(r);
      else out.push([r, createHash("sha256").update(readFileSync(join(dir, r))).digest("hex")]);
    }
  };
  walk("");
  return Object.fromEntries(out.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

if (import.meta.main) {
  const dir = process.argv[2];
  if (dir === undefined) {
    console.error("usage: bun scripts/craft/digests.ts <folder>");
    process.exit(2);
  }
  console.log(`MOSS-DIGESTS ${JSON.stringify(digests(dir))}`);
}

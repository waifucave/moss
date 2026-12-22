// The try's own update feed for the old test twin (scripts/try/run.sh's feed step): the NEW twin's zip and its update file, as a
// release's update files are made (scripts/release/lib.ts's UpdateInfo: the version, the zip's url, SHA-512 and size), under
// both channel names the twin may ask for (`latest-mac.yml`, `beta-mac.yml`), each signed with the try's own key
// (scripts/try/test-feed-key.ts). Nothing here is the release's: no release key, no release folder, no upload.
//
//   bun scripts/try/feed-make.ts <key folder> <new twin's zip> <feed folder> --old-version <v> --new-version <v>
// Prints `version: <v>` (the version the feed names) and the files it wrote.
//
// The version the feed names: the new twin's own when it is newer than the old twin's; otherwise (two tries of one release
// carry the same version) one patch above the old twin's, so the old twin's updater takes it (downgrades and equal versions are
// refused). The app is the new twin's either way: the feed step compares the installed bytes with the new twin's, not a version.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { formatUpdateInfo, sha512Base64, type UpdateInfo } from "../release/lib";
import { signFile } from "./test-feed-key";

/** The channel files a twin may ask for. */
export const FEED_FILES = ["latest-mac.yml", "beta-mac.yml"] as const;

function parts(v: string): [number, number, number, string | undefined] {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(v);
  if (m === null) throw new Error(`${v} isn't a version`);
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4]];
}

/** Semver order of two versions: negative, zero or positive. A prerelease sorts before its release. */
export function compareVersions(a: string, b: string): number {
  const x = parts(a), y = parts(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return (x[i] as number) - (y[i] as number);
  if (x[3] === y[3]) return 0;
  if (x[3] === undefined) return 1;
  if (y[3] === undefined) return -1;
  const p = x[3].split("."), q = y[3].split(".");
  for (let i = 0; i < Math.max(p.length, q.length); i++) {
    if (p[i] === undefined) return -1;
    if (q[i] === undefined) return 1;
    const n = /^\d+$/.test(p[i]!), m = /^\d+$/.test(q[i]!);
    if (n && m && Number(p[i]) !== Number(q[i])) return Number(p[i]) - Number(q[i]);
    if (n !== m) return n ? -1 : 1;
    if (p[i] !== q[i]) return p[i]! < q[i]! ? -1 : 1;
  }
  return 0;
}

/** The version the feed names (see the head of this file). */
export function feedVersion(oldVersion: string, newVersion: string): string {
  if (compareVersions(newVersion, oldVersion) > 0) return newVersion;
  const [a, b, c] = parts(oldVersion);
  return `${a}.${b}.${c + 1}`;
}

/** The update file for `zipName` with these bytes at `version`. */
export function feedInfo(version: string, zipName: string, zip: Uint8Array, releaseDate = new Date().toISOString()): UpdateInfo {
  const sha512 = sha512Base64(zip);
  return { version, files: [{ url: zipName, sha512, size: zip.length }], path: zipName, sha512, releaseDate };
}

/** Writes the feed folder: the zip, both channel files and their signatures. Returns the version and the files. */
export function makeFeed(keyDir: string, zipPath: string, outDir: string, oldVersion: string, newVersion: string): { version: string; files: string[] } {
  if (!existsSync(zipPath)) throw new Error(`${zipPath} isn't there`);
  mkdirSync(outDir, { recursive: true, mode: 0o700 });
  const zipName = basename(zipPath);
  if (!/^[A-Za-z0-9._-]+$/.test(zipName)) throw new Error(`${zipName}: a feed's zip name is letters, digits, dots, dashes`);
  copyFileSync(zipPath, join(outDir, zipName));
  const version = feedVersion(oldVersion, newVersion);
  const text = formatUpdateInfo(feedInfo(version, zipName, new Uint8Array(readFileSync(join(outDir, zipName)))));
  const files = [zipName];
  for (const name of FEED_FILES) {
    writeFileSync(join(outDir, name), text);
    signFile(keyDir, join(outDir, name));
    files.push(name, `${name}.sig`);
  }
  return { version, files };
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const flag = (n: string) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
  const [keyDir, zip, out] = argv;
  const oldVersion = flag("--old-version"), newVersion = flag("--new-version");
  if (keyDir === undefined || zip === undefined || out === undefined || oldVersion === undefined || newVersion === undefined) {
    console.error("usage: feed-make.ts <key folder> <new twin's zip> <feed folder> --old-version <v> --new-version <v>");
    process.exit(2);
  }
  try {
    const r = makeFeed(keyDir, zip, out, oldVersion, newVersion);
    console.log(`version: ${r.version}`);
    for (const f of r.files) console.log(`wrote: ${f}`);
  } catch (err) {
    console.error(`feed-make: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

// OpenSky's runtime for this plugin: the files MOSS mode needs, unpacked into `runtime/` (gitignored) from the archive
// `moss.build.json` pins. Nothing of OpenSky's source is committed here: the build file says which archive, its
// SHA-256 and which of its paths to keep, and the release stages it the same way (scripts/release/plugin-staging.ts,
// which this calls).
//
//   bun scripts/fetch-runtime.ts                    the pinned archive, checked against its SHA-256
//   bun scripts/fetch-runtime.ts --from <checkout>  the pinned commit from a local OpenSky checkout (development)
//
// The download fetches only from a PUBLIC repository: it sends no token and no credentials of any kind. `--from` reads
// the checkout with `git archive <commit>`, so the checkout's working tree and branch are left as they are.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { BUILD_FILE, downloadPinned, FETCH_STAMP, parseBuildFile, unpackFetched, type FetchDecl } from "../../../../../scripts/release/plugin-staging.ts";

export const PLUGIN_ROOT = resolve(import.meta.dir, "..");
export const RUNTIME_DIR = join(PLUGIN_ROOT, "runtime");
export const BUILD_FILE_PATH = join(PLUGIN_ROOT, BUILD_FILE);
/** What the runtime folder records about where it came from. */
export const RUNTIME_STAMP = FETCH_STAMP;

/** The build file's fetch into `runtime/`. */
export function runtimeFetch(file: string = BUILD_FILE_PATH): FetchDecl {
  const bf = parseBuildFile(readFileSync(file, "utf8"), BUILD_FILE);
  const decl = Object.values(bf.fetch).flatMap((l) => l ?? []).find((d) => d.into === "runtime");
  if (decl === undefined) throw new Error(`${BUILD_FILE} declares no fetch into runtime`);
  return decl;
}

/** The repository and commit a GitHub source archive's URL names. */
export function archiveCommit(url: string): { repo: string; commit: string } {
  const m = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/archive\/([0-9a-f]{40})\.tar\.gz$/.exec(url);
  if (m === null) throw new Error(`${url} isn't a GitHub source archive of one commit`);
  return { repo: m[1]!, commit: m[2]! };
}

/** The pinned commit's tree as a tar archive (uncompressed), from a local checkout. */
function archiveFromCheckout(checkout: string, commit: string): Buffer {
  if (!existsSync(checkout)) throw new Error(`${checkout} doesn't exist`);
  const found = spawnSync("git", ["-C", checkout, "cat-file", "-e", `${commit}^{commit}`]);
  if (found.status !== 0) throw new Error(`${checkout} doesn't have the pinned commit ${commit}; fetch it there first`);
  const r = spawnSync("git", ["-C", checkout, "archive", "--format=tar", `--prefix=opensky-${commit}/`, commit], { maxBuffer: 512 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git archive failed (${r.status}): ${String(r.stderr).trim()}`);
  return r.stdout;
}

export async function fetchRuntime(o: { from?: string; decl?: FetchDecl; dest?: string; work?: string; fetch?: typeof fetch } = {}): Promise<string> {
  const decl = o.decl ?? runtimeFetch();
  const dest = o.dest ?? RUNTIME_DIR;
  if (o.from !== undefined) {
    const { repo, commit } = archiveCommit(decl.url);
    unpackFetched(archiveFromCheckout(resolve(o.from), commit), decl, dest, { tar: true, stamp: { repo, commit, source: "checkout" }, ...(o.work !== undefined ? { work: o.work } : {}) });
    return dest;
  }
  unpackFetched(await downloadPinned(decl, o.fetch), decl, dest, { stamp: { url: decl.url, sha256: decl.sha256 }, ...(o.work !== undefined ? { work: o.work } : {}) });
  return dest;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  let from: string | undefined;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--from" && args[i + 1] !== undefined) from = args[++i];
    else {
      console.error("usage: bun scripts/fetch-runtime.ts [--from <local OpenSky checkout>]");
      process.exit(64);
    }
  }
  try {
    const dest = await fetchRuntime(from !== undefined ? { from } : {});
    console.log(`OpenSky ${archiveCommit(runtimeFetch().url).commit.slice(0, 12)} unpacked into ${dest}`);
  } catch (err) {
    console.error(`fetch-runtime: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

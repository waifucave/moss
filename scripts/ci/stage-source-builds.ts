// A source run's copy of what a bundled plugin's build file declares for every system (its `all` entries: the Office
// plugin's GridCraft web build, a release of github.com/waifucave/moss-craft). The release, its dry run and the packaged
// stages place them through scripts/release/plugin-staging.ts; an acceptance run from source has no such stage, so CI runs
// this first. A url entry is downloaded and checked against its pinned SHA-256 as the release checks it; a CI-artifact
// entry (none is left in a bundled plugin) is read with the workflow's token.
//
//   bun scripts/ci/stage-source-builds.ts plugins/office
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { BUILD_FILE, downloadCiArtifact, fetchCiArtifact, fetchDeclared, githubToken, parseBuildFile, repositoryOf } from "../release/plugin-staging";

const ROOT = resolve(import.meta.dir, "..", "..");

/** Places a plugin folder's `all` entries; returns the folders filled. */
export async function stageSource(unitDir: string, o: { get?: typeof fetch; ci?: () => { repo: string; token: string } } = {}): Promise<string[]> {
  const build = parseBuildFile(readFileSync(join(unitDir, BUILD_FILE), "utf8"), join(unitDir, BUILD_FILE));
  const placed: string[] = [];
  for (const decl of build.fetch.all ?? []) placed.push(await fetchDeclared(unitDir, decl, o.get));
  const ci = build.ci.all ?? [];
  if (ci.length > 0) {
    const c = (o.ci ?? (() => ({ repo: repositoryOf(ROOT), token: githubToken() })))();
    for (const decl of ci) placed.push(await fetchCiArtifact(unitDir, decl, (d) => downloadCiArtifact(d, { ...c, ...(o.get ? { get: o.get } : {}) })));
  }
  return placed;
}

if (import.meta.main) {
  const dirs = process.argv.slice(2);
  if (dirs.length === 0) {
    console.error("usage: bun scripts/ci/stage-source-builds.ts <plugin folder>…");
    process.exit(2);
  }
  for (const d of dirs) for (const f of await stageSource(resolve(ROOT, d))) console.log(`[stage-source-builds] ${d}: ${f}`);
}

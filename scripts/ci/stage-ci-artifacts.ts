// A source run's copy of what a bundled plugin's build file pins from our own CI runs (`"source": "ci-artifact"`, the
// `all` entries: the ones every system ships, such as the Office plugin's GridCraft web build). The release, its dry run
// and the packaged stages place them through scripts/release/plugin-staging.ts; an acceptance run from source has no
// such stage, so CI runs this first, with the workflow's own token (`actions: read`). Each file is checked against its
// SHA-256 as the release checks it.
//
//   GITHUB_TOKEN=… bun scripts/ci/stage-ci-artifacts.ts plugins/office
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { BUILD_FILE, downloadCiArtifact, fetchCiArtifact, githubToken, parseBuildFile, repositoryOf } from "../release/plugin-staging";

const ROOT = resolve(import.meta.dir, "..", "..");

/** Places a plugin folder's `all` CI-artifact entries; returns the folders filled. */
export async function stageSource(unitDir: string, o: { repo: string; token: string; get?: typeof fetch }): Promise<string[]> {
  const build = parseBuildFile(readFileSync(join(unitDir, BUILD_FILE), "utf8"), join(unitDir, BUILD_FILE));
  const placed: string[] = [];
  for (const decl of build.ci.all ?? []) placed.push(await fetchCiArtifact(unitDir, decl, (d) => downloadCiArtifact(d, o)));
  return placed;
}

if (import.meta.main) {
  const dirs = process.argv.slice(2);
  if (dirs.length === 0) {
    console.error("usage: bun scripts/ci/stage-ci-artifacts.ts <plugin folder>…");
    process.exit(2);
  }
  const o = { repo: repositoryOf(ROOT), token: githubToken() };
  for (const d of dirs) for (const f of await stageSource(resolve(ROOT, d), o)) console.log(`[stage-ci-artifacts] ${d}: ${f}`);
}

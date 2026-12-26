// Makes the release the local model is downloaded from (packages/core/src/local-model/model.ts), on a runner: the maker's own files, each checked
// against its SHA-256, unchanged, with the licence text beside them. A pre-release, never the latest one, so the apps' updates never look at it.
//
//   bun scripts/ci/local-model-release.ts <the release's tag> [--dry]
//
// Started by hand only (`.github/workflows/local-model.yml`, its `release` input), with the tag the tree names, so a run says which release it is
// about to make. `--dry` fetches and checks the files and prints the notes, and makes nothing.
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCAL_MODEL_RELEASE, makerUrl, MOSS_LOCAL_MODEL } from "../../packages/core/src/local-model/model";
import { fetchPinnedFile } from "../../packages/core/src/local-model/stage";

const m = MOSS_LOCAL_MODEL;
export const releaseFiles = [m.weights, m.vision, m.license.file];
export const releaseTitle = `${m.displayName}: the files of MOSS's local model`;

/** What the release says of itself. */
export function releaseNotes(): string {
  return `These are the files of the small language model that MOSS runs on your own computer. MOSS downloads them once, after it first starts. This is not a version of MOSS, and there is nothing here to install by hand.

- **What:** ${m.displayName}, in the GGUF format: the language model (\`${m.weights.name}\`) and the part that reads pictures (\`${m.vision.name}\`).
- **From:** Liquid AI, https://huggingface.co/${m.repository}/tree/${m.revision}. Liquid AI made the model; MOSS did not, and Liquid AI has no part in MOSS.
- **Unchanged:** the files are byte for byte those of the address above.
- **Licence:** ${m.license.name}, in \`LICENSE\` beside the files and at ${m.license.url}. Read it before you use the files for anything else: it doesn't cover commercial use by a company with a yearly revenue of 10 million US dollars or more.

| File | Bytes | SHA-256 |
|---|---|---|
${releaseFiles.map((f) => `| \`${f.name}\` | ${f.bytes} | \`${f.sha256}\` |`).join("\n")}
`;
}

/** The command that makes it. */
export function releaseArgs(dir: string, notes: string): string[] {
  return ["release", "create", LOCAL_MODEL_RELEASE.tag, "--repo", LOCAL_MODEL_RELEASE.repo, "--target", "main", "--prerelease", "--latest=false",
    "--title", releaseTitle, "--notes-file", notes, ...releaseFiles.map((f) => join(dir, f.name))];
}

if (import.meta.main) {
  if (process.env.GITHUB_ACTIONS !== "true") { console.error("runs on a GitHub runner only"); process.exit(2); }
  const [tag, flag] = process.argv.slice(2);
  if (tag !== LOCAL_MODEL_RELEASE.tag) { console.error(`the tree names ${LOCAL_MODEL_RELEASE.tag}, not ${tag ?? "nothing"}`); process.exit(2); }
  const dir = mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(), "local-model-release-"));
  for (const f of releaseFiles) {
    await fetchPinnedFile({ ...f, url: makerUrl(f.name) }, join(dir, f.name), (line) => console.log(line));
    console.log(`${f.name}: ${f.bytes} bytes, sha256 ${f.sha256}`);
  }
  const notes = join(dir, "notes.md");
  writeFileSync(notes, releaseNotes());
  console.log(releaseNotes());
  if (flag === "--dry") { console.log("dry: no release made"); process.exit(0); }
  const made = spawnSync("gh", releaseArgs(dir, notes), { stdio: "inherit" });
  process.exit(made.status ?? 1);
}

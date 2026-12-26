// A picture job can review a web build made from the same Craft sources before it has a permanent release URL.
// The temporary declarations live only in the picture runner's checkout. stage-source-builds still
// verifies the workflow, artifact and every filename and SHA-256 using the normal staging path.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseBuildFile, type CiArtifactDecl } from "../release/plugin-staging";

/** The editors, by the plugin that ships each. */
const plugins = {
  figcraft: "creative", gridcraft: "office", vectorcraft: "creative", pdfcraft: "creative", lightcraft: "creative",
  wordcraft: "office", deckcraft: "office", filmcraft: "media", effectcraft: "media", photocraft: "creative",
} as const;
type Editor = keyof typeof plugins;
/** The editors with no release yet: their plugin's build file has no entry of theirs, so the picture run adds one. */
const unreleased: readonly Editor[] = ["photocraft"];

export function pictureRuns(input: string): Map<Editor, number> {
  const result = new Map<Editor, number>();
  for (const pair of input.split(",")) {
    const match = /^([a-z]+)=([1-9][0-9]*)$/.exec(pair.trim());
    if (!match || !Object.hasOwn(plugins, match[1]!) || !Number.isSafeInteger(Number(match[2])))
      throw new Error("Expected editor=run for each web build");
    const id = match[1] as Editor;
    if (result.has(id)) throw new Error(`Two picture builds for ${id}`);
    result.set(id, Number(match[2]));
  }
  return result;
}

/** The web job's own list of what it built: each file and its SHA-256. */
export function digestList(editor: Editor, logs: string): Record<string, string> {
  const matches = [...logs.matchAll(/^\S+Z MOSS-DIGESTS (\{[^\r\n]+\})\r?$/gm)];
  if (matches.length !== 1) throw new Error(`Expected one digest list in ${editor}'s web job`);
  return JSON.parse(matches[0]![1]!) as Record<string, string>;
}

export function previewFile(text: string, editor: Editor, run: number, logs: string): string {
  const files = digestList(editor, logs);
  if (!Object.hasOwn(files, "moss-editor.json")) throw new Error("Missing editor metadata");
  const into = `editors/${editor}-web`;
  const decl: CiArtifactDecl = { source: "ci-artifact", workflow: "craft-build.yml", run, artifact: `craft-${editor}-web`, files, into };
  const manifest = JSON.parse(text) as { fetch: { all: { into: string }[] } };
  if (unreleased.includes(editor) && !manifest.fetch.all.some(item => item.into === into)) manifest.fetch.all.push({ into });
  const dest = manifest.fetch.all.filter(item => item.into === into);
  if (dest.length !== 1) throw new Error(`Couldn't identify the ${editor} web entry`);
  manifest.fetch.all = manifest.fetch.all.map(item => item.into === into ? decl : item);
  const updated = JSON.stringify(manifest, null, 2) + "\n";
  parseBuildFile(updated, editor);
  return updated;
}

// Job logs include compiler colours. Read them as data, never as terminal output, and only
// forward the digest line to the manifest reader. The storage redirect needs no API credential.
async function buildDigests(repo: string, job: number): Promise<string> {
  const headers = { authorization: `Bearer ${process.env.GH_TOKEN}`, accept: "application/vnd.github+json", "user-agent": "moss-editor-pictures" };
  try {
    let response = await fetch(`https://api.github.com/repos/${repo}/actions/jobs/${job}/logs`, { headers, redirect: "manual" });
    if (response.status === 302) {
      const location = response.headers.get("location");
      if (!location?.startsWith("https://")) throw new Error();
      response = await fetch(location);
    }
    if (!response.ok) throw new Error();
    return (await response.text()).split("\n").filter(line => /^\S+Z MOSS-DIGESTS /.test(line)).join("\n");
  } catch {
    throw new Error(`Could not read the file digests from web job ${job}`);
  }
}

/** What a Craft build is made from: the pins, the patches, the build's scripts and its workflow. */
export const BUILD_SOURCES = ["vendor/craft", "scripts/craft", ".github/workflows/craft-build.yml", ":!scripts/craft/picture-builds.ts", ":!scripts/craft/*.test.ts",
  // The release's own workflow and page: craft-build uses neither.
  ":!vendor/craft/release/release.yml", ":!vendor/craft/release/README.md"];

/** Whether the build's commit had the same sources as this checkout: a change elsewhere needs no new build. */
function sameSources(built: string, head: string): boolean {
  if (built === head) return true;
  if (!/^[0-9a-f]{40}$/.test(built)) return false;
  execFileSync("git", ["fetch", "--quiet", "--depth", "1", "origin", built]);
  return execFileSync("git", ["diff", "--name-only", built, head, "--", ...BUILD_SOURCES], { encoding: "utf8" }).trim() === "";
}

if (import.meta.main) {
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo || process.env.GITHUB_ACTIONS !== "true" || process.env.GITHUB_WORKFLOW !== "picture-craft")
    throw new Error("Only the editor picture job selects preview builds");
  const head = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const api = (path: string) => execFileSync("gh", ["api", `repos/${repo}/actions/${path}`], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  for (const [editor, id] of pictureRuns(process.env.PICTURE_BUILDS ?? "")) {
    const run = JSON.parse(api(`runs/${id}`)) as { head_sha: string; path: string; conclusion: string; head_repository?: { full_name: string } };
    if (run.path !== ".github/workflows/craft-build.yml" || run.head_repository?.full_name !== repo || run.conclusion !== "success" ||
        !sameSources(run.head_sha, head))
      throw new Error(`Run ${id} must be a successful Craft build from this checkout's own sources`);
    const jobs = JSON.parse(api(`runs/${id}/jobs`)) as { jobs: { id: number; name: string; conclusion: string }[] };
    const web = jobs.jobs.find(j => j.name === "web (Trunk)" && j.conclusion === "success");
    if (!web) throw new Error(`Missing web build in ${id}`);
    const path = join("plugins", plugins[editor], "moss.build.json");
    const updated = previewFile(readFileSync(path, "utf8"), editor, id, await buildDigests(repo, web.id));
    writeFileSync(path, updated);
    console.log(`Picture preview: ${editor} from run ${id} at ${head}`);
  }
}

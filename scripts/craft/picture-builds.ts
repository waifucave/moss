// A picture job can review a web build from this exact commit before it has a permanent release URL.
// The temporary declarations live only in the picture runner's checkout. stage-source-builds still
// verifies the workflow, artifact and every filename and SHA-256 using the normal staging path.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseBuildFile, type CiArtifactDecl } from "../release/plugin-staging";

const plugins = { figcraft: "creative", gridcraft: "office" } as const;
type Editor = keyof typeof plugins;

export function pictureRuns(input: string): Map<Editor, number> {
  const result = new Map<Editor, number>();
  for (const pair of input.split(",")) {
    const match = /^(figcraft|gridcraft)=([1-9][0-9]*)$/.exec(pair.trim());
    if (!match || !Number.isSafeInteger(Number(match[2]))) throw new Error("Expected editor=run for each web build");
    const id = match[1] as Editor;
    if (result.has(id)) throw new Error(`Two picture builds for ${id}`);
    result.set(id, Number(match[2]));
  }
  return result;
}

export function previewFile(text: string, editor: Editor, run: number, logs: string): string {
  const matches = [...logs.matchAll(/^\S+Z MOSS-DIGESTS (\{[^\r\n]+\})\r?$/gm)];
  if (matches.length !== 1) throw new Error(`Expected one digest list in ${editor}'s web job`);
  const files = JSON.parse(matches[0]![1]!) as Record<string, string>;
  if (!Object.hasOwn(files, "moss-editor.json")) throw new Error("Missing editor metadata");
  const into = `editors/${editor}-web`;
  const decl: CiArtifactDecl = { source: "ci-artifact", workflow: "craft-build.yml", run, artifact: `craft-${editor}-web`, files, into };
  const manifest = JSON.parse(text) as { fetch: { all: { into: string }[] } };
  const dest = manifest.fetch.all.filter(item => item.into === into);
  if (dest.length !== 1) throw new Error(`Couldn't identify the ${editor} web entry`);
  manifest.fetch.all = manifest.fetch.all.map(item => item.into === into ? decl : item);
  const updated = JSON.stringify(manifest, null, 2) + "\n";
  parseBuildFile(updated, editor);
  return updated;
}

if (import.meta.main) {
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo || process.env.GITHUB_ACTIONS !== "true" || process.env.GITHUB_WORKFLOW !== "picture-craft")
    throw new Error("Only the editor picture job selects preview builds");
  const head = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const api = (path: string) => execFileSync("gh", ["api", `repos/${repo}/actions/${path}`], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  for (const [editor, id] of pictureRuns(process.env.PICTURE_BUILDS ?? "")) {
    const run = JSON.parse(api(`runs/${id}`)) as { head_sha: string; path: string; conclusion: string; head_repository?: { full_name: string } };
    if (run.head_sha !== head || run.path !== ".github/workflows/craft-build.yml" ||
        run.head_repository?.full_name !== repo || run.conclusion !== "success")
      throw new Error(`Run ${id} must be a successful Craft build from this checkout`);
    const jobs = JSON.parse(api(`runs/${id}/jobs`)) as { jobs: { id: number; name: string; conclusion: string }[] };
    const web = jobs.jobs.find(j => j.name === "web (Trunk)" && j.conclusion === "success");
    if (!web) throw new Error(`Missing web build in ${id}`);
    const path = join("plugins", plugins[editor], "moss.build.json");
    const updated = previewFile(readFileSync(path, "utf8"), editor, id, api(`jobs/${web.id}/logs`));
    writeFileSync(path, updated);
    console.log(`Picture preview: ${editor} from run ${id} at ${head}`);
  }
}

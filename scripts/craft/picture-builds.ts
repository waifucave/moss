// A picture job can review a web build from this exact commit before it has a permanent release URL.
// The temporary declarations live only in the picture runner's checkout. stage-source-builds still
// verifies the workflow, artifact and every filename and SHA-256 using the normal staging path.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PLACED_EDITORS } from "../acceptance/placed-editors";
import { parseBuildFile, type CiArtifactDecl } from "../release/plugin-staging";
import { digests } from "./digests";
import { pickFiles } from "./stage-web";

/** The editors that come with MOSS, and the ones it fetches from their release when the person asks for them. */
const bundled = {
  figcraft: "creative", gridcraft: "office", vectorcraft: "creative", pdfcraft: "creative", lightcraft: "creative",
} as const;
const fetched = { wordcraft: "office", deckcraft: "office", filmcraft: "media", effectcraft: "media" } as const;
const plugins = { ...bundled, ...fetched };
type Bundled = keyof typeof bundled;
type Fetched = keyof typeof fetched;
type Editor = keyof typeof plugins;
const isFetched = (id: Editor): id is Fetched => Object.hasOwn(fetched, id);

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

/** The plugin's manifest with the build in place of the released one, by a hash and size of its own. */
export function previewDownload(text: string, editor: Fetched, sha256: string, size: number): { text: string; download: unknown } {
  const manifest = JSON.parse(text) as { downloads: Record<string, { sha256: string; size: number }> };
  const download = manifest.downloads[editor];
  if (download === undefined) throw new Error(`Missing ${editor}'s download`);
  Object.assign(download, { sha256, size });
  return { text: JSON.stringify(manifest, null, 2) + "\n", download };
}

/** The plugin's list of editors with the build's own file names. */
export function previewNames(text: string, editor: Fetched, names: { glue: string; wasm: string }, size: number): string {
  const at = text.indexOf(`id: "${editor}"`);
  if (at < 0) throw new Error(`Missing ${editor} in the plugin's editors`);
  let row = text.slice(at);
  for (const [from, to] of [[/size: \d+/, `size: ${size}`], [/glue: "[^"]+"/, `glue: "${names.glue}"`], [/wasm: "[^"]+"/, `wasm: "${names.wasm}"`]] as const) {
    if (!from.test(row)) throw new Error(`Missing ${from} for ${editor}`);
    row = row.replace(from, to);
  }
  return text.slice(0, at) + row;
}

export function previewFile(text: string, editor: Bundled, run: number, logs: string): string {
  const files = digestList(editor, logs);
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
    if (isFetched(editor)) {
      // The build itself, checked against its job's list, for the run to put in its fresh home.
      const root = join(process.env.RUNNER_TEMP!, "placed-editors");
      const dir = join(root, plugins[editor], editor);
      mkdirSync(dir, { recursive: true });
      execFileSync("gh", ["run", "download", String(id), "-R", repo, "-n", `craft-${editor}-web`, "-D", dir], { stdio: "inherit" });
      const list = JSON.stringify(digestList(editor, await buildDigests(repo, web.id)));
      if (JSON.stringify(digests(dir)) !== list) throw new Error(`${editor}'s build is not the one its job listed`);
      const names = readdirSync(dir);
      const size = names.reduce((all, name) => all + statSync(join(dir, name)).size, 0);
      const manifestPath = join("plugins", plugins[editor], "moss.json");
      const preview = previewDownload(readFileSync(manifestPath, "utf8"), editor, createHash("sha256").update(list).digest("hex"), size);
      writeFileSync(manifestPath, preview.text);
      writeFileSync(`${dir}.json`, JSON.stringify(preview.download));
      const apps = join("plugins", plugins[editor], "shared", "apps.ts");
      writeFileSync(apps, previewNames(readFileSync(apps, "utf8"), editor, pickFiles(editor, names), size));
      if (process.env.GITHUB_ENV !== undefined) appendFileSync(process.env.GITHUB_ENV, `${PLACED_EDITORS}=${root}\n`);
      console.log(`Picture preview: ${editor} from run ${id} at ${head}, placed in the run's home`);
      continue;
    }
    const path = join("plugins", plugins[editor], "moss.build.json");
    const updated = previewFile(readFileSync(path, "utf8"), editor, id, await buildDigests(repo, web.id));
    writeFileSync(path, updated);
    console.log(`Picture preview: ${editor} from run ${id} at ${head}`);
  }
}

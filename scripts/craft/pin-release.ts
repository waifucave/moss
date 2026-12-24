// Pins a published release of MOSS's Craft builds (github.com/waifucave/moss-craft) into the plugins' build files, with
// nothing typed by hand and no build downloaded here: everything is read through GitHub's API.
//   - The release's SHA256SUMS (a text file) is fetched and checked against the SHA-256 GitHub records for it.
//   - Every file SHA256SUMS names is in the release, not empty, and GitHub's own SHA-256 of it is the one SHA256SUMS gives.
//   - Every such file has build provenance: an attestation GitHub keeps for that SHA-256, an SLSA provenance statement whose
//     subjects include it and whose workflow is the repository's release workflow at that tag.
// Then each Craft entry of a plugin's moss.build.json becomes a `url` + `sha256` fetch of the matching release file. MOSS's
// release staging checks each file against that hash again when it fetches it. An editor a person downloads (the `downloads` of
// a plugin's moss.json) gets the release file's address, SHA-256 and size there, in the plugin's list of apps and in its test,
// and the list the names its program files have in that build.
//
//   bun scripts/craft/pin-release.ts --tag <tag> [--editors pdfcraft,wordcraft] [--repo waifucave/moss-craft] [--write]
//
// Without --editors every editor is pinned to the release; an editor left out stays on the release it has.
//
// Without --write it prints what it would change and writes nothing.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assetNames, versionOf, type Target } from "./package-release";
import { readPins, ROOT } from "./prepare";
import { listEntries } from "../../packages/core/src/browser/headless/unzip";

export const DEFAULT_REPO = "waifucave/moss-craft";
export const RELEASE_WORKFLOW = ".github/workflows/release.yml";

export interface ReleaseAsset { name: string; size: number; url: string; digest?: string }

/** `SHA256SUMS` read back: file name -> hash. A malformed line is an error, never skipped. */
export function parseSums(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    const m = /^([0-9a-f]{64}) [ *](\S+)$/.exec(line);
    if (m === null) throw new Error(`SHA256SUMS: not a "<sha256>  <name>" line: ${JSON.stringify(line.slice(0, 120))}`);
    if (out.has(m[2]!)) throw new Error(`SHA256SUMS names ${m[2]} twice`);
    out.set(m[2]!, m[1]!);
  }
  return out;
}

/** What is wrong with an attestation's statement (an in-toto statement, decoded from its DSSE envelope) as the provenance of the
 *  file with SHA-256 `sha` made by `repo`'s release workflow at `tag`; undefined when nothing is. */
export function provenanceProblem(statement: unknown, sha: string, repo: string, tag: string): string | undefined {
  const s = statement as { predicateType?: unknown; subject?: { digest?: { sha256?: unknown } }[]; predicate?: { buildDefinition?: { externalParameters?: { workflow?: { repository?: unknown; path?: unknown; ref?: unknown } } } } };
  if (s?.predicateType !== "https://slsa.dev/provenance/v1") return `not an SLSA provenance statement (${String(s?.predicateType)})`;
  if (!(s.subject ?? []).some((x) => x.digest?.sha256 === sha)) return "its subjects do not include this file's SHA-256";
  const w = s.predicate?.buildDefinition?.externalParameters?.workflow;
  const want = { repository: `https://github.com/${repo}`, path: RELEASE_WORKFLOW, ref: `refs/tags/${tag}` };
  if (w?.repository !== want.repository || w?.path !== want.path || w?.ref !== want.ref) return `made by ${String(w?.repository)} ${String(w?.path)} at ${String(w?.ref)}, not ${want.repository} ${want.path} at ${want.ref}`;
  return undefined;
}

/** A Craft entry of a build file: the editor and target it is for, from its CI artifact name or its release file name. */
export function craftEntryOf(entry: Record<string, unknown>, editors: readonly string[]): { editor: string; target: Target } | undefined {
  const name = typeof entry.artifact === "string" ? entry.artifact.replace(/^craft-/, "") : typeof entry.url === "string" ? (entry.url.split("/").at(-1) ?? "").replace(/\.zip$/, "") : "";
  for (const editor of editors) {
    if (!name.startsWith(`${editor}-`)) continue;
    const rest = name.slice(editor.length + 1).replace(/^\d+\.\d+\.\d+[^-]*-/, "");
    if (["web", "darwin-arm64", "windows-x64", "linux-x64", "linux-arm64"].includes(rest)) return { editor, target: rest as Target };
  }
  return undefined;
}

/** The url fetch that replaces a Craft entry: the release file's URL and SHA-256, unpacked as it is into the same folder,
 *  with the entry's programs kept. */
export function pinnedEntry(entry: Record<string, unknown>, url: string, sha256: string): Record<string, unknown> {
  return {
    url,
    sha256,
    format: "zip",
    strip: 0,
    into: entry.into,
    ...(entry.executables !== undefined ? { executables: entry.executables } : {}),
  };
}

/** Every Craft entry of one build file pinned to the release; what changed, one line each. Throws when the release lacks a
 *  file an entry needs, or its sums don't name it, or its size is 0. */
export function pinBuildFile(
  build: { fetch: Record<string, Record<string, unknown>[]> },
  o: { editors: Record<string, { tag: string }>; assets: readonly ReleaseAsset[]; sums: Map<string, string> },
): string[] {
  const changes: string[] = [];
  for (const [key, entries] of Object.entries(build.fetch)) {
    entries.forEach((entry, i) => {
      const c = craftEntryOf(entry, Object.keys(o.editors));
      if (c === undefined) return;
      const file = assetNames(c.editor, versionOf(o.editors[c.editor]!.tag), c.target).zip;
      const asset = o.assets.find((a) => a.name === file);
      if (asset === undefined) throw new Error(`fetch.${key}[${i}]: the release has no ${file}`);
      if (!(asset.size > 0)) throw new Error(`fetch.${key}[${i}]: ${file} is empty in the release`);
      const sha = o.sums.get(file);
      if (sha === undefined) throw new Error(`fetch.${key}[${i}]: SHA256SUMS does not name ${file}`);
      const next = pinnedEntry(entry, asset.url, sha);
      if (JSON.stringify(next) !== JSON.stringify(entry)) changes.push(`fetch.${key}[${i}] -> ${file} (${asset.size} bytes, sha256 ${sha})`);
      entries[i] = next;
    });
  }
  return changes;
}

export interface Download { url: string; sha256: string; size: number }

/** The name, without its ending, that the program file of a web build of `editor` has among the build's files. */
export function programIn(editor: string, files: readonly string[]): string {
  const found = files.filter((f) => new RegExp(`^${editor}(-web-[0-9a-f]+|_web)\\.js$`).test(f));
  if (found.length !== 1) throw new Error(`${editor}: the build has ${found.length === 0 ? "no program file" : found.join(", ")}`);
  return found[0]!.slice(0, -".js".length);
}

/** A plugin's texts that name one editor's download, with the new one in place of the old. Throws when one still names the old one. */
export function pinDownload<T extends Record<string, string>>(texts: T, editor: string, was: Download, now: Download & { program: string }): T {
  const folder = (url: string) => url.slice(0, url.lastIndexOf("/") + 1);
  const grouped = (n: number) => n.toLocaleString("en-US");
  const program = new RegExp(`(?<![\\w-])${editor}(-web-[0-9a-f]+|_web)(?=(_bg\\.wasm|\\.js)")`, "g");
  const out = Object.fromEntries(Object.entries(texts).map(([name, text]) => [name, text
    .replaceAll(was.url, now.url)
    // A plugin's test writes the address with the app's own id.
    .replaceAll(`${folder(was.url)}\${app.id}`, `${folder(now.url)}\${app.id}`)
    .replaceAll(was.sha256, now.sha256)
    .replace(new RegExp(`(?<![\\d,])(${was.size}|${grouped(was.size)})(?![\\d,]\\d)`, "g"), (n) => (n.includes(",") ? grouped(now.size) : String(now.size)))
    .replace(program, now.program)])) as T;
  for (const [name, text] of Object.entries(out)) if ((was.sha256 !== now.sha256 && text.includes(was.sha256)) || (was.url !== now.url && text.includes(was.url))) throw new Error(`${name} still names ${editor}'s old download`);
  return out;
}

/** The files in a release's zip, from the list at its end: only that end is fetched. */
async function filesIn(asset: ReleaseAsset): Promise<string[]> {
  const from = Math.max(0, asset.size - 512 * 1024);
  const r = await fetch(asset.url, { headers: { Range: `bytes=${from}-${asset.size - 1}` } });
  const end = new Uint8Array(await r.arrayBuffer());
  if (!r.ok || end.length !== (r.status === 206 ? asset.size - from : asset.size)) throw new Error(`${asset.name}: HTTP ${r.status}, ${end.length} bytes`);
  const zip = new Uint8Array(asset.size);
  zip.set(end, asset.size - end.length);
  return listEntries(zip).filter((e) => !e.isDir).map((e) => e.name);
}

function gh(args: string[]): string {
  const r = Bun.spawnSync(["gh", ...args], { stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`gh ${args.join(" ")} exited ${r.exitCode}: ${r.stderr.toString().slice(0, 600)}`);
  return r.stdout.toString();
}

async function bytesOf(url: string): Promise<Uint8Array> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
}

async function main(argv: string[]): Promise<void> {
  const flag = (n: string): string | undefined => {
    const i = argv.indexOf(n);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const tag = flag("--tag") ?? (() => { throw new Error("--tag is required"); })();
  const repo = flag("--repo") ?? DEFAULT_REPO;
  const write = argv.includes("--write");
  const release = JSON.parse(gh(["api", `repos/${repo}/releases/tags/${tag}`])) as { draft: boolean; assets: { name: string; size: number; browser_download_url: string; digest?: string | null }[] };
  if (release.draft) throw new Error(`${repo} ${tag} is a draft`);
  const assets: ReleaseAsset[] = release.assets.map((a) => ({ name: a.name, size: a.size, url: a.browser_download_url, ...(a.digest ? { digest: a.digest } : {}) }));
  const sumsAsset = assets.find((a) => a.name === "SHA256SUMS") ?? (() => { throw new Error(`${repo} ${tag} has no SHA256SUMS`); })();
  const sumsBytes = await bytesOf(sumsAsset.url);
  const sumsSha = createHash("sha256").update(sumsBytes).digest("hex");
  if (sumsBytes.byteLength !== sumsAsset.size || sumsAsset.digest !== `sha256:${sumsSha}`) throw new Error(`SHA256SUMS: ${sumsBytes.byteLength} bytes, sha256 ${sumsSha}; the release says ${sumsAsset.size} bytes, ${sumsAsset.digest ?? "no digest"}`);
  const sums = parseSums(new TextDecoder().decode(sumsBytes));
  for (const [name, sha] of sums) {
    const asset = assets.find((a) => a.name === name) ?? (() => { throw new Error(`SHA256SUMS names ${name}, which the release lacks`); })();
    if (!(asset.size > 0)) throw new Error(`${name} is empty in the release`);
    if (asset.digest !== `sha256:${sha}`) throw new Error(`${name}: GitHub records ${asset.digest ?? "no digest"}, SHA256SUMS says sha256:${sha}`);
    const found = JSON.parse(gh(["api", `repos/${repo}/attestations/sha256:${sha}`])) as { attestations?: { bundle?: { dsseEnvelope?: { payload?: string } } }[] };
    const why: string[] = [];
    const ok = (found.attestations ?? []).some((a) => {
      let statement: unknown;
      try { statement = JSON.parse(Buffer.from(a.bundle?.dsseEnvelope?.payload ?? "", "base64").toString("utf8")); } catch { why.push("an unreadable statement"); return false; }
      const p = provenanceProblem(statement, sha, repo, tag);
      if (p !== undefined) why.push(p);
      return p === undefined;
    });
    if (!ok) throw new Error(`${name}: no build provenance from ${repo}'s release workflow at ${tag}${why.length > 0 ? ` (${why.join("; ")})` : " (no attestation)"}`);
    console.log(`[pin] ${name}: ${asset.size} bytes, sha256 ${sha} (GitHub's and SHA256SUMS' agree), provenance: ${repo} ${RELEASE_WORKFLOW} at ${tag}`);
  }
  const all = readPins().editors;
  const asked = flag("--editors")?.split(",").map((s) => s.trim()).filter(Boolean) ?? Object.keys(all);
  const unknown = asked.filter((e) => !(e in all));
  if (unknown.length > 0) throw new Error(`no editor ${unknown.join(", ")}; there are ${Object.keys(all).join(", ")}`);
  const editors = Object.fromEntries(Object.entries(all).filter(([e]) => asked.includes(e)));
  const plugins = join(ROOT, "plugins");
  let changed = 0;
  for (const p of readdirSync(plugins).sort()) {
    const manifest = join(plugins, p, "moss.json");
    const downloads = existsSync(manifest) ? (JSON.parse(readFileSync(manifest, "utf8")) as { downloads?: Record<string, Download> }).downloads ?? {} : {};
    for (const editor of Object.keys(editors).filter((e) => downloads[e]?.url.includes(`github.com/${repo}/releases/download/`))) {
      const file = assetNames(editor, versionOf(editors[editor]!.tag), "web").zip;
      const asset = assets.find((a) => a.name === file) ?? (() => { throw new Error(`the release has no ${file}`); })();
      const names = ["moss.json", "shared/apps.ts", "test/manifest.test.ts"];
      const texts = Object.fromEntries(names.map((n) => [n, readFileSync(join(plugins, p, n), "utf8")]));
      const next = pinDownload(texts, editor, downloads[editor]!, { url: asset.url, sha256: sums.get(file)!, size: asset.size, program: programIn(editor, await filesIn(asset)) });
      const touched = names.filter((n) => next[n] !== texts[n]);
      if (touched.length === 0) continue;
      console.log(`[pin] plugins/${p}: ${editor}'s download -> ${file} (${touched.join(", ")})`);
      if (write) for (const n of touched) writeFileSync(join(plugins, p, n), next[n]!);
      changed += 1;
    }
    const path = join(plugins, p, "moss.build.json");
    if (!existsSync(path)) continue;
    const build = JSON.parse(readFileSync(path, "utf8")) as { fetch?: Record<string, Record<string, unknown>[]> };
    if (build.fetch === undefined) continue;
    const changes = pinBuildFile(build as { fetch: Record<string, Record<string, unknown>[]> }, { editors, assets, sums });
    for (const c of changes) console.log(`[pin] plugins/${p}/moss.build.json ${c}`);
    if (changes.length > 0 && write) writeFileSync(path, `${JSON.stringify(build, null, 2)}\n`);
    changed += changes.length;
  }
  console.log(`[pin] ${changed} entr${changed === 1 ? "y" : "ies"} ${write ? "written" : "would change (run with --write to write them)"}`);
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2));
  } catch (e) {
    console.error(`[pin] ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}

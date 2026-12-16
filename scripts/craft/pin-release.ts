// Pins a published release of MOSS's Craft builds (github.com/waifucave/moss-craft) into the plugins' build files, with
// nothing typed by hand: the release's SHA256SUMS and asset sizes are read through GitHub's API, every file's build
// provenance is checked (each file is fetched from the release and handed to `gh attestation verify`, which checks its
// signature and that the repository's release workflow at that tag made it), and each Craft entry of a plugin's
// moss.build.json becomes a `url` + `sha256` fetch of the matching release file.
//
//   bun scripts/craft/pin-release.ts --tag <tag> [--repo waifucave/moss-craft] [--write]
//
// Without --write it prints what it would change and writes nothing.
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assetNames, versionOf, type Target } from "./package-release";
import { readPins, ROOT } from "./prepare";

export const DEFAULT_REPO = "waifucave/moss-craft";
export const RELEASE_WORKFLOW = ".github/workflows/release.yml";

export interface ReleaseAsset { name: string; size: number; url: string }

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
  const release = JSON.parse(gh(["api", `repos/${repo}/releases/tags/${tag}`])) as { draft: boolean; assets: { name: string; size: number; browser_download_url: string }[] };
  if (release.draft) throw new Error(`${repo} ${tag} is a draft`);
  const assets: ReleaseAsset[] = release.assets.map((a) => ({ name: a.name, size: a.size, url: a.browser_download_url }));
  const sumsAsset = assets.find((a) => a.name === "SHA256SUMS") ?? (() => { throw new Error(`${repo} ${tag} has no SHA256SUMS`); })();
  const sums = parseSums(new TextDecoder().decode(await bytesOf(sumsAsset.url)));
  // Every file the sums name is in the release at the size GitHub reports, has that hash, and carries the workflow's provenance.
  const dir = mkdtempSync(join(tmpdir(), "moss-craft-pin-"));
  try {
    for (const [name, sha] of sums) {
      const asset = assets.find((a) => a.name === name) ?? (() => { throw new Error(`SHA256SUMS names ${name}, which the release lacks`); })();
      const bytes = await bytesOf(asset.url);
      if (bytes.byteLength !== asset.size) throw new Error(`${name}: ${bytes.byteLength} bytes, the release says ${asset.size}`);
      const got = createHash("sha256").update(bytes).digest("hex");
      if (got !== sha) throw new Error(`${name}: sha256 ${got}, SHA256SUMS says ${sha}`);
      const file = join(dir, name);
      writeFileSync(file, bytes);
      gh(["attestation", "verify", file, "--repo", repo, "--signer-workflow", `${repo}/${RELEASE_WORKFLOW}`, "--source-ref", `refs/tags/${tag}`]);
      console.log(`[pin] ${name}: ${asset.size} bytes, sha256 ${sha}, provenance: ${repo}'s release workflow at ${tag}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const pins = readPins();
  const plugins = join(ROOT, "plugins");
  let changed = 0;
  for (const p of readdirSync(plugins).sort()) {
    const path = join(plugins, p, "moss.build.json");
    if (!existsSync(path)) continue;
    const build = JSON.parse(readFileSync(path, "utf8")) as { fetch?: Record<string, Record<string, unknown>[]> };
    if (build.fetch === undefined) continue;
    const changes = pinBuildFile(build as { fetch: Record<string, Record<string, unknown>[]> }, { editors: pins.editors, assets, sums });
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

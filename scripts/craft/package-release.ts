// The files of a release of MOSS's Craft builds (vendor/craft/release/release.yml), from the build jobs' folders: one zip per
// build (`<editor>-<version>-<target>.zip`, the folder's files at its root), each build's third-party notices beside it as a
// file of its own, and `SHA256SUMS` over all of them. Runs on the release runner; nothing here builds or uploads.
//
//   bun scripts/craft/package-release.ts --in <folder of craft-<editor>-<target> folders> --out <release files folder>
//
// The zips are made the same way each time (files sorted, one fixed time on every entry, no extra fields), so the same
// build folders give the same zip bytes. Whether the build folders themselves come out the same is the builds' business.
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readPins } from "./prepare";

/** The build folders a release packs: `craft-<editor>-<target>`. */
export const TARGETS = ["web", "darwin-arm64", "windows-x64", "linux-x64", "linux-arm64"] as const;
export type Target = (typeof TARGETS)[number];

/** A build folder's name split into its editor and target; undefined for anything else. */
export function buildOf(folder: string, editors: readonly string[]): { editor: string; target: Target } | undefined {
  for (const editor of editors) {
    const prefix = `craft-${editor}-`;
    if (!folder.startsWith(prefix)) continue;
    const target = folder.slice(prefix.length);
    if ((TARGETS as readonly string[]).includes(target)) return { editor, target: target as Target };
  }
  return undefined;
}

/** The release file names of one build: its zip and its notices file. */
export function assetNames(editor: string, version: string, target: Target): { zip: string; notices: string } {
  const base = `${editor}-${version}-${target}`;
  return { zip: `${base}.zip`, notices: `${base}-NOTICE-THIRD-PARTY.txt` };
}

/** The editor's version as its pin's tag says it (v0.20.0 -> 0.20.0). */
export const versionOf = (tag: string): string => tag.replace(/^v/, "");

/** `SHA256SUMS` in the form `sha256sum --check` reads: one `<hash>  <name>` line per file, sorted by name. */
export function sha256sums(files: Record<string, string>): string {
  return `${Object.keys(files)
    .sort()
    .map((name) => `${files[name]}  ${name}`)
    .join("\n")}\n`;
}

/** The system a release file is for, as the release list says it. */
export function systemOf(target: Target): string {
  return target === "web" ? "any (the browser build every system's MOSS loads)" : target;
}

function files(dir: string, rel = ""): string[] {
  const out: string[] = [];
  for (const name of readdirSync(join(dir, rel)).sort()) {
    const r = rel === "" ? name : `${rel}/${name}`;
    if (statSync(join(dir, r)).isDirectory()) out.push(...files(dir, r));
    else out.push(r);
  }
  return out;
}

function run(cmd: string[], cwd: string, stdin?: string): void {
  const r = Bun.spawnSync(cmd, { cwd, stdin: stdin === undefined ? "ignore" : new TextEncoder().encode(stdin), stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`${cmd.join(" ")} exited ${r.exitCode}: ${r.stderr.toString().slice(0, 1000)}`);
}

const sha256 = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex");

/** One build folder as a zip: its command-line program made executable, every entry at one fixed time, sorted, no extras. */
function zipFolder(dir: string, editor: string, target: Target, out: string): void {
  if (target !== "web" && target !== "windows-x64") {
    const exe = join(dir, `${editor}-cli`);
    if (!existsSync(exe)) throw new Error(`${dir} has no ${editor}-cli`);
    chmodSync(exe, 0o755);
  }
  const list = files(dir);
  const fixed = new Date("1980-01-02T00:00:00Z");
  for (const f of list) utimesSync(join(dir, f), fixed, fixed);
  run(["zip", "-X", "-9", "-q", out, "-@"], dir, `${list.join("\n")}\n`);
}

function main(argv: string[]): void {
  const flag = (n: string): string => {
    const i = argv.indexOf(n);
    const v = i >= 0 ? argv[i + 1] : undefined;
    if (v === undefined) throw new Error(`${n} is required`);
    return v;
  };
  const input = flag("--in");
  const out = flag("--out");
  mkdirSync(out, { recursive: true });
  const pins = readPins();
  const editors = Object.keys(pins.editors);
  const sums: Record<string, string> = {};
  const list: { name: string; size: number; sha256: string; system: string }[] = [];
  for (const folder of readdirSync(input).sort()) {
    const b = buildOf(folder, editors);
    if (b === undefined) {
      console.log(`[package] left out ${folder}`);
      continue;
    }
    const dir = join(input, folder);
    const names = assetNames(b.editor, versionOf(pins.editors[b.editor]!.tag), b.target);
    const notices = join(dir, "NOTICE-THIRD-PARTY.txt");
    if (!existsSync(notices)) throw new Error(`${folder} has no NOTICE-THIRD-PARTY.txt`);
    zipFolder(dir, b.editor, b.target, join(out, names.zip));
    copyFileSync(notices, join(out, names.notices));
    for (const n of [names.zip, names.notices]) {
      sums[n] = sha256(join(out, n));
      list.push({ name: n, size: statSync(join(out, n)).size, sha256: sums[n]!, system: systemOf(b.target) });
    }
  }
  if (list.length === 0) throw new Error(`no build folders in ${input}`);
  writeFileSync(join(out, "SHA256SUMS"), sha256sums(sums));
  for (const x of list) console.log(`${x.name}\t${x.size}\t${x.sha256}\t${x.system}`);
  console.log(`MOSS-RELEASE-LIST ${JSON.stringify(list)}`);
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(`[package] ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}

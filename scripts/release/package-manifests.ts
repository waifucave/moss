/**
 * Writes a release's Homebrew tap and winget-pkgs folders, ready for the owner to push or open a pull request from. Nothing is
 * downloaded, pushed or submitted: it reads the release's own files from a local folder (or a checksum listing) and writes `--out`.
 *
 *   bun scripts/release/package-manifests.ts --version 1.111.1 --release-date 2026-12-12 --from <folder> --out <dir>
 *   bun scripts/release/package-manifests.ts --version 1.111.1 --release-date 2026-12-12 --sums <listing> --out <dir>
 *   bun scripts/release/package-manifests.ts --version 0.0.1 --placeholder --out <dir>      (CI's check: made-up checksums)
 *
 * `--from` is a folder holding the release's files by their table names (`MOSS-<v>.dmg`, `MOSS-Code-Setup-<v>.exe`, ...); it may be
 * given more than once, or several folders joined with commas. `--sums` is a listing in `shasum -a 256` form, one `<sha256>  <file name>` per line.
 *
 * Writes, under `--out`:
 *   tap/Casks/moss.rb, tap/Casks/moss-code.rb, tap/README.md
 *   winget-pkgs/manifests/w/waifucave/MOSS/<version>/waifucave.MOSS.{yaml,installer.yaml,locale.en-US.yaml}
 *   winget-pkgs/manifests/w/waifucave/MOSSCode/<version>/waifucave.MOSSCode.{...}
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { WINGET_PACKAGE } from "../winget";
import { APP_KEYS } from "./artifacts";
import { caskDmg, CASKS, renderPackageManagers, wingetExe } from "./package-managers";

const ROOT = join(import.meta.dir, "..", "..");

/** A `shasum -a 256` listing as name -> lower-case sha256. A malformed line is an error, never skipped. */
export function parseSums(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const [i, raw] of text.split("\n").entries()) {
    const line = raw.trim();
    if (line === "") continue;
    const m = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line);
    if (m === null) throw new Error(`sums: line ${i + 1} is not "<sha256>  <file name>"`);
    out.set(m[2]!.split("/").pop()!, m[1]!.toLowerCase());
  }
  return out;
}

/** The checksum lookup over a listing: an installer the listing lacks is an error. */
export function shaFromSums(sums: ReadonlyMap<string, string>): (name: string) => string {
  return (name) => {
    const sha = sums.get(name);
    if (sha === undefined) throw new Error(`no checksum for ${name} in the listing`);
    return sha;
  };
}

/** The checksum lookup over local folders: the file of that name in the first folder that has it, hashed here. */
export function shaFromFolders(folders: readonly string[]): (name: string) => string {
  return (name) => {
    const dir = folders.find((d) => existsSync(join(d, name)));
    if (dir === undefined) throw new Error(`${name} is not in ${folders.join(", ")}`);
    return createHash("sha256").update(readFileSync(join(dir, name))).digest("hex");
  };
}

/** Made-up but stable checksums for CI's format checks (never a release's). */
export const placeholderSha = (name: string): string => createHash("sha256").update(`placeholder:${name}`).digest("hex");

/** The files of the tap and winget-pkgs folders, by path relative to `--out`. Pure but for reading the templates and the tap README. */
export function packageManifestFiles(root: string, version: string, releaseDate: string, shaOf: (name: string) => string): Record<string, string> {
  const rendered = renderPackageManagers(root, version, releaseDate, shaOf);
  const out: Record<string, string> = {};
  for (const app of APP_KEYS) out[`tap/Casks/${CASKS[app].token}.rb`] = rendered[`casks/${CASKS[app].token}.rb`]!;
  out["tap/README.md"] = readFileSync(join(root, "packaging", "tap", "README.md"), "utf8");
  for (const app of APP_KEYS) {
    const id = WINGET_PACKAGE[app];
    const [publisher, name] = id.split(".") as [string, string];
    const prefix = `winget/${id}.`;
    for (const [path, text] of Object.entries(rendered)) {
      if (path.startsWith(prefix)) out[`winget-pkgs/manifests/${publisher[0]!.toLowerCase()}/${publisher}/${name}/${version}/${path.slice("winget/".length)}`] = text;
    }
  }
  return out;
}

/** Writes them under `outDir`, which must not exist yet or be empty: a half-old folder is never mixed with a new release. */
export function writePackageManifests(outDir: string, files: Record<string, string>): string[] {
  if (existsSync(outDir) && readdirSync(outDir).length > 0) throw new Error(`${outDir} is not empty: pick a new folder`);
  const written: string[] = [];
  for (const [rel, text] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b))) {
    const path = join(outDir, rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    written.push(rel);
  }
  return written;
}

/** The release files the checksums are of, per app (what the listing or folder has to hold). */
export function neededFiles(version: string): string[] {
  return APP_KEYS.flatMap((app) => [caskDmg(version, app), wingetExe(version, app)]);
}

const USAGE = "usage: package-manifests.ts --version N.N.N --release-date YYYY-MM-DD (--from <folder>... | --sums <listing>) --out <dir>\n       package-manifests.ts --version N.N.N --placeholder --out <dir>";

/** What is wrong with the release's version or date (an empty list when both are fine). The version is the repo's own format (`#.###.#`). */
export function inputProblems(version: string, releaseDate: string | undefined): string[] {
  const out: string[] = [];
  if (!/^\d+\.\d{3}\.\d$/.test(version)) out.push(`--version ${JSON.stringify(version)} is not #.###.# (the repo's version format)`);
  if (releaseDate !== undefined) {
    const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(releaseDate);
    const real = d !== null && new Date(Date.UTC(+d[1]!, +d[2]! - 1, +d[3]!)).toISOString().startsWith(releaseDate);
    if (!real) out.push(`--release-date ${JSON.stringify(releaseDate)} is not a real YYYY-MM-DD date`);
  }
  return out;
}

/** The script's whole behaviour for an argv; returns the exit code. */
export function run(argv: readonly string[], log: (line: string) => void, err: (line: string) => void, root = ROOT): number {
  const folders: string[] = [];
  let version: string | undefined, date: string | undefined, sums: string | undefined, out: string | undefined, placeholder = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!, next = argv[i + 1];
    const value = (): string | undefined => (next !== undefined && !next.startsWith("--") ? (i++, next) : undefined);
    if (a === "--version") version = value();
    else if (a === "--release-date") date = value();
    else if (a === "--sums") sums = value();
    else if (a === "--out") out = value();
    else if (a === "--from") { const v = value(); if (v !== undefined) folders.push(...v.split(",").filter((d) => d !== "").map((d) => resolve(d))); }
    else if (a === "--placeholder") placeholder = true;
    else { err(`unknown argument ${a}\n${USAGE}`); return 1; }
  }
  const sources = (folders.length > 0 ? 1 : 0) + (sums !== undefined ? 1 : 0) + (placeholder ? 1 : 0);
  if (version === undefined || out === undefined || sources !== 1 || (!placeholder && date === undefined)) { err(USAGE); return 1; }
  const problems = inputProblems(version, placeholder ? undefined : date);
  if (problems.length > 0) { err(`package-manifests: ${problems.join("; ")}`); return 1; }
  try {
    const shaOf = placeholder ? placeholderSha : sums !== undefined ? shaFromSums(parseSums(readFileSync(sums, "utf8"))) : shaFromFolders(folders);
    const files = packageManifestFiles(root, version, date ?? "2026-01-01", shaOf);
    const written = writePackageManifests(resolve(out), files);
    log(`wrote ${written.length} files under ${resolve(out)}:\n${written.map((w) => `  ${w}`).join("\n")}`);
    return 0;
  } catch (e) {
    err(`package-manifests: ${(e as Error).message}`);
    return 1;
  }
}

if (import.meta.main) process.exit(run(process.argv.slice(2), console.log, console.error));

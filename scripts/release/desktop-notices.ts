// The licences of the open-source software in both desktop apps, in the app itself: `resources/licenses/` (`Contents/Resources/licenses/` on macOS).
// The release builds make it beside the engine's stage (build.ts, build-packages.ts), from the packages, crates and modules that build used, so it
// can't name another version than the one shipped. Cargo fetches the sources its lock names and the build
// had no need of, and Electron's package its own download.
//
//   bun scripts/release/desktop-notices.ts --target <darwin-arm64|linux-x64|linux-arm64|windows-x64> --out <folder> [--npm-only]
//
// THIRD-PARTY-NOTICES.txt holds, each text once with the names that carry it:
//   - the npm packages our shipped sources import, and what those need in turn (node_modules as installed for this build). By the sources and not by
//     the bundles: it may name a few packages a bundler left out, never miss one that is in;
//   - the Rust crates our own helpers link (`cargo tree` for the target, build tools and macros left out);
//   - on macOS the Go modules of the mount helper, and Go itself;
//   - Bun, which the engine and the plugins' runner are (packaging/licenses/, for the version `.bun-version` names), and the LGPL its JavaScript engine is under.
// Beside it, on macOS: Electron's own licence and Chromium's credits, which electron-builder puts in the app's folder on Windows and Linux alone.
//
// What has its texts elsewhere in the app and isn't named again: the screen helper (moss-screen-THIRD-PARTY-NOTICES.txt beside the engine), the local
// model's engine (local-model/), and each plugin's own programs and editors (its LICENSES, licenses or THIRD-PARTY.md, and the notices in the editors' builds).
//
// A package with no licence file gets the standard text of the licence it names, with its authors. One whose licence can't be told is a problem,
// and the build stops.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { homedir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { SRT_WIN_TAG } from "../../packages/core/src/fence/win-sandbox";
import { linkedCrates } from "./phone-notices";
import { authorsField, authorsFileIn, licenceField, licenceFilesIn, spdxText, TextGroups } from "./screen-notices";

/** The folder in an app's resources, and the stage's under apps/desktop/out (electron-builder.yml's `extraResources`, both apps). */
export const LICENSES_DIR = "licenses";
export const NOTICES_FILE = "THIRD-PARTY-NOTICES.txt";
export const ELECTRON_LICENSE_FILE = "Electron-LICENSE.txt", CHROMIUM_LICENSES_FILE = "Chromium-LICENSES.html";
/** Bun's own licence page and the LGPL it points to, as they are in Bun's repository at the version `.bun-version` names. */
export const BUN_LICENSE = "packaging/licenses/bun-LICENSE.md", LGPL_TEXT = "packaging/licenses/LGPL-2.1.txt";

export type NoticeTarget = "darwin-arm64" | "linux-x64" | "linux-arm64" | "windows-x64";
const TRIPLE: Record<NoticeTarget, string> = { "darwin-arm64": "aarch64-apple-darwin", "linux-x64": "x86_64-unknown-linux-gnu", "linux-arm64": "aarch64-unknown-linux-gnu", "windows-x64": "x86_64-pc-windows-msvc" };

/** Our own Rust programs in an app for `target` (the screen helper carries its own file). */
export function rustPrograms(target: NoticeTarget): string[] {
  return ["native/link-sidecar", ...(target === "darwin-arm64" ? [] : ["native/mount"]), ...(target === "windows-x64" ? ["native/conpty", "native/win-launch", `${SRT_WIN_SOURCE}/vendor/srt-win-src`] : [])];
}
/** The sandbox launcher's source, unpacked by scripts/build-srt-win.ps1 at its pinned commit: Anthropic's sandbox-runtime (Apache-2.0), with MOSS's patches. */
const SRT_WIN_SOURCE = "vendor/srt-win-src";

export interface Part { name: string; version: string; texts: string[]; /** Where its source is, when it says so. */ source?: string; says?: string }

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const textOf = (file: string): string => readFileSync(file, "utf8").replace(/\r\n/g, "\n").trim();

// ---- npm ----

/** Where shipped code is written. Tests, build scripts and galleries are not in the apps. */
const SHIPPED = /^(packages\/(?!test-harness\/)[^/]+|apps\/(desktop|moss)|plugins|services\/shared)\/.*\.(ts|tsx|mts|js|mjs|jsx|css)$/;
const NOT_SHIPPED = /(^|\/)(tests?|scripts|mock|gallery|examples|templates|__tests__|fixtures|conformance)\/|\.test\.[a-z]+$|\.d\.ts$|(^|\/)(bunfig|tsconfig)[^/]*$/;

export const isShippedSource = (path: string): boolean => SHIPPED.test(path) && !NOT_SHIPPED.test(path);

/** The npm packages a source names in an import, an export, a `require` or a stylesheet's `@import`. A type-only import brings no code. */
export function importedPackages(source: string): string[] {
  const out = new Set<string>();
  for (const m of source.matchAll(/(?:^|[^\w.])(?:(?:import|export)\s+(?!type\b)(?:[\w*${}\s,]+?\s+from\s*)?|import\s*\(\s*|require(?:\.resolve)?\s*\(\s*|@import\s+)(["'])([^"'\n]+)\1/g)) {
    const name = /^(@[a-z0-9][\w.-]*\/[\w.-]+|[a-z0-9][\w.-]*)(?:\/|$)/.exec(m[2]!)?.[1];
    if (name !== undefined && !/^(?:node|bun|https?|data):/.test(m[2]!) && name !== "bun" && !builtinModules.includes(name)) out.add(name);
  }
  return [...out].sort(cmp);
}

/** `name` as Node finds it from `from`: the nearest `node_modules` above. */
function packageDir(name: string, from: string): string | undefined {
  for (let dir = from; ; dir = dirname(dir)) {
    const at = join(dir, "node_modules", ...name.split("/"));
    if (existsSync(join(at, "package.json"))) return realpathSync(at);
    if (dirname(dir) === dir) return undefined;
  }
}

interface PackageJson { name?: string; version?: string; license?: string | { type?: string }; licenses?: { type?: string }[]; author?: string | { name?: string }; contributors?: (string | { name?: string })[]; repository?: string | { url?: string }; homepage?: string; dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> }

const person = (p: string | { name?: string } | undefined): string | undefined => (typeof p === "string" ? p.replace(/\s*[<(].*$/, "") : p?.name)?.trim() || undefined;

/** A package's address for its source, as a person can open it. */
export function sourceOf(pkg: Pick<PackageJson, "repository" | "homepage">): string | undefined {
  const raw = (typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url) ?? pkg.homepage;
  if (raw === undefined) return undefined;
  const url = raw.replace(/^git\+/, "").replace(/^(?:git|ssh):\/\/(?:git@)?/, "https://").replace(/^git@([^:]+):/, "https://$1/").replace(/^github:/, "").replace(/\.git$/, "");
  return /^https?:\/\//.test(url) ? url : /^[\w.-]+\/[\w.-]+$/.test(url) ? `https://github.com/${url}` : undefined;
}

/** A package's part: its licence files, or `parent`'s where it is the parent's own build for one system, or the standard text of what its package.json names. */
function npmPart(dir: string, pkg: PackageJson, parent?: Part): Part | undefined {
  const source = sourceOf(pkg), name = pkg.name!, version = pkg.version ?? "", at = { name, version, ...(source === undefined ? {} : { source }) };
  const files = licenceFilesIn(dir);
  if (files.length > 0) return { ...at, texts: files.map((f) => textOf(join(dir, f))) };
  if (parent !== undefined) return { ...at, texts: parent.texts };
  const expression = typeof pkg.license === "string" ? pkg.license : pkg.license?.type ?? pkg.licenses?.map((l) => l.type).filter(Boolean).join(" OR ");
  const holders = [person(pkg.author), ...(pkg.contributors ?? []).map(person)].filter((x): x is string => x !== undefined);
  // A package that names nobody is its project's: the name stands for them.
  const standard = spdxText(expression, holders.length > 0 ? holders : [`the ${name} contributors`]);
  return standard === undefined ? undefined : { ...at, texts: [standard], says: `${expression}, no licence file in the package` };
}

/** Every npm package `sources` (paths in `root`) import, and what those depend on; ours are left out, since their sources are read too. */
export function npmParts(root: string, sources: readonly string[], read: (path: string) => string = (p) => readFileSync(join(root, p), "utf8")): { parts: Part[]; problems: string[] } {
  const problems: string[] = [], parts = new Map<string, Part>(), seen = new Set<string>();
  const ours = (dir: string): boolean => { const r = relative(realpathSync(root), dir); return !r.startsWith("..") && !r.split(sep).includes("node_modules"); };
  const visit = (name: string, from: string, by: string, optional: boolean, parent?: Part): void => {
    // A plugin without packages of its own is given the app's (React, our SDK): the SDK's are those.
    const dir = packageDir(name, from) ?? (optional ? undefined : packageDir(name, join(root, "packages", "plugin-sdk")));
    if (dir === undefined && name.startsWith("@waifucave/moss-")) return;
    if (dir === undefined) { if (!optional) problems.push(`${name}, which ${by} needs, isn't installed`); return; }
    if (seen.has(dir) || ours(dir)) return;
    seen.add(dir);
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as PackageJson;
    const id = `${pkg.name} ${pkg.version}`;
    if (!parts.has(id)) {
      const part = npmPart(dir, pkg, parent);
      if (part === undefined) problems.push(`${id} has no licence file, and what its package.json says (${JSON.stringify(pkg.license ?? pkg.licenses ?? null)}) has no standard text here`);
      else parts.set(id, part);
    }
    for (const d of Object.keys(pkg.dependencies ?? {})) visit(d, dir, id, pkg.optionalDependencies?.[d] !== undefined);
    // `<package>-darwin-arm64` and the like: the package's own program for one system.
    for (const d of Object.keys(pkg.optionalDependencies ?? {})) visit(d, dir, id, true, /(darwin|linux|win32|windows)/.test(d) ? parts.get(id) : undefined);
  };
  for (const path of sources) for (const name of importedPackages(read(path))) visit(name, join(root, dirname(path)), path, false);
  return { parts: [...parts.values()].sort((a, b) => cmp(a.name, b.name) || cmp(a.version, b.version)), problems };
}

// ---- Rust and Go ----

function run(cmd: string, args: string[], cwd: string): string {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`${cmd} ${args.slice(0, 2).join(" ")} in ${cwd}: ${(r.stderr || r.error?.message || "").trim().split("\n").slice(-3).join(" ")}`);
  return r.stdout;
}

/** The crates a program links, from the sources cargo unpacked to build it. */
function rustParts(root: string, target: NoticeTarget): { parts: Part[]; problems: string[] } {
  const registry = join(process.env.CARGO_HOME ?? join(homedir(), ".cargo"), "registry", "src");
  const problems: string[] = [], parts = new Map<string, Part>();
  if (target === "windows-x64") {
    const source = join(root, SRT_WIN_SOURCE), files = existsSync(source) ? licenceFilesIn(source) : [];
    if (files.length === 0) return { parts: [], problems: [`the sandbox launcher's source isn't in ${SRT_WIN_SOURCE} with its licence`] };
    parts.set("sandbox-runtime", { name: "sandbox-runtime", version: SRT_WIN_TAG.replace(/^v/, ""), source: "https://github.com/anthropics/sandbox-runtime", texts: files.map((f) => textOf(join(source, f))), says: "changed by MOSS: vendor/srt-win/patches in its repository" });
  }
  for (const program of rustPrograms(target)) {
    const tree = run("cargo", ["tree", "--locked", "--manifest-path", join(root, program, "Cargo.toml"), "--target", TRIPLE[target], "-e", "normal", "--prefix", "none", "--format", "{p}"], root);
    for (const c of linkedCrates(tree)) {
      const id = `${c.name} ${c.version}`;
      if (parts.has(id)) continue;
      const dir = (existsSync(registry) ? readdirSync(registry) : []).map((i) => join(registry, i, `${c.name}-${c.version}`)).find((d) => existsSync(d));
      if (dir === undefined) { problems.push(`the crate ${id} isn't unpacked in cargo's registry`); continue; }
      const files = [...licenceFilesIn(dir), ...(licenceFilesIn(dir).length === 0 ? [authorsFileIn(dir)].filter((f): f is string => f !== undefined) : [])];
      if (files.length > 0) { parts.set(id, { ...c, texts: files.map((f) => textOf(join(dir, f))) }); continue; }
      const manifest = readFileSync(join(dir, "Cargo.toml"), "utf8"), says = licenceField(manifest), authors = authorsField(manifest);
      const standard = spdxText(says?.replace(/\//g, " OR "), authors.length > 0 ? authors : [`the ${c.name} contributors`]);
      if (standard === undefined) problems.push(`the crate ${id} has no licence file, and its licence (${says ?? "none named"}) has no standard text here`);
      else parts.set(id, { ...c, texts: [standard], says: `${says}, no licence file in the crate` });
    }
  }
  return { parts: [...parts.values()].sort((a, b) => cmp(a.name, b.name) || cmp(a.version, b.version)), problems };
}

/** The modules the macOS mount helper links, and Go's own licence (its runtime and library are in the program). */
function goParts(root: string): { parts: Part[]; problems: string[] } {
  const at = join(root, "native", "mount", "macos"), problems: string[] = [];
  const list = run("go", ["list", "-deps", "-f", "{{with .Module}}{{if not .Main}}{{.Path}}\t{{.Version}}\t{{.Dir}}{{end}}{{end}}", "./..."], at);
  const parts: Part[] = [];
  for (const line of [...new Set(list.split("\n").filter((l) => l.trim() !== ""))].sort(cmp)) {
    const [name, version, dir] = line.split("\t") as [string, string, string];
    const files = existsSync(dir) ? licenceFilesIn(dir) : [];
    if (files.length === 0) problems.push(`the Go module ${name} ${version} has no licence file`);
    else parts.push({ name, version, texts: files.map((f) => textOf(join(dir, f))) });
  }
  const goroot = run("go", ["env", "GOROOT"], at).trim();
  // Homebrew's Go keeps LICENSE a folder above its root.
  const own = [join(goroot, "LICENSE"), join(goroot, "..", "LICENSE")].find((f) => existsSync(f));
  if (own === undefined) problems.push("Go's own LICENSE isn't beside its root");
  else parts.unshift({ name: "Go", version: run("go", ["env", "GOVERSION"], at).trim().replace(/^go/, ""), texts: [textOf(own)] });
  return { parts, problems };
}

// ---- the file ----

const RULE = "=".repeat(78);

export function noticesText(sections: readonly { title: string; parts: readonly Part[] }[], whole: readonly { title: string; text: string }[]): string {
  const out = [
    "THIRD-PARTY NOTICES", "",
    "MOSS and MOSS Code are made with the open-source software below. Both are under the Apache License 2.0 themselves:",
    "https://github.com/waifucave/moss/blob/main/LICENSE. The plugins' own programs and editors, the local model's engine and the screen helper",
    "have their licences beside them in this app. Each text stands here once, with the names it belongs to.", "",
  ];
  const texts = new TextGroups();
  for (const s of sections.filter((x) => x.parts.length > 0)) {
    out.push(RULE, `${s.title} (${s.parts.length})`, RULE, ...s.parts.map((p) => `${p.name} ${p.version}${p.source === undefined ? "" : `, ${p.source}`}${p.says === undefined ? "" : ` (${p.says})`}`), "");
    for (const p of s.parts) for (const t of p.texts) texts.add(`${p.name} ${p.version}`, t);
  }
  for (const w of whole) out.push(RULE, w.title, RULE, "", w.text, "");
  out.push(RULE, "Licence texts", RULE, "");
  for (const g of texts.groups()) out.push(`For: ${g.names.join(", ")}`, "", g.text, "", "-".repeat(78), "");
  return `${out.join("\n").trimEnd()}\n`;
}

/** Where Electron's download is unpacked for apps/desktop: its LICENSE and Chromium's credits lie in it. */
export const electronDist = (root: string): string => join(root, "apps", "desktop", "node_modules", "electron", "dist");

/** `bun install` runs no package's own script, so on a fresh checkout Electron isn't unpacked yet: its package fetches it, checked against the sums it
 *  carries, into the cache electron-builder takes it from a moment later. */
function unpackElectron(root: string): void {
  const pkg = dirname(electronDist(root));
  for (let n = 0; n < 3 && !existsSync(join(pkg, "dist", "LICENSE")); n++) spawnSync(process.execPath, [join(pkg, "install.js")], { cwd: pkg, stdio: "inherit" });
}

/** Makes the folder `out` for `target`; throws with everything that is missing. */
export function makeNotices(root: string, target: NoticeTarget, out: string, o: { npmOnly?: boolean; log?: (line: string) => void } = {}): void {
  const sources = run("git", ["ls-files", "packages", "apps/desktop", "apps/moss", "plugins", "services/shared"], root).split("\n").filter(isShippedSource);
  const npm = npmParts(root, sources);
  const rust = o.npmOnly === true ? { parts: [], problems: [] } : rustParts(root, target);
  const go = o.npmOnly === true || target !== "darwin-arm64" ? { parts: [], problems: [] } : goParts(root);
  const problems = [...npm.problems, ...rust.problems, ...go.problems];
  const bun = readFileSync(join(root, ".bun-version"), "utf8").trim();
  const electron = electronDist(root);
  if (target === "darwin-arm64" && o.npmOnly !== true) unpackElectron(root);
  const electronFiles = target === "darwin-arm64" ? ([["LICENSE", ELECTRON_LICENSE_FILE], ["LICENSES.chromium.html", CHROMIUM_LICENSES_FILE]] as const) : [];
  for (const [from] of electronFiles) if (!existsSync(join(electron, from))) problems.push(`Electron's ${from} isn't in ${relative(root, electron)}`);
  if (problems.length > 0) throw new Error(`the licences: ${problems.join("; ")}`);
  const text = noticesText([
    { title: "JavaScript packages", parts: npm.parts },
    { title: "Rust crates of MOSS's own helpers", parts: rust.parts },
    { title: "Go modules of the folder mount on macOS", parts: go.parts },
  ], [
    { title: `Bun ${bun} (the engine and the plugins' runner are built on it)`, text: textOf(join(root, BUN_LICENSE)) },
    { title: "GNU Lesser General Public License 2.1 (the JavaScript engine in Bun)", text: textOf(join(root, LGPL_TEXT)) },
  ]);
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, NOTICES_FILE), text);
  for (const [from, to] of electronFiles) copyFileSync(join(electron, from), join(out, to));
  o.log?.(`the licences: ${npm.parts.length} JavaScript packages, ${rust.parts.length} crates, ${go.parts.length} Go parts, ${Math.round(Buffer.byteLength(text) / 1024)} KB`);
}

/** What is wrong with an unpacked app's licences (`resources`: the folder that holds `daemon/`). */
export function licencesProblems(resources: string, target: NoticeTarget): string[] {
  const files = target === "darwin-arm64" ? [NOTICES_FILE, ELECTRON_LICENSE_FILE, CHROMIUM_LICENSES_FILE].map((f) => `resources/${LICENSES_DIR}/${f}`)
    : [`resources/${LICENSES_DIR}/${NOTICES_FILE}`, "LICENSE.electron.txt", "LICENSES.chromium.html"];
  return files.filter((f) => { const p = f.startsWith("resources/") ? join(resources, f.slice("resources/".length)) : join(dirname(resources), f); return !existsSync(p) || statSync(p).size === 0; })
    .map((f) => `${f} is missing from the app`);
}

if (import.meta.main) {
  const args = process.argv.slice(2), root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const value = (k: string): string | undefined => { const i = args.indexOf(k); return i < 0 ? undefined : args[i + 1]; };
  const target = value("--target"), out = value("--out");
  if (target === undefined || !(target in TRIPLE) || out === undefined) {
    console.error(`usage: bun scripts/release/desktop-notices.ts --target <${Object.keys(TRIPLE).join("|")}> --out <folder> [--npm-only]`);
    process.exit(2);
  }
  makeNotices(root, target as NoticeTarget, out, { npmOnly: args.includes("--npm-only"), log: (l) => console.log(l) });
}

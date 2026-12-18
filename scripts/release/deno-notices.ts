// The third-party notices file of the deno program the release stages (plugins/moss/moss.build.json, deno v2.9.9): made on CI
// from the sources at the pinned tag, never on a developer's machine, and committed as plugins/moss/licenses/deno-notices.txt,
// which ships in the installer beside the helpers. Deno publishes no such file, and the binary statically links its Rust crates
// and the V8 engine with the libraries V8 carries, so each one's licence text with its copyright lines must travel with it.
//
//   bun scripts/release/deno-notices.ts --deno <deno checkout> --registry <cargo registry src folder> --v8 <rusty_v8 checkout> \
//                                       --spdx <license-list-data checkout> --out <file>
//
// What it reads (text only): Deno's own LICENSE.md and Cargo.lock; for each registry crate of Cargo.lock the licence files at the top
// of the crate's unpacked source (`cargo fetch` put it in the registry folder), and its `license` field when it has none; for V8 every
// licence file of the V8 tree and of the third-party libraries V8 links (a fixed list below), found in a checkout of the `v8`
// crate's repository at the tag Cargo.lock names, with its submodules. Equal texts are printed once, with the crates that carry them.
// Three more parts: the files under the Apple Public Source License 2.0 that V8's partition_alloc carries (named, with where their
// unmodified source is); for the crates that ship no licence file, their `license` field and `authors`; and the standard text of every
// licence those fields name, read from the SPDX licence list's data at a pinned tag (`--spdx`, a checkout of spdx/license-list-data).
// The output depends on nothing but those inputs, so a second run over the same pins gives the same bytes.
// The crates are Cargo.lock's, every platform and every build, so it names a few that a given platform's binary does not link: the
// file is a superset by design.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

/** The five crates under MPL-2.0 (or MPL-2.0+) in deno 2.9.9's Cargo.lock: a binary that links them must say where their source is. */
export const MPL_CRATES = ["cooked-waker", "cssparser", "cssparser-macros", "dtoa-short", "smartstring"] as const;

/** The third-party folders of the `v8` crate's repository whose code V8's static library links (its build files, compilers and
 *  test-only folders are not in it). */
export const V8_LINKED = [
  "v8", "third_party/icu", "third_party/abseil-cpp", "third_party/fp16", "third_party/libc++", "third_party/libc++abi", "third_party/libunwind",
  "third_party/fast_float", "third_party/llvm-libc", "third_party/simdutf", "third_party/highway", "third_party/partition_alloc", "third_party/dragonbox",
] as const;

const LICENCE_FILE = /^(licen[sc]e|copying|unlicense|notice|copyright)([-._].*)?$/i;
/** A source file that happens to be named like a licence file (V8's `copying-phase.cc`). */
const SOURCE_FILE = /\.(c|cc|cpp|h|hh|hpp|rs|js|ts|py|go|mjs|cjs|s|asm)$/i;
/** A folder that is never code a binary links, wherever it is in a tree. */
const SKIPPED_FOLDER = /^(\.git|node_modules|test|tests|testing|fuzz|fuzzer|benchmarks?|examples?|docs?|samples?)$/i;

export interface Crate { name: string; version: string }

/** Cargo.lock's crates that come from a registry. */
export function registryCrates(lock: string): Crate[] {
  const out: Crate[] = [];
  for (const m of lock.matchAll(/\[\[package\]\]\nname = "([^"]+)"\nversion = "([^"]+)"\nsource = "registry\+[^"]+"/g)) out.push({ name: m[1]!, version: m[2]! });
  return out;
}

/** The path of each licence file at the top of `dir` (names only). */
export function licenceFilesIn(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && LICENCE_FILE.test(e.name) && !SOURCE_FILE.test(e.name)).map((e) => e.name).sort();
}

/** Every licence file under `dir`, recursively (symlinks and the folders SKIPPED_FOLDER names are not entered), as paths relative to `dir`. */
export function licenceFilesUnder(dir: string, rel = ""): string[] {
  const out: string[] = [];
  for (const e of readdirSync(join(dir, rel), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const r = rel === "" ? e.name : `${rel}/${e.name}`;
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) { if (!SKIPPED_FOLDER.test(e.name)) out.push(...licenceFilesUnder(dir, r)); continue; }
    if (e.isFile() && LICENCE_FILE.test(e.name) && !SOURCE_FILE.test(e.name)) out.push(r);
  }
  return out;
}

const textOf = (file: string): string => readFileSync(file, "utf8").replace(/\r\n/g, "\n").trim();
const digest = (text: string): string => createHash("sha256").update(text).digest("hex");

/** A set of equal texts, each with the names that carry it. */
export class TextGroups {
  private readonly byDigest = new Map<string, { text: string; names: string[] }>();
  add(name: string, text: string): void {
    const d = digest(text);
    const g = this.byDigest.get(d) ?? { text, names: [] };
    g.names.push(name);
    this.byDigest.set(d, g);
  }
  /** Groups in the order of their first name (a stable file). */
  groups(): { text: string; names: string[] }[] {
    return [...this.byDigest.values()].map((g) => ({ text: g.text, names: [...g.names].sort() })).sort((a, b) => (a.names[0]! < b.names[0]! ? -1 : 1));
  }
}

const RULE = "=".repeat(78);

/** The `license` field of a crate's Cargo.toml, if it has one. */
export function licenceField(manifest: string): string | undefined {
  return /^license\s*=\s*"([^"]+)"/m.exec(manifest)?.[1];
}

/** The `authors` of a crate's Cargo.toml (the copyright holders a crate with no licence file names), as written. */
export function authorsField(manifest: string): string[] {
  const m = /^authors\s*=\s*\[([^\]]*)\]/m.exec(manifest);
  return m === null ? [] : [...m[1]!.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((a) => a[1]!.replace(/\\(.)/g, "$1"));
}

/** The licence and exception identifiers of an SPDX-style `license` field (`MIT/Apache-2.0`, `A OR B WITH C`), sorted, each once. */
export function licenceIds(field: string): string[] {
  return [...new Set(field.split(/\s+(?:OR|AND|WITH)\s+|[\/()]|\s+/).map((x) => x.trim()).filter((x) => x !== "" && !/^(OR|AND|WITH)$/.test(x)))].sort();
}

/** Every folder named `apple_apsl` under `dir` (relative paths): V8's partition_alloc carries a few files under the Apple Public Source License 2.0 there. */
export function apslFolders(dir: string, rel = ""): string[] {
  const out: string[] = [];
  for (const e of readdirSync(join(dir, rel), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (!e.isDirectory() || e.isSymbolicLink() || e.name === ".git") continue;
    const r = rel === "" ? e.name : `${rel}/${e.name}`;
    if (e.name === "apple_apsl") out.push(r); else out.push(...apslFolders(dir, r));
  }
  return out;
}

/** Finds a crate's unpacked source under the registry's source folder(s). */
function crateDir(registry: string, c: Crate): string | undefined {
  for (const idx of readdirSync(registry)) {
    const d = join(registry, idx, `${c.name}-${c.version}`);
    if (existsSync(d) && statSync(d).isDirectory()) return d;
  }
  return undefined;
}

/** What a git checkout says about itself, for the notice of where the unmodified source of V8's files is. */
export interface Revisions { rustyV8Tag: string; rustyV8Commit: string; v8Commit: string; partitionAllocCommit: string; partitionAllocUrl: string }

export interface NoticeInputs { deno: string; registry: string; v8: string; spdx: string; revisions: Revisions }

/** The notices text, and the problems that make it incomplete (a crate not unpacked, an MPL crate not in the lock, a V8 folder missing). */
export function buildNotices(i: NoticeInputs): { text: string; problems: string[] } {
  const problems: string[] = [];
  const lock = readFileSync(join(i.deno, "Cargo.lock"), "utf8");
  const crates = registryCrates(lock);
  const crateTexts = new TextGroups();
  const noFile: string[] = [];
  const noFileIds = new Set<string>();
  const noSource: string[] = [];
  for (const c of crates) {
    const dir = crateDir(i.registry, c);
    if (dir === undefined) { noSource.push(`${c.name}@${c.version}`); continue; }
    // The v8 and icu data crates carry licence files in folders of their own; every other crate's are at its top.
    const files = c.name === "v8" || c.name === "deno_core_icudata" ? licenceFilesUnder(dir) : licenceFilesIn(dir);
    if (files.length === 0) {
      const manifest = existsSync(join(dir, "Cargo.toml")) ? readFileSync(join(dir, "Cargo.toml"), "utf8") : "";
      const field = licenceField(manifest);
      const authors = authorsField(manifest);
      noFile.push(`${c.name}@${c.version}: ${field ?? "(no license field)"}${authors.length > 0 ? `; authors: ${authors.join(", ")}` : ""}`);
      if (field !== undefined) for (const id of licenceIds(field)) noFileIds.add(id);
      continue;
    }
    for (const f of files) crateTexts.add(`${c.name}@${c.version}`, textOf(join(dir, f)));
  }
  if (noSource.length > 0) problems.push(`${noSource.length} crate(s) of Cargo.lock were not unpacked in the registry: ${noSource.slice(0, 10).join(", ")}`);
  const lockNames = new Set(crates.map((c) => c.name));
  for (const m of MPL_CRATES) if (!lockNames.has(m)) problems.push(`${m} is not in Cargo.lock any more: the MPL-2.0 paragraph names it`);

  const v8Texts = new TextGroups();
  for (const folder of V8_LINKED) {
    const dir = join(i.v8, ...folder.split("/"));
    if (!existsSync(dir)) { problems.push(`V8's ${folder} is not in the checkout`); continue; }
    const files = licenceFilesUnder(dir);
    if (files.length === 0) problems.push(`V8's ${folder} has no licence file`);
    for (const f of files) v8Texts.add(`${folder}/${f}`, textOf(join(dir, f)));
  }

  // The files under the Apple Public Source License 2.0 (file-level copyleft, like the MPL crates).
  const partitionAlloc = join(i.v8, "third_party", "partition_alloc");
  const apslFiles: string[] = [];
  if (existsSync(partitionAlloc)) {
    for (const f of apslFolders(partitionAlloc)) {
      for (const e of readdirSync(join(partitionAlloc, f), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) if (e.isFile()) apslFiles.push(`third_party/partition_alloc/${f}/${e.name}`);
    }
  }
  if (apslFiles.length === 0) problems.push("no apple_apsl folder in V8's partition_alloc: the Apple Public Source License paragraph names it");

  // The standard text of every licence the no-file crates name.
  const standard: { id: string; text: string }[] = [];
  for (const id of [...noFileIds].sort()) {
    const f = join(i.spdx, "text", `${id}.txt`);
    if (existsSync(f)) standard.push({ id, text: textOf(f) }); else problems.push(`the SPDX list has no text for ${id}, which crates with no licence file name`);
  }

  const out: string[] = [];
  const say = (s = "") => out.push(s);
  say("THIRD-PARTY NOTICES FOR THE DENO PROGRAM");
  say();
  say("MOSS carries the deno program (https://github.com/denoland/deno, release v2.9.9) beside its other media helpers, as a separate program started by");
  say("command line (the JavaScript runtime yt-dlp uses for YouTube's player code). Deno publishes no notices file for its binary, which links its Rust");
  say("crates and the V8 engine, with the libraries V8 carries, statically. This file was made on CI from those sources at the pinned tags by");
  say("scripts/release/deno-notices.ts: each licence text below is printed once, with the crates or folders that carry it. It lists every crate of Deno's");
  say("Cargo.lock for every platform, so it may name a few that this platform's binary does not link.");
  say();
  say(RULE); say("Deno itself (LICENSE.md at the tag)"); say(RULE);
  say(textOf(join(i.deno, "LICENSE.md")));
  say();
  say(RULE); say("Crates under the Mozilla Public License 2.0 (source code)"); say(RULE);
  say("These crates are linked unmodified, as published on crates.io; their source (the Source Code Form the MPL-2.0 requires to be available) is at");
  say(`https://crates.io/crates/<name>/<version> and https://static.crates.io/crates/<name>/<name>-<version>.crate, at the versions in Deno's Cargo.lock:`);
  for (const m of MPL_CRATES) for (const c of crates.filter((x) => x.name === m)) say(`  - ${c.name} ${c.version}: https://crates.io/crates/${c.name}/${c.version}`);
  say("The MPL-2.0 text is below with the crates that carry it. The Source Code Form of Deno itself is at https://github.com/denoland/deno/tree/v2.9.9.");
  say();
  say(RULE); say("Files under the Apple Public Source License 2.0 (source code)"); say(RULE);
  say("V8's partition_alloc library carries these files under the Apple Public Source License 2.0, a file-level copyleft licence like the MPL-2.0 above:");
  for (const f of apslFiles) say(`  - ${f}`);
  say("They are used unmodified, as V8 carries them. Their source, and that of the rest of V8, is public: the `v8` crate's repository is");
  say(`https://github.com/denoland/rusty_v8 at the tag ${i.revisions.rustyV8Tag} (commit ${i.revisions.rustyV8Commit}), which pins V8 at commit ${i.revisions.v8Commit}`);
  say(`(https://github.com/denoland/v8) and partition_alloc at commit ${i.revisions.partitionAllocCommit} (${i.revisions.partitionAllocUrl}).`);
  say("The licence text is printed below with the files that carry it. Whether the deno binary for a given platform links these files is not established from the");
  say("build files, so they are assumed to be linked.");
  say();
  say(RULE); say("V8 and the libraries it carries (the `v8` crate's repository at the tag Cargo.lock names, with its submodules)"); say(RULE);
  for (const g of v8Texts.groups()) { say(`Files: ${g.names.join(", ")}`); say(); say(g.text); say(); say("-".repeat(78)); say(); }
  say(RULE); say("Rust crates (each licence text printed once, with the crates that carry it)"); say(RULE);
  for (const g of crateTexts.groups()) { say(`Crates: ${g.names.join(", ")}`); say(); say(g.text); say(); say("-".repeat(78)); say(); }
  say(RULE); say("Crates that ship no licence file (their `license` field and `authors` in Cargo.toml; the licence is the standard text below)"); say(RULE);
  for (const n of noFile.sort()) say(`  - ${n}`);
  say();
  say(RULE); say("The standard text of each licence those crates name (from the SPDX licence list; the copyright holders are the authors named above)"); say(RULE);
  for (const s of standard) { say(`Licence: ${s.id}`); say(); say(s.text); say(); say("-".repeat(78)); say(); }
  return { text: `${out.join("\n")}\n`, problems };
}

function git(dir: string, ...args: string[]): string {
  try { return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return "(unknown)"; }
}

/** The revisions a rusty_v8 checkout with its submodules is at, and the partition_alloc submodule's url from .gitmodules. */
export function revisionsOf(v8Checkout: string): Revisions {
  const modules = existsSync(join(v8Checkout, ".gitmodules")) ? readFileSync(join(v8Checkout, ".gitmodules"), "utf8") : "";
  const url = new RegExp(`path = third_party/partition_alloc\\s*\\n\\s*url = (\\S+)`).exec(modules)?.[1] ?? "(unknown)";
  return {
    rustyV8Tag: git(v8Checkout, "describe", "--tags", "--exact-match"),
    rustyV8Commit: git(v8Checkout, "rev-parse", "HEAD"),
    v8Commit: git(join(v8Checkout, "v8"), "rev-parse", "HEAD"),
    partitionAllocCommit: git(join(v8Checkout, "third_party", "partition_alloc"), "rev-parse", "HEAD"),
    partitionAllocUrl: url,
  };
}

function flag(argv: string[], name: string): string | undefined {
  const at = argv.indexOf(name);
  return at === -1 ? undefined : argv[at + 1];
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const [deno, registry, v8, spdx, out] = [flag(argv, "--deno"), flag(argv, "--registry"), flag(argv, "--v8"), flag(argv, "--spdx"), flag(argv, "--out")];
  if (deno === undefined || registry === undefined || v8 === undefined || spdx === undefined || out === undefined) {
    console.error("usage: bun scripts/release/deno-notices.ts --deno <deno checkout> --registry <cargo registry src folder> --v8 <rusty_v8 checkout> --spdx <license-list-data checkout> --out <file>");
    process.exit(2);
  }
  const { text, problems } = buildNotices({ deno, registry, v8, spdx, revisions: revisionsOf(v8) });
  writeFileSync(out, text);
  console.log(`deno-notices: ${Buffer.byteLength(text)} bytes, ${text.split("\n").length - 1} lines; ${relative(process.cwd(), out)}`);
  for (const p of problems) console.error(`deno-notices: PROBLEM: ${p}`);
  process.exit(problems.length === 0 ? 0 : 1);
}

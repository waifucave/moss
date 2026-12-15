// The third-party notices file of a screen helper (native/screen/linux, native/screen/windows): made on CI from the crates' own licence
// files, never written by hand, and committed as the helper's THIRD-PARTY-NOTICES.txt, which ships beside its binary.
//
//   bun scripts/release/screen-notices.ts --lock <Cargo.lock> --registry <cargo registry src folder> --out <file>
//
// For each registry crate of the lock (`cargo fetch --locked` unpacked it in the registry folder) it takes the licence files at the top of
// the crate's source; a crate with none gets the SPDX standard text of its `license` field and its `authors` from its own Cargo.toml. Equal
// texts are printed once, with the crates that carry them. The file is the same bytes on every run: crates sorted, no date, no path.
// The crates are the lock's, every platform, so it may name a few that one platform's binary does not link: a superset by design.
// When jpeg-encoder is in the lock the Independent JPEG Group's line is added (its licence asks for it in the product's documentation).
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { APACHE_2_0, ISC_BODY, MIT_BODY, ZERO_BSD_BODY } from "./screen-notices-spdx";

export const IJG_LINE = "This software is based in part on the work of the Independent JPEG Group.";

const LICENCE_FILE = /^(licen[sc]e|copying|unlicense|notice|copyright)([-._].*)?$/i;
const SOURCE_FILE = /\.(c|cc|cpp|h|hh|hpp|rs|js|ts|py|go|mjs|cjs|s|asm)$/i;
const RULE = "=".repeat(78);

export interface Crate { name: string; version: string }

/** Cargo.lock's crates that come from a registry, sorted. */
export function registryCrates(lock: string): Crate[] {
  const out: Crate[] = [];
  for (const m of lock.replace(/\r\n/g, "\n").matchAll(/\[\[package\]\]\nname = "([^"]+)"\nversion = "([^"]+)"\nsource = "registry\+[^"]+"/g)) out.push({ name: m[1]!, version: m[2]! });
  return out.sort((a, b) => (a.name === b.name ? cmp(a.version, b.version) : cmp(a.name, b.name)));
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The names of the licence files at the top of `dir`. */
export function licenceFilesIn(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && LICENCE_FILE.test(e.name) && !SOURCE_FILE.test(e.name)).map((e) => e.name).sort(cmp);
}

/** The crate's AUTHORS file at its top (`AUTHORS`, `AUTHORS.txt` or `AUTHORS.md`, any case), if it has one. */
export function authorsFileIn(dir: string): string | undefined {
  return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && /^authors(\.txt|\.md)?$/i.test(e.name)).map((e) => e.name).sort(cmp)[0];
}

const textOf = (file: string): string => readFileSync(file, "utf8").replace(/\r\n/g, "\n").trim();
const digest = (text: string): string => createHash("sha256").update(text).digest("hex");

/** A set of equal texts, each with the names that carry it. */
export class TextGroups {
  private readonly byDigest = new Map<string, { text: string; names: string[] }>();
  add(name: string, text: string): void {
    const d = digest(text);
    const g = this.byDigest.get(d) ?? { text, names: [] };
    if (!g.names.includes(name)) g.names.push(name);
    this.byDigest.set(d, g);
  }
  /** In the order of each group's first name. */
  groups(): { text: string; names: string[] }[] {
    return [...this.byDigest.values()].map((g) => ({ text: g.text, names: [...g.names].sort(cmp) })).sort((a, b) => cmp(a.names.join(", "), b.names.join(", ")) || cmp(a.text, b.text));
  }
}

/** The `license` field of a crate's Cargo.toml. */
export function licenceField(manifest: string): string | undefined {
  return /^license\s*=\s*"([^"]+)"/m.exec(manifest)?.[1];
}

/** The `authors` of a crate's Cargo.toml. */
export function authorsField(manifest: string): string[] {
  const m = /^authors\s*=\s*\[([\s\S]*?)\]/m.exec(manifest);
  if (m === null) return [];
  return [...m[1]!.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((x) => x[1]!.replace(/\\(.)/g, "$1"));
}

/** The ids of a licence expression made only of ids and OR (parentheses allowed), in order; `undefined` for any other expression. */
export function pureOrIds(expression: string): string[] | undefined {
  const tokens = expression.replace(/[()]/g, " ").split(/\s+/).filter((t) => t !== "");
  if (tokens.length === 0 || tokens.some((t) => t === "AND" || t === "WITH")) return undefined;
  const ids = tokens.filter((t) => t !== "OR");
  return ids.length > 0 && tokens.length === ids.length * 2 - 1 ? ids : undefined;
}

/** For a pure OR expression of more than one licence, the first one the maker has a text for (the one the notices use); else `undefined`. */
export function chosenLicence(expression: string | undefined): string | undefined {
  const ids = expression === undefined ? undefined : pureOrIds(expression);
  if (ids === undefined || ids.length < 2) return undefined;
  return ids.find((id) => STANDARD_IDS.includes(id));
}

const STANDARD_IDS = ["MIT", "ISC", "0BSD", "Apache-2.0"];

/** The standard text for a crate with no licence file, with the crate's authors as the copyright line. A pure OR expression is a choice:
 *  the first licence with a text here is used (none: `undefined`). Any other expression needs a text for every licence id (a missing one is
 *  `undefined`, a problem the maker reports and fails on, never a placeholder); where it asks for all of them (`AND`) every text is printed. */
export function spdxText(expression: string | undefined, authors: string[]): string | undefined {
  const holder = authors.length > 0 ? authors.join(", ") : undefined;
  if (holder === undefined || expression === undefined) return undefined;
  // A pure OR is a choice: the first licence with a text is taken (and the notices say which). Anything else needs every text.
  const pure = pureOrIds(expression);
  const chosen = pure === undefined ? undefined : pure.find((id) => STANDARD_IDS.includes(id));
  if (pure !== undefined && chosen === undefined) return undefined;
  const ids = chosen !== undefined ? [chosen] : expression.replace(/[()]/g, " ").split(/\s+/).filter((t) => t !== "" && t !== "OR" && t !== "AND" && t !== "WITH");
  if (ids.length === 0) return undefined;
  const texts: Record<string, string | undefined> = {
    "MIT": `MIT License\n\nCopyright (c) ${holder}\n\n${MIT_BODY}`,
    "ISC": `ISC License\n\nCopyright (c) ${holder}\n\n${ISC_BODY}`,
    "0BSD": `BSD Zero Clause License\n\nCopyright (c) ${holder}\n\n${ZERO_BSD_BODY}`,
    "Apache-2.0": `Copyright ${holder}\n\n${APACHE_2_0}`,
  };
  if (ids.some((id) => texts[id] === undefined)) return undefined;
  return (/\bAND\b/.test(expression) ? ids : ids.slice(0, 1)).map((id) => texts[id]!).join("\n\n");
}

function crateDir(registry: string, c: Crate): string | undefined {
  for (const idx of readdirSync(registry).sort(cmp)) {
    const d = join(registry, idx, `${c.name}-${c.version}`);
    if (existsSync(d) && statSync(d).isDirectory()) return d;
  }
  return undefined;
}

/** The notices text, and the problems that make it incomplete (a crate not unpacked, a crate with no file and no usable licence field). */
export function buildNotices(i: { lock: string; registry: string }): { text: string; problems: string[] } {
  const problems: string[] = [];
  const crates = registryCrates(readFileSync(i.lock, "utf8"));
  const texts = new TextGroups();
  const bare: string[] = [];
  const noSource: string[] = [];
  for (const c of crates) {
    const id = `${c.name} ${c.version}`;
    const dir = crateDir(i.registry, c);
    if (dir === undefined) { noSource.push(id); continue; }
    const files = licenceFilesIn(dir);
    if (files.length > 0) { for (const f of files) texts.add(id, textOf(join(dir, f))); continue; }
    const manifest = existsSync(join(dir, "Cargo.toml")) ? readFileSync(join(dir, "Cargo.toml"), "utf8") : "";
    const field = licenceField(manifest);
    const authors = authorsField(manifest);
    const chosen = chosenLicence(field);
    const licenceName = chosen !== undefined ? `${chosen} (chosen from ${field})` : (field ?? "");
    // No licence file, but the crate's own AUTHORS file at its top (r-efi keeps its licence and holders there): that text, as it is.
    const authorsFile = authorsFileIn(dir);
    if (authorsFile !== undefined) {
      texts.add(id, textOf(join(dir, authorsFile)));
      bare.push(`${id}: ${licenceName}; its licence and authors: the crate's ${authorsFile} file, below`);
      continue;
    }
    const standard = spdxText(field, authors);
    if (standard === undefined) { problems.push(`${id} ships no licence file, and its licence (${field ?? "none named"}) has an id without a standard text in screen-notices-spdx.ts, or it names no authors`); continue; }
    texts.add(id, standard);
    bare.push(`${id}: ${licenceName}; authors: ${authors.join(", ")}`);
  }
  if (noSource.length > 0) problems.push(`${noSource.length} crate(s) of the lock were not unpacked in the registry: ${noSource.slice(0, 10).join(", ")}`);

  const out: string[] = [];
  const say = (s = "") => out.push(s);
  say("THIRD-PARTY NOTICES");
  say();
  say("This program is built from the Rust crates below. This file was made on CI by scripts/release/screen-notices.ts from the crates' own licence");
  say("files (each crate's top folder) and the lock file of the build: each licence text is printed once, with the crates that carry it. A crate that");
  say("ships no licence file gets the standard text of its licence with the authors its Cargo.toml names. The list is the lock's, for every platform,");
  say("so it may name a few crates that this platform's binary does not link.");
  say();
  say("Video encoders (libopenh264, VA-API) and Media Foundation are not part of this software: they are loaded from the system when it has them.");
  say();
  if (crates.some((c) => c.name === "jpeg-encoder")) { say(IJG_LINE); say(); }
  say(RULE); say(`Crates (${crates.length})`); say(RULE);
  for (const c of crates) say(`${c.name} ${c.version}`);
  say();
  if (bare.length > 0) {
    say(RULE); say("Crates that ship no licence file (the standard text of their licence, with their authors)"); say(RULE);
    for (const b of bare) say(b);
    say();
  }
  say(RULE); say("Licence texts"); say(RULE);
  for (const g of texts.groups()) {
    say(`Crates: ${g.names.join(", ")}`);
    say();
    say(g.text);
    say();
    say("-".repeat(78));
    say();
  }
  return { text: out.join("\n").replace(/\n+$/, "\n"), problems };
}

function main(): void {
  const args = process.argv.slice(2);
  const get = (k: string): string => {
    const i = args.indexOf(k);
    const v = i >= 0 ? args[i + 1] : undefined;
    if (v === undefined) { console.error(`usage: bun scripts/release/screen-notices.ts --lock <Cargo.lock> --registry <registry src folder> --out <file>\n(missing ${k})`); process.exit(2); }
    return v;
  };
  const { text, problems } = buildNotices({ lock: get("--lock"), registry: get("--registry") });
  writeFileSync(get("--out"), text);
  for (const p of problems) console.error(`problem: ${p}`);
  if (problems.length > 0) process.exit(1);
}

if (import.meta.main) main();

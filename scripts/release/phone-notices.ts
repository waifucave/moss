// The licences the phone apps show in Settings, About: made on CI from what each app's build contains, never written by hand, and committed as
// a licences.json in each phone app's resources.
//
//   bun scripts/release/phone-notices.ts ios     --core native/phone-core --resolved <Package.resolved> --work <folder> --out <file>
//   bun scripts/release/phone-notices.ts android --core native/phone-core --parts moss=<file>,code=<file> --work <folder> --out <file>
//
// What it lists: the crates the shared core links for that system's targets (`cargo tree`, build tools and macros left out) with the licence files
// of each (scripts/release/screen-notices.ts reads them, as for the desktop's helpers); on the iPhone the Swift packages Package.resolved pins, at the
// pinned commit; on Android every module of the apps' release classpath (Gradle's `phoneParts` writes them), with the licence files in it or the
// standard text of the licence its POM names; and the fonts found in those packages, by what each font file says of itself. A part whose licence
// can't be told is a problem and the run is red. The same bytes on every run: sorted, no date, no path.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { authorsField, authorsFileIn, licenceField, licenceFilesIn, spdxText } from "./screen-notices";
import { APACHE_2_0, MIT_BODY } from "./screen-notices-spdx";

export interface Part { name: string; version: string; licence: string; texts: string[]; apps?: string[] }
export interface Listed { parts: { name: string; version: string; licence: string; texts: number[]; apps?: string[] }[]; texts: string[] }

/** What a package builds with and does not put in the app, and why. */
export const BUILD_ONLY: Record<string, string> = { "swift-syntax": "OpenUI's macros run on it while the app is built" };

/** Modules whose POM only names a licence, with the text of the project they are made from. */
export const OWN_TEXT: Record<string, string> = {
  // Protocol Buffers under another package name.
  "androidx.datastore:datastore-preferences-external-protobuf": "https://raw.githubusercontent.com/protocolbuffers/protobuf/v3.21.12/LICENSE",
};
/** The licences whose text is the same for everybody, taken from the SPDX list at this tag where a part carries none. */
const SPDX = "https://raw.githubusercontent.com/spdx/license-list-data/v3.29.0/text", SAME_FOR_ALL = ["MPL-2.0", "OFL-1.1"];

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const tidy = (text: string): string => text.replace(/\r\n/g, "\n").replace(/[ \t]+$/gm, "").trim();

/** `cargo tree --prefix none --format "{p}"`: the registry's crates, each once, sorted. Our own (by path) are not third parties. */
export function linkedCrates(tree: string): { name: string; version: string }[] {
  const seen = new Map<string, { name: string; version: string }>();
  for (const line of tree.split("\n")) {
    const m = /^(\S+) v(\S+)(.*)$/.exec(line.trim());
    if (m !== null && !/\((?:\/|[A-Za-z]:|proc-macro)/.test(m[3]!)) seen.set(`${m[1]} ${m[2]}`, { name: m[1]!, version: m[2]! });
  }
  return [...seen.values()].sort((a, b) => cmp(a.name, b.name) || cmp(a.version, b.version));
}

/** Package.resolved's packages that end up in the app. */
export function swiftPackages(resolved: string): { name: string; version: string; url: string; revision: string }[] {
  const pins = (JSON.parse(resolved) as { pins: { identity: string; location: string; state: { revision: string; version?: string } }[] }).pins;
  return pins.filter((p) => BUILD_ONLY[p.identity] === undefined)
    .map((p) => ({ name: basename(p.location).replace(/\.git$/, ""), version: p.state.version ?? p.state.revision.slice(0, 12), url: p.location, revision: p.state.revision })).sort((a, b) => cmp(a.name, b.name));
}

/** The modules of a release classpath (`group:name:version` a line): a module that only points to its own Android or JVM one is left out. */
export function modules(list: string): string[] {
  const all = [...new Set(list.split("\n").map((l) => l.trim()).filter((l) => /^[^:]+:[^:]+:[^:]+$/.test(l)))].sort(cmp);
  return all.filter((m) => { const [g, n, v] = m.split(":"); return !["android", "jvm"].some((k) => all.includes(`${g}:${n}-${k}:${v}`)); });
}

/** What a POM says of its licence, and whose it is. */
export function pomSays(pom: string): { licences: { name: string; url: string }[]; holders: string[]; parent?: string; only: boolean } {
  const plain = pom.replace(/<!--[\s\S]*?-->/g, "");
  const inside = (tag: string, s: string): string | undefined => new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(s)?.[1]?.trim();
  const unescape = (s: string): string => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
  const licences = [...plain.matchAll(/<license>([\s\S]*?)<\/license>/g)].map((m) => ({ name: unescape(inside("name", m[1]!) ?? ""), url: unescape(inside("url", m[1]!) ?? "") }));
  const holders = [...plain.matchAll(/<developer>([\s\S]*?)<\/developer>/g)].map((m) => inside("name", m[1]!) ?? inside("organization", m[1]!) ?? inside("id", m[1]!)).filter((h): h is string => h !== undefined && h !== "").map(unescape);
  const p = inside("parent", plain);
  const parent = p === undefined ? undefined : `${inside("groupId", p)}:${inside("artifactId", p)}:${inside("version", p)}`;
  return { licences, holders: [...new Set(holders)], ...(parent === undefined ? {} : { parent }), only: inside("packaging", plain.replace(/<dependencies>[\s\S]*?<\/dependencies>/g, "")) === "pom" };
}

/** The licence of a module by its POM: the text it stands for here, or `undefined`. Of a choice, the first with a text. */
export function moduleLicence(says: { licences: { name: string; url: string }[]; holders: string[] }): { licence: string; text: string } | undefined {
  const holder = says.holders.join(", ");
  for (const l of says.licences) {
    const is = `${l.name} ${l.url}`;
    if (/apache/i.test(is) && /2(\.0)?\b/.test(is)) return { licence: "Apache-2.0", text: holder === "" ? APACHE_2_0 : `Copyright ${holder}\n\n${APACHE_2_0}` };
    if (/\bMIT\b/.test(is) && holder !== "") return { licence: "MIT", text: `MIT License\n\nCopyright (c) ${holder}\n\n${MIT_BODY}` };
    // Google's own terms for its Play services come with no text to ship: the name and where they stand.
    if (/Android Software Development Kit License/i.test(is)) return { licence: l.name, text: `${l.name}\n\n${l.url}` };
  }
  return undefined;
}

/** What a font file says of itself (its `name` table): family, copyright, licence and where that stands. */
export function fontSays(file: Uint8Array): { family: string; copyright: string; licence: string; url: string; version: string } | undefined {
  const d = new DataView(file.buffer, file.byteOffset, file.byteLength);
  if (file.byteLength < 12) return undefined;
  const count = d.getUint16(4);
  for (let i = 0; i < count; i++) {
    const at = 12 + i * 16;
    if (String.fromCharCode(...file.subarray(at, at + 4)) !== "name") continue;
    const table = d.getUint32(at + 8), strings = table + d.getUint16(table + 4), said: Record<number, string> = {};
    for (let n = 0; n < d.getUint16(table + 2); n++) {
      const r = table + 6 + n * 12, platform = d.getUint16(r), id = d.getUint16(r + 6), from = strings + d.getUint16(r + 10), bytes = file.subarray(from, from + d.getUint16(r + 8));
      const text = platform === 1 ? new TextDecoder("latin1").decode(bytes) : new TextDecoder("utf-16be").decode(bytes);
      if (said[id] === undefined || platform === 3) said[id] = text.trim();
    }
    return { family: said[16] ?? said[1] ?? "", copyright: said[0] ?? "", licence: said[13] ?? "", url: said[14] ?? "", version: (said[5] ?? "").replace(/^Version\s*/i, "").split(/[;\s]/)[0]! };
  }
  return undefined;
}

/** Equal texts once, in the parts' order; the parts sorted by name whatever their case. */
export function listed(parts: Part[]): Listed {
  const texts: string[] = [], sorted = [...parts].sort((a, b) => cmp(a.name.toLowerCase(), b.name.toLowerCase()) || cmp(a.version, b.version));
  return { parts: sorted.map((p) => ({ name: p.name, version: p.version, licence: p.licence, ...(p.apps === undefined ? {} : { apps: p.apps }),
    texts: p.texts.map(tidy).map((t) => { const i = texts.indexOf(t); return i >= 0 ? i : texts.push(t) - 1; }) })), texts };
}

/** The parts with nothing to show for a licence. */
export const without = (parts: Part[]): string[] => parts.filter((p) => p.texts.every((t) => t.trim() === "")).map((p) => `${p.name} ${p.version}`);

// ---- What follows runs on CI: it starts cargo, git and unzip, and reads the package servers. ----

function run(cmd: string[], cwd?: string): string {
  const r = Bun.spawnSync(cmd, { ...(cwd === undefined ? {} : { cwd }), stderr: "inherit" });
  if (r.exitCode !== 0) throw new Error(`${cmd.join(" ")} ended with ${r.exitCode}`);
  return r.stdout.toString();
}

async function text(url: string): Promise<string> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.text();
}

/** Rust's own library is in every program it builds, and is no crate of the lock. */
function rustLibrary(problems: string[]): Part[] {
  const root = join(run(["rustc", "--print", "sysroot"]).trim(), "share/doc"), files = existsSync(root) ? under(root).filter((f) => /^LICENSE-(MIT|APACHE)$/.test(basename(f))).sort(cmp) : [];
  if (files.length === 0) { problems.push(`no licence of Rust's own library under ${root}`); return []; }
  return [{ name: "Rust standard library", version: run(["rustc", "--version"]).split(" ")[1]!, licence: "MIT OR Apache-2.0", texts: [...new Set(files.map((f) => readFileSync(f, "utf8")))] }];
}

async function crates(core: string, targets: string[], problems: string[]): Promise<Part[]> {
  run(["cargo", "fetch", "--locked"], core);
  const tree = targets.map((t) => run(["cargo", "tree", "--locked", "--target", t, "-e", "normal,no-proc-macro", "--prefix", "none", "--format", "{p}"], core)).join("\n");
  const registry = join(process.env["CARGO_HOME"] ?? join(process.env["HOME"]!, ".cargo"), "registry/src"), out = rustLibrary(problems);
  for (const c of linkedCrates(tree)) {
    const dir = readdirSync(registry).sort(cmp).map((i) => join(registry, i, `${c.name}-${c.version}`)).find(existsSync);
    if (dir === undefined) { problems.push(`the crate ${c.name} ${c.version} was not unpacked`); continue; }
    const manifest = readFileSync(join(dir, "Cargo.toml"), "utf8"), licence = licenceField(manifest) ?? "";
    let texts = licenceFilesIn(dir).map((f) => readFileSync(join(dir, f), "utf8"));
    const authors = authorsFileIn(dir);
    if (texts.length === 0 && authors !== undefined) texts = [readFileSync(join(dir, authors), "utf8")];
    if (texts.length === 0 && SAME_FOR_ALL.includes(licence)) texts = [await text(`${SPDX}/${licence}.txt`)];
    // Its workspace holds the licence file and the crate as published doesn't: the standard text, by its authors or its repository's.
    if (texts.length === 0) texts = [spdxText(licence.replace(/\//g, " OR "), authorsField(manifest).length > 0 ? authorsField(manifest) : [`the ${c.name} authors`]) ?? ""];
    out.push({ ...c, licence, texts });
  }
  return out;
}

/** The fonts in a package, one part a family. `texts`: the licence texts the package itself carries. */
function fonts(files: { name: string; bytes: Uint8Array }[], from: string, texts: string[], problems: string[]): Part[] {
  const out = new Map<string, Part>();
  for (const f of files) {
    const says = fontSays(f.bytes);
    if (says === undefined || says.family === "") { problems.push(`the font ${f.name} in ${from} doesn't say whose it is`); continue; }
    const is = `${says.licence} ${says.url} ${says.copyright}`;
    const [licence, whole] = /GUST/i.test(is) || /latinmodern|texgyre/i.test(f.name) ? ["GUST Font License", texts.find((t) => /GUST Font License/i.test(t))]
      : /Open Font Licen[sc]e|\bOFL\b|scripts\.sil\.org/i.test(is) ? ["OFL-1.1", texts.find((t) => /SIL OPEN FONT LICENSE/i.test(t))]
      : ["", undefined];
    if (whole === undefined) { problems.push(`the font ${f.name} in ${from} has no licence text here; it says: ${is.trim().slice(0, 300)}`); continue; }
    const own = [says.copyright, says.licence, says.url].filter((s) => s !== "").join("\n\n"), had = out.get(says.family);
    out.set(says.family, { name: says.family, version: says.version, licence: licence!, texts: [...new Set([...(had?.texts ?? []), own, whole])].filter((t) => t !== "") });
  }
  return [...out.values()];
}

/** Every file under `dir`, but not its tests' and examples'. */
function under(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? (/^(\.git|tests?|examples?|node_modules)$/i.test(e.name) ? [] : under(join(dir, e.name))) : [join(dir, e.name)]);
}

function swift(resolved: string, work: string, problems: string[]): Part[] {
  return swiftPackages(readFileSync(resolved, "utf8")).flatMap((p) => {
    const dir = join(work, p.name);
    mkdirSync(dir, { recursive: true });
    run(["git", "init", "-q"], dir);
    run(["git", "fetch", "-q", "--depth", "1", p.url, p.revision], dir);
    run(["git", "checkout", "-q", "FETCH_HEAD"], dir);
    const texts = licenceFilesIn(dir).map((f) => readFileSync(join(dir, f), "utf8")), files = under(dir);
    const beside = files.filter((f) => /\.bundle\//.test(f) && /^(OFL|.*LICEN[SC]E).*$/i.test(basename(f))).map((f) => readFileSync(f, "utf8"));
    const own: Part = { name: p.name, version: p.version, licence: /MIT License/i.test(texts[0] ?? "") ? "MIT" : /Apache License/i.test(texts[0] ?? "") ? "Apache-2.0" : "", texts: [...texts, ...beside.filter((t) => /^The MIT License/i.test(t.trim()))] };
    const faces = files.filter((f) => /\.(otf|ttf)$/i.test(f) && /\/Sources\//.test(f)).sort(cmp).map((f) => ({ name: basename(f), bytes: new Uint8Array(readFileSync(f)) }));
    return [own, ...fonts(faces, p.name, beside, problems)];
  });
}

const SERVERS = ["https://dl.google.com/android/maven2", "https://repo1.maven.org/maven2"];
async function served(module: string, ending: string): Promise<Uint8Array | undefined> {
  const [g, n, v] = module.split(":") as [string, string, string];
  for (const s of SERVERS) {
    const r = await fetch(`${s}/${g.replace(/\./g, "/")}/${n}/${v}/${n}-${v}.${ending}`);
    if (r.ok) return new Uint8Array(await r.arrayBuffer());
    if (r.status !== 404) throw new Error(`${module}.${ending}: ${r.status}`);
  }
  return undefined;
}

async function maven(list: string, work: string, problems: string[]): Promise<Part[]> {
  const out: Part[] = [], decode = (b: Uint8Array): string => new TextDecoder().decode(b);
  for (const m of modules(list)) {
    const [group, name, version] = m.split(":") as [string, string, string];
    const pom = await served(m, "pom");
    if (pom === undefined) { problems.push(`${m} has no POM`); continue; }
    const says = pomSays(decode(pom));
    if (says.only) continue;
    for (let up = says.parent; up !== undefined && (says.licences.length === 0 || says.holders.length === 0);) {
      const above = await served(up, "pom");
      if (above === undefined) break;
      const over = pomSays(decode(above));
      if (says.licences.length === 0) says.licences = over.licences;
      if (says.holders.length === 0) says.holders = over.holders;
      up = over.parent;
    }
    const kind = ["aar", "jar"];
    let archive: Uint8Array | undefined, file = "";
    for (const k of kind) if (archive === undefined) { archive = await served(m, k); file = join(work, `${name}-${version}.${k}`); }
    let texts: string[] = [];
    if (archive !== undefined) {
      writeFileSync(file, archive);
      const names = run(["unzip", "-Z1", file]).split("\n");
      const read = (n: string): Uint8Array => { const r = Bun.spawnSync(["unzip", "-p", file, n.replace(/[[\]*?]/g, "\\$&")]); return new Uint8Array(r.stdout); };
      texts = names.filter((n) => /^(META-INF\/)?(LICEN[SC]E|NOTICE)([-._][^/]*)?$/i.test(n)).sort(cmp).map((n) => decode(read(n)));
      const faces = names.filter((n) => /\.(otf|ttf)$/i.test(n)).sort(cmp).map((n) => ({ name: basename(n), bytes: read(n) }));
      if (faces.length > 0) out.push(...fonts(faces, m, [...texts, await text(`${SPDX}/OFL-1.1.txt`)], problems));
    }
    const from = OWN_TEXT[`${group}:${name}`];
    if (from !== undefined) { out.push({ name: `${group}:${name}`, version, licence: says.licences[0]?.name ?? "", texts: [...texts, await text(from)] }); continue; }
    const licence = moduleLicence(says);
    if (texts.length === 0 && licence === undefined) { problems.push(`${m} names no licence there is a text for: ${says.licences.map((l) => `${l.name} ${l.url}`).join("; ") || "none"}`); continue; }
    if (licence !== undefined && !texts.some((t) => /Apache License|MIT License|Permission is hereby granted/i.test(t))) texts = [...texts, licence.text];
    out.push({ name: `${group}:${name}`, version, licence: licence?.licence ?? says.licences[0]?.name ?? "", texts });
  }
  return out;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2), system = args[0];
  const get = (k: string): string => { const v = args[args.indexOf(k) + 1]; if (!args.includes(k) || v === undefined) { console.error(`missing ${k}`); process.exit(2); } return v; };
  const problems: string[] = [], work = get("--work");
  mkdirSync(work, { recursive: true });
  let parts: Part[];
  if (system === "ios") parts = [...await crates(get("--core"), ["aarch64-apple-ios"], problems), ...swift(get("--resolved"), work, problems)];
  else if (system === "android") {
    const own = get("--parts").split(",").map((p) => { const [app, file] = p.split("=") as [string, string]; return { app, list: readFileSync(file, "utf8") }; });
    const all = await maven(own.map((o) => o.list).join("\n"), work, problems);
    // A part only one of the two apps has is named with it.
    for (const p of all) { const has = own.filter((o) => o.list.includes(`${p.name}:${p.version}`)).map((o) => o.app); if (has.length > 0 && has.length < own.length) p.apps = has; }
    parts = [...await crates(get("--core"), ["aarch64-linux-android", "armv7-linux-androideabi", "x86_64-linux-android"], problems), ...all];
  } else { console.error("ios or android"); process.exit(2); }
  problems.push(...without(parts).map((p) => `${p} has no licence text`));
  writeFileSync(get("--out"), `${JSON.stringify(listed(parts), null, 1)}\n`);
  console.log(`${parts.length} parts`);
  for (const p of problems) console.error(`problem: ${p}`);
  if (problems.length > 0) process.exit(1);
}

if (import.meta.main) await main();

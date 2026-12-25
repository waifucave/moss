// The Craft editors MOSS builds itself (vendor/craft/README.md): the pinned upstream sources, MOSS's patches on them, and
// the one Cargo lever every editor shares (craft-libs' crates swapped for the patched checkout). Runs on GitHub's runners
// only (.github/workflows/craft-build.yml); nothing here builds, and this Mac never runs `fetch`.
//
//   bun scripts/craft/prepare.ts verify                                   every patch's SHA-256 against pins.json
//   bun scripts/craft/prepare.ts fetch --editor <id> --into <dir>         <dir>/libs and <dir>/<id>, patched, and the
//                                                                         editor's .cargo/config.toml [patch] section
//   bun scripts/craft/prepare.ts fetch --libs-only --libs-rev <rev> --into <dir>   craft-libs alone at another rev (two-revs)
//
// An editor's `assets` are files a patch needs that its upstream doesn't have (Sheets' web cell faces): each is read from a
// pinned commit of another repository and checked against its pinned git blob hash before it is put in the checkout.
//
// `craftFonts` is the font build input upstream's own releases use (github.com/storytold/craft-fonts, read through
// `CRAFT_FONTS_DIR`): an editor whose pin says `craftFonts: true` is built with a checkout of it at the pinned commit, its
// manifests checked against their pinned SHA-256 and every face they name against the manifest's own SHA-256, and always
// with `CRAFT_FONTS_REQUIRED=1` (the build fails rather than ship without them). The browser has no system fonts: a web
// build without them draws no text.
//
// An editor's own `craftFonts` pin stands in for the shared one where its release reads another commit. `i18n` is the
// interface's translations its release embeds (github.com/storytold/craft-i18n, read through `CRAFT_I18N_DIR`). A row of a
// translation table that names the makers' marks goes with the text it translates (`withoutNames`).
//
// Only inputs are pinned (commits, patch hashes), never an output's digest: a runner image's change must not break a pin.
import { createHash } from "node:crypto";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { commonControls, disclosurePainter, editorIcons, namedPainter } from "./ui-icons";
import { checkBundledRegistry, enumPanel, panelControls, panelSource, registryPanel } from "./panel-icons";
import { FORBIDDEN } from "./names";
import { symbolModule } from "./ui-symbols";
import { putQuiet } from "./quiet";

export const ROOT = resolve(import.meta.dir, "..", "..");
export const PINS_FILE = "vendor/craft/pins.json";
export const LIBS_URL = "https://github.com/storytold/craft-libs";

export interface PatchSet {
  /** The repository the patches apply to, `owner/name`. */
  repo: string;
  /** Patch file name (in its `patches/` folder) to its SHA-256, in the order they apply (by name). */
  patches: Record<string, string>;
}

/** Files put into an editor's checkout from a pinned commit of another repository (path in the checkout -> its source). */
export interface Assets {
  repo: string;
  commit: string;
  /** A file may name a repository and commit of its own. */
  files: Record<string, { from: string; blob: string; repo?: string; commit?: string }>;
  /** Notice files the web build ships, by the name it ships them under -> their path in the checkout. */
  notices?: Record<string, string>;
}

/** The craft-fonts checkout an editor's text is built with: a commit, and its manifests' SHA-256 by path. */
export interface CraftFonts {
  repo: string;
  commit: string;
  manifests: Record<string, string>;
}

/** One face of a craft-fonts manifest (`family | style | file | scripts | licence | licence file | sha256 | source`). */
export interface FontRow {
  family: string;
  style: string;
  file: string;
  scripts: string;
  licence: string;
  licenceFile: string;
  sha256: string;
}

export interface Pins {
  pins: 1;
  craftFonts?: CraftFonts;
  /** `patches` is the catalogue (every shared patch file and its SHA-256); `apply` is the set a build at `libs.rev` (or an
   *  editor with no `libsPatches` of its own) applies, in order. An editor whose web shell doesn't speak the host protocol
   *  opts out of the patches it doesn't use (`libsPatches`), so a patch need only apply at the revs that take it. */
  libs: PatchSet & { rev: string; revisions?: Record<string, string>; apply?: string[] };
  egui: { repo: string; rev: string };
  editors: Record<string, PatchSet & { tag: string; commit: string; libsRev: string; eguiRev?: string; assets?: Assets; craftFonts?: boolean | CraftFonts; i18n?: { repo: string; commit: string }; libsPatches?: string[]; libsLocked?: boolean }>;
  twoRevs: { rev: string; from: string };
}

const SHA1 = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const PATCH_NAME = /^\d{4}-[a-z0-9-]+\.patch$/;

export function readPins(root = ROOT): Pins {
  return JSON.parse(readFileSync(join(root, PINS_FILE), "utf8")) as Pins;
}

export function sha256(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** A file's git blob hash (what a repository's tree names it by). */
export function gitBlobSha(bytes: Uint8Array): string {
  return createHash("sha1").update(`blob ${bytes.byteLength}\0`).update(bytes).digest("hex");
}

/** What is wrong with an editor's asset pins, one line each. */
export function assetProblems(id: string, a: Assets): string[] {
  const out: string[] = [];
  if (!/^[\w.-]+\/[\w.-]+$/.test(a.repo ?? "")) out.push(`editors.${id}.assets.repo is not owner/name`);
  if (!SHA1.test(a.commit ?? "")) out.push(`editors.${id}.assets.commit is not a full commit sha`);
  const files = Object.entries(a.files ?? {});
  if (files.length === 0) out.push(`editors.${id}.assets names no files`);
  for (const [to, f] of files) {
    if (to.startsWith("/") || to.split("/").includes("..") || to.includes("\\")) out.push(`editors.${id}.assets: ${to} is not a plain path inside the checkout`);
    if (!SHA1.test(f?.blob ?? "")) out.push(`editors.${id}.assets: ${to}'s blob is not a git blob hash`);
    if ((f?.repo === undefined) !== (f?.commit === undefined)) out.push(`editors.${id}.assets: ${to} names a repository or a commit without the other`);
    if (f?.repo !== undefined && !/^[\w.-]+\/[\w.-]+$/.test(f.repo)) out.push(`editors.${id}.assets: ${to}'s repo is not owner/name`);
    if (f?.commit !== undefined && !SHA1.test(f.commit)) out.push(`editors.${id}.assets: ${to}'s commit is not a full commit sha`);
    if (typeof f?.from !== "string" || f.from === "" || f.from.split("/").includes("..")) out.push(`editors.${id}.assets: ${to}'s source is not a plain path`);
  }
  for (const [name, from] of Object.entries(a.notices ?? {})) {
    if (!(from in (a.files ?? {}))) out.push(`editors.${id}.assets.notices: ${name} is not one of the asset files`);
  }
  return out;
}

/** The faces a craft-fonts manifest names; a malformed line throws. */
export function manifestRows(text: string): FontRow[] {
  return text.split("\n").map((l) => l.trim()).filter((l) => l !== "" && !l.startsWith("#")).map((line) => {
    const f = line.split(" | ").map((x) => x.trim());
    if (f.length < 7) throw new Error(`malformed craft-fonts manifest line: ${line}`);
    const [family, style, file, scripts, licence, licenceFile, sha] = f as [string, string, string, string, string, string, string];
    if (!SHA256.test(sha)) throw new Error(`craft-fonts manifest line without a SHA-256: ${line}`);
    if ([file, licenceFile].some((x) => x.startsWith("/") || x.split("/").includes(".."))) throw new Error(`craft-fonts manifest path outside the checkout: ${line}`);
    return { family, style, file, scripts, licence, licenceFile, sha256: sha };
  });
}

/** The faces a web (wasm) build of FigCraft embeds, by the rule of its crates/text/build.rs at the pinned commit: Inter,
 *  Noto Sans Georgian and Noto Sans Arabic, Archivo SemiBold (the wordmark); never the Adobe families or CJK (unasked). */
export function webFaces(rows: readonly FontRow[]): FontRow[] {
  return rows.filter((r) => !["Source Sans 3", "Source Serif 4"].includes(r.family) && !r.scripts.includes("Hans")
    && (["Inter", "Noto Sans Georgian", "Noto Sans Arabic"].includes(r.family) || (r.family === "Archivo" && r.style === "SemiBold")));
}

/** The faces `editor`'s web (wasm) build embeds, by the rule of its font crate's build.rs at the pinned commit: FigCraft's
 *  own rule ([`webFaces`]); VectorCraft's crates/text (BIZ UDPGothic Regular only, the rest fetched beside the wasm);
 *  PdfCraft's crates/fonts (that face and any Arab, Telugu, Hebrew, Thai or Devanagari face); LightCraft's crates/engine
 *  (that face and Noto Sans Thai, Georgian and Hebrew Regular). The fetched faces of VectorCraft's are shipped beside its
 *  build instead (stage-web.ts). */
export function embeddedFaces(editor: string, rows: readonly FontRow[]): FontRow[] {
  const biz = (r: FontRow): boolean => r.family === "BIZ UDPGothic" && r.style === "Regular";
  switch (editor) {
    case "figcraft":
      return webFaces(rows);
    case "vectorcraft":
      return rows.filter(biz);
    case "pdfcraft":
      return rows.filter((r) => biz(r) || ["Arab", "Telu", "Hebr", "Thai", "Deva"].some((s) => r.scripts.split(",").map((x) => x.trim()).includes(s)));
    case "lightcraft":
      return rows.filter((r) => biz(r) || (r.style === "Regular" && ["Noto Sans Thai", "Noto Sans Georgian", "Noto Sans Hebrew"].includes(r.family)));
    // Documents' crates/fonts: the small Arabic and Georgian interface faces. Its Japanese one (crates/ui-egui/build.rs)
    // needs a manifest that marks interface faces; the pinned one marks none, so none is in.
    case "wordcraft":
      return rows.filter((r) => ["Arab", "Geor"].some((s) => r.scripts.split(",").map((x) => x.trim()).includes(s)));
    // Slides' crates/fonts, with MOSS's change to it: the interface's faces, Carlito for a deck in Calibri, and Japanese.
    case "deckcraft":
      return rows.filter((r) => biz(r) || r.family === "Carlito" || (r.family === "Inter" && ["Regular", "SemiBold", "Bold"].includes(r.style)));
    // Film's crates/text: the interface's Japanese face and Thai.
    case "filmcraft":
      return rows.filter((r) => biz(r) || (r.style === "Regular" && r.family === "Noto Sans Thai"));
    default:
      return webFaces(rows);
  }
}

/** The shared craft-libs patches a build of `editorId` applies at its rev (the editor's `libsPatches`, else the default
 *  set, else the whole catalogue), in the order they apply. */
export function libsPatchesFor(pins: Pins, editorId?: string): string[] {
  const list = (editorId !== undefined ? pins.editors[editorId]?.libsPatches : undefined) ?? pins.libs.apply ?? Object.keys(pins.libs.patches);
  return [...list].sort();
}

/** The craft-fonts checkout `editorId` is built with: its own pin, or the shared one; undefined when it uses none. */
export function craftFontsFor(pins: Pins, editorId: string): CraftFonts | undefined {
  const own = pins.editors[editorId]?.craftFonts;
  return own === true ? pins.craftFonts : own === false ? undefined : own;
}

/** The names of the craft-libs packages an editor's Cargo.lock takes at exactly `rev`. */
export function lockedMembers(lock: string, rev: string): Set<string> {
  const members = new Set<string>();
  for (const entry of lock.split("[[package]]")) {
    if (!entry.includes('source = "git+https://github.com/storytold/craft-libs') || !entry.includes("#" + rev + '"')) continue;
    const name = entry.match(/^name = "([a-zA-Z0-9_-]+)"/m)?.[1];
    if (name) members.add(name);
  }
  return members;
}

/** A translation table without the rows (and comments) that name the makers' marks: their text is out of the editor. */
export function withoutNames(table: string): string {
  return table.split("\n").filter((line) => !FORBIDDEN.some((f) => new RegExp(f.re.source, f.re.flags.replace("g", "")).test(line))).join("\n");
}

/** The same for a table held as Rust tuples (Effects' `("English", "translation"),` rows, on one line or broken over several). */
export function rustRowsWithoutNames(source: string): string {
  const named = (row: string): boolean => FORBIDDEN.some((f) => new RegExp(f.re.source, f.re.flags.replace("g", "")).test(row));
  return source.replace(/^[ \t]*\((?:"(?:[^"\\]|\\.)*"(?:, )?)+\),\n|^([ \t]*)\(\n(?:[ \t]*"(?:[^"\\]|\\.)*",\n)+\1\),\n/gm, (row) => (named(row) ? "" : row));
}

/** Every translation table under `dir` without the rows that name the marks. */
function translationsWithoutNames(dir: string): void {
  let rows = 0;
  for (const file of readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".tsv") || /(^|\/)i18n(\/\w+)?\.rs$/.test(f))) {
    const text = readFileSync(join(dir, file), "utf8");
    const kept = file.endsWith(".rs") ? rustRowsWithoutNames(text) : withoutNames(text);
    rows += text.split("\n").length - kept.split("\n").length;
    if (kept !== text) writeFileSync(join(dir, file), kept);
  }
  console.log(`[craft] ${rows} translation row(s) naming the makers' marks left out`);
}

/** What is wrong with the craft-fonts pin, one line each. */
export function craftFontsProblems(c: CraftFonts | undefined, editors: Pins["editors"]): string[] {
  const wanted = Object.entries(editors ?? {}).filter(([, e]) => e.craftFonts === true).map(([id]) => id);
  if (c === undefined) return wanted.length > 0 ? [`craftFonts is not pinned, but ${wanted.join(", ")} build with it`] : [];
  const out: string[] = [];
  if (!/^[\w.-]+\/[\w.-]+$/.test(c.repo ?? "")) out.push("craftFonts.repo is not owner/name");
  if (!SHA1.test(c.commit ?? "")) out.push("craftFonts.commit is not a full commit sha");
  const manifests = Object.entries(c.manifests ?? {});
  if (manifests.length === 0) out.push("craftFonts names no manifest");
  for (const [path, sha] of manifests) {
    if (!/^fonts\/[\w.-]+\.txt$/.test(path)) out.push(`craftFonts.manifests: ${path} is not a manifest in fonts/`);
    if (!SHA256.test(sha)) out.push(`craftFonts.manifests: ${path}'s pin is not a SHA-256`);
  }
  return out;
}

/** Where a patch set's files live: `vendor/craft/libs/patches` or `vendor/craft/<editor>/patches`. */
export function patchDir(set: "libs" | string, root = ROOT): string {
  return join(root, "vendor", "craft", set, "patches");
}

/** Everything wrong with the pins and the patch files, one line each; empty when all hold. A patch on disk that the pins
 *  don't name is wrong too: nothing is applied that isn't pinned, and nothing pinned is missing. */
export function pinProblems(pins: Pins, root = ROOT): string[] {
  const out: string[] = [];
  if (pins.pins !== 1) out.push(`pins.json: "pins" must be 1`);
  for (const [what, rev] of [["libs.rev", pins.libs?.rev], ["egui.rev", pins.egui?.rev], ["twoRevs.rev", pins.twoRevs?.rev]] as const) {
    if (typeof rev !== "string" || !SHA1.test(rev)) out.push(`${what} is not a full commit sha`);
  }
  out.push(...craftFontsProblems(pins.craftFonts, pins.editors));
  const catalog = Object.keys(pins.libs?.patches ?? {});
  for (const [what, list] of [["libs.apply", pins.libs?.apply], ...Object.entries(pins.editors ?? {}).map(([id, e]) => [`editors.${id}.libsPatches`, e.libsPatches] as const)] as const) {
    if (list === undefined) continue;
    if (new Set(list).size !== list.length) out.push(`${what} names a patch twice`);
    for (const name of list) if (!catalog.includes(name)) out.push(`${what}: ${name} is not a shared patch in the catalogue`);
  }
  if (pins.twoRevs?.rev === pins.libs?.rev) out.push("twoRevs.rev is the pinned craft-libs rev: a second rev proves nothing then");
  const sets: [string, PatchSet][] = [["libs", pins.libs], ...Object.entries(pins.editors ?? {})];
  for (const [id, editor] of Object.entries(pins.editors ?? {})) {
    if (!SHA1.test(editor.commit ?? "")) out.push(`editors.${id}.commit is not a full commit sha`);
    if (editor.assets !== undefined) out.push(...assetProblems(id, editor.assets));
    if (typeof editor.craftFonts === "object") out.push(...craftFontsProblems(editor.craftFonts, {}).map((p) => `editors.${id}.${p}`));
    if (editor.i18n !== undefined && (!/^[\w.-]+\/[\w.-]+$/.test(editor.i18n.repo) || !SHA1.test(editor.i18n.commit))) out.push(`editors.${id}.i18n is not a repository at a full commit sha`);
    const expected = pins.libs?.revisions?.[id] ?? pins.libs?.rev;
    if (editor.eguiRev !== undefined && !SHA1.test(editor.eguiRev)) out.push(`editors.${id}.eguiRev is not a full commit sha`);
    if (!SHA1.test(editor.libsRev) || editor.libsRev !== expected) out.push(`editors.${id}.libsRev (${editor.libsRev}) is not the expected rev: the patched craft-libs must be the rev the editor pins`);
  }
  for (const [set, p] of sets) {
    const dir = patchDir(set, root);
    const named = Object.keys(p?.patches ?? {});
    const onDisk = existsSync(dir) ? readdirSync(dir).filter((f) => !f.startsWith(".")) : [];
    for (const f of onDisk) if (!named.includes(f)) out.push(`${set}/patches/${f} is not in pins.json`);
    for (const name of named) {
      if (!PATCH_NAME.test(name)) out.push(`${set}: ${name} is not named NNNN-words.patch`);
      const want = p.patches[name]!;
      if (!SHA256.test(want)) out.push(`${set}: ${name}'s pin is not a SHA-256`);
      const file = join(dir, name);
      if (!existsSync(file)) {
        out.push(`${set}/patches/${name} is pinned but missing`);
        continue;
      }
      const got = sha256(readFileSync(file));
      if (got !== want) out.push(`${set}/patches/${name}: SHA-256 ${got}, pinned ${want}`);
    }
  }
  return out;
}

/** The patches of a set in the order they apply. */
export function orderedPatches(set: PatchSet): string[] {
  return Object.keys(set.patches).sort();
}

/** The `[patch]` section that puts every crate of the patched craft-libs checkout in place of the git one, so the editor
 *  and every craft-libs crate it pulls see one copy of each (a crate left on git would bring its own siblings). */
export function cargoPatchSection(members: readonly { name: string; dir: string }[]): string {
  const lines = [`[patch."${LIBS_URL}"]`];
  for (const m of [...members].sort((a, b) => a.name.localeCompare(b.name))) {
    lines.push(`${m.name} = { path = ${JSON.stringify(m.dir.replace(/\\/g, "/"))} }`);
  }
  return `${lines.join("\n")}\n`;
}

function run(cmd: string[], cwd?: string): string {
  const r = Bun.spawnSync(cmd, { ...(cwd !== undefined ? { cwd } : {}), stdout: "pipe", stderr: "pipe" });
  const out = r.stdout.toString();
  if (r.exitCode !== 0) throw new Error(`${cmd.join(" ")} (in ${cwd ?? "."}) exited ${r.exitCode}: ${r.stderr.toString().trim().slice(0, 2000)}`);
  return out;
}

/** A shallow checkout of `repo` at exactly `commit`, with no line-ending changes. */
export function checkout(repo: string, commit: string, dir: string): void {
  mkdirSync(dir, { recursive: true });
  run(["git", "init", "-q"], dir);
  run(["git", "config", "core.autocrlf", "false"], dir);
  run(["git", "fetch", "-q", "--depth", "1", `https://github.com/${repo}`, commit], dir);
  run(["git", "checkout", "-q", "FETCH_HEAD"], dir);
  const head = run(["git", "rev-parse", "HEAD"], dir).trim();
  if (head !== commit) throw new Error(`${repo}: HEAD is ${head}, pinned ${commit}`);
  console.log(`[craft] ${repo} at ${commit}`);
}

/** Checks every patch first (`git apply --check`), then applies them in order. */
function applyAll(dir: string, patches: string[]): void {
  for (const p of patches) {
    run(["git", "apply", "--check", p], dir);
    run(["git", "apply", p], dir);
    console.log(`[craft] applied ${p.slice(p.lastIndexOf("/") + 1)}`);
  }
}

// The menu arrow is a widget glyph. The SVG registry never sees it.
function prepareDisclosures(libs: string) {
  const folder = join(libs, "crates/ui-widgets/src/controls/disclosure");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "moss_icons.rs"), disclosurePainter());
}

/** Each asset read from its pinned commit, checked against its blob hash, and written into the checkout. */
async function putAssets(dir: string, a: Assets): Promise<void> {
  for (const [to, f] of Object.entries(a.files)) {
    const [repo, commit] = [f.repo ?? a.repo, f.commit ?? a.commit];
    const url = `https://raw.githubusercontent.com/${repo}/${commit}/${f.from}`;
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
    const bytes = new Uint8Array(await r.arrayBuffer());
    const got = gitBlobSha(bytes);
    if (got !== f.blob) throw new Error(`${repo}@${commit} ${f.from}: blob ${got}, pinned ${f.blob}`);
    const target = join(dir, to);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
    console.log(`[craft] ${to} from ${repo}@${commit.slice(0, 10)} ${f.from} (${bytes.byteLength} bytes, sha256 ${sha256(bytes)})`);
  }
}

/** craft-fonts at its pinned commit in `dir`: each manifest checked against its pin, every face and licence file it names
 *  present, and every face against the manifest's SHA-256. Says the faces `editorId`'s web build embeds. */
export function putCraftFonts(dir: string, c: CraftFonts, editorId: string): void {
  checkout(c.repo, c.commit, dir);
  let faces = 0;
  const web: FontRow[] = [];
  for (const [path, want] of Object.entries(c.manifests)) {
    const text = readFileSync(join(dir, path));
    const got = sha256(text);
    if (got !== want) throw new Error(`${c.repo}@${c.commit} ${path}: SHA-256 ${got}, pinned ${want}`);
    const rows = manifestRows(text.toString("utf8"));
    for (const r of rows) {
      const face = sha256(readFileSync(join(dir, r.file)));
      if (face !== r.sha256) throw new Error(`${c.repo}@${c.commit} ${r.file}: SHA-256 ${face}, the manifest says ${r.sha256}`);
      if (!existsSync(join(dir, r.licenceFile))) throw new Error(`${c.repo}@${c.commit}: ${r.licenceFile} (${r.family}'s licence) is missing`);
      faces++;
    }
    web.push(...embeddedFaces(editorId, rows));
  }
  console.log(`[craft] ${c.repo}: ${faces} faces checked against their manifests; a web build embeds ${web.map((r) => `${r.family} ${r.style} (${r.licence}, sha256 ${r.sha256.slice(0, 12)})`).join(", ")}`);
}

export function libsMembers(libsDir: string): { name: string; dir: string }[] {
  const meta = JSON.parse(run(["cargo", "metadata", "--no-deps", "--format-version", "1", "--offline"], libsDir)) as { packages: { name: string; manifest_path: string }[] };
  return meta.packages.map((p) => ({ name: p.name, dir: resolve(p.manifest_path, "..") }));
}

export async function prepareCraft(argv: string[]): Promise<void> {
  const [cmd, ...rest] = argv;
  const flag = (name: string): string | undefined => {
    const i = rest.indexOf(name);
    return i >= 0 ? rest[i + 1] : undefined;
  };
  const pins = readPins();
  const problems = pinProblems(pins);
  for (const p of problems) console.error(`[craft] ${p}`);
  if (problems.length > 0) process.exit(1);
  console.log("[craft] every patch matches its pinned SHA-256");
  if (cmd === "verify") return;
  if (cmd !== "fetch") throw new Error(`unknown command ${cmd ?? "(none)"}`);
  const into = resolve(flag("--into") ?? ".craft-work");
  const id = flag("--editor") ?? "";
  const editor = pins.editors[id];
  const libsRev = rest.includes("--libs-only") ? flag("--libs-rev") ?? pins.libs.rev : editor?.libsRev;
  if (!libsRev) throw new Error(`no editor ${JSON.stringify(id)} in pins.json`);
  const libsDir = join(into, "libs");
  checkout(pins.libs.repo, libsRev, libsDir);
  applyAll(libsDir, libsPatchesFor(pins, rest.includes("--libs-only") ? undefined : id).map((n) => join(patchDir("libs"), n)));
  const sharedOnly = rest.includes("--libs-only");
  const names = new Map<string, string>();
  // The Photo library has its own enum and no shared SVG registry in this revision.
  if (sharedOnly || id !== "lightcraft") {
    prepareDisclosures(libsDir);
    const ui = join(libsDir, "crates/ui-contract");
    for (const [command, drawing] of commonControls(readFileSync(join(ui, "icons/icons.toml"), "utf8"))) names.set(command, drawing);
    if (!sharedOnly && registryPanel(id)) {
      for (const [command, drawing] of panelControls(id)) names.set(command, drawing);
    }
    const registry = join(ui, "src/primitives/icon");
    mkdirSync(registry, { recursive: true });
    writeFileSync(join(registry, "moss_icons.rs"), namedPainter(names));
    console.log(`[craft] ${names.size} UI commands have MOSS drawings`);
  }
  if (sharedOnly) return;
  if (editor === undefined) throw new Error(`no editor ${JSON.stringify(id)} in pins.json`);
  const dir = join(into, id);
  checkout(editor.repo, editor.commit, dir);
  const lock = readFileSync(join(dir, "Cargo.lock"), "utf8");
  for (const [repo, rev] of [[pins.libs.repo, libsRev], [pins.egui.repo, editor.eguiRev ?? pins.egui.rev]] as const) {
    const sources = lock.split("\n").filter((line) => line.startsWith(`source = "git+https://github.com/${repo}`) && /[.?#]/.test(line.slice(line.indexOf(repo) + repo.length, line.indexOf(repo) + repo.length + 1)));
    // The pinned rev must be the editor's (its Cargo.toml names it); another rev in the lock (PdfCraft pins craft-nightly
    // at an older craft-libs) is superseded whole by the [patch] checkout below, every crate of it.
    if (!sources.some((line) => line.trimEnd().endsWith(`#${rev}"`))) throw new Error(`${id} Cargo.lock disagrees with ${repo}@${rev}`);
    const other = sources.filter((line) => !line.trimEnd().endsWith(`#${rev}"`));
    if (other.length > 0) console.log(`[craft] ${id} Cargo.lock also names ${repo} at other revs (${other.length} source line(s)); the patched checkout supersedes them`);
  }
  applyAll(dir, orderedPatches(editor).map((n) => join(patchDir(id), n)));
  const src = join(dir, "crates/ui-egui/src");
  if (registryPanel(id)) {
    const registry = id === "vectorcraft" ? "icon_data.rs" : "icons.rs";
    checkBundledRegistry(id, readFileSync(join(src, registry), "utf8"), names, id === "wordcraft" ? readFileSync(join(src, "icons/glyphs.rs"), "utf8") : "");
  }
  // Photo has its page door and its names only, so far: the makers' own icons, and the theme's part of the Quiet web file.
  if (id === "photocraft") copyFileSync(join(ROOT, "vendor/craft/quiet/moss_quiet_web.rs"), join(dir, `apps/${id}-web/src/moss_quiet_web.rs`));
  // Documents draws its formatting buttons (B, I, the font sizes) as glyphs of its own beside the registry.
  if (id !== "photocraft" && (!registryPanel(id) || id === "wordcraft")) {
    const icons = join(src, "icons");
    mkdirSync(icons, { recursive: true });
    writeFileSync(join(icons, "moss_icons.rs"), enumPanel(id) || id === "wordcraft" ? panelSource(id) : editorIcons(id));
  } else if (id !== "photocraft") {
    // Vector and PDF take their icons from the registry; the Quiet parts paint the same drawings by the same names.
    const icons = join(src, "icons");
    mkdirSync(icons, { recursive: true });
    writeFileSync(join(icons, "moss_icons.rs"), namedPainter(names));
  }
  translationsWithoutNames(src);
  // A control written as a character (▲, ✓) shows the kit's drawing too: the web shell installs this once.
  writeFileSync(join(dir, `apps/${id}-web/src/moss_symbols.rs`), symbolModule());
  putQuiet(id, dir, join(ROOT, "vendor/craft/quiet"));
  if (editor.assets !== undefined) await putAssets(dir, editor.assets);
  if (editor.i18n !== undefined) {
    const i18n = join(into, "craft-i18n");
    checkout(editor.i18n.repo, editor.i18n.commit, i18n);
    translationsWithoutNames(join(i18n, "locales"));
    if (process.env.GITHUB_ENV) appendFileSync(process.env.GITHUB_ENV, `CRAFT_I18N_DIR=${i18n}\nCRAFT_I18N_REQUIRED=1\n`);
  }
  const faces = craftFontsFor(pins, id);
  if (faces !== undefined) {
    const fonts = join(into, "craft-fonts");
    putCraftFonts(fonts, faces, id);
    // The editor's build reads these (crates/text/build.rs); CRAFT_FONTS_REQUIRED fails it rather than ship without fonts.
    if (process.env.GITHUB_ENV) appendFileSync(process.env.GITHUB_ENV, `CRAFT_FONTS_DIR=${fonts}\nCRAFT_FONTS_REQUIRED=1\n`);
    console.log(`[craft] CRAFT_FONTS_DIR=${fonts} CRAFT_FONTS_REQUIRED=1`);
  }
  mkdirSync(join(dir, ".cargo"), { recursive: true });
  // An editor that locks other craft-libs crates at another rev (the media editors' formats) keeps those from git.
  const locked = editor.libsLocked === true ? lockedMembers(lock, editor.libsRev) : undefined;
  const section = cargoPatchSection(libsMembers(libsDir).filter((m) => locked === undefined || locked.has(m.name)));
  appendFileSync(join(dir, ".cargo", "config.toml"), `\n# MOSS: craft-libs from the patched checkout (vendor/craft/README.md).\n${section}`);
  console.log(section);
}

if (import.meta.main) {
  try {
    await prepareCraft(process.argv.slice(2));
  } catch (e) {
    console.error(`[craft] ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}

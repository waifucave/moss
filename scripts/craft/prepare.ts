// The Craft editors MOSS builds itself (vendor/craft/README.md): the pinned upstream sources, MOSS's patches on them, and
// the one Cargo lever every editor shares (craft-libs' crates swapped for the patched checkout). Runs on GitHub's runners
// only (.github/workflows/craft-build.yml); nothing here builds, and this Mac never runs `fetch`.
//
//   bun scripts/craft/prepare.ts verify                                   every patch's SHA-256 against pins.json
//   bun scripts/craft/prepare.ts fetch --editor <id> --into <dir>         <dir>/libs and <dir>/<id>, patched, and the
//                                                                         editor's .cargo/config.toml [patch] section
//   bun scripts/craft/prepare.ts fetch --libs-only --libs-rev <rev> --into <dir>   craft-libs alone at another rev (two-revs)
//
// Only inputs are pinned (commits, patch hashes), never an output's digest: a runner image's change must not break a pin.
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const ROOT = resolve(import.meta.dir, "..", "..");
export const PINS_FILE = "vendor/craft/pins.json";
export const LIBS_URL = "https://github.com/storytold/craft-libs";

export interface PatchSet {
  /** The repository the patches apply to, `owner/name`. */
  repo: string;
  /** Patch file name (in its `patches/` folder) to its SHA-256, in the order they apply (by name). */
  patches: Record<string, string>;
}

export interface Pins {
  pins: 1;
  libs: PatchSet & { rev: string };
  egui: { repo: string; rev: string };
  editors: Record<string, PatchSet & { tag: string; commit: string; libsRev: string }>;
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
  if (pins.twoRevs?.rev === pins.libs?.rev) out.push("twoRevs.rev is the pinned craft-libs rev: a second rev proves nothing then");
  const sets: [string, PatchSet][] = [["libs", pins.libs], ...Object.entries(pins.editors ?? {})];
  for (const [id, editor] of Object.entries(pins.editors ?? {})) {
    if (!SHA1.test(editor.commit ?? "")) out.push(`editors.${id}.commit is not a full commit sha`);
    if (editor.libsRev !== pins.libs?.rev) out.push(`editors.${id}.libsRev (${editor.libsRev}) is not libs.rev: the patched craft-libs must be the rev the editor pins`);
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
function checkout(repo: string, commit: string, dir: string): void {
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

function libsMembers(libsDir: string): { name: string; dir: string }[] {
  const meta = JSON.parse(run(["cargo", "metadata", "--no-deps", "--format-version", "1", "--offline"], libsDir)) as { packages: { name: string; manifest_path: string }[] };
  return meta.packages.map((p) => ({ name: p.name, dir: resolve(p.manifest_path, "..") }));
}

function main(argv: string[]): void {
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
  const libsRev = flag("--libs-rev") ?? pins.libs.rev;
  const libsDir = join(into, "libs");
  checkout(pins.libs.repo, libsRev, libsDir);
  applyAll(libsDir, orderedPatches(pins.libs).map((n) => join(patchDir("libs"), n)));
  if (rest.includes("--libs-only")) return;
  const id = flag("--editor") ?? "";
  const editor = pins.editors[id];
  if (editor === undefined) throw new Error(`no editor ${JSON.stringify(id)} in pins.json`);
  const dir = join(into, id);
  checkout(editor.repo, editor.commit, dir);
  applyAll(dir, orderedPatches(editor).map((n) => join(patchDir(id), n)));
  mkdirSync(join(dir, ".cargo"), { recursive: true });
  const section = cargoPatchSection(libsMembers(libsDir));
  appendFileSync(join(dir, ".cargo", "config.toml"), `\n# MOSS: craft-libs from the patched checkout (vendor/craft/README.md).\n${section}`);
  console.log(section);
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(`[craft] ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}

// What brings this checkout's harness into an older tree for the upgrade pair's old half (upgrade.ts). The old half runs
// this checkout's run.ts inside the old tree, so the old tree's product code (everything outside scripts/) is what it
// drives. The copy carries the whole scripts/acceptance folder but the old core's own daemon seam (daemon.ts stays the old
// tree's), and every other file under scripts/ that run.ts reaches through local imports, transitively, into a folder
// beside the old tree's own scripts/ (CARRIED_DIR), which the copy never writes.
// Each file's imports are read the way Bun reads them: type-only imports are dropped, a dynamic import with a fixed path
// counts. Product code is never copied: an import of product code the old tree lacks is named, not mended.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

/** The harness's entry: the old half is `run.ts --keep-state`. */
export const HARNESS_ENTRY = "scripts/acceptance/run.ts";
const HARNESS_DIR = "scripts/acceptance";
/** The old core's own daemon seam: the old tree keeps its daemon.ts, so what that file imports is the old tree's own. */
export const KEPT_OLD = "scripts/acceptance/daemon.ts";

export interface ImportEdge {
  from: string;
  to: string;
  spec: string;
  dynamic: boolean;
}

export interface HarnessClosure {
  /** Every file under scripts/ the entry reaches (repo-relative, `/`-separated), the entry included, KEPT_OLD left out. */
  carried: string[];
  /** Each local import of a carried file that resolves in this checkout, to a carried file or to product code. */
  edges: ImportEdge[];
  /** Local imports of a carried file that resolve to no file in this checkout. */
  unresolved: { from: string; spec: string }[];
}

const posix = (p: string): string => p.split(sep).join("/");
const SUFFIXES = ["", ".ts", ".tsx", ".js", ".mjs", "/index.ts", "/index.tsx", "/index.js"];
const CODE = /\.(ts|tsx|js|mjs)$/;

function resolveLocal(root: string, fromRel: string, spec: string): string | undefined {
  const base = resolve(root, dirname(fromRel), spec);
  const tries = SUFFIXES.map((s) => base + s);
  if (spec.endsWith(".js")) tries.push(`${base.slice(0, -3)}.ts`);
  for (const t of tries) if (existsSync(t) && statSync(t).isFile()) return posix(relative(root, t));
  return undefined;
}

const tsReader = new Bun.Transpiler({ loader: "ts", ...({ macro: false } as object) });
const tsxReader = new Bun.Transpiler({ loader: "tsx", ...({ macro: false } as object) });

/** A file's relative imports (`./`, `../`), as Bun loads them. */
export function localImports(src: string, file: string): { spec: string; dynamic: boolean }[] {
  const reader = file.endsWith(".tsx") ? tsxReader : tsReader;
  // The scanner refuses a `#!` line (run.ts starts with one); Bun drops it when it runs the file.
  const body = src.startsWith("#!") ? src.slice(src.indexOf("\n") + 1) : src;
  return reader
    .scanImports(body)
    // An installed package reached by a relative path is the tree's install, not one of its files.
    .filter((i) => (i.path.startsWith("./") || i.path.startsWith("../")) && !i.path.includes("/node_modules/"))
    .map((i) => ({ spec: i.path, dynamic: i.kind === "dynamic-import" }));
}

/** The files under scripts/ the harness's entry reaches in `root`, and every local import among them. */
export function harnessClosure(root: string, entry: string = HARNESS_ENTRY): HarnessClosure {
  const carried = new Set<string>();
  const edges: ImportEdge[] = [];
  const unresolved: { from: string; spec: string }[] = [];
  const queue: string[] = [entry];
  while (queue.length > 0) {
    const file = queue.shift()!;
    if (carried.has(file) || file === KEPT_OLD) continue;
    carried.add(file);
    if (!CODE.test(file)) continue;
    for (const { spec, dynamic } of localImports(readFileSync(join(root, file), "utf8"), file)) {
      const to = resolveLocal(root, file, spec);
      if (to === undefined) {
        unresolved.push({ from: file, spec });
        continue;
      }
      edges.push({ from: file, to, spec, dynamic });
      if (to.startsWith("scripts/") && !carried.has(to)) queue.push(to);
    }
  }
  return { carried: [...carried].sort(), edges, unresolved };
}

/** Where the copy puts the carried files from outside scripts/acceptance: a folder beside the old tree's own scripts/, at
 *  the same depth, so their imports of product code (`../../packages/…`) and of each other read the same. The old tree's
 *  own scripts/ is never written: its app and engine builds import files there (scripts/test-build.ts), and the old half
 *  must build the old tree as it was. */
export const CARRIED_DIR = "harness-scripts";

/** Where a file of this checkout lands in the old tree. */
export function placed(file: string): string {
  if (file.startsWith(`${HARNESS_DIR}/`)) return file;
  if (file.startsWith("scripts/")) return `${CARRIED_DIR}/${file.slice("scripts/".length)}`;
  return file;
}

/** The imports among the harness's files whose target, where the copy puts it, the tree doesn't hold. */
export function missingIn(tree: string, closure: HarnessClosure): ImportEdge[] {
  return closure.edges.filter((e) => !existsSync(join(tree, placed(e.to))));
}

const spec = (fromFile: string, toFile: string): string => {
  const r = posix(relative(dirname(fromFile), toFile));
  return r.startsWith(".") ? r : `./${r}`;
};

/** A carried file's text with each import whose target moved relative to it pointed at where the copy put the target. */
function rewritten(text: string, file: string, edges: ImportEdge[]): string {
  let out = text;
  for (const e of edges) {
    if (e.from !== file || !e.to.startsWith("scripts/")) continue;
    if (spec(file, e.to) === spec(placed(file), placed(e.to))) continue;
    const to = spec(placed(file), placed(e.to));
    for (const q of ['"', "'", "`"]) out = out.split(`${q}${e.spec}${q}`).join(`${q}${to}${q}`);
  }
  return out;
}

export interface HarnessCopy {
  closure: HarnessClosure;
  /** The carried files from outside scripts/acceptance, where the copy put them (under CARRIED_DIR). */
  outside: string[];
  /** Imports whose target the old tree still lacks after the copy: product code only, as every harness file is carried. */
  missing: ImportEdge[];
}

/** Brings this checkout's harness (`repo`) into the old tree (`tree`): the scripts/acceptance folder but daemon.ts, and
 *  every other file under scripts/ that run.ts reaches, into CARRIED_DIR, with the imports that cross between the two
 *  pointed at the copies. Nothing outside scripts/acceptance that the old tree holds is changed. */
export function copyHarness(repo: string, tree: string): HarnessCopy {
  const closure = harnessClosure(repo);
  const from = join(repo, HARNESS_DIR);
  const into = join(tree, HARNESS_DIR);
  mkdirSync(into, { recursive: true });
  for (const f of readdirSync(from)) if (f !== "daemon.ts") cpSync(join(from, f), join(into, f), { recursive: true });
  for (const f of closure.carried) {
    const dst = join(tree, placed(f));
    mkdirSync(dirname(dst), { recursive: true });
    if (CODE.test(f)) writeFileSync(dst, rewritten(readFileSync(join(repo, f), "utf8"), f, closure.edges));
    else cpSync(join(repo, f), dst);
  }
  const outside = closure.carried.filter((f) => !f.startsWith(`${HARNESS_DIR}/`)).map(placed);
  return { closure, outside, missing: missingIn(tree, closure) };
}

    // An installed package reached by a relative path is the tree's install, not one of its files.
    .filter((i) => (i.path.startsWith("./") || i.path.startsWith("../")) && !i.path.includes("/node_modules/"))// What brings this checkout's harness into an older tree for the upgrade pair's old half (upgrade.ts). The old half runs
// this checkout's run.ts inside the old tree, so the old tree's product code (everything outside scripts/) is what it
// drives. The copy carries the whole scripts/acceptance folder but the old core's own daemon seam (daemon.ts stays the old
// tree's), and every other file under scripts/ that run.ts reaches through local imports, transitively, at the same path.
// Each file's imports are read the way Bun reads them: type-only imports are dropped, a dynamic import with a fixed path
// counts. Product code is never copied: an import of product code the old tree lacks is named, not mended.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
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

const tsReader = new Bun.Transpiler({ loader: "ts" });
const tsxReader = new Bun.Transpiler({ loader: "tsx" });

/** A file's relative imports (`./`, `../`), as Bun loads them. */
export function localImports(src: string, file: string): { spec: string; dynamic: boolean }[] {
  const reader = file.endsWith(".tsx") ? tsxReader : tsReader;
  return reader
    .scanImports(src)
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

/** The imports among the harness's files whose target the tree doesn't hold. */
export function missingIn(tree: string, closure: HarnessClosure): ImportEdge[] {
  return closure.edges.filter((e) => !existsSync(join(tree, e.to)));
}

export interface HarnessCopy {
  closure: HarnessClosure;
  /** The carried files from outside scripts/acceptance. */
  outside: string[];
  /** Those of them the old tree held with other contents (this checkout's copy is used). */
  replaced: string[];
  /** Imports whose target the old tree still lacks after the copy: product code only, as every harness file is carried. */
  missing: ImportEdge[];
}

/** Brings this checkout's harness (`repo`) into the old tree (`tree`): the scripts/acceptance folder but daemon.ts, and
 *  every file under scripts/ that run.ts reaches. */
export function copyHarness(repo: string, tree: string): HarnessCopy {
  const closure = harnessClosure(repo);
  const from = join(repo, HARNESS_DIR);
  const into = join(tree, HARNESS_DIR);
  mkdirSync(into, { recursive: true });
  for (const f of readdirSync(from)) if (f !== "daemon.ts") cpSync(join(from, f), join(into, f), { recursive: true });
  const outside = closure.carried.filter((f) => !f.startsWith(`${HARNESS_DIR}/`));
  const replaced: string[] = [];
  for (const f of outside) {
    const dst = join(tree, f);
    if (existsSync(dst) && !readFileSync(dst).equals(readFileSync(join(repo, f)))) replaced.push(f);
    mkdirSync(dirname(dst), { recursive: true });
    cpSync(join(repo, f), dst);
  }
  return { closure, outside, replaced, missing: missingIn(tree, closure) };
}

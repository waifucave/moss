// What a plugin's loader configs reach (#234's review, F2, the controller's ruling): a `tsconfig*.json` or
// `jsconfig*.json` can pull in another file through `extends` (a chain of them) and send imports elsewhere through
// `compilerOptions.paths` and `baseUrl`, and a `package.json` maps imports through `imports` and `exports`. Every file
// they reach inside the plugin counts as code, so a changed `base.json` waits for a new OK; a target outside the
// plugin's tree makes the plugin invalid, since a plugin never pulls in code or config from elsewhere.
import { readFileSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import { join } from "node:path";
import { CLIENT_BARE_IMPORTS, parseJsonc } from "@waifucave/moss-plugin-sdk";
import type { ValidationIssue } from "@waifucave/moss-protocol";
import { newSdkSpecifier } from "../old-names";

/** The biggest loader config read when following `extends` and `paths`. */
const LOADER_CONFIG_MAX_BYTES = 1024 * 1024;
/** The biggest script whose imports are read; a bigger one can't be checked, so the plugin is invalid. */
const CODE_MAX_BYTES = 16 * 1024 * 1024;

/** `loaderReach` over a folder on disk, given its files (tree paths). */
export function folderLoaderReach(folder: string, files: readonly string[]): LoaderReach {
  return toEnd(folderSteps(folder, files));
}

/** How long the engine reads on before what waits (a window's call, a link) has its turn. */
const TURN_MS = 15;

/** The same for the engine as it runs: MOSS's own tree has hundreds of code files, and read in one go they held everything else up as it started. */
export async function folderLoaderReachInTurns(folder: string, files: readonly string[], o: { turn?: () => Promise<void>; now?: () => number } = {}): Promise<LoaderReach> {
  const turn = o.turn ?? (() => new Promise<void>((r) => { setImmediate(r); }));
  const now = o.now ?? (() => performance.now());
  const steps = folderSteps(folder, files);
  let since = now();
  for (;;) {
    const s = steps.next();
    if (s.done === true) return s.value;
    if (now() - since < TURN_MS) continue;
    await turn();
    since = now();
  }
}

const toEnd = (steps: Generator<void, LoaderReach>): LoaderReach => { for (;;) { const s = steps.next(); if (s.done === true) return s.value; } };

function folderSteps(folder: string, files: readonly string[]): Generator<void, LoaderReach> {
  const read = (max: number) => (path: string) => {
    try {
      const abs = join(folder, path);
      return statSync(abs).size <= max ? readFileSync(abs, "utf8") : undefined;
    } catch {
      return undefined;
    }
  };
  const readConfig = read(LOADER_CONFIG_MAX_BYTES);
  return reachSteps(files, readConfig, read(CODE_MAX_BYTES), pluginEntries(files, readConfig));
}

const MANIFEST = /(^|\/)moss\.json$/i;
/** Files no program runs as code: pictures, styles, fonts, models, documents and data. */
const DATA_FILE = /\.(?:png|jpe?g|gif|webp|avif|svg|ico|bmp|css|json|jsonc|json5|md|markdown|txt|html?|woff2?|ttf|otf|moc3|vrm|glb|gltf|wav|mp3|ogg|m4a|mp4|webm|toml|ya?ml|lock|csv|pdf)$/i;

/** Every manifest's entries in a plugin tree (`LoaderEntries`): each `client.entry`, and, as other code, a host entry
 *  and every string a manifest holds elsewhere that names a script in the tree (a token of a command, `${plugin}/…`
 *  included), whatever field it is in, so a file a server, a hook or a command runs never counts as the client's only. */
export function pluginEntries(files: readonly string[], readText: (path: string) => string | undefined): LoaderEntries {
  const have = new Set(files);
  const client: string[] = [];
  const other: string[] = [];
  // A token naming a file in the tree that a program may run: code, or any file that isn't plainly data (a shell
  // script, a file with no extension), which `loaderReach` can't follow and so takes as opaque.
  const script = (base: string, raw: string): string | undefined => {
    const t = raw.replace(/^\$\{(?:plugin|root)\}\//, "").replace(/^["']|["']$/g, "");
    const r = t === "" ? undefined : resolve(base, t);
    return r !== undefined && have.has(r) && !MANIFEST.test(r) && !DATA_FILE.test(r) ? r : undefined;
  };
  for (const m of files.filter((f) => MANIFEST.test(f) && !f.split("/").includes("node_modules"))) {
    const text = readText(m);
    const parsed = text === undefined ? undefined : parseJsonc(text);
    const manifest = parsed?.ok === true && parsed.value !== null && typeof parsed.value === "object" ? (parsed.value as Record<string, unknown>) : undefined;
    if (manifest === undefined) continue;
    const base = dirOf(m);
    const c = manifest.client as { entry?: unknown } | undefined;
    if (typeof c?.entry === "string") {
      const r = resolve(base, c.entry);
      if (r !== undefined) client.push(r);
    }
    const walk = (v: unknown, inClient: boolean): void => {
      if (typeof v === "string") {
        if (inClient) return;
        // `--require=./x.js` names its script after the `=`.
        for (const tok of v.split(/[\s=]+/)) {
          const r = script(base, tok);
          if (r !== undefined) other.push(r);
        }
      } else if (Array.isArray(v)) for (const x of v) walk(x, inClient);
      else if (v !== null && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, inClient || (v === manifest && k === "client"));
    };
    walk(manifest, false);
  }
  return { client, other };
}

/** Reaching outside the tree, as the errors that make a plugin invalid (`loader_outside`). */
export function loaderOutsideIssues(reach: LoaderReach): ValidationIssue[] {
  return [
    ...reach.outside.map((o): ValidationIssue => ({
      severity: "error", refuses: "plugin", code: "loader_outside", file: o.file, path: "",
      message: `${o.file}'s ${o.field} reaches "${o.target}", outside the plugin; a plugin can't pull in code or config from elsewhere`,
    })),
    ...reach.missing.map((m): ValidationIssue => ({
      severity: "error", refuses: "plugin", code: "dependency_missing", file: m.file, path: "",
      message: m.field === "size"
        ? `${m.file} is too big for its imports to be checked`
        : m.field === "old-sdk"
          ? `${m.file} imports "${m.target}", the plugin SDK's old name, from code that runs outside the page: change the import to "${newSdkSpecifier(m.target)}"`
        : m.field === "import"
          ? `${m.file} imports "${m.target}", which the plugin doesn't ship: add "${m.target}" to the plugin's own node_modules (an optional import in a try/catch counts too, since Bun would look for it in the folders above the plugin)`
          : `${m.file} declares "${m.target}" in ${m.field}, which the plugin doesn't ship: add "${m.target}" to the plugin's own node_modules`,
    })),
  ];
}

export interface LoaderReach {
  /** Tree paths (relative to the plugin folder, with `/`) reached inside the plugin, to count as code. */
  inside: string[];
  /** Why the plugin reaches outside its tree: the config file, the field and the target as written. */
  outside: { file: string; field: string; target: string }[];
  /** Dependencies a script imports or a package.json declares that the plugin doesn't ship (#234's check 4, H1):
   *  Bun would look for them in the folders above the plugin, where the load guard can't see every file. `field`
   *  `size`: a script too big to check. */
  missing: { file: string; field: string; target: string }[];
}

/** What a plugin may import without shipping it: MOSS's shared packages, which the load guard lets in. The plugin SDK's
 *  old name (`old-names.ts`) is not one: the builder resolves it in a page's code, and code that runs from source (a
 *  host, a hook, a server, a command) is told to take the new name (`loaderReach`). */
export const SHARED_PLUGIN_PACKAGES: readonly string[] = ["@waifucave/moss-plugin-sdk", "@waifucave/moss-protocol", "zod"];

const CODE = /\.(?:[mc]?[jt]s|[jt]sx)$/i;
const loaderOf = (path: string): "js" | "jsx" | "ts" | "tsx" =>
  /\.tsx$/i.test(path) ? "tsx" : /\.jsx$/i.test(path) ? "jsx" : /\.[mc]?ts$/i.test(path) ? "ts" : "js";
/** The package a bare specifier names (`dep`, `@scope/dep`), or undefined for none. */
const packageOf = (spec: string): string | undefined => {
  const parts = spec.split("/");
  const name = spec.startsWith("@") ? (parts.length >= 2 ? parts.slice(0, 2).join("/") : undefined) : parts[0];
  return name === undefined || name === "" || name.includes("..") ? undefined : name;
};

const TS_CONFIG = /(^|\/)(tsconfig|jsconfig)(\.[^/]*)?\.json$/i;
const PACKAGE = /(^|\/)package\.json$/i;
/** The most config files followed through `extends` for one plugin. */
const MAX_CONFIGS = 256;

/** The folder a tree path sits in, with a trailing `/` ("" at the root). */
const dirOf = (path: string) => path.slice(0, path.lastIndexOf("/") + 1);

/** A wildcard target with `..` after its `*` climbs from wherever the `*` lands: it can reach anywhere. */
const climbsAfterStar = (target: string) => {
  const star = target.indexOf("*");
  return star >= 0 && target.slice(star + 1).replace(/\\/g, "/").split("/").includes("..");
};

/** `rel` resolved against folder `dir` (both tree paths); undefined when it climbs out of the plugin. */
function resolve(dir: string, rel: string): string | undefined {
  if (rel.startsWith("/") || /^[A-Za-z]:[\\/]/.test(rel) || rel.startsWith("\\\\")) return undefined;
  const out: string[] = [];
  for (const seg of `${dir}${rel}`.replace(/\\/g, "/").split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (out.length === 0) return undefined;
      out.pop();
    } else out.push(seg);
  }
  return out.join("/");
}

/** A Node or Bun built-in module (`fs`, `node:fs`, `bun:sqlite`). */
const builtin = (spec: string) => spec.startsWith("node:") || spec.startsWith("bun:") || builtinModules.includes(spec.split("/")[0]!) || builtinModules.includes(spec);

/** Follows every loader config among `files` (tree paths). `readText` gives a file's text, or undefined. */
/** A plugin tree's entry files (tree paths): its clients' (`client.entry`, each plugin's in the tree) and every other
 *  file its manifests name as code to run (a host entry, an MCP server's or a hook's script, a command's). */
export interface LoaderEntries {
  client: readonly string[];
  other: readonly string[];
}

export function loaderReach(files: readonly string[], readText: (path: string) => string | undefined, readCode: (path: string) => string | undefined = readText, entries?: LoaderEntries): LoaderReach {
  return toEnd(reachSteps(files, readText, readCode, entries));
}

/** `loaderReach`, a step per code file. */
function* reachSteps(files: readonly string[], readText: (path: string) => string | undefined, readCode: (path: string) => string | undefined, entries?: LoaderEntries): Generator<void, LoaderReach> {
  const have = new Set(files);
  const inside = new Set<string>();
  const outside: LoaderReach["outside"] = [];
  const missing: LoaderReach["missing"] = [];
  /** The files Bun may load for a path it was given: the path itself, with a script extension, or its `index`. */
  const loadCandidates = (path: string): string[] => {
    const exts = ["", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts", ".json"];
    return [...exts.map((e) => `${path}${e}`), ...exts.slice(1).map((e) => `${path}/index${e}`)].filter((c) => have.has(c));
  };
  /** `paths` keys, as patterns: a bare import matching one is the config's alias, not a dependency. */
  const aliases: { pattern: RegExp; targets: string[]; base: string }[] = [];
  /** Files a package.json entry names (`main`, `module`, `browser`, every `exports` condition, `imports`), whatever
   *  their extension: Bun loads them, so their imports are read too (#234's check 6, L4). */
  const named = new Set<string>();
  const seen = new Set<string>();
  const queue = files.filter((f) => TS_CONFIG.test(f));
  const parse = (path: string): Record<string, unknown> | undefined => {
    const text = readText(path);
    if (text === undefined) return undefined;
    const r = parseJsonc(text);
    return r.ok && r.value !== null && typeof r.value === "object" && !Array.isArray(r.value) ? (r.value as Record<string, unknown>) : undefined;
  };
  // A target as a file: as written, else with `.json` (TypeScript's rule for `extends`).
  const asFile = (path: string) => (have.has(path) ? path : have.has(`${path}.json`) ? `${path}.json` : path);
  // A bare `extends` (a package's config) is looked for in node_modules folders from the config's folder up.
  const fromPackages = (dir: string, spec: string): string | undefined => {
    for (let d = dir; ; d = dirOf(d.slice(0, -1))) {
      const p = resolve(d, `node_modules/${spec}`);
      if (p !== undefined && (have.has(p) || have.has(`${p}.json`) || have.has(`${p}/tsconfig.json`))) return have.has(`${p}/tsconfig.json`) ? `${p}/tsconfig.json` : asFile(p);
      if (d === "") return undefined;
    }
  };
  const reach = (file: string, field: string, target: string, base: string, isConfig: boolean) => {
    const bare = !target.startsWith(".") && !target.startsWith("/") && !/^[A-Za-z]:/.test(target) && !target.startsWith("\\");
    const path = bare && isConfig ? fromPackages(base, target) : resolve(base, target);
    if (path === undefined) {
      outside.push({ file, field, target });
      return;
    }
    const f = asFile(path);
    inside.add(f);
    if (isConfig && !seen.has(f)) queue.push(f);
  };
  while (queue.length > 0 && seen.size < MAX_CONFIGS) {
    const file = queue.shift()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const cfg = parse(file);
    if (cfg === undefined) continue;
    const dir = dirOf(file);
    const ext = cfg.extends;
    for (const t of typeof ext === "string" ? [ext] : Array.isArray(ext) ? ext : []) if (typeof t === "string") reach(file, "extends", t, dir, true);
    const opts = cfg.compilerOptions !== null && typeof cfg.compilerOptions === "object" ? (cfg.compilerOptions as Record<string, unknown>) : {};
    let base = dir;
    if (typeof opts.baseUrl === "string") {
      const b = resolve(dir, opts.baseUrl);
      if (b === undefined) {
        outside.push({ file, field: "compilerOptions.baseUrl", target: opts.baseUrl });
        continue;
      }
      base = b === "" ? "" : `${b}/`;
    }
    const paths = opts.paths !== null && typeof opts.paths === "object" ? (opts.paths as Record<string, unknown>) : {};
    for (const [key, targets] of Object.entries(paths)) {
      aliases.push({
        pattern: new RegExp(`^${key.split("*").map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("(.*)")}$`),
        targets: (Array.isArray(targets) ? targets : []).filter((t): t is string => typeof t === "string"),
        base,
      });
      for (const t of Array.isArray(targets) ? targets : []) {
        if (typeof t !== "string") continue;
        // A wildcard target names everything under its prefix.
        const star = t.indexOf("*");
        const prefix = star < 0 ? t : t.slice(0, star);
        const resolved = climbsAfterStar(t) ? undefined : resolve(base, prefix === "" ? "." : prefix);
        if (resolved === undefined) {
          outside.push({ file, field: `compilerOptions.paths.${key}`, target: t });
          continue;
        }
        if (star < 0) inside.add(asFile(resolved));
        else for (const f of files) if (f.startsWith(resolved)) inside.add(f);
      }
    }
    // A path-like `jsxImportSource` is where the JSX runtime loads from (a bare one is a dependency's name).
    const jsx = opts.jsxImportSource;
    if (typeof jsx === "string" && (jsx.startsWith(".") || jsx.startsWith("/") || /^[A-Za-z]:/.test(jsx) || jsx.startsWith("\\"))) {
      const resolved = resolve(dir, jsx);
      if (resolved === undefined) outside.push({ file, field: "compilerOptions.jsxImportSource", target: jsx });
      else for (const f of files) if (f === resolved || f.startsWith(`${resolved}/`)) inside.add(f);
    }
  }
  /** Every folder a file of the plugin is in, with its trailing `/`. */
  const folders = new Set<string>();
  for (const f of files) for (let d = dirOf(f); d !== "" && !folders.has(d); d = dirOf(d.slice(0, -1))) folders.add(d);
  // The folder of the dependency a bare specifier names (`dep/x`, `@scope/dep/x`), found in a node_modules folder from
  // `dir` up inside the plugin; undefined when the plugin has none.
  const dependencyFolder = (dir: string, spec: string): string | undefined => {
    const parts = spec.split("/");
    const name = spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!;
    if (name === "" || name === "." || name === ".." || name.includes("..") || (spec.startsWith("@") && parts.length < 2)) return undefined;
    for (let d = dir; ; d = dirOf(d.slice(0, -1))) {
      const folder = `${d}node_modules/${name}/`;
      if (folders.has(folder)) return folder;
      if (d === "") return undefined;
    }
  };
  // package.json `imports` and `exports`: a relative target stays inside the plugin, and counts as code.
  for (const file of files.filter((f) => PACKAGE.test(f))) {
    const pkg = parse(file);
    if (pkg === undefined) continue;
    // `relative`: a bare target is a file of the package's (main, module, a string browser), not a dependency's name.
    const targets: { field: string; target: string; relative: boolean }[] = [];
    const walk = (field: string, v: unknown, relative = false) => {
      if (typeof v === "string") targets.push({ field, target: v, relative });
      else if (Array.isArray(v)) v.forEach((x) => walk(field, x));
      else if (v !== null && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(`${field}.${k}`, x);
    };
    walk("imports", pkg.imports);
    walk("exports", pkg.exports);
    walk("main", pkg.main, true);
    walk("module", pkg.module, true);
    walk("browser", pkg.browser, true);
    for (const { field, target, relative } of targets) {
      if (!relative && !target.startsWith(".") && !target.startsWith("/") && !/^[A-Za-z]:/.test(target) && !target.startsWith("\\")) {
        // A dependency's name. In `imports` it must be a built-in module or one in the plugin's own node_modules, so a
        // program that isn't Bun (which MOSS's load guard doesn't hold) can't be sent elsewhere by it (#234's check 3).
        if (field.startsWith("imports") && !builtin(target) && dependencyFolder(dirOf(file), target) === undefined) outside.push({ file, field, target });
        continue;
      }
      const star = target.indexOf("*");
      const prefix = star < 0 ? target : target.slice(0, star);
      const resolved = climbsAfterStar(target) ? undefined : resolve(dirOf(file), prefix === "" ? "." : prefix);
      if (resolved === undefined) outside.push({ file, field, target });
      else if (star < 0) {
        inside.add(resolved);
        for (const f of loadCandidates(resolved)) named.add(f);
      } else {
        for (const f of files) {
          if (!f.startsWith(resolved)) continue;
          inside.add(f);
          named.add(f);
        }
      }
    }
  }
  // The dependencies a script imports and a package.json declares (#234's check 4, H1), shipped in the plugin's own
  // node_modules; an import that isn't a dependency stays inside the plugin.
  const selfNames = new Set<string>();
  for (const file of files.filter((f) => PACKAGE.test(f))) {
    const name = parse(file)?.name;
    if (typeof name === "string") selfNames.add(name);
  }
  const shipped = (fromDir: string, spec: string): boolean => {
    const name = packageOf(spec);
    return name !== undefined && (SHARED_PLUGIN_PACKAGES.includes(name) || selfNames.has(name) || dependencyFolder(fromDir, spec) !== undefined);
  };
  // A `paths` alias stands in for a dependency only when a file it names exists (#234's check 6, L4): otherwise Bun
  // goes on to look for the bare name in the folders above the plugin.
  const aliasResolves = (spec: string): boolean | undefined => {
    let matched = false;
    for (const a of aliases) {
      const m = a.pattern.exec(spec);
      if (m === null) continue;
      matched = true;
      for (const t of a.targets) {
        const target = t.includes("*") ? t.replace("*", m[1] ?? "") : t;
        const path = climbsAfterStar(t) ? undefined : resolve(a.base, target);
        if (path !== undefined && loadCandidates(path).length > 0) return true;
      }
    }
    return matched ? false : undefined;
  };
  const scanned = files.filter((f) => (CODE.test(f) && !/\.d\.[mc]?ts$/i.test(f)) || named.has(f));
  // The import graph, for which files only a client reaches: a path import's files; a file whose import goes where
  // this can't follow (a `paths` alias, a package's `#imports`, the plugin's own package name) is marked, and reach
  // through it counts as reach to everything.
  const edges = new Map<string, string[]>();
  const opaque = new Set<string>();
  const unshipped: { file: string; spec: string }[] = [];
  const scanners = new Map<string, Bun.Transpiler>();
  const scannerOf = (loader: ReturnType<typeof loaderOf>): Bun.Transpiler => {
    let t = scanners.get(loader);
    if (t === undefined) scanners.set(loader, (t = new Bun.Transpiler({ loader, ...({ macro: false } as object) })));
    return t;
  };
  for (const file of scanned) {
    yield;
    const text = readCode(file);
    if (text === undefined) {
      missing.push({ file, field: "size", target: "" });
      opaque.add(file);
      continue;
    }
    let imports: { path: string }[];
    try {
      imports = scannerOf(loaderOf(file)).scanImports(text);
    } catch {
      continue; // it doesn't parse, so it doesn't run
    }
    const to: string[] = [];
    // Bun's scan names a JSX file's `react` twice (its import and the JSX transform's), so each name counts once.
    for (const spec of new Set(imports.map((i) => i.path))) {
      if (builtin(spec)) continue;
      if (spec.startsWith("#")) {
        opaque.add(file);
        continue;
      }
      if (spec.startsWith(".") || spec.startsWith("/") || spec.startsWith("\\") || /^[A-Za-z]:/.test(spec) || /^[a-z][a-z0-9+.-]*:/i.test(spec)) {
        // A path import stays inside the plugin; a URL or an absolute path never does.
        const r = spec.startsWith(".") ? resolve(dirOf(file), spec) : undefined;
        if (r === undefined) outside.push({ file, field: "import", target: spec });
        else to.push(...loadCandidates(r));
        continue;
      }
      if (aliasResolves(spec) === true) {
        opaque.add(file);
        continue;
      }
      if (selfNames.has(packageOf(spec) ?? "")) opaque.add(file);
      if (!shipped(dirOf(file), spec)) unshipped.push({ file, spec });
    }
    edges.set(file, to);
  }
  // What each kind of entry reaches. A client's file may import what every layer's import map provides
  // (`CLIENT_BARE_IMPORTS`, which its build keeps for the map) without shipping it, but only a file no other entry
  // reaches: Bun, running a host's, a hook's or a server's code, would look for the name in the folders above the
  // plugin. A file no entry reaches, and every file when the other entries' reach can't be followed, keeps the check.
  // This scan is an early, friendly error at install, not the wall: what stops a plugin process loading code from
  // above its folder is the load guard preloaded into every plugin process (`plugin-run.ts`), and a layer gets React
  // and the UI SDK from its import map whatever the plugin ships. What the scan can't follow (a computed `import()`,
  // `require` of a variable, a Worker's path, `eval`) isn't followed here; it is refused at run time if it leaves the
  // folder.
  const reachOf = (starts: readonly string[]): { files: Set<string>; opaque: boolean } => {
    const seen = new Set<string>();
    let blind = false;
    const queue = starts.flatMap((s) => (have.has(s) ? [s] : loadCandidates(s)));
    // An entry the scan doesn't read as code (a shell script, a file with no extension) runs what it likes.
    if (queue.some((f) => !CODE.test(f))) blind = true;
    while (queue.length > 0) {
      const f = queue.pop()!;
      if (seen.has(f)) continue;
      seen.add(f);
      if (opaque.has(f)) blind = true;
      for (const n of edges.get(f) ?? []) if (!seen.has(n)) queue.push(n);
    }
    return { files: seen, opaque: blind };
  };
  const clientReach = entries === undefined ? new Set<string>() : reachOf(entries.client).files;
  const otherReach = entries === undefined ? { files: new Set<string>(), opaque: true } : reachOf(entries.other);
  const clientOnly = (file: string) => !otherReach.opaque && clientReach.has(file) && !otherReach.files.has(file);
  for (const { file, spec } of unshipped) {
    if (clientOnly(file) && (CLIENT_BARE_IMPORTS as readonly string[]).includes(spec)) continue;
    // The plugin SDK's old name: a page's code builds through the registry's builder, which reads the name second; code
    // that runs from source doesn't, so its author is told the new name.
    if (newSdkSpecifier(spec) !== undefined) {
      if (!clientOnly(file)) missing.push({ file, field: "old-sdk", target: spec });
      continue;
    }
    missing.push({ file, field: "import", target: spec });
  }
  for (const file of files.filter((f) => PACKAGE.test(f) && !f.split("/").includes("node_modules"))) {
    const pkg = parse(file);
    if (pkg === undefined) continue;
    for (const field of ["dependencies", "optionalDependencies", "peerDependencies"]) {
      const deps = pkg[field];
      if (deps === null || typeof deps !== "object") continue;
      for (const name of Object.keys(deps)) if (!shipped(dirOf(file), name)) missing.push({ file, field, target: name });
    }
  }
  return { inside: [...inside].sort(), outside, missing };
}

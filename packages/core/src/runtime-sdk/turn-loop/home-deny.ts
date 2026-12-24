// The MOSS home is default-deny for a coding session's Bash: it reads the folders it is given and nothing else.
// Owner: lane A. A coding session's list (its store, run folder, outputs and working directories) is built here by
// `homeDenyRead`; a bot's comes from lane C's fence (`sandboxSettingsOf`).
//
// One deny and the keep list (agent runtime 0.0.94, `sandbox.filesystem.allowRead`): the home is read-denied whole and
// each kept folder is allowed inside it; a folder where only some entries are readable is denied inside the allow and
// its kept names allowed inside that (the deepest rule wins, on both OSes, for the shell and the file tools). A folder
// another session makes later is under the deny from the start, so no command, however long it runs, can read it. The
// names that matter stay denied by name, whether or not they exist yet (`homeNamedDenials`). An allow is a plain path;
// a home whose path holds a glob character (`[`) has its deny spelled as a glob, inside which no allow counts: there
// the whole home is unreadable (fails closed).
import { lstatSync, readdirSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Os } from "@waifucave/moss-protocol";
import { fenceLayout } from "../../fence/layout";
import { SECRET_FILE_NAMES } from "../../secrets/secret-files";
import { escapeSandboxGlobPath } from "../host/run-home/settings";

/** The generated config copies of a run folder or a staging root (the MCP fold with stdio servers' `env`, the
 *  official child's credentials): never readable by a runner's Bash. */
export const CONFIG_COPY_FILES = [".moss.json", ".claude.json", ".credentials.json"] as const;

export function hostOsOf(platform: NodeJS.Platform = process.platform): Os {
  return platform === "win32" ? "windows" : platform === "darwin" ? "macos" : "linux";
}

/** Paths in the home denied by name, whether or not they exist yet: the fenced set's paths inside the home on this OS,
 *  and the secrets file and its keys (a file secret store's, on every OS). */
export function homeNamedDenials(home: string, os: Os = hostOsOf()): string[] {
  const out = new Set<string>();
  for (const paths of Object.values(fenceLayout(home, os))) for (const p of paths) if (strictlyInside(p, home)) out.add(resolve(p));
  for (const name of SECRET_FILE_NAMES) out.add(join(resolve(home), name));
  return [...out].sort();
}

/** The config copies under every staging root, at any depth, in the sandbox's glob grammar. */
export function configCopyDenies(staging: { base: string; prefix: string }): string[] {
  const root = `${escapeSandboxGlobPath(resolve(staging.base))}/${staging.prefix}*`;
  return [...CONFIG_COPY_FILES.map((f) => `${root}/**/${f}`), `${root}/**/backups`];
}

/** The config copies in a runtime's own home (`dir`): at its top, spelled exactly, and at any depth below it. The
 *  runtime reads its own top-level MCP list past a denial only when that denial names the file exactly (the agent SDK's
 *  `readOwnGlobalMcpControl`); a pattern that also matches it would keep the session's MCP servers from loading. */
export function ownHomeConfigDenies(dir: string): string[] {
  const d = escapeSandboxGlobPath(resolve(dir));
  // A top-level copy that is a link (a run folder's `.claude.json` points at its `.moss.json`) is left to its target's
  // denial: naming it would deny the target too, past the exact spelling the runtime's own read needs.
  const isLink = (f: string) => { try { return lstatSync(join(dir, f)).isSymbolicLink(); } catch { return false; } };
  return [...CONFIG_COPY_FILES.filter((f) => !isLink(f)).map((f) => `${d}/${f}`), `${d}/backups`, ...CONFIG_COPY_FILES.map((f) => `${d}/*/**/${f}`), `${d}/*/**/backups`];
}

export interface HomeDenySpec {
  home: string;
  /** Folders in the home readable whole (a folder outside the home is ignored; the home itself keeps everything). */
  keep: readonly string[];
  /** Folders inside a kept one where only some entries are readable, by name. */
  only?: readonly { parent: string; names: readonly string[] }[];
  /** Paths inside a kept folder denied anyway, as they are (already in the glob grammar). */
  deny?: readonly string[];
  /** Whose names fold case (`darwin`): a kept letter is kept in both cases there. Default: this computer. */
  platform?: NodeJS.Platform;
}

/** What a runner may read of the home: `denyRead` (the sandbox's glob grammar) and the folders allowed inside it. */
export interface HomeReadSandbox {
  denyRead: string[];
  allowRead: string[];
}

/** The home denied whole, each kept folder allowed in it; an `only` folder denied, its kept names allowed; the names
 *  that matter denied by name; the extra denies (`HomeDenySpec`). */
export function homeDenyRead(spec: HomeDenySpec): HomeReadSandbox {
  const root = resolve(spec.home);
  const platform = spec.platform ?? process.platform;
  const denyRead: string[] = [];
  const allowRead: string[] = [];
  const kept = [...new Set(spec.keep.map((k) => resolve(k)))].filter((k) => k === root || strictlyInside(k, root));
  if (!kept.includes(root)) {
    denyRead.push(escapeSandboxGlobPath(root));
    allowRead.push(...kept);
  }
  for (const o of spec.only ?? []) {
    const parent = resolve(o.parent);
    denyRead.push(escapeSandboxGlobPath(parent));
    allowRead.push(...o.names.filter((n) => n !== "" && n !== "." && n !== ".." && !n.includes("/")).map((n) => join(parent, n)));
  }
  // The names that matter, before they exist; not those a kept folder holds or that hold one.
  const keptAll = kept.filter((k) => !(spec.only ?? []).some((o) => k === resolve(o.parent) || strictlyInside(resolve(o.parent), k)));
  for (const p of homeNamedDenials(root, hostOsOf(platform))) {
    if (keptAll.some((k) => k === p || strictlyInside(k, p) || strictlyInside(p, k))) continue;
    denyRead.push(escapeSandboxGlobPath(p));
  }
  denyRead.push(...(spec.deny ?? []));
  return { denyRead: [...new Set(denyRead)], allowRead: [...new Set(allowRead)] };
}

/**
 * Linux's form of `homeWriteExcept`: there the home is read-masked (a tmpfs per denied folder) but for the allowed
 * folders, which are bound back real, so a write lands on disk only in an allowed folder. Each allowed folder in the home
 * that isn't an own place (`keep`), or inside one, or on the way to one, is write-denied literally; plus the fenced set
 * by name. No pattern, so nothing for the runtime's per-command walk. Sandbox glob grammar.
 */
export function homeLinuxWriteDenies(home: string, allowRead: readonly string[], keep: readonly string[]): string[] {
  const root = resolve(home);
  const named = homeNamedDenials(root, "linux");
  const kept = [...new Set(keep.map((k) => resolve(k)))].filter((k) => strictlyInside(k, root))
    .filter((k) => !named.some((n) => n === k || strictlyInside(k, n) || strictlyInside(n, k)));
  const out: string[] = [];
  for (const a of allowRead.map((x) => resolve(x))) {
    if (a !== root && !strictlyInside(a, root)) continue;
    if (kept.some((k) => k === a || strictlyInside(a, k) || strictlyInside(k, a))) continue;
    out.push(escapeSandboxGlobPath(a));
  }
  out.push(...named.map(escapeSandboxGlobPath));
  return [...new Set(out)];
}

/**
 * The MOSS home's write denies for a shell whose write root may hold the home (a coding session started in the person's
 * home, or `/`), the way a bot's write roots have the home taken out (`botSandboxSettings`' `except`): in each folder on
 * the way from the home to a kept place (`keep`: the session's own outputs folder, its own project keys' `memory`
 * folders, its scratch), EVERY name but the next one on the way, in the pattern form (`patternsOtherThan`), which macOS
 * matches live and Linux's runtime expands at every command: a name made later (another session's new outputs folder,
 * a new project key, a new top-level entry), and a link by its own name, are denied for the session's whole life. Plus
 * the fenced set by name, whether it exists yet or not (`homeNamedDenials`), always. A kept place at, inside or holding
 * a fenced item is never kept. No kept place: the home whole. A folder on the way can't be renamed: it holds denied
 * paths (the runtime's ancestor-rename fence). Sandbox glob grammar.
 */
export function homeWriteExcept(home: string, keep: readonly string[], platform: NodeJS.Platform = process.platform): string[] {
  const root = resolve(home);
  const named = homeNamedDenials(root, hostOsOf(platform));
  const kept = [...new Set(keep.map((k) => resolve(k)))]
    .filter((k) => strictlyInside(k, root))
    .filter((k) => !named.some((n) => n === k || strictlyInside(k, n) || strictlyInside(n, k)));
  return [...new Set([...everythingBut(root, kept, platform), ...named.map(escapeSandboxGlobPath)])];
}

/** All of `root` but the `kept` places in it, in the pattern form: in each folder on the way to one, every name but those that lead
 *  on. The folders on the way are themselves in no pattern. No kept place: `root` whole. */
export function everythingBut(root: string, kept: readonly string[], platform: NodeJS.Platform = process.platform): string[] {
  if (kept.length === 0) return [escapeSandboxGlobPath(root)];
  // Each folder on the way, with the names in it that lead on toward a kept place.
  const way = new Map<string, Set<string>>();
  for (const k of kept) {
    const segs = relative(root, k).split(sep);
    let dir = root;
    for (const seg of segs) {
      const names = way.get(dir) ?? new Set<string>();
      names.add(seg);
      way.set(dir, names);
      dir = join(dir, seg);
    }
  }
  const out: string[] = [];
  for (const [dir, names] of way) {
    // Inside a kept place, or a kept place itself that is on the way to another: its whole name stays kept.
    if (kept.some((k) => dir === k || strictlyInside(dir, k))) continue;
    out.push(...patternsOtherThan(dir, [...names], platform));
  }
  return [...new Set(out)];
}

const ALNUM = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz";
/** The letters a name may start its difference from the kept names with and still be matched by a pattern. */
const PATTERN_ALPHABET = new Set([...ALNUM, ".", "-"]);

/** Every name in `dir` but `names`, as patterns (`homeWriteExcept`; and Windows' `withOwnRemoteReads`): the complement of the kept names, one class per
 *  letter of a kept name, and the names in it now that no pattern matches. */
export function patternsOtherThan(dir: string, names: readonly string[], platform: NodeJS.Platform = process.platform): string[] {
  const fold = platform === "darwin";
  interface Trie { end: boolean; next: Map<string, Trie> }
  const trie: Trie = { end: false, next: new Map() };
  const key = (c: string) => (fold ? c.toLowerCase() : c);
  for (const name of new Set(names)) {
    if (name === "") continue;
    let t = trie;
    for (const c of name) {
      let n = t.next.get(key(c));
      if (n === undefined) t.next.set(key(c), (n = { end: false, next: new Map() }));
      t = n;
    }
    t.end = true;
  }
  const base = escapeSandboxGlobPath(dir);
  const out: string[] = [];
  // Each prefix of a kept name: the names that leave the kept ones at the next letter, the prefix itself when it isn't
  // kept, and, past a kept name no other one extends, every longer name.
  const visit = (prefix: string, t: Trie): void => {
    const spelled = `${base}/${escapeSandboxGlobPath(prefix)}`;
    if (prefix !== "" && t.end && t.next.size === 0) {
      out.push(`${spelled}?*`);
      return;
    }
    const taken = new Set<string>();
    for (const c of t.next.keys()) { taken.add(c); if (fold) { taken.add(c.toLowerCase()); taken.add(c.toUpperCase()); } }
    const cls = classOf([...ALNUM].filter((c) => !taken.has(c)));
    if (cls !== "") out.push(`${spelled}[${cls}]*`);
    for (const c of [".", "-"]) if (!taken.has(c)) out.push(`${spelled}${c}*`);
    // (`.` and `..` are no names: a kept name that starts with a dot would close the folder itself.)
    if (prefix !== "" && prefix !== "." && prefix !== ".." && !t.end) out.push(spelled);
    for (const [c, n] of t.next) visit(prefix + c, n);
  };
  visit("", trie);
  // The names here now that leave the kept ones at a letter outside the patterns' alphabet.
  let present: string[] = [];
  try { present = readdirSync(dir); } catch { /* not there yet: nothing to list */ }
  for (const name of present) {
    let t: Trie | undefined = trie;
    let covered = true;
    let kept = false;
    for (const [i, c] of [...name].entries()) {
      const n: Trie | undefined = t.next.get(key(c));
      if (n !== undefined) { t = n; if (i === [...name].length - 1) kept = n.end; continue; }
      covered = t.end && t.next.size === 0 ? true : PATTERN_ALPHABET.has(c);
      break;
    }
    if (!kept && !covered) out.push(`${base}/${escapeSandboxGlobPath(name)}`);
  }
  return out;
}

/** A bracket class body for `letters` (all from `ALNUM`), as ranges whose ends are letters or digits. */
function classOf(letters: readonly string[]): string {
  const order = [...ALNUM];
  const idx = new Set(letters.map((c) => order.indexOf(c)));
  let out = "";
  for (let i = 0; i < order.length; i++) {
    if (!idx.has(i)) continue;
    let j = i;
    // A run stays inside one of digits, capitals, `_`, small letters, so each range is plain.
    while (idx.has(j + 1) && group(order[j + 1]!) === group(order[i]!)) j++;
    out += j > i + 1 ? `${order[i]}-${order[j]}` : order.slice(i, j + 1).join("");
    i = j;
  }
  return out;
}

function group(c: string): number {
  return /[0-9]/.test(c) ? 0 : /[A-Z]/.test(c) ? 1 : c === "_" ? 2 : 3;
}

export function strictlyInside(p: string, dir: string): boolean {
  const rel = relative(resolve(dir), resolve(p));
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

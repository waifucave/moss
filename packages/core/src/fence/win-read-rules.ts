// The person's Read deny rules in a Windows session's fenced shell (lane PW2). On macOS and Linux the runtime turns a
// session's `Read(...)` deny rules into its command sandbox's read denies; on Windows the shell is MOSS's own
// (`win-shell-tools.ts`), so the rules are mapped here, by the runtime's own mapping (`ruleSandboxPathsFor`, its
// `/sandbox` entry: no second rule parser) and handed to the Windows fence as `personReadDenies` of each run.
//
// THE SEAM. `PersonReadRulesFor` is the whole interface to the rules' source: a function that answers, for one session
// and its working folder, the literal paths and the patterns to deny and the rules it could not turn into a deny. Today a
// coding session's source is the person's settings file (`personReadRulesFromRules`); a bot's will be the shared source
// the fence is given for every caller, behind the same function type.
//
// WHAT THE FENCE DOES WITH THEM (win-fenced.ts, `personReadDenies`): they join the run's read denies (stamped on the
// pool account as explicit deny entries before the command starts, and again for what appears while it runs), and, UNLIKE
// the fence's own denies, nothing MOSS grants for the command re-opens one: a write root or a read grant strictly under a
// denied path is denied by name and left out of the grant's exceptions (an explicit allow on a child would otherwise beat
// the deny it inherits from its parent).
import { win32 } from "node:path";
import { ruleSandboxPathsFor, type RuleSandboxPaths } from "@waifucave/clover-agent-runtime/sandbox";
import type { PersonReadRules as BotReadRules } from "./person-reads";

/** Why a rule is not a deny in this shell: the runtime's reasons (`RuleUnmappedWhy`) and one of ours. */
export type PersonRuleWhy = "no-path" | "unresolvable-anchor" | "tool-not-mapped" | "ask" | "not-a-windows-path" | "too-many";

export interface PersonReadRules {
  /** Denies that name one place (a folder or a file). */
  readonly paths: readonly string[];
  /** Denies with glob characters (`C:\proj\**\.env`): they cover what exists when a command starts and what the run's own
   *  watch sees appear in the folders it grants. */
  readonly patterns: readonly string[];
  /** Rules that gave no deny here, each with the reason: the person is told, once. */
  readonly unmapped: readonly { readonly rule: string; readonly why: PersonRuleWhy }[];
}

/** The source of a session's rules, read at each command (a rule added or removed holds from the next one). */
export type PersonReadRulesFor = () => PersonReadRules;

export const NO_PERSON_READ_RULES: PersonReadRules = Object.freeze({ paths: [], patterns: [], unmapped: [] });

/** A rule that is a `Read` rule: the only tool whose deny reads as a read deny of a shell. */
export const isReadRule = (rule: string): boolean => /^Read(\(|$)/.test(rule.trim());

const GLOB = /[*?[\]{}]/;
/** The most denies one command takes from the rules (the command line has a limit: the rest are told as unmapped). */
export const MAX_PERSON_READ_DENIES = 200;

/** The Read deny rules among `rules` (settings text, claude grammar) as this shell's read denies: `cwd` anchors a
 *  relative pattern, `home` is the person's OS home (`~/`), `sourceHome` the settings source's own root (`/`-anchored
 *  patterns). Pure but for `map`, which tests replace. */
export function personReadRulesFromRules(
  rules: readonly string[],
  o: { cwd: string; home: string; sourceHome?: string },
  map: (rules: readonly { rule: string; behavior: "deny" }[], opts: { cwd: string; home: string; sourceHome?: string }) => Pick<RuleSandboxPaths, "denyRead" | "unmapped"> = ruleSandboxPathsFor,
  /** The place a rule names, spelled for Windows from the rule's own text (`windowsRulePlace`; on Windows by default). The runtime's mapping stays the judge of what
   *  a rule is (what it can't map is said), but its PATH has a parenthesis or a bracket in a folder name escaped with the same backslash that separates folders,
   *  so a home called `bob (x)` named nothing. Off Windows (a test) the mapping's own paths are used. */
  placeOf: ((rule: string, opts: { cwd: string; home: string; sourceHome?: string }) => string | undefined) | undefined = process.platform === "win32" ? windowsRulePlace : undefined,
): PersonReadRules {
  const read = [...new Set(rules.filter(isReadRule))];
  if (read.length === 0) return NO_PERSON_READ_RULES;
  const mapped = map(read.map((rule) => ({ rule, behavior: "deny" as const })), o);
  const unmapped: { rule: string; why: PersonRuleWhy }[] = mapped.unmapped.map((u) => ({ rule: u.rule, why: u.why as PersonRuleWhy }));
  const paths: string[] = [], patterns: string[] = [];
  const seen = new Set<string>();
  let denies: string[] = [...mapped.denyRead];
  if (placeOf !== undefined) {
    const said = new Set(mapped.unmapped.map((u) => u.rule));
    denies = [];
    for (const rule of read) {
      if (said.has(rule)) continue;
      const place = placeOf(rule, o);
      if (place === undefined) { unmapped.push({ rule, why: "unresolvable-anchor" }); continue; }
      denies.push(place);
    }
  }
  for (const d of denies) {
    // A deny that isn't a Windows path (`/opt/x` of a rule spelled for another system) denies nothing here: said.
    if (!/^(?:[A-Za-z]:[\\/]|\\\\)/.test(d)) { unmapped.push({ rule: d, why: "not-a-windows-path" }); continue; }
    const k = win32.normalize(d).toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    if (paths.length + patterns.length >= MAX_PERSON_READ_DENIES) { unmapped.push({ rule: d, why: "too-many" }); continue; }
    (GLOB.test(d) ? patterns : paths).push(win32.normalize(d));
  }
  return { paths, patterns, unmapped };
}

/** The place a `Read(...)` rule names, in a coding session, spelled for Windows (forward slashes) from the rule's own text: `~` is the home as it is (a name with
 *  parentheses stays as it is), `//x` and a drive path are as written, `/x` is under the settings source's own root, a relative pattern is under the session's
 *  folder (`cwd`). Undefined when the rule names no place (no source root for a `/x`, a path that climbs). */
export function windowsRulePlace(rule: string, o: { cwd: string; home: string; sourceHome?: string }): string | undefined {
  const m = /^Read\((.*)\)$/s.exec(rule.trim());
  if (m === null) return undefined;
  let t = m[1]!.trim();
  if (/^~\\/.test(t) || /^[A-Za-z]:[\\/]/.test(t)) t = t.replace(/\\/g, "/");
  const fwd = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
  if (/^[A-Za-z]:\//.test(t)) return t;
  if (t.startsWith("//")) return t.slice(2);
  if (t === "~") return fwd(o.home);
  if (t.startsWith("~/")) return `${fwd(o.home)}/${t.slice(2)}`;
  if (t.startsWith("/")) return o.sourceHome === undefined ? undefined : `${fwd(o.sourceHome)}${t}`;
  const rel = t.replace(/^(\.\/)+/, "");
  if (rel === "" || rel.split("/").includes("..")) return undefined;
  return `${fwd(o.cwd)}/${rel}`;
}

/** Two sources' rules as one set (the user's settings and a trusted project's): each place or pattern once, every unmapped rule kept. */
export function mergePersonReadRules(...sets: readonly PersonReadRules[]): PersonReadRules {
  const paths: string[] = [], patterns: string[] = [], unmapped: { rule: string; why: PersonRuleWhy }[] = [];
  const seen = new Set<string>();
  for (const r of sets) {
    for (const [list, into] of [[r.paths, paths], [r.patterns, patterns]] as const) {
      for (const d of list) { const k = win32.normalize(d).toLowerCase(); if (seen.has(k)) continue; seen.add(k); into.push(d); }
    }
    for (const u of r.unmapped) if (!unmapped.some((x) => x.rule === u.rule && x.why === u.why)) unmapped.push(u);
  }
  if (paths.length + patterns.length > MAX_PERSON_READ_DENIES) {
    const keep = [...paths, ...patterns].slice(0, MAX_PERSON_READ_DENIES), rest = [...paths, ...patterns].slice(MAX_PERSON_READ_DENIES);
    for (const d of rest) unmapped.push({ rule: d, why: "too-many" });
    return { paths: paths.filter((d) => keep.includes(d)), patterns: patterns.filter((d) => keep.includes(d)), unmapped };
  }
  return { paths, patterns, unmapped };
}

/** The shared source's rules (`person-reads.ts`, the ones a bot is held to on every system) as this fence's denies: each place and pattern in the Windows
 *  spelling (backslashes). A pattern with no drive (the person's `**` rules, spelled for any folder) comes out as written, driveless: `expandDriveless` gives it
 *  the folders it is held in for one command. */
export function denyListOfSharedRules(r: BotReadRules | undefined): string[] {
  if (r === undefined) return [];
  const out: string[] = [];
  for (const d of [...r.literal, ...r.patterns]) { if (d === "") continue; const n = win32.normalize(d); if (!out.some((x) => x.toLowerCase() === n.toLowerCase())) out.push(n); }
  return out.slice(0, MAX_PERSON_READ_DENIES);
}

/** A pattern with no drive and no UNC root names no one folder: a command is held to it inside the folders it can write (`roots`), as on Linux, so it
 *  becomes one pattern under each (the root, then the pattern); anything anchored stays as it is. Each once. */
export function expandDriveless(denies: readonly string[], roots: readonly string[]): string[] {
  const out: string[] = [];
  const add = (x: string) => { if (!out.some((y) => y.toLowerCase() === x.toLowerCase())) out.push(x); };
  for (const d of denies) {
    if (/^(?:[A-Za-z]:|\\\\)/.test(d)) { add(d); continue; }
    const rel = d.replace(/^[\\/]+/, "");
    for (const root of roots) add(win32.join(root, rel));
  }
  return out;
}

/** Every deny of the rules, as the run's one list. */
export const personReadDenies = (r: PersonReadRules): string[] => [...r.paths, ...r.patterns];

/** The most folders one command stamps a DELETE deny on above the places the rules hold (each is a DACL write); past it the command
 *  is refused rather than left with a folder it could rename away. */
export const MAX_PROTECTED_FOLDERS = 1500;

const foldKey = (p: string): string => win32.normalize(p).replace(/[\\/]+$/, "").toLowerCase();
const within = (p: string, root: string): boolean => { const a = foldKey(p), b = foldKey(root); return a === b || a.startsWith(`${b}\\`); };

/** The folders a command must not be able to rename or delete: every folder from a write root down to the parent of a place the rules
 *  hold (`held`: what exists of them now), the root included. A rename of one of them takes the held place with it, and the place's own
 *  deny (the pool account's alone) would not follow it to a later command on another account; the root's inherited MODIFY includes
 *  DELETE, so only a DELETE deny on each folder closes it (srt-win `acl stamp` `denyDelete`). A held place outside every root is not
 *  writable to the shell and needs none. Parents first, each once. */
export function foldersAboveHeld(held: readonly string[], roots: readonly string[]): string[] {
  const out = new Map<string, string>();
  for (const h of held) {
    for (const r of roots) {
      if (!within(h, r) || foldKey(h) === foldKey(r)) continue;
      const chain: string[] = [];
      for (let d = win32.dirname(win32.normalize(h)); within(d, r); d = win32.dirname(d)) {
        chain.push(d);
        if (foldKey(d) === foldKey(r) || win32.dirname(d) === d) break;
      }
      for (const d of chain.reverse()) if (!out.has(foldKey(d))) out.set(foldKey(d), d);
    }
  }
  return [...out.values()];
}

/** The first folder of `above` (`foldersAboveHeld`) that is a link (a junction or a symbolic link): a command that can change that folder can rename the link and reach
 *  the ruled place by another name, and srt-win's deny on a path follows the link to its target, so the link itself can't carry the rename guard. */
export function linkAbove(above: readonly string[], isLink: (path: string) => boolean): string | undefined {
  return above.find((d) => { try { return isLink(d); } catch { return false; } });
}

/** What the person is told of their rules in this shell, or null when there is nothing to say: said once per distinct
 *  set (`told`), whatever the number of commands. */
export function personReadRulesNotice(r: PersonReadRules, told: Set<string>): { kind: string; text: string } | null {
  const key = JSON.stringify([r.paths, r.patterns, r.unmapped]);
  if (told.has(key) || (r.paths.length === 0 && r.patterns.length === 0 && r.unmapped.length === 0)) return null;
  told.add(key);
  const reason: Record<PersonRuleWhy, string> = {
    "no-path": "it names no path",
    "unresolvable-anchor": "its path can't be placed (a `/` path in a settings file with no folder of its own)",
    "tool-not-mapped": "it is not a Read deny",
    "ask": "it asks and denies nothing",
    "not-a-windows-path": "it is not a Windows path",
    "too-many": `only the first ${MAX_PERSON_READ_DENIES} denies are held in one command`,
  };
  const parts = [`Your Read deny rules hold in a coding session's shell on this environment: ${r.paths.length} place(s) and ${r.patterns.length} pattern(s).`];
  if (r.patterns.some((p) => win32.normalize(p).split("\\").includes("**"))) parts.push("A `**` pattern covers the files that exist when a command starts: a file made while a command runs stays readable to that command until it ends (a background command's own too), and is held from the next command.");
  else if (r.patterns.length > 0) parts.push("A pattern covers the files that exist when a command starts and those that appear in its folders while it runs.");
  if (r.paths.length + r.patterns.length > 0) parts.push("A command can't rename or delete a folder above a place a rule holds, so `rm -rf` of a folder with a held file inside it (a `.env` deep in node_modules) fails in that session.");
  if (r.unmapped.length > 0) parts.push(`Not held in the shell: ${r.unmapped.slice(0, 5).map((u) => `${u.rule} (${reason[u.why]})`).join("; ")}${r.unmapped.length > 5 ? ` and ${r.unmapped.length - 5} more` : ""}. The file tools still follow them.`);
  return { kind: "read-rules-shell", text: parts.join(" ") };
}

/** The file srt-win refused to hold back because it has a second name (a hard link): "deny refused: '<path>' has N hardlink(s); ..." in a stamp's output, else null. */
export function hardlinkedFile(output: string): string | null {
  const m = /deny refused: '([^']+)' has (\d+) hardlink/.exec(output);
  return m === null ? null : m[1]!.replace(/^\\\\\?\\/, "");
}

/** What the person is told when a command isn't run because a file it could reach is held back and has a second name: the file, why it is held, what MOSS can't do yet,
 *  what helps. (A rule on the file's folder would hold it only on the way through that folder, so it is not offered.) */
export function hardlinkRefusalText(file: string, heldByTheirRules: boolean): string {
  return `${file} is ${heldByTheirRules ? "held back by your Read rules" : "a file MOSS holds back from commands"}, but it has a second name (a hard link, which some tools make: pnpm, Bun's installer, backup tools), and MOSS on Windows can't yet hold a file back under two names, so commands that could reach it are not run. Remove the other name, or work in a folder that does not contain it`;
}

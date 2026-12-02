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
): PersonReadRules {
  const read = [...new Set(rules.filter(isReadRule))];
  if (read.length === 0) return NO_PERSON_READ_RULES;
  const mapped = map(read.map((rule) => ({ rule, behavior: "deny" as const })), o);
  const unmapped: { rule: string; why: PersonRuleWhy }[] = mapped.unmapped.map((u) => ({ rule: u.rule, why: u.why as PersonRuleWhy }));
  const paths: string[] = [], patterns: string[] = [];
  const seen = new Set<string>();
  for (const d of mapped.denyRead) {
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

/** Every deny of the rules, as the run's one list. */
export const personReadDenies = (r: PersonReadRules): string[] => [...r.paths, ...r.patterns];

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
  const parts = [`Your Read deny rules hold in a coding session's shell on this computer: ${r.paths.length} place(s) and ${r.patterns.length} pattern(s).`];
  if (r.patterns.length > 0) parts.push("A pattern covers the files that exist when a command starts; a file a command makes later is not held until the next command.");
  if (r.unmapped.length > 0) parts.push(`Not held in the shell: ${r.unmapped.slice(0, 5).map((u) => `${u.rule} (${reason[u.why]})`).join("; ")}${r.unmapped.length > 5 ? ` and ${r.unmapped.length - 5} more` : ""}. The file tools still follow them.`);
  return { kind: "read-rules-shell", text: parts.join(" ") };
}

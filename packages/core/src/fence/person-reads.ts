// The read rules a person wrote (`Read(...)` deny rules in their permission settings), as a bot meets them: ONE source
// for every runner that has to hold them (a bot's file tools and its shell on macOS and Linux; the Windows fence takes
// the same list).
//
// WHAT COUNTS. The person's own rules: their user-level `permissions.deny` (`<MOSS home>/sdk/settings.json`, the file the
// coding agent's user tier reads) and the managed policy's (an input here; MOSS has no managed policy file of its own
// today, so a caller passes none). A project's rules are not in this list: they bind what acts inside that project, which
// a bot's session never has as its folder.
//
// HOW A BOT HOLDS THEM. They go to the runtime as its MANAGED tier (`Options.managedSettings.permissions.deny`), the one
// door that makes them the person's and not MOSS's: the runtime then (1) refuses the file tools by its own rule check
// (the file's identity too, a link or a second name for a literal rule), (2) turns each rule into a read deny of the
// shell's sandbox, the same mapping a coding session's rules get (`ruleSandboxPathsFor`), and (3) keeps them as the
// session's person floor (the runtime's own, kept across host allows): no allow MOSS draws (`allowRead`, a mount point, a scratch folder) and
// no per-command answer re-opens a place inside one. A deny written into the bot's own sandbox instead (`withSecretReads`)
// would be MOSS's, and MOSS's own allows could re-open it.
//
// ANCHORING. The runtime anchors a managed rule at the session's folder, which for a bot is its scratch folder: so every
// rule is spelled absolute here before it goes. `~/x` is the user's home, `//x` is as written, `/x` is the settings
// source's own root (`<MOSS home>/sdk`, as the coding agent's user tier anchors it), and a relative pattern (`**/.env`,
// `*.pem`, `./secrets/**`) means "in any folder": a user-level rule has no project to be relative to, and what a person
// wrote to keep out of one project's `.env` is read as every `.env`. A relative pattern that climbs (`../x`) names no
// place, and is said as not held.
//
// WHAT THE PERSON IS TOLD. Whatever this cannot hold is in `unmapped`, with a sentence; a rule the system holds only
// in part (Linux: a pattern holds for commands only inside the folders they can write) is in `partial`.
import { ruleSandboxPathsFor, splitDenyPathsByGlobShape, type RuleSandboxPaths } from "@waifucave/clover-agent-runtime/sandbox";
import { isAbsolute, join, resolve } from "node:path";
import type { Os } from "@waifucave/moss-protocol";
import { reachesInside, realPathOf } from "../agents/memory";
import { anchorRule } from "../runtime-sdk/host/run-home/settings";
import { escapeRulePath, fsRootAnchored } from "../runtime-sdk/host/run-home/types";
import { askedForms } from "./secret-reads";

/** The runtime's reasons a rule contributed nothing (`no-path`, `unresolvable-anchor`, `tool-not-mapped`, `ask`). */
type RuleUnmappedWhy = RuleSandboxPaths["unmapped"][number]["why"];

/** Why a rule is not held: the runtime's reasons, and this module's own (`up`: a relative pattern that climbs out). */
export type PersonReadWhy = RuleUnmappedWhy | "up" | "too-many" | "too-long" | "linux-pattern" | "odd-name";

export interface PersonReadHeld {
  /** The rule as the person wrote it (`Read(~/.ssh/**)`): what a refusal names. */
  rule: string;
  /** The rule as the runtime takes it, absolute (what `managedSettings` carries). */
  held: string;
  /** What the shell's sandbox denies: an absolute path or, with a glob character, a pattern. */
  path: string;
  /** Whether `path` is a pattern (a glob character in it). */
  pattern: boolean;
}

export interface PersonReadUnmapped {
  rule: string;
  why: PersonReadWhy;
  /** One plain sentence for the person: what is not held, and why. */
  say: string;
}

export interface PersonReadRules {
  held: readonly PersonReadHeld[];
  /** The shell sandbox's read denies from the held rules (paths and patterns). */
  denyRead: readonly string[];
  /** The plain paths among `denyRead`, and the patterns. */
  literal: readonly string[];
  patterns: readonly string[];
  /** What was not held, each with a sentence for the person. */
  unmapped: readonly PersonReadUnmapped[];
  /** Rules held in part on this system: a pattern on Linux holds for the shell only inside the folders it can write. */
  partial: readonly PersonReadUnmapped[];
  /** The runtime's own deny rules, to be carried as `Options.managedSettings`; undefined with none. */
  managedSettings: { permissions: { deny: string[] } } | undefined;
  /** Changes when the held rules change (a running session reopens on it). */
  signature: string;
  /** Set when the file the rules live in could not be read and no earlier good copy is held: the rules are NOT being
   *  followed (the person is told, and so is the bot). The file's path. */
  unreadable?: string;
}

/** The most rules read from one list, and the longest one: past them a rule is said as not held (a file of ten thousand
 *  rules is not read whole). */
export const PERSON_READ_RULES_MAX = 1_000;
export const PERSON_READ_RULE_MAX_CHARS = 2_048;

export interface PersonReadInput {
  /** The person's user-level `permissions.deny`, as written. */
  user: readonly string[];
  /** The managed policy's `permissions.deny`, as written (none today). */
  managed?: readonly string[];
  /** The user's home (`~/` in a rule). */
  userHome: string;
  /** The settings source's own root, where a `/x` rule of the user tier points: `<MOSS home>/sdk`. */
  sdkHome: string;
  /** The system the rules are held on; default this one. */
  os?: Os;
}

const READ_RULE = /^Read\((.*)\)$/s;

/** The pattern of a `Read(...)` rule, spelled absolute for a bot, or why it can't be. */
function spell(rule: string, spec: string, o: PersonReadInput): { held: string } | { why: "up" } {
  const text = spec.trim();
  if (text.startsWith("//")) return { held: rule };
  if (text === "~" || text.startsWith("~/")) return { held: `Read(${fsRootAnchored(join(escapeRulePath(o.userHome), text.slice(2)))})` };
  if (text.startsWith("/")) return { held: anchorRule(rule, o.sdkHome) };
  const relative = text.replace(/^(\.\/)+/, "");
  if (relative.split("/").includes("..")) return { why: "up" };
  return { held: `Read(//${relative.startsWith("**/") ? "" : "**/"}${relative})` };
}

const SAY: Readonly<Record<PersonReadWhy, (rule: string) => string>> = {
  "no-path": (r) => `${r} names no folder or file, so only the file tools of a bot follow it: its commands can still read.`,
  "unresolvable-anchor": (r) => `${r} points at no place MOSS can work out, so a bot is not held to it.`,
  "tool-not-mapped": (r) => `${r} is not a read rule bots can be held to.`,
  ask: (r) => `${r} asks before a read; bots are never asked about a single file, so it is not held.`,
  up: (r) => `${r} climbs out of a folder (..), so it names no one place, and a bot is not held to it.`,
  "too-many": (r) => `${r} came after the first ${PERSON_READ_RULES_MAX} read rules, which is as many as bots follow.`,
  "too-long": (r) => `${r} is longer than a rule can be (${PERSON_READ_RULE_MAX_CHARS} characters), so a bot is not held to it.`,
  "odd-name": (r) => `${r} names a folder with a bracket or a backslash in its name: a bot's file tools are held to it, but its commands may not be, because the sandbox reads those characters as part of a pattern.`,
  "linux-pattern": (r) => `${r} is a pattern: a bot's file tools are held to it everywhere on this computer, and its commands only inside the folders they can write.`,
};

/** What a person's read rules mean for a bot (see the header). Never throws on a rule it can't read: it says so. */
export function personReadRules(input: PersonReadInput): PersonReadRules {
  const os: Os = input.os ?? (process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux");
  const held: PersonReadHeld[] = [];
  const unmapped: PersonReadUnmapped[] = [];
  const seen = new Set<string>();
  const say = (rule: string, why: PersonReadWhy): void => { unmapped.push({ rule, why, say: SAY[why](rule) }); };
  let count = 0;
  for (const raw of [...input.user, ...(input.managed ?? [])]) {
    if (typeof raw !== "string") continue;
    const rule = raw.trim();
    // Not a read rule at all (`Skill(x)`, `Bash(...)`, `Edit(...)`): none of this module's business, and not noise for the person.
    if (rule !== "Read" && !READ_RULE.test(rule)) continue;
    if (++count > PERSON_READ_RULES_MAX) { say(rule.slice(0, 80), "too-many"); continue; }
    if (rule.length > PERSON_READ_RULE_MAX_CHARS) { say(`${rule.slice(0, 60)}…`, "too-long"); continue; }
    // `Read` alone turns the file Read tool off. The runtime refuses it with no path; the shell has none to deny.
    if (rule === "Read") { if (!seen.has(rule)) { seen.add(rule); held.push({ rule, held: rule, path: "", pattern: false }); say(rule, "no-path"); } continue; }
    const spec = READ_RULE.exec(rule)![1]!;
    if (spec.trim() === "") { say(rule, "no-path"); continue; }
    const spelled = spell(rule, spec, input);
    if ("why" in spelled) { say(rule, spelled.why); continue; }
    if (seen.has(spelled.held)) continue;
    // The very mapping a session's wiring applies to these rules (the one rule parser): its path for the shell's sandbox.
    const mapped = ruleSandboxPathsFor([{ rule: spelled.held, behavior: "deny" }], { cwd: "/", home: input.userHome, sourceHome: input.sdkHome });
    const path = mapped.denyRead[0];
    if (path === undefined) { say(rule, mapped.unmapped[0]?.why ?? "unresolvable-anchor"); continue; }
    seen.add(spelled.held);
    held.push({ rule, held: spelled.held, path, pattern: splitDenyPathsByGlobShape([path]).regexes.length > 0 });
  }
  const withPath = held.filter((h) => h.path !== "");
  const denyRead = [...new Set(withPath.map((h) => h.path))];
  const patterns = [...new Set(withPath.filter((h) => h.pattern).map((h) => h.path))];
  // The runtime's own rule-to-path mapping leaves an escape in a name with a bracket (`\[`), and the sandbox's grammar
  // takes that backslash as a letter: the shell's deny then names nothing. The file tools (the rule check) still hold it.
  const odd = withPath.filter((h) => h.path.includes("\\"));
  const partial: PersonReadUnmapped[] = [
    ...odd.map((h) => ({ rule: h.rule, why: "odd-name" as const, say: SAY["odd-name"](h.rule) })),
    ...(os === "linux" ? withPath.filter((h) => h.pattern && !odd.includes(h)).map((h) => ({ rule: h.rule, why: "linux-pattern" as const, say: SAY["linux-pattern"](h.rule) })) : []),
  ];
  const deny = held.map((h) => h.held);
  return {
    held, denyRead, literal: denyRead.filter((p) => !patterns.includes(p)), patterns, unmapped, partial,
    managedSettings: deny.length === 0 ? undefined : { permissions: { deny } },
    signature: JSON.stringify([...deny].sort()),
  };
}

/** The line a refusal carries in plain words: the person's own rule forbids this read. `rule` is as the person wrote it. */
export function personReadRefusal(tool: string, asked: string, rule: string): string {
  return `${tool} was not run: ${asked} is ruled out by a read rule the person set (${rule}), which bots follow too. Don't look for another way to it: if it matters, tell them it was refused by their rule.`;
}

/** The file tools whose path the person's rules rule on (a read of any kind). */
const READING_TOOLS: ReadonlySet<string> = new Set(["Read", "Glob", "Grep", "NotebookRead"]);

/** The folder a Glob pattern or Grep `glob` starts in, against `base` for a relative one. */
function globStart(pattern: string, base: string): string {
  const fixed: string[] = [];
  for (const part of pattern.split(/[\\/]/)) {
    if (/[*?[{]/.test(part)) break;
    fixed.push(part);
  }
  const at = fixed.join("/");
  return isAbsolute(pattern) ? at || "/" : resolve(base, at);
}

/** Why a bot's own file-tool call may not run because of a person's PLAIN-path read rule (a literal folder or file), in
 *  plain words, or undefined. A path is judged as the runtime opens it and with a leading `~` expanded, as it really is
 *  (a link from the bot's folder to the place is judged where it points), against each rule's path as written and as it
 *  really is: so another name for the place does not get round it. A pattern rule is the runtime's to hold (its own rule
 *  check refuses the call, and the sandbox the command); a search that starts ABOVE a ruled place is not refused here:
 *  the runtime leaves the place out of its hits. The runtime's own refusal still stands behind this one. */
export function personReadFileRefusal(name: string, input: unknown, rules: PersonReadRules, o: { cwd: string; userHome: string; os?: Os }): string | undefined {
  if (!READING_TOOLS.has(name)) return undefined;
  const places = rules.held.filter((h) => h.path !== "" && !h.pattern && !h.path.includes("\\"));
  if (places.length === 0) return undefined;
  const os: Os = o.os ?? (process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux");
  const args = (input ?? {}) as Record<string, unknown>;
  const asked: string[] = [];
  for (const key of ["file_path", "notebook_path", "path"]) if (typeof args[key] === "string" && args[key].trim() !== "") asked.push(args[key] as string);
  const base = asked[0] === undefined ? o.cwd : isAbsolute(asked[0].trim()) ? resolve(asked[0].trim()) : resolve(o.cwd, asked[0].trim());
  for (const g of [name === "Glob" ? args["pattern"] : undefined, name === "Grep" ? args["glob"] : undefined]) if (typeof g === "string" && g !== "") asked.push(globStart(g, base));
  if (asked.length === 0) asked.push(o.cwd);
  const spellings = places.map((h) => ({ h, at: [...new Set([h.path, realPathOf(h.path, o.userHome)])] }));
  for (const raw of asked) {
    for (const form of askedForms(raw, { userHome: o.userHome, cwd: o.cwd })) {
      const real = realPathOf(form, o.cwd);
      for (const s of spellings) if (s.at.some((at) => reachesInside(real, at, os)) || s.at.some((at) => reachesInside(form, at, os))) return personReadRefusal(name, raw, s.h.rule);
    }
  }
  return undefined;
}

// The read rules a person wrote (`Read(...)` deny rules in their permission settings), as a bot meets them: ONE source
// for every runner that has to hold them (a bot's file tools and its shell on macOS and Linux; the Windows fence takes
// the same list, for a bot's own commands, its children's, a routine's and a command another computer runs here).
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
import { readdirSync, statSync } from "node:fs";
import { isAbsolute, join, posix, resolve, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import type { Os } from "@waifucave/moss-protocol";
import { reachesInside, realPathOf, uncPath } from "../agents/memory";
import { anchorRule } from "../runtime-sdk/host/run-home/settings";
import { escapeRulePath } from "../runtime-sdk/host/run-home/types";
import { diskName } from "./fold";
import { askedForms } from "./secret-reads";

/** The runtime's reasons a rule contributed nothing (`no-path`, `unresolvable-anchor`, `tool-not-mapped`, `ask`). */
type RuleUnmappedWhy = RuleSandboxPaths["unmapped"][number]["why"];

/** Why a rule is not held: the runtime's reasons, and this module's own (`up`: a relative pattern that climbs out). */
export type PersonReadWhy = RuleUnmappedWhy | "up" | "too-many" | "too-long" | "linux-pattern" | "odd-name" | "user-form" | "windows-pattern" | "plugins-unfenced";

export interface PersonReadHeld {
  /** `path` was spelled by MOSS from the home and the rest of the rule (no escapes to undo): a literal place is the plain path. */
  plain?: boolean;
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
  /** The user's home these rules were spelled against (the judge needs it). */
  userHome: string;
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

/** A literal folder name as the sandbox's glob dialect reads it: only `[`, `*` and `?` are special there (`[[]`, `[*]`, `[?]` are its
 *  one-character classes for the literal), and the runtime escapes everything else in a regex itself. */
function escapeGlobChars(path: string): string {
  return path.replace(/[[*?]/g, (c) => `[${c}]`);
}

/** The home as a rule's text spells it, so the runtime's own mapping gives the REAL folder back (the sandbox's deny names a folder
 *  that exists): `[`, `*` and `?` as the one-character classes both the rule grammar and the sandbox's glob dialect read as the
 *  literal (`[[]`, `[*]`, `[?]`), and the parentheses with the rule's own escape (the runtime takes it off, leaving the plain
 *  parenthesis); everything else (`^ $ + | &` and a space) stays as it is. A name with a backslash or a trailing space has no such
 *  spelling and gets the full escape (`escapeRulePath`), which a runtime may keep as a letter: the mapping check says so. */
function ruleHomeSpelling(home: string): string {
  if (/\\/.test(home) || /\s$/.test(home) || /^[!#]/.test(home)) return escapeRulePath(home);
  return home.replace(/[[*?]/g, (c) => `[${c}]`).replace(/[()]/g, (c) => `\\${c}`);
}

const READ_RULE = /^Read\((.*)\)$/s;

const osOf = (o: { os?: Os }): Os => o.os ?? (process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux");

/** The pattern of a `Read(...)` rule, spelled absolute for a bot, or why it can't be. */
function spell(rule: string, spec: string, o: PersonReadInput): { held: string; home?: string; rest?: string } | { why: "up" | "user-form" } {
  let text = spec.trim();
  // Windows: a person writes `~\notes\**` or `C:\Users\pat\notes` as readily as `~/notes/**`; the backslashes are separators here
  // (the pattern grammar's own escape is not a thing a Windows path has), so they are slashes before the rule is read.
  if (osOf(o) === "windows") {
    if (text.startsWith("\\\\") && uncPath(text, "windows")) {
      const share = text.replace(/\\/g, "/").replace(/^\/\/[?.]\/UNC\//i, "//");
      return { held: `Read(//UNC/${share.slice(2)})` };
    }
    if (/^~\\/.test(text) || /^[A-Za-z]:[\\/]/.test(text)) text = text.replace(/\\/g, "/");
    if (/^[A-Za-z]:\//.test(text)) return { held: `Read(//${text})` };
  }
  // `~user/x`, `$HOME/x`, `${HOME}/x`, `%USERPROFILE%\x`: forms the runtime reads as a pattern that names nothing.
  if (/^~[^/\\]/.test(text) || /^\$/.test(text) || /^%[A-Za-z_]+%/.test(text)) return { why: "user-form" };
  if (text.startsWith("//")) return { held: rule };
  if (text === "~" || text.startsWith("~/")) {
    // The filesystem-root anchor is `//` before whatever the absolute path starts with (a Windows path starts with a drive, not a
    // slash: `fsRootAnchored` of the run-home helpers would give the inert single slash there, so the mode options' spelling is used).
    const win = osOf(o) === "windows";
    if (!(win ? win32 : posix).isAbsolute(o.userHome)) throw new TypeError(`the user's home ${JSON.stringify(o.userHome)} is not an absolute path`);
    // Windows: the home's separators are slashes before anything is escaped, so the only backslashes left are escapes.
    const home = win ? o.userHome.replace(/\\/g, "/") : o.userHome;
    const rest = text.slice(2);
    const abs = win ? `${ruleHomeSpelling(home)}${rest === "" ? "" : `/${rest}`}` : join(ruleHomeSpelling(home), rest);
    return { held: `Read(${abs.startsWith("/") ? `/${abs}` : `//${abs}`})`, home, rest };
  }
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
  "odd-name": (r) => `${r} names a folder with a backslash, a trailing space or a pattern character in its name: a bot's file tools are held to it, but its commands are not.`,
  "user-form": (r) => `${r} uses a form (~name or $HOME) that MOSS can't turn into a place, so a bot is not held to it. Write the place as ~/… or as an absolute path starting with //.`,
  "windows-pattern": (r) => `${r} is a pattern with no drive: a bot's file tools are held to it everywhere on this environment, and its commands, and a command another of your environments runs here, only inside the folders they can write (a file the command can only read is not held back by it). A rule that names a drive (//C:/...) or ~/... is held wherever it points. A command can't rename or delete a folder above a file a rule holds, so rm -rf of a folder with a held file inside it (a .env deep in node_modules) fails in that session.`,
  "plugins-unfenced": () => "Your read rules don't hold for the programs plugins start on this system: they aren't sandboxed here (only on macOS). A plugin you allowed can read a file you ruled out.",
  "linux-pattern": (r) => `${r} is a pattern: a bot's file tools are held to it everywhere on this environment, and its commands only inside the folders they can write; a command another of your environments runs here is held to exact paths only, never to a pattern.`,
};

/** What a person's read rules mean for a bot (see the header). Never throws on a rule it can't read: it says so. */
export function personReadRules(input: PersonReadInput): PersonReadRules {
  const os: Os = input.os ?? (process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux");
  const held: PersonReadHeld[] = [];
  const unmapped: PersonReadUnmapped[] = [];
  const seen = new Set<string>();
  const say = (rule: string, why: PersonReadWhy): void => { unmapped.push({ rule, why, say: SAY[why](rule) }); };
  let count = 0;
  const unmappedPlace = new Set<string>();
  let over = 0;
  let overFirst = "";
  for (const raw of [...input.user, ...(input.managed ?? [])]) {
    if (typeof raw !== "string") continue;
    const rule = raw.trim();
    // Not a read rule at all (`Skill(x)`, `Bash(...)`, `Edit(...)`): none of this module's business, and not noise for the person.
    if (rule !== "Read" && !READ_RULE.test(rule)) continue;
    if (++count > PERSON_READ_RULES_MAX) { over++; if (over === 1) overFirst = rule.slice(0, 80); continue; }
    if (rule.length > PERSON_READ_RULE_MAX_CHARS) { say(`${rule.slice(0, 60)}…`, "too-long"); continue; }
    // `Read` alone turns the file Read tool off. The runtime refuses it with no path; the shell has none to deny.
    if (rule === "Read") { if (!seen.has(rule)) { seen.add(rule); held.push({ rule, held: rule, path: "", pattern: false }); say(rule, "no-path"); } continue; }
    const spec = READ_RULE.exec(rule)![1]!;
    if (spec.trim() === "") { say(rule, "no-path"); continue; }
    const spelled = spell(rule, spec, input);
    if ("why" in spelled) { say(rule, spelled.why); continue; }
    if (seen.has(spelled.held)) continue;
    // A `~/` rule: its place is spelled here from the home as it is and the rest as written (the home's own characters are never read
    // as a pattern), so a home named `Jo (Work)` or `Jo [x]` names itself. Any other form goes through the very mapping a session's
    // wiring applies to these rules (the one rule parser): its path for the shell's sandbox.
    let path: string | undefined;
    let plain = false;
    if ("home" in spelled && spelled.home !== undefined && spelled.rest !== undefined) {
      const tail = spelled.rest.replace(/\/\*\*$/, "").replace(/^\/+/, "");
      const glob = /[*?[\]]/.test(tail);
      const joined = tail === "" ? spelled.home : `${spelled.home.replace(/\/+$/, "")}/${tail}`;
      path = glob ? `${escapeGlobChars(spelled.home.replace(/\/+$/, ""))}/${tail}` : joined;
      plain = !glob;
      // Where the sandbox's deny is drawn from the rule (macOS and Linux), the runtime's own mapping of the rule must give the place
      // back as it is; a runtime that keeps an escape as a letter names a folder that does not exist, and the person is told.
      if (os !== "windows") {
        const mapped = ruleSandboxPathsFor([{ rule: spelled.held, behavior: "deny" }], { cwd: "/", home: input.userHome, sourceHome: input.sdkHome }).denyRead[0];
        // Compared as the sandbox reads them (its own glob split), not as text: `[[]x]` and `[x]` after the runtime has taken an escape off are one place.
        const split = mapped === undefined ? undefined : splitDenyPathsByGlobShape([mapped]);
        const same = split !== undefined && (plain ? split.regexes.length === 0 && split.paths[0] === path : JSON.stringify(split) === JSON.stringify(splitDenyPathsByGlobShape([path])));
        if (!same) unmappedPlace.add(rule);
      }
    } else {
      const mapped = ruleSandboxPathsFor([{ rule: spelled.held, behavior: "deny" }], { cwd: "/", home: input.userHome, sourceHome: input.sdkHome });
      path = mapped.denyRead[0];
      if (path === undefined) { say(rule, mapped.unmapped[0]?.why ?? "unresolvable-anchor"); continue; }
      // Windows: the mapping joins the filesystem root ("/") with a path that starts with a drive, and a Windows join gives
      // backslashes: the place as the disk spells it, forward slashes and no stray root before the drive.
      if (os === "windows") {
        path = path.replace(/\\/g, "/").replace(/^\/+(?=[A-Za-z]:)/, "");
        // The SDK on a Windows machine already returns the share root. When mapping a
        // Windows rule elsewhere, preserve the two leading slashes of the same share.
        if (/^Read\(\/\/UNC\//i.test(spelled.held)) path = path.replace(/^\/UNC\//i, "//");
      }
    }
    seen.add(spelled.held);
    held.push({ rule, held: spelled.held, path, pattern: !plain && splitDenyPathsByGlobShape([path]).regexes.length > 0, ...(plain ? { plain: true } : {}) });
  }
  // Every rule past the cap is one sentence, never one each (a file of five thousand rules is not five thousand notices).
  if (over > 0) unmapped.push({ rule: overFirst, why: "too-many", say: `${overFirst}${over > 1 ? ` and ${over - 1} more rules` : ""} came after the first ${PERSON_READ_RULES_MAX} read rules, which is as many as bots follow, so a bot is not held to ${over > 1 ? "them" : "it"}.` });
  const withPath = held.filter((h) => h.path !== "");
  const denyRead = [...new Set(withPath.map((h) => h.path))];
  const patterns = [...new Set(withPath.filter((h) => h.pattern).map((h) => h.path))];
  // The runtime's own rule-to-path mapping leaves an escape in a name with a bracket (`\[`), and the sandbox's grammar
  // takes that backslash as a letter: the shell's deny then names nothing. The file tools (the rule check) still hold it.
  const odd = os === "windows" ? [] : withPath.filter((h) => h.path.includes("\\") || unmappedPlace.has(h.rule));
  const partial: PersonReadUnmapped[] = [
    ...odd.map((h) => ({ rule: h.rule, why: "odd-name" as const, say: SAY["odd-name"](h.rule) })),
    ...(os === "linux" ? withPath.filter((h) => h.pattern && !odd.includes(h)).map((h) => ({ rule: h.rule, why: "linux-pattern" as const, say: SAY["linux-pattern"](h.rule) })) : []),
  ];
  // Windows: the shell holds the list through the fence (win-fenced.ts `personDenies`: a literal place, a drive-anchored or fixed-prefix pattern wherever it points,
  // a pattern with no drive inside the folders the command can write), for a bot's own commands, its children's, a routine's and a command another computer runs here.
  if (os !== "macos" && held.length > 0) partial.push({ rule: "Read rules for plugins", why: "plugins-unfenced", say: SAY["plugins-unfenced"]("Read rules") });
  if (os === "windows") for (const h of withPath) if (h.pattern && !/^(?:[A-Za-z]:|\/\/)/.test(h.path)) partial.push({ rule: h.rule, why: "windows-pattern", say: SAY["windows-pattern"](h.rule) });
  const deny = held.map((h) => h.held);
  return {
    held, denyRead, literal: denyRead.filter((p) => !patterns.includes(p)), patterns, unmapped, partial, userHome: input.userHome,
    managedSettings: deny.length === 0 ? undefined : { permissions: { deny } },
    signature: JSON.stringify([...deny].sort()),
  };
}

/** The line a refusal carries in plain words: the person's own rule forbids this read. `rule` is as the person wrote it. */
export function personReadRefusal(tool: string, asked: string, rule: string): string {
  return `${tool} was not run: ${asked} is ruled out by a read rule the person set (${rule}), which bots follow too. Don't look for another way to it: if it matters, tell them it was refused by their rule.`;
}

/** The file tools judged by name, each with its own handling of what it takes: a read of any kind, and the editing tools, which
 *  read the file they change (an edit's result shows the text around it) and which the runtime itself refuses on a ruled-out path. */
const READING_TOOLS: ReadonlySet<string> = new Set(["Read", "Glob", "Grep", "NotebookRead", "Edit", "MultiEdit", "Write", "NotebookEdit"]);

/** The built-in tools that take no file of a bot's reading: a shell runs inside the sandbox (not here), the rest hold no path. They
 *  are the ONLY built-ins passed unjudged by name: every other built-in tool is judged by what its input names (below), so a tool a
 *  later runtime adds, whatever its class, is held to the rules from its first call (a drift test reads the runtime's own descriptors). */
const NOT_FILE_TOOLS: ReadonlySet<string> = new Set(["Bash", "PowerShell", "Monitor", "TaskOutput", "AskUserQuestion"]);

/** Whether a tool of this name is judged against the person's read rules (every built-in tool but the few that hold no file). */
export function personReadJudges(name: string): boolean {
  return !name.startsWith("mcp__") && !NOT_FILE_TOOLS.has(name);
}

/** The input fields that name a file or folder, in the spellings the runtime's tools use. */
export const PATH_FIELDS: readonly string[] = ["file_path", "filePath", "notebook_path", "notebookPath", "path", "paths", "file", "files", "directory", "dir", "folder", "root", "target", "source", "destination", "url", "uri"];

/** A value that names a place on disk when it sits in a field nobody listed: a BARE path (an absolute path, `~/…` or a drive path with
 *  no whitespace at all) or a `file:` address. A sentence that merely begins with a path is not one (an Agent's prompt, a message,
 *  a search query, a Skill's arguments). */
const looksLikePlace = (v: string): boolean => v.length > 0 && v.length <= 4096 && !/\s/.test(v) && (/^~(\/|\\|$)/.test(v) || /^file:/i.test(v) || /^[A-Za-z]:[\\/]/.test(v) || isAbsolute(v));

/** How deep a tool's input is searched for the places it names (an object inside an array inside an object…). An input that goes
 *  deeper than this with anything in it is refused, never skipped. */
const PLACES_DEPTH = 6;
/** How many values are walked in all (a very large list is no cost to look through, but a bound keeps a crafted input from tying the
 *  engine up): past it the input is refused. */
const PLACES_WALK_MAX = 200_000;
/** How many places one input may name before it is refused as too much to judge (each place is looked at on disk). */
const PLACES_NAMED_MAX = 256;

/** The places a built-in tool's input names, for a tool judged by what it names: every value of a known path field (a string, a
 *  list, or the same inside nested objects and lists, to a bounded depth), and any bare place in any other string. `tooBig` when the
 *  input goes deeper than the search, holds more values than the walk, or names more places than can be judged. */
function placesNamed(args: Record<string, unknown>): { places: string[]; tooBig: boolean } {
  const out: string[] = [];
  let walked = 0;
  let tooBig = false;
  const visit = (v: unknown, force: boolean, depth: number): void => {
    if (tooBig) return;
    if (++walked > PLACES_WALK_MAX) { tooBig = true; return; }
    if (typeof v === "string") {
      const t = v.trim();
      if (t !== "" && (force || looksLikePlace(t))) { out.push(t); if (out.length > PLACES_NAMED_MAX) tooBig = true; }
    } else if (Array.isArray(v) || (v !== null && typeof v === "object")) {
      const entries = Array.isArray(v) ? v.map((x) => [undefined, x] as const) : Object.entries(v as Record<string, unknown>);
      if (entries.length === 0) return;
      // Deeper than the search goes, with something inside: refused, never skipped.
      if (depth >= PLACES_DEPTH) { tooBig = true; return; }
      for (const [k, x] of entries) visit(x, k !== undefined && PATH_FIELDS.includes(k) && k !== "url" && k !== "uri" ? true : Array.isArray(v) ? force : false, depth + 1);
    }
  };
  for (const [k, v] of Object.entries(args)) visit(v, PATH_FIELDS.includes(k) && k !== "url" && k !== "uri", 0);
  return { places: out, tooBig };
}

/** The path a `file:` URL names, or undefined when it can't be turned into one. */
function fileUrlPath(url: string): string | undefined {
  try { return fileURLToPath(url); } catch { return undefined; }
}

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

/** The rules as one judge needs them, compiled once per rules object. */
interface Compiled {
  /** A literal rule: the place as written and as it really is, and the file's identity when it is a file now. */
  places: { rule: string; at: string[]; ident: string | undefined }[];
  /** A pattern rule: the runtime's own regex for it (JS-compatible), or none when it would not compile. */
  patterns: { rule: string; regex: RegExp | undefined }[];
}
const COMPILED = new WeakMap<PersonReadRules, Map<string, Compiled>>();

/** `\[` and `\\` written by the runtime's mapping for a name with a bracket: the place as the disk spells it. */
const unescaped = (p: string): string => p.replace(/\\([\\\[\]()|+^$*])/g, "$1");

/** How many times a rule's own place was looked at on disk (a row counts them: a search of many files looks once). */
export const judgeStats = { stats: 0, walked: 0 };

/** A file's identity: its device and file number, each with all its bits (a Windows file number is 64 bits wide, and as a plain number two neighbours can read the same). */
export function identOf(path: string, stat: (p: string, o: { bigint: true }) => { isFile(): boolean; dev: bigint; ino: bigint } = statSync as never): string | undefined {
  try {
    const st = stat(path, { bigint: true });
    return st.isFile() ? `${st.dev}:${st.ino}` : undefined;
  } catch { return undefined; }
}

/** What one request keeps of the rules' own files' identities: a search over many files looks at each rule's file once, not
 *  once per file (the memo lives and dies with the request; with none, every judgement looks afresh). */
export type RuleIdentMemo = Map<string, string | undefined>;

function ruleIdentOf(path: string, memo: RuleIdentMemo | undefined): string | undefined {
  if (memo !== undefined && memo.has(path)) return memo.get(path);
  judgeStats.stats++;
  const ident = identOf(path);
  memo?.set(path, ident);
  return ident;
}

/** The runtime's regex for a pattern rule, for Windows: its fixed prefix is the folder as `realpath` spells it, with backslashes
 *  (`^C:\\Users\\pat\\notes/[^/]*\.txt`), and its wildcard part has forward slashes. Every escaped backslash becomes the
 *  slash the candidate paths are spelled with here (`patternForms`); every other escape is kept as it is. */
export function windowsRegexSource(source: string): string {
  let out = "";
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!;
    if (ch !== "\\") { out += ch; continue; }
    const next = source[i + 1];
    if (next === undefined) { out += ch; continue; }
    out += next === "\\" ? "/" : `\\${next}`;
    i++;
  }
  return out;
}

function compile(rules: PersonReadRules, o: { userHome: string; os: Os }): Compiled {
  let byOs = COMPILED.get(rules);
  if (byOs === undefined) COMPILED.set(rules, (byOs = new Map()));
  const key = `${o.os}\0${o.userHome}`;
  const hit = byOs.get(key);
  if (hit !== undefined) return hit;
  const folds = o.os === "macos" || o.os === "windows";
  const out: Compiled = { places: [], patterns: [] };
  for (const h of rules.held) {
    if (h.path === "") continue;
    if (h.pattern) {
      let regex: RegExp | undefined;
      try {
        const source = splitDenyPathsByGlobShape([h.path]).regexes[0] ?? "";
        regex = new RegExp(o.os === "windows" ? windowsRegexSource(source) : source, folds ? "i" : "");
      } catch { regex = undefined; }
      out.patterns.push({ rule: h.rule, regex });
    } else {
      const path = h.plain === true ? h.path : unescaped(h.path);
      out.places.push({ rule: h.rule, at: [...new Set([path, realPathOf(path, o.userHome)])], ident: undefined });
    }
  }
  byOs.set(key, out);
  return out;
}

/** A path as a pattern rule's regex is tested against it: as is, and on Windows (where the patterns are spelled with forward
 *  slashes, a drive's `C:/…` or a root's `/…`) in that spelling with and without the leading slash. Every place a pattern is
 *  tested against a path found by listing goes through this one function. */
export function patternForms(path: string, os: Os): string[] {
  if (os !== "windows") return [path];
  const fwd = path.replace(/\\/g, "/");
  // Each name as NTFS opens it (a stream suffix `::$DATA` or `:x` names its file, trailing dots and spaces fall away), as literal
  // rules are judged (`pathKey`): the drive (`C:`) is left as it is.
  const opened = fwd.split("/").map((c, i) => (i === 0 && /^[A-Za-z]:$/.test(c) ? c : diskName(c, "windows"))).join("/");
  const out: string[] = [];
  for (const f of new Set([fwd, opened])) out.push(f, `/${f.replace(/^\/+/, "")}`);
  return out;
}

export interface PersonReadJudgeOptions {
  userHome: string;
  /** One request's memo of the rules' own files' identities (see `RuleIdentMemo`). */
  idents?: RuleIdentMemo;
  /** Default: this system. */
  os?: Os;
}

/** THE judge of the engine's own reads on someone's behalf: whether a person's read rule rules out the file or folder at
 *  `path` (an absolute path, as a caller names it). Whoever asks (a local bot's tool, a bot on another computer, a copy's
 *  source, a mount's read): the rules protect this computer's files. A path is judged as written AND as it really is (each
 *  link on the way followed, the nearest folder that exists for a name that doesn't yet): against a literal rule's place as
 *  written and as it really is, against a pattern rule's regex (the runtime's own, folded in letter case on macOS and
 *  Windows), and, for a literal FILE rule, by the file's identity (a second name for it, a hard link). It never reads the
 *  file. Returns the rule as the person wrote it, or undefined. A rule whose pattern would not compile rules out every
 *  path (refused, never skipped). A bare `Read` rule (no path) is the file tool's alone and is not judged here.
 *  Not catchable here: a hard link planted INTO a ruled-out folder before the rule was written (its name is outside it). */
export function personReadDenied(path: string, rules: PersonReadRules | undefined, o: PersonReadJudgeOptions): string | undefined {
  if (rules === undefined || rules.held.every((h) => h.path === "")) return undefined;
  const os: Os = o.os ?? (process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux");
  const c = compile(rules, { userHome: o.userHome, os });
  const forms = new Set<string>([path]);
  forms.add(realPathOf(path, o.userHome));
  for (const form of forms) {
    for (const p of c.places) if (p.at.some((at) => reachesInside(form, at, os))) return p.rule;
    // Windows: the patterns were spelled with forward slashes (a drive's `C:/…` or a root's `/…`), so the path is tried in that
    // spelling, with and without the leading slash.
    const asked = patternForms(form, os);
    for (const p of c.patterns) {
      if (p.regex === undefined) return p.rule;
      if (asked.some((a) => p.regex!.test(a))) return p.rule;
    }
  }
  // A second name for a ruled-out FILE (a hard link): the same device and inode, read now (a rule's file made later counts).
  const real = [...forms].pop()!;
  const mine = identOf(real);
  if (mine !== undefined) {
    for (const p of c.places) for (const at of p.at) if (ruleIdentOf(at, o.idents) === mine) return p.rule;
  }
  return undefined;
}

/** The rule that rules out a file which isn't on this computer (the MOSS folder on the person's phone), by its NAME there alone: a
 *  rule for any folder (every `.env`, `*.pem`) holds for it. One that names a place of a computer (`~/Private`) names nothing on a
 *  phone. `rel`: its path in that folder. No disk is looked at. */
export function personReadDeniedByName(rel: string, rules: PersonReadRules | undefined, userHome: string): string | undefined {
  if (rules === undefined) return undefined;
  const patterns = rules.held.some((h) => h.pattern && h.path !== "") ? compile(rules, { userHome, os: "macos" }).patterns : [];
  // Each folder on the way too: a rule for a folder's name holds for what is in it.
  const parts = rel.split("/").filter((x) => x !== "");
  for (let n = 1; n <= parts.length; n++) {
    const at = `/${parts.slice(0, n).join("/")}`;
    for (const p of patterns) if (p.regex === undefined || p.regex.test(at)) return p.rule;
  }
  return undefined;
}

/** Whether a folder may be given to a bot's shell as a place to write (`RequestAccess`, the outside-folder grants): by path
 *  comparison ALONE, never a walk (it runs before every shell command for every granted folder). Refused when the folder is at or
 *  under a place a literal rule names, is an ANCESTOR of one (at any depth: the grant would put a ruled-out place inside it), or
 *  its own path matches a pattern rule. A folder that merely HOLDS files a pattern rule names is granted: the rule keeps
 *  holding inside it, through the shell's sandbox and the file tools. Returns the rule, or undefined. */
export function personReadDeniedForGrant(path: string, rules: PersonReadRules | undefined, o: PersonReadJudgeOptions): string | undefined {
  const direct = personReadDenied(path, rules, o);
  if (direct !== undefined || rules === undefined || rules.held.every((h) => h.path === "")) return direct;
  const os: Os = o.os ?? (process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux");
  const c = compile(rules, { userHome: o.userHome, os });
  const forms = [path, realPathOf(path, o.userHome)];
  for (const p of c.places) for (const at of p.at) for (const f of forms) if (reachesInside(at, f, os)) return p.rule;
  return undefined;
}

/** The most entries a moved folder is walked through for a pattern rule; a bigger one is refused (never half-checked). */
export const MOVE_WALK_MAX = 20_000;

/** Whether MOVING (or renaming) `path` would carry a ruled-out file to a name no rule names: the source is judged as a
 *  read (`personReadDenied`), and a folder is refused too when a rule's place lies inside it or a pattern rule names a
 *  file in it (walked, up to `MOVE_WALK_MAX` entries; a bigger folder is refused). A rename keeps the file but not its name,
 *  so after it neither a rule's place nor a pattern would find it. Returns the rule, or undefined. */
export function personReadDeniedMoving(path: string, rules: PersonReadRules | undefined, o: PersonReadJudgeOptions): string | undefined {
  const direct = personReadDenied(path, rules, o);
  if (direct !== undefined || rules === undefined || rules.held.every((h) => h.path === "")) return direct;
  const os: Os = o.os ?? (process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux");
  let isDir = false;
  try { isDir = statSync(path).isDirectory(); } catch { return undefined; }
  if (!isDir) return undefined;
  const c = compile(rules, { userHome: o.userHome, os });
  const forms = [path, realPathOf(path, o.userHome)];
  for (const p of c.places) for (const at of p.at) for (const f of forms) if (reachesInside(at, f, os)) return p.rule;
  if (c.patterns.length === 0) return undefined;
  const pending = [forms[forms.length - 1]!];
  let seen = 0;
  while (pending.length > 0) {
    const dir = pending.pop()!;
    let names: import("node:fs").Dirent[];
    try { names = readdirSync(dir, { withFileTypes: true }); } catch { return c.patterns[0]!.rule; }
    for (const e of names) {
      judgeStats.walked++;
      if (++seen > MOVE_WALK_MAX) return `${c.patterns[0]!.rule} (too many files to check before moving)`;
      const full = join(dir, e.name);
      const asked = patternForms(full, os);
      for (const p of c.patterns) if (p.regex === undefined || asked.some((a) => p.regex!.test(a))) return p.rule;
      if (e.isDirectory() && !e.isSymbolicLink()) pending.push(full);
    }
  }
  return undefined;
}

/** Why a bot's own file-tool call may not run because of a person's read rule (a literal place or a pattern), in plain
 *  words, or undefined: each path the call names is judged by `personReadDenied`, as the runtime opens it and with a
 *  leading `~` expanded. A search that starts ABOVE a ruled place is not refused: the runtime leaves the place out of its
 *  hits. The runtime's own refusal still stands behind this one. */
export function personReadFileRefusal(name: string, input: unknown, rules: PersonReadRules, o: { cwd: string; userHome: string; os?: Os }): string | undefined {
  // Not a built-in tool (a plugin's or an MCP server's) or one with no file in it: not judged here. Every other built-in is.
  if (name.startsWith("mcp__") || NOT_FILE_TOOLS.has(name)) return undefined;
  if (rules.held.every((h) => h.path === "")) return undefined;
  const args = (input ?? {}) as Record<string, unknown>;
  const asked: string[] = [];
  if (!READING_TOOLS.has(name)) {
    // A tool judged by what its input names (LSP's `filePath`, and any tool a later runtime adds): each place it names is a read.
    const named = placesNamed(args);
    if (named.tooBig) return `${name} was not run: its input is too large for MOSS to check against the person's read rules, so it was refused.`;
    for (const raw of named.places) {
      let place = raw;
      if (/^file:/i.test(raw)) {
        const p = fileUrlPath(raw);
        // A file address that names no place MOSS can work out is refused, never passed unjudged.
        if (p === undefined) return `${name} was not run: ${raw.slice(0, 120)} is a file address MOSS can't check against the person's read rules, so it was refused.`;
        place = p;
      }
      for (const form of askedForms(place, { userHome: o.userHome, cwd: o.cwd })) {
        const rule = personReadDenied(form, rules, { userHome: o.userHome, ...(o.os === undefined ? {} : { os: o.os }) });
        if (rule !== undefined) return personReadRefusal(name, raw, rule);
      }
    }
    return undefined;
  }
  for (const key of ["file_path", "notebook_path", "path"]) if (typeof args[key] === "string" && args[key].trim() !== "") asked.push(args[key] as string);
  const base = asked[0] === undefined ? o.cwd : isAbsolute(asked[0].trim()) ? resolve(asked[0].trim()) : resolve(o.cwd, asked[0].trim());
  for (const g of [name === "Glob" ? args["pattern"] : undefined, name === "Grep" ? args["glob"] : undefined]) if (typeof g === "string" && g !== "") asked.push(globStart(g, base));
  if (asked.length === 0) asked.push(o.cwd);
  for (const raw of asked) {
    for (const form of askedForms(raw, { userHome: o.userHome, cwd: o.cwd })) {
      const rule = personReadDenied(form, rules, { userHome: o.userHome, ...(o.os === undefined ? {} : { os: o.os }) });
      if (rule !== undefined) return personReadRefusal(name, raw, rule);
    }
  }
  return undefined;
}

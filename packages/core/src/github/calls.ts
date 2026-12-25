// What a `gh` call from a sandboxed command is: a look (runs at once), an act (judged by the session's level), work the sandbox's side does itself
// (`repo clone`, `pr checkout`), or not part of it (the sign-in itself, and what would start other programs). Read from the arguments alone; a command
// this list doesn't know is refused, never guessed.

/** The commands that only look. */
const LOOKS = new Set([
  "pr list", "pr view", "pr diff", "pr checks", "pr status", "issue list", "issue view", "issue status", "repo list", "repo view", "repo gitignore", "repo license",
  "run list", "run view", "run watch", "run download", "workflow list", "workflow view", "release list", "release view", "release download", "release verify", "release verify-asset",
  "search code", "search commits", "search issues", "search prs", "search repos", "gist list", "gist view", "label list", "cache list", "secret list", "variable list", "variable get",
  "ruleset list", "ruleset view", "ruleset check", "org list", "project list", "project view", "project field-list", "project item-list", "ssh-key list", "gpg-key list", "status", "browse", "licenses", "completion", "help", "version",
]);
/** The commands that change something, or that others see. */
const ACTS = new Set([
  ...["create", "close", "comment", "edit", "lock", "merge", "ready", "reopen", "revert", "review", "unlock", "update-branch"].map((s) => `pr ${s}`),
  ...["create", "close", "comment", "delete", "develop", "edit", "lock", "pin", "reopen", "transfer", "unlock", "unpin"].map((s) => `issue ${s}`),
  ...["create", "archive", "delete", "edit", "fork", "rename", "sync", "unarchive"].map((s) => `repo ${s}`),
  ...["cancel", "delete", "rerun"].map((s) => `run ${s}`), ...["disable", "enable", "run"].map((s) => `workflow ${s}`),
  ...["create", "delete", "delete-asset", "edit", "upload"].map((s) => `release ${s}`), ...["create", "delete", "edit", "rename"].map((s) => `gist ${s}`),
  ...["clone", "create", "delete", "edit"].map((s) => `label ${s}`), "cache delete", "secret set", "secret delete", "variable set", "variable delete",
  ...["close", "copy", "create", "delete", "edit", "field-create", "field-delete", "item-add", "item-archive", "item-create", "item-delete", "item-edit", "link", "mark-template", "unlink"].map((s) => `project ${s}`),
]);
/** Commands with no second word. */
const SINGLE = new Set(["status", "browse", "licenses", "completion", "help", "version", "api", "co"]);
const NAMES: Readonly<Record<string, string>> = { ls: "list", new: "create", co: "checkout" };
/** The commands about one pull request that take the branch's own when none is named. */
export const OF_BRANCH = new Set(["pr view", "pr diff", "pr checks", "pr close", "pr comment", "pr edit", "pr merge", "pr ready", "pr reopen", "pr review", "pr update-branch", "pr checkout"]);

export type GhCall =
  | { kind: "look" | "act" | "clone" | "checkout"; command: string; /** The arguments after the command's own words. */ rest: string[] }
  | { kind: "refused"; why: string };

const no = (why: string): GhCall => ({ kind: "refused", why });
const SIGN_IN = "that is the person's own sign-in to GitHub, or what they set for gh, which stays theirs. Looking, and working on repositories, issues and pull requests, works here.";
/** `HOST/OWNER/NAME`, `OWNER/NAME`, or an address, as `owner/name` on github.com; undefined for anything else. */
export function repoOf(said: string): string | undefined {
  const m = /^(?:(?:https?:\/\/|ssh:\/\/)?(?:git@)?(?:www\.)?github\.com[/:])?([\w.-]{1,100})\/([\w.-]{1,100}?)(?:\.git)?\/?$/i.exec(said.trim());
  return m === null || /^\.+$/.test(m[1]!) || /^\.+$/.test(m[2]!) ? undefined : `${m[1]}/${m[2]}`;
}

/** The value a flag has: `--flag v`, `--flag=v`, `-f v`, `-fv`. All of them, in order. */
export function flagValues(args: readonly string[], long: string, short?: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--") break;
    if (a === `--${long}` || (short !== undefined && a === `-${short}`)) { if (args[i + 1] !== undefined) out.push(args[++i]!); }
    else if (a.startsWith(`--${long}=`)) out.push(a.slice(long.length + 3));
    else if (short !== undefined && a.startsWith(`-${short}`) && !a.startsWith("--")) out.push(a.slice(2).replace(/^=/, ""));
  }
  return out;
}
const has = (args: readonly string[], ...flags: string[]): boolean => args.some((a) => flags.includes(a) || flags.some((f) => f.startsWith("--") && a.startsWith(`${f}=`)));

/** Whether a call of `gh api` only looks. `query`: the text of a GraphQL question, where its words are known (a file's, once it is read). */
function apiCall(rest: string[], query: string | undefined): GhCall {
  const VALUES = ["--cache", "--field", "-F", "--header", "-H", "--hostname", "--input", "--jq", "-q", "--method", "-X", "--preview", "-p", "--raw-field", "-f", "--template", "-t"];
  const places: string[] = [];
  for (let i = 0; i < rest.length; i++) { const a = rest[i]!; if (VALUES.includes(a)) i++; else if (!a.startsWith("-")) places.push(a); }
  const at = places[0];
  if (at === undefined) return { kind: "look", command: "api", rest };
  if (/^[a-z][\w+.-]*:/i.test(at) && !/^https:\/\/api\.github\.com\//i.test(at)) return no("gh here reaches github.com alone.");
  const fields = has(rest, "--field", "-F", "--raw-field", "-f", "--input") || rest.some((a) => /^-[fF]./.test(a));
  const method = (flagValues(rest, "method", "X").at(-1) ?? (fields ? "POST" : "GET")).toUpperCase();
  const act: GhCall = { kind: "act", command: "api", rest }, look: GhCall = { kind: "look", command: "api", rest };
  if (flagValues(rest, "header", "H").some((h) => /method-override/i.test(h))) return act;
  if (/^(?:https:\/\/api\.github\.com)?\/?graphql\/?$/i.test(at)) {
    const asked = query ?? [...flagValues(rest, "raw-field", "f"), ...flagValues(rest, "field", "F")].filter((v) => v.startsWith("query=")).at(-1)?.slice(6);
    return asked === undefined || asked.startsWith("@") || /\b(?:mutation|subscription)\b/i.test(asked) ? act : look;
  }
  return method === "GET" || method === "HEAD" ? look : act;
}

/** What this call is. */
export function ghCall(args: readonly string[], query?: string): GhCall {
  const first = args[0];
  if (first === undefined || first === "--help" || first === "-h") return { kind: "look", command: "help", rest: [] };
  if (first === "--version") return { kind: "look", command: "version", rest: [] };
  // The words of the command come first, but for `-R` before them.
  if (first.startsWith("-")) return no("put the command first, then its options: gh pr list -R owner/name.");
  if (first === "auth" && args[1] === "status" && !has(args, "--show-token", "-t") && !args.some((a) => /^-[a-z]*t/i.test(a))) return { kind: "look", command: "auth status", rest: args.slice(2) };
  if (["auth", "config", "alias", "codespace", "cs"].includes(first)) return no(SIGN_IN);
  if (["ssh-key", "gpg-key"].includes(first) && !["list", "ls"].includes(args[1] ?? "")) return no("a key for the person's account is theirs to add or take away.");
  if (["extension", "extensions", "ext", "copilot", "skill", "agent-task", "preview"].includes(first)) return no("it would run another program than gh itself.");
  const hosts = [...flagValues(args, "hostname"), ...(first === "api" ? [] : flagValues(args, "repo", "R"))];
  if (flagValues(args, "hostname").some((h) => h.toLowerCase() !== "github.com") || (first !== "api" && hosts.slice(flagValues(args, "hostname").length).some((r) => r.includes("/") && repoOf(r) === undefined))) return no("gh here reaches github.com alone, by owner/name.");
  if (first === "co") return { kind: "checkout", command: "pr checkout", rest: args.slice(1) };
  if (first === "api") return apiCall(args.slice(1), query);
  const command = SINGLE.has(first) ? first : args[1] === undefined || args[1].startsWith("-") ? first : `${first} ${NAMES[args[1]] ?? args[1]}`;
  const rest = args.slice(command.includes(" ") ? 2 : 1);
  if (has(args, "--help", "-h") || (!SINGLE.has(first) && !command.includes(" "))) return [...LOOKS, ...ACTS].some((c) => c === command || c.startsWith(`${first} `)) ? { kind: "look", command: "help", rest: command.split(" ") } : no(`MOSS doesn't know gh ${first}.`);
  if (command === "repo clone") return { kind: "clone", command, rest };
  if (command === "pr checkout") return { kind: "checkout", command, rest };
  if (command === "repo set-default") return no("name the repository instead: -R owner/name.");
  if (command === "gist clone") return no("read it with gh gist view.");
  if (command === "repo create" && has(rest, "--source", "-s", "--push", "--clone", "-c")) return no("make it on GitHub first (without --source, --push or --clone), then git remote add and git push from the folder.");
  if (command === "repo fork" && has(rest, "--clone", "--remote")) return no("fork it without --clone and --remote, then git clone or git remote add.");
  if (command === "repo sync" && rest.filter((a) => !a.startsWith("-")).length === 0) return no("name the repository on GitHub, or use git pull in the folder.");
  if (command === "issue develop" && has(rest, "--checkout", "-c")) return no("leave --checkout out, then git fetch and git checkout the branch.");
  if (has(rest, "--editor", "-e") && /^(?:pr|issue) /.test(command)) return no("there is no editor here: give the text with --title and --body, or --body-file.");
  return LOOKS.has(command) ? { kind: "look", command, rest } : ACTS.has(command) ? { kind: "act", command, rest } : no(`MOSS doesn't know gh ${command}.`);
}

/** The options of a command from its own `--help`: whether each takes a value. */
export function optionsOf(help: string): Map<string, boolean> {
  const out = new Map<string, boolean>();
  for (const line of help.split("\n")) {
    const m = /^\s+(?:-(\w), )?--([\w-]+)( \S.*?)?(?:\s{2,}|$)/.exec(line);
    if (m === null) continue;
    out.set(`--${m[2]}`, m[3] !== undefined);
    if (m[1] !== undefined) out.set(`-${m[1]}`, m[3] !== undefined);
  }
  return out;
}

/** The arguments that aren't options, with their places in `rest`. */
export function placesOf(rest: readonly string[], options: ReadonlyMap<string, boolean>): { at: number; said: string }[] {
  const out: { at: number; said: string }[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (a === "--") { for (let j = i + 1; j < rest.length; j++) out.push({ at: j, said: rest[j]! }); break; }
    if (a.length > 1 && a.startsWith("-")) { if (!a.includes("=") && (a.startsWith("--") || a.length === 2) && options.get(a) === true) i++; } else out.push({ at: i, said: a });
  }
  return out;
}

/** A file a call reads: where it stands in the arguments, and what to write there instead (`@` before it, a label after it). `-` is what was piped in. */
export interface NamedFile { at: number; path: string; put: (own: string) => string }
const FILE_OPTIONS: readonly [RegExp, readonly string[]][] = [
  [/^(?:pr|issue) /, ["--body-file", "-F", "--template", "-T"]], [/^release (?:create|edit)$/, ["--notes-file", "-F"]], [/^api$/, ["--input"]], [/^(?:secret|variable) set$/, ["--env-file", "-f"]], [/^gist edit$/, ["--add", "-a"]],
];
export function filesOf(command: string, rest: readonly string[], options: ReadonlyMap<string, boolean>): NamedFile[] {
  const out: NamedFile[] = [], names = FILE_OPTIONS.filter(([of]) => of.test(command)).flatMap(([, n]) => n);
  // (`gh pr view --template` is a pattern for its answer, not a file.)
  const own = command === "pr create" || command === "issue create" ? names : names.filter((n) => n !== "--template" && n !== "-T");
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (a === "--") break;
    const next = rest[i + 1], long = own.find((n) => n.startsWith("--") && a.startsWith(`${n}=`)), short = own.find((n) => !n.startsWith("--") && a.startsWith(n) && a.length > 2 && !a.startsWith("--"));
    if (own.includes(a) && next !== undefined) { out.push({ at: i + 1, path: next, put: (f) => f }); i++; }
    else if (long !== undefined) out.push({ at: i, path: a.slice(long.length + 1), put: (f) => `${long}=${f}` });
    else if (short !== undefined) out.push({ at: i, path: a.slice(2), put: (f) => `${short}${f}` });
    else if (command === "api" && (a === "-F" || a === "--field") && next !== undefined) { const m = /^([^=]*=)@(.+)$/s.exec(next); if (m) out.push({ at: i + 1, path: m[2]!, put: (f) => `${m[1]}@${f}` }); i++; }
    else if (command === "api" && /^(?:-F|--field=)/.test(a)) { const m = /^((?:-F|--field=)[^=]*=)@(.+)$/s.exec(a); if (m) out.push({ at: i, path: m[2]!, put: (f) => `${m[1]}@${f}` }); }
    else if (options.get(a) === true) i++;
  }
  const places = placesOf(rest, options);
  if (command === "gist create") for (const p of places) out.push({ at: p.at, path: p.said, put: (f) => f });
  if (command === "release create" || command === "release upload") for (const p of places.slice(1)) { const [path, ...label] = p.said.split("#"); out.push({ at: p.at, path: path!, put: (f) => [f, ...label].join("#") }); }
  return out;
}

/** An argument as a shell reads it back. */
export const quoted = (a: string): string => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replaceAll("'", `'\\''`)}'`);

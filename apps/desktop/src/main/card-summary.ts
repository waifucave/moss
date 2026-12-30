/** What a tool card says in a line and a short preview, from the card's own sealed fields (spec §5.5). The app composes
 *  it here, on its own side, and only from what the core sealed into the card (`what`, `detail`, `command`, `paths`):
 *  never from anything a plugin or a page said. A preview may be shortened, and when it is it says so and the whole
 *  of what the card holds stays one press away (the card's own "show everything"), so what the user reads is never
 *  less than what they approve without a way to see the rest.
 *
 *  Pure: the tests drive all of it under Bun. */

import { isProse, type CardSay } from "@waifucave/moss-protocol";
import type { SealedValue } from "./sealed";

/** The most lines of a diff side, a command or a file's start one preview shows before it says the rest is hidden. */
export const PREVIEW_LINES = 6;
/** The most characters of one previewed line. */
export const PREVIEW_COLUMNS = 110;
/** The most rows of an unknown tool's input one preview lists. */
export const PREVIEW_ROWS = 6;

export type PreviewBlock =
  /** An edit: the lines going out and the lines coming in. */
  | { kind: "diff"; removed: readonly string[]; added: readonly string[]; hiddenRemoved: number; hiddenAdded: number; edits?: number }
  /** A command, or the start of what a file will hold. */
  | { kind: "command"; command: string }
  | { kind: "lines"; label?: string; lines: readonly string[]; hidden: number; mono: boolean; /** The lines are a command, drawn in code's colours. */ shell?: true }
  /** The input of a tool this card doesn't know the shape of, as rows. */
  | { kind: "rows"; rows: readonly { label: string; value: string; cut: boolean }[]; hidden: number };

export interface CardSummary {
  /** "Allow Alpha to edit ~/Downloads/story.md on Studio?", in its parts so the page can set the file apart. The file is the path the
   *  CORE resolved and sealed into the card (`paths`), never the string the model gave in its input: a link or a `..`
   *  in that string would otherwise let a harmless-looking name stand for another file. */
  who: string;
  verb: string;
  /** The engine's own sentence of what is asked (`Card.say`), drawn as a question (`askedOf`) in place of the parts. */
  ask?: string;
  /** The resolved path, under the home as `~/...`, middle-shortened only where it must be (the first folders after `~`
   *  and the file name always stay). With several paths, the first. */
  target?: string;
  /** How many paths the call names, when more than one. */
  count?: number;
  /** The path as the model wrote it, when that is not the resolved one ("asked as ~/Downloads/photos/config"). */
  asked?: string;
  askedOmitted?: number;
  /** A fact the line carries after the place ("replaces every match"). */
  note?: string;
  /** What "Always allow" would save, in MOSS's words, from the rule the core sealed with the card. */
  always?: string;
  /** What the call does, short, as the core's title says it ("Change files"). */
  title?: string;
  /** That title, where the question doesn't say it already (the engine says which fields its sentence says in full). */
  also?: string;
  /** The environment the call runs on, where the verb doesn't name it. */
  on?: string;
  preview?: PreviewBlock;
  /** Whether the preview leaves anything out. */
  shortened: boolean;
  /** What the agent itself says the call is for, where it says so: its own words, never a fact of MOSS's. */
  step?: string;
  /** The card holds something of what is approved that neither the question nor the preview says: "Show everything" has it. */
  rest?: boolean;
}

/** The most characters of the agent's own words for a step. */
const STEP_WORDS = 240;

/** The agent's own words for a step, on one line; undefined where it gave none. */
export function stepWords(given: unknown): string | undefined {
  const words = typeof given === "string" ? given.replace(/\s+/g, " ").trim().slice(0, STEP_WORDS) : "";
  return words === "" ? undefined : words;
}

const textOf = (v: SealedValue | undefined): string | undefined => (v === undefined ? undefined : v.type === "text" ? v.text : v.type === "code" ? v.code : undefined);

/** A bot's id as a name when nothing better is known: `alpha` -> `Alpha`. */
export function nameFromId(id: string): string {
  const spaced = id.replace(/^b_/, "").replace(/[-_]+/g, " ").trim();
  return spaced === "" ? id : spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function clipLine(line: string): { text: string; cut: boolean } {
  return line.length > PREVIEW_COLUMNS ? { text: line.slice(0, PREVIEW_COLUMNS).replace(/[\uD800-\uDBFF]$/, ""), cut: true } : { text: line, cut: false };
}

/** The first `PREVIEW_LINES` lines of `text`, each clipped; how many lines went unshown, and whether anything was cut. */
function head(text: string): { lines: string[]; hidden: number; cut: boolean } {
  const all = text.replace(/\r\n/g, "\n").split("\n");
  // A trailing newline is not a line.
  if (all.length > 1 && all[all.length - 1] === "") all.pop();
  const lines: string[] = [];
  let cut = false;
  for (const l of all.slice(0, PREVIEW_LINES)) {
    const c = clipLine(l);
    lines.push(c.text);
    cut ||= c.cut;
  }
  return { lines, hidden: Math.max(0, all.length - PREVIEW_LINES), cut };
}

/** Words as a preview shows them: they wrap, so a paragraph is one line however long, and only a long text is cut. */
export const PREVIEW_WORDS = 700;
function prose(text: string): { lines: string[]; hidden: number; cut: boolean } {
  const cut = text.length > PREVIEW_WORDS;
  const all = (cut ? text.slice(0, PREVIEW_WORDS) : text).replace(/\r\n/g, "\n").split("\n");
  return { lines: all, hidden: 0, cut };
}

function asRecord(raw: string | undefined): Record<string, unknown> | undefined {
  if (raw === undefined) return undefined;
  try {
    const v: unknown = JSON.parse(raw);
    return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  } catch {
    // The core clips a very long input: what is left isn't JSON, and the card shows it as it is.
    return undefined;
  }
}

/** `/Users/me/Downloads/a.md` as `~/Downloads/a.md` when it lies under `home`. */
export function underHome(path: string, home: string | undefined): string {
  if (home === undefined || home === "") return path;
  const h = home.replace(/[\\/]+$/, "");
  if (path === h) return "~";
  return path.startsWith(`${h}/`) || path.startsWith(`${h}\\`) ? `~${path.slice(h.length)}` : path;
}

/** The longest a path is drawn before its middle goes: the first two folders and the last folder and the file name stay. */
export const PATH_COLUMNS = 64;

/** A component that says what a path is: a dot name (`.ssh`, `.git`), a `*.git` or `*.app` folder, `Library`. Never cut. */
const protectedPart = (part: string): boolean => part.startsWith(".") || part.endsWith(".git") || part.endsWith(".app") || part === "Library";

/** A path cut in the middle only where it is long: the first folders after `~` (or the root) and the last two names stay,
 *  and so does every component that matters (see `protectedPart`); only runs of ordinary folder names go, each run
 *  saying how many it holds. */
export function shortenPath(path: string): string {
  if (path.length <= PATH_COLUMNS) return path;
  // The separator is the path's own shape (a drive letter, a UNC name, or backslashes and no slash), never this computer's: a card can name another one.
  const unc = path.startsWith("\\\\");
  const sep = unc || /^[A-Za-z]:\\/.test(path) || (!path.includes("/") && path.includes("\\")) ? "\\" : "/";
  const parts = path.split(sep);
  // A UNC path keeps `\\server\share` whole as its head (two empty parts, then the two names).
  const keep = unc ? 4 : 3;
  if (parts.length <= keep + 2) return path;
  const head = parts.slice(0, keep);
  const tail = parts.slice(-2);
  const out = [...head];
  let run = 0;
  const flush = () => { if (run > 0) out.push(`…(${run} ${run === 1 ? "folder" : "folders"})`); run = 0; };
  for (const part of parts.slice(keep, -2)) {
    if (protectedPart(part)) { flush(); out.push(part); } else run++;
  }
  flush();
  return [...out, ...tail].join(sep);
}

/** The start of a Browser acting card's `what`, from the core (`browserKnown`). */
const BROWSER_WHAT = "Browser: ";

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/** The rule an "always" on a card would store, as the broker wrote it into the card's `rule` rows from the record it saves
 *  (broker.ts `ruleFieldOf`): what kind of thing it allows, the thing, the bot it holds for (empty: no bot named) and the
 *  computers it holds on. */
export interface StoredRule { kind: string; target: string; bot: string; computers: readonly string[] }

export function ruleOf(card: { fields: Readonly<Record<string, unknown>> }): StoredRule | undefined {
  const v = card.fields.rule as SealedValue | undefined;
  if (v === undefined || v.type !== "rows") return undefined;
  const get = (label: string): string | undefined => v.rows.find((r) => r.label === label)?.value;
  const kind = get("kind"), target = get("target"), bot = get("bot"), computers = get("computers");
  if (kind === undefined || target === undefined || bot === undefined || computers === undefined) return undefined;
  return { kind, target, bot, computers: computers.split("\n").filter((c) => c !== "") };
}

/** The ONE sentence for a stored rule: it names every dimension the rule leaves open. The thing (the exact command wherever
 *  it runs; the one file; every call of a tool whatever it touches), the bot (only the bot it was saved for, or requests
 *  naming no bot), and the computers (only those it was saved on). Nothing narrower is claimed and nothing wider. */
export function ruleSentence(rule: StoredRule, botName?: string, home?: string): string {
  // The Browser tool's kept rule, without the tool's internal name: "Always allow Alpha to click and type on <site>, on this computer (Delta) only."
  const site = rule.kind === "plugin-tool" ? /^mcp__browser__Browser\((.+)\)$/.exec(rule.target)?.[1] : undefined;
  if (site !== undefined) {
    const who = rule.bot === "" ? "your coding sessions" : botName ?? nameFromId(rule.bot);
    const where = rule.computers.length === 0 ? "no environment" : `this environment (${rule.computers.join(", ")})`;
    return `Always allow ${who} to click and type on ${site}, on ${where} only.`;
  }
  // A cut text says how much is hidden, so a cut command never reads as whole.
  const clip = (t: string) => (t.length > 70 ? `${t.slice(0, 70)} (${t.length - 70} more characters)` : t);
  const what = rule.kind === "command" ? `this exact command (${clip(rule.target.replace(/\s+/g, " "))}), in any folder`
    : rule.kind === "file" ? `edits to ${shortenPath(underHome(rule.target, home))}`
    : rule.kind === "tool" ? `every ${rule.target} call, whatever it touches`
    : rule.kind === "plugin-tool" ? `every call to ${rule.target}, whatever it is given`
    : `this exact request (${clip(rule.target.replace(/\s+/g, " "))})`;
  const who = rule.bot === "" ? "your own sessions" : botName ?? nameFromId(rule.bot);
  const where = rule.computers.length === 0 ? "no environment" : rule.computers.join(", ");
  return `Always allow: ${what}, for ${who}, on ${where} only.`;
}

/** The one line for the "always" a card offers; none where the card offers none or carries no stored rule. */
export function alwaysSentence(card: { say?: CardSay; fields: Readonly<Record<string, unknown>>; bot?: string; options?: readonly { remember?: string }[] }, botName?: string, home?: string): string | undefined {
  if (card.options?.some((o) => o.remember === "always") !== true) return undefined;
  // The engine says it in one plain line, from the very rule it would store; an older engine's card is worded here.
  if (card.say?.always !== undefined) return card.say.always;
  const rule = ruleOf(card);
  return rule === undefined ? undefined : ruleSentence(rule, card.bot === rule.bot ? botName : undefined, home);
}

/** What a card without a line of the app's own asks about, by the fields it holds: the ONE thing it asks (the files, else
 *  the site and the link, else the command (with its rows), else what it asks), then the warning when it has one: `risk` and
 *  `reason` are never behind "Show everything this approves", on every kind of card, so a warning is seen at first look
 *  ("Give shell commands write access" for a network share). The title and the place are the card's head and the rest
 *  sits behind that control. */
export function mainFieldNames(has: (name: string) => boolean): readonly string[] {
  const main = ((): readonly string[] => {
    if (has("paths")) return ["paths"];
    if (has("host") && has("command")) return ["host", "command"];
    // A command with its rows (a bot making a bot: the new bot's instructions and who makes it): both are what is approved.
    if (has("command") && has("detail")) return ["command", "detail"];
    for (const name of ["host", "command", "what", "detail", "source"]) if (has(name)) return [name];
    return [];
  })();
  return [...main, ...["risk", "reason"].filter(has)];
}

/** A main item as the card shows it first, as a tool preview shows its own: the files shortened the way a preview shortens a
 *  path (the first folders and the file name stay) and a long list cut to its first few; a command, or any other code (a bot's
 *  whole instructions), cut to `PREVIEW_LINES` lines of `PREVIEW_COLUMNS` characters. Anything else is shown whole. `cut` says
 *  something was shortened or left out, so the card says so and keeps the whole of it under "Show everything this approves". */
export function mainView(name: string, value: SealedValue): { value: SealedValue; cut: boolean } {
  if (value.type === "code" && name !== "paths") {
    const h = head(value.code);
    return { value: { ...value, code: h.lines.join("\n") }, cut: h.hidden > 0 || h.cut };
  }
  if (name !== "paths" || (value.type !== "list" && value.type !== "code")) return { value, cut: false };
  // The core seals a tool card's files as a list, a bot's own tool card's as code, one to a line.
  const all = value.type === "list" ? value.items : value.code.split("\n").filter((l) => l !== "");
  const shown = all.slice(0, PREVIEW_LINES).map(shortenPath);
  const cut = all.length > PREVIEW_LINES || shown.some((p, i) => p !== all[i]);
  return { value: value.type === "list" ? { type: "list", items: shown } : { type: "code", code: shown.join("\n") }, cut };
}

/** The start of the sentence a held command's card ends its reason with (the core's `CARD_SENTENCE`, bots/deferred-commands.ts). */
const HELD_COMMAND_REASON = "The bot didn't wait for this";

/** The engine's own names for who asks, and the app's, where none is a bot's: small letters inside a question. */
const SOMEONE: ReadonlySet<string> = new Set(["This coding session", "Another environment", "A bot", "A coding agent", "A session of yours", "A page a plugin shows"]);
const inside = (who: string): string => (SOMEONE.has(who) ? who.charAt(0).toLowerCase() + who.slice(1) : who);

/** The engine's sentence as the question the card asks: "Cook wants to start OpenCode on Beta" is "Allow Cook to start OpenCode on Beta?". Only where
 *  it begins with a name known here; any other sentence stays as the engine wrote it. */
export function askedOf(ask: string, who: string): string {
  const name = [who, ...SOMEONE, "MOSS"].find((w) => ask.startsWith(`${w} wants to `));
  return name === undefined ? ask : `Allow ${inside(name)} to ${ask.slice(`${name} wants to `.length).replace(/\.$/, "")}?`;
}

/** What the question says after "Allow", in its parts, so the page can set the file apart: who, what, and where. A command that stands in its box is "this". */
export function questionOf(s: CardSummary): { who: string; act: string; on?: string } {
  const bare = s.verb.replace(/\.$/, "");
  const shown = s.preview?.kind === "command" || (s.preview?.kind === "lines" && s.preview.shell === true);
  const act = shown ? bare.replace(/^run a command\b/, "run this") : s.target === undefined && /^(edit|write|read)$/.test(bare) ? `${bare} a file` : bare;
  return { who: inside(s.who), act, ...(s.on !== undefined ? { on: s.on } : {}) };
}

/** The card's one line and preview, or undefined for a card that isn't a tool call this knows how to say; with the agent's own words for the
 *  step, and whether anything of what is approved is said nowhere at first look. */
export function summarize(...args: Parameters<typeof compose>): CardSummary | undefined {
  const s = compose(...args);
  if (s === undefined) return undefined;
  const f = args[0].fields as Record<string, SealedValue | undefined>;
  const words = stepWords(asRecord(textOf(f.detail))?.description);
  const paths = f.paths === undefined ? 0 : f.paths.type === "list" ? f.paths.items.length : (textOf(f.paths) ?? "").split("\n").filter((x) => x !== "").length;
  const rest = s.shortened || (s.target === undefined ? paths > 0 : paths > 1) || (s.preview === undefined && f.command !== undefined);
  return { ...s, ...(words !== undefined && s.preview?.kind === "lines" && s.preview.shell === true ? { step: words } : {}), ...(rest ? { rest: true } : {}) };
}

function compose(card: { session?: string; kind: string; say?: CardSay; fields: Readonly<Record<string, unknown>>; bot?: string; options?: readonly { remember?: string }[] }, botName?: string, home?: string, sessionName?: string): CardSummary | undefined {
  // A coding agent's card (`agent-permission`) has a bot's tool card's shape (agents/manager.ts `cardFields`) and reads the
  // same; it is the agent that asks, the session's own or a bot's.
  const agentCard = card.kind === "agent-permission";
  if (card.kind !== "tool" && !agentCard) return undefined;
  const f = card.fields as Record<string, SealedValue | undefined>;
  const what = textOf(f.what);
  if (what === undefined || what === "") return undefined;
  const browserCard = what.startsWith(BROWSER_WHAT);
  const who = agentCard
    ? (card.bot !== undefined ? `${botName ?? nameFromId(card.bot)}'s agent` : "This coding session")
    : botName ?? (card.bot !== undefined ? nameFromId(card.bot) : browserCard || card.session?.startsWith("agent_") === true ? "This coding session" : "A bot");
  const title = textOf(f.title);
  const input = asRecord(textOf(f.detail));
  const command = textOf(f.command);
  // A bot's tool card has its paths as one code field, a line each; an agent's card as a list.
  const resolved = (f.paths?.type === "list" ? f.paths.items.join("\n") : textOf(f.paths) ?? "").split("\n").filter((x) => x !== "");
  const always = alwaysSentence(card, botName, home);
  const on = f.computer?.type === "list" ? f.computer.items.join(" and ") : textOf(f.computer);
  const also = title === undefined || card.say?.said.includes("title") === true ? undefined : title;
  const said = { who, ...(title !== undefined ? { title } : {}), ...(also !== undefined ? { also } : {}), ...(always !== undefined ? { always } : {}) };
  const base = { ...said, ...(on !== undefined && on !== "" ? { on } : {}) };
  // The holder's words are part of the signed call. Compose the local line without changing the signed fields.
  const computer = textOf(f.computer);
  if (computer && title?.endsWith(" asks you to approve this")) {
    const by = card.bot ? who : sessionName || (card.session ? "This coding session" : "Another environment");
    const path = resolved.join(" → ");
    const source = textOf(f.source);
    const out: CardSummary = { ...said, who: by, verb: "", shortened: false };
    const [action, ...rest] = what.split(". ");
    const question = rest.join(". ");
    switch (action) {
      case "Run a command from another environment":
        out.verb = `run a command on ${computer}.`;
        out.note = question.replace(/^Run this command\? /, "").replace("the folder below", () => path || "its working folder");
        break;
      case "Write a file from another environment": out.verb = `write a file on ${computer}`; break;
      case "Delete from another environment": out.verb = `delete ${question.includes("everything") ? "this and everything in it" : "this"} on ${computer}`; break;
      case "Move from another environment": out.verb = `move a file on ${computer}`; break;
      // (Its lines each say what happens to one file: `core/src/computers/call-cards.ts` `changeSaid`.)
      case "Change files from another environment": {
        const [, does, file] = (resolved.length === 1 ? /^(Change|Add|Remove|Move) (.+)$/.exec(resolved[0]!) : null) ?? [];
        if (does !== undefined) return { ...out, verb: `${does.toLowerCase()} a file on ${computer}`, target: file! };
        out.verb = `change ${resolved.length} files on ${computer}, all of them or none`;
        out.preview = { kind: "lines", lines: resolved.slice(0, PREVIEW_ROWS), hidden: Math.max(0, resolved.length - PREVIEW_ROWS), mono: false };
        return out;
      }
      case "Make a folder from another environment": out.verb = `make a folder on ${computer}`; break;
      case "Make a link from another environment": out.verb = `make a link on ${computer}`; break;
      case "Move between environments": out.verb = `move files (${computer})`; break;
      case "Copy between environments": out.verb = `copy files (${computer})`; break;
      case "Open a terminal from another environment":
        out.verb = `open a terminal on ${computer}`;
        out.note = "Whatever is typed in it runs as you.";
        break;
      case "Install a tool server from another environment": out.verb = `install and run ${source} on ${computer}`; break;
      case "Use a tool from another environment": {
        const tool = asRecord(command);
        const file = str(tool?.file_path) ?? str(tool?.path);
        out.verb = `${source === "Read" ? "read a file" : source === "Write" ? "write a file" : `use ${source}`} on ${computer}`;
        if (file) out.target = file;
        return out;
      }
      default:
        out.verb = `request permission on ${computer}`;
        out.note = what;
    }
    if (action !== "Run a command from another environment" && path) out.target = path;
    if (command && (action === "Run a command from another environment" || action === "Let a command from another environment change files here")) {
      out.preview = { kind: "command", command };
    }
    return out;
  }
  // The place the card names is the core's resolved path alone. What the model wrote is shown only beside it, and only
  // when it differs.
  const place = (raw: unknown): { target?: string; count?: number; asked?: string; askedOmitted?: number } => {
    if (resolved.length === 0) return {};
    const target = shortenPath(underHome(resolved[0]!, home));
    const written = typeof raw === "string" && raw !== "" ? raw : undefined;
    const askedAs = written !== undefined ? underHome(written, home) : undefined;
    const place = { target, ...(resolved.length > 1 ? { count: resolved.length } : {}) };
    if (askedAs === undefined || askedAs === underHome(resolved[0]!, home)) return place;
    const asked = askedAs.slice(0, 80).replace(/[\uD800-\uDBFF]$/, "");
    const omitted = Array.from(askedAs.slice(asked.length)).length;
    return { ...place, asked, ...(omitted ? { askedOmitted: omitted } : {}) };
  };

  // A Browser acting card ("Browser: click and type on <site>"): one sentence, and the act in words on a line of its own
  // (the core's `command` line, from the element the session's read listed; the raw call stays under "show everything").
  if (browserCard) {
    const out: CardSummary = { ...base, verb: what.slice(BROWSER_WHAT.length), shortened: false };
    if (command !== undefined && command !== "") {
      const act = clipLine(command.replace(/\s+/g, " "));
      out.preview = { kind: "lines", lines: [act.text], hidden: 0, mono: false };
      out.shortened = act.cut;
    }
    return out;
  }
  switch (what) {
    case "Edit": {
      const p = place(input?.file_path);
      const oldS = str(input?.old_string);
      const newS = str(input?.new_string);
      const out: CardSummary = { ...base, verb: "edit", ...p, shortened: !!p.askedOmitted };
      if (oldS !== undefined && newS !== undefined) {
        const a = head(oldS);
        const b = head(newS);
        out.preview = { kind: "diff", removed: oldS === "" ? [] : a.lines, added: newS === "" ? [] : b.lines, hiddenRemoved: a.hidden, hiddenAdded: b.hidden };
        out.shortened ||= a.hidden > 0 || b.hidden > 0 || a.cut || b.cut;
      }
      if (input?.replace_all === true) out.note = "(replaces every match)";
      return out;
    }
    case "MultiEdit": {
      const p = place(input?.file_path);
      const edits = Array.isArray(input?.edits) ? (input!.edits as unknown[]) : [];
      const first = edits[0] !== null && typeof edits[0] === "object" ? (edits[0] as Record<string, unknown>) : undefined;
      const out: CardSummary = { ...base, verb: "edit", ...p, shortened: !!p.askedOmitted || edits.length > 1 };
      const oldS = str(first?.old_string);
      const newS = str(first?.new_string);
      if (oldS !== undefined && newS !== undefined) {
        const a = head(oldS);
        const b = head(newS);
        out.preview = { kind: "diff", removed: oldS === "" ? [] : a.lines, added: newS === "" ? [] : b.lines, hiddenRemoved: a.hidden, hiddenAdded: b.hidden, edits: edits.length };
        out.shortened ||= a.hidden > 0 || b.hidden > 0 || a.cut || b.cut;
      }
      return out;
    }
    case "NotebookEdit": {
      const p = place(input?.notebook_path);
      return { ...base, verb: "edit", ...p, shortened: !!p.askedOmitted };
    }
    case "Write": {
      const p = place(input?.file_path);
      const content = str(input?.content);
      const out: CardSummary = { ...base, verb: "write", ...p, shortened: !!p.askedOmitted };
      if (content !== undefined) {
        const h = head(content);
        const total = content.replace(/\r\n/g, "\n").split("\n").length - (content.endsWith("\n") ? 1 : 0);
        const bytes = new TextEncoder().encode(content).length;
        const size = bytes < 1024 ? `${bytes} bytes` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
        out.preview = { kind: "lines", label: `${total} ${total === 1 ? "line" : "lines"}, ${size}`, lines: h.lines, hidden: h.hidden, mono: true };
        out.shortened ||= h.hidden > 0 || h.cut;
      }
      return out;
    }
    case "Read": {
      const p = place(input?.file_path);
      return { ...base, verb: "read", ...p, shortened: !!p.askedOmitted };
    }
    case "Bash":
    case "PowerShell":
    case "Monitor": {
      const text = command ?? str(input?.command);
      const out: CardSummary = { ...base, verb: "run a command", shortened: false };
      // A bot's command the core held without making the bot wait: its card's reason says so at the end. The line that rides
      // with the ask says it at first look, since every field sits behind "Show everything" on a summarised card.
      if (textOf(f.reason)?.includes(HELD_COMMAND_REASON) === true) out.note = "The bot isn't waiting: allowing sends it a message to run this once.";
      if (text !== undefined) {
        const h = head(text);
        out.preview = { kind: "lines", lines: h.lines, hidden: h.hidden, mono: true, shell: true };
        out.shortened ||= h.hidden > 0 || h.cut;
      }
      return out;
    }
    default:
  }

  // Any other tool: its name, and its input as a few rows. A built-in's name is the core's own text; another tool's is
  // a model's or a plugin's, which the core put in a code field.
  const out: CardSummary = { ...base, verb: `use ${what}`, ...(card.say === undefined ? {} : { ask: card.say.ask }), shortened: false };
  // The engine's second line names the served tool and its server. The first is the generic "use a tool".
  // Only for the ordinary plugin call: keep specific requests, commands and file warnings as they were.
  if (f.what?.type === "code" && what.startsWith("mcp__") && card.say?.line && !card.say.words && !command && !resolved.length && !f.host) out.ask = card.say.line;
  if (f.what?.type === "code" && what.startsWith("mcp__") && card.say?.acts?.includes("what")) out.note = what;
  // The engine's sentence stands for the tool's name; what the card adds to it in words of MOSS's own is said after it.
  if (card.say !== undefined && f.what?.type === "text" && /\s/.test(what)) out.note = what;
  const words = f.detail !== undefined && isProse(f.detail) ? textOf(f.detail) : undefined;
  if (words !== undefined || (command !== undefined && card.say !== undefined)) {
    // What an agent is asked to do reads as text, whole up to the preview's lines; a command as a command.
    const h = words !== undefined ? prose(words) : head(command!);
    out.preview = { kind: "lines", lines: h.lines, hidden: h.hidden, mono: words === undefined };
    out.shortened ||= h.hidden > 0 || h.cut;
  } else if (input !== undefined) {
    const entries = Object.entries(input);
    const rows = entries.slice(0, PREVIEW_ROWS).map(([k, v]) => {
      const text = typeof v === "string" ? v : JSON.stringify(v) ?? "";
      const one = text.replace(/\s+/g, " ");
      const c = clipLine(one);
      return { label: k, value: c.text, cut: c.cut || one.length < text.length };
    });
    if (rows.length > 0) {
      out.preview = { kind: "rows", rows, hidden: Math.max(0, entries.length - PREVIEW_ROWS) };
      out.shortened = out.preview.hidden > 0 || rows.some((r) => r.cut);
    }
  }
  return out;
}

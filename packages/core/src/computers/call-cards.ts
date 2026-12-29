// The call cards: this computer's built-in card for each call another computer's signed answer may lift
// (`CALL_CARD_METHODS`; R1 "approvals follow the files", R15 for a move or copy between two computers). The holder
// renders its card when it refuses a call that needs the user's answer (`needsAnswer`), the calling computer shows the
// user that same card, and the holder rebuilds it to check the signed answer (`verifySignedAnswer`): a card that
// reads one thing can never bind another call.
//
// Every card is built only from the call (computer, method, params) and the strings here, so two computers on the same
// tables build the same card. Each binds exactly its call (`binds`: the computer that runs it, the method, and SHA-256
// over the call's canonical JSON; for `tree.transfer` both computers). Names and paths lose characters that hide or
// reorder text (`plainOf`).
// A file's text is there to be read (`writtenText`, and a patch's lines, `changesShown`): the characters it is, and as an escape only one that can't be shown safely (it shows
// nothing, turns the text round, or is of a script with Latin look-alikes in a word with Latin letters: a file may be a script that runs later),
// which the card then says. One too long for a card says so first, then shows its beginning and its end.
// What runs (a command, a tool's input, Mirror's setup) and where a link points (a path, which must not read as another one) show every character
// that isn't ASCII as an escape, so a Cyrillic `а` can't pass for a Latin `a`, and a backslash doubled; one too long isn't shown, and the card says
// how long it is.
// In both a long run of spaces or of blank lines is a marker saying how long it is, so nothing hides off to the side or below (#368's
// review), in brackets that can't come from the text. A long path goes whole into code, and a long name shows its beginning and its end with
// its length.
import {
  TREE_TRANSFER, UNSHOWN_CHAR, callBindingInput, canonicalJson, cutText, insideEmoji,
  type CallBinding, type CardContent, type CardOption, type Level, type SealedValue, type TreePatchChange, type TreeTransferParams,
} from "@waifucave/moss-protocol";
import { hides, plainOf } from "../approvals/strings";
import type { CallCardRenderer } from "../contracts/approval-broker";
import { computeLineDiff } from "../diffs/myers";

/** The longest code a card shows in one field (the sealed limit is 64,000; the rest is room for escapes). */
export const CALL_CARD_CODE_MAX = 48_000;
/** The longest single line (a path, a name) a list item holds. */
const LINE_MAX = 4000;

/** What a level is called on a card. */
export const LEVEL_NAMES: Record<Level, string> = {
  "read-only": "Read only",
  ask: "Ask for everything",
  "ask-risky": "Ask for risky actions",
  "accept-edits": "Accept edits",
  automatic: "Automatic",
};

const ALLOW: CardOption[] = [{ id: "approve", kind: "approve", label: "Allow" }, { id: "deny", kind: "deny", label: "Deny" }];

const text = (t: string): SealedValue => ({ type: "text", text: t });
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/** Paths as a list, or whole as code when one is longer than a list item holds (never cut). */
function pathsField(paths: readonly (string | undefined)[]): SealedValue {
  const shown = paths.map((p) => (p === undefined ? "(no path)" : plainOf(p) === "" ? "(no path)" : plainOf(p)));
  return shown.every((p) => p.length <= LINE_MAX) ? { type: "list", items: shown } : { type: "code", code: shown.join("\n") };
}

/** A run of spaces or tabs this long or longer shows as a marker with its length. */
const WHITESPACE_RUN = 8;
/** This many blank lines in a row or more show as a marker with their count. */
const BLANK_LINES = 3;

/** Code as its card shows it, one-to-one: a backslash doubled, every character that isn't ASCII printable (or a tab or
 *  newline) as `\u{…}` (so hiding characters and homoglyphs alike), and long runs of spaces or blank lines as
 *  `⟦…⟧` markers, which no text can produce itself. */
export function shownCommand(command: string): string {
  const hex = (c: string) => `\\u{${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}}`;
  let out = command.replace(/\\/g, "\\\\").replace(/[^\x20-\x7E\t\n]/gu, hex);
  out = out.replace(new RegExp(`[ \\t]{${WHITESPACE_RUN},}`, "g"), (run) => ` ⟦${run.length} spaces⟧ `);
  out = out.replace(new RegExp(`\\n(?:[ \\t]*\\n){${BLANK_LINES},}`, "g"), (run) => `\n⟦${run.split("\n").length - 2} blank lines⟧\n`);
  return out;
}

/** Code, shown one-to-one (`shownCommand`), or a note saying how long it is when it is too long to show whole. */
function codeOr(code: string, what: string): { command?: SealedValue; detail?: SealedValue } {
  const shown = shownCommand(code);
  if (shown.length <= CALL_CARD_CODE_MAX) return { command: { type: "code", code: shown } };
  return { detail: { type: "rows", rows: [{ label: what, value: `${code.length} characters, too long to show on this card` }] } };
}

/** The most a written text's display takes: the sealed limit, with room for the line between its two parts. */
const TEXT_SHOWN_MAX = 63_000;
/** Indentation up to this wide (a tab counts as four) stays as it is; a wider run could push what follows out of sight. */
const INDENT_MAX = 32;
const WORD = /[\p{L}\p{M}\p{N}_]/u;
const LATIN = /\p{Script=Latin}/u;
/** Letters of scripts with look-alikes of Latin ones; of Greek only the look-alikes. */
const LOOKS_LATIN = /[\p{Script=Cyrillic}\p{Script=Armenian}\p{Script=Cherokee}ΑΒΕΖΗΙΚΜΝΟΡΤΥΧανορυϲϳ]/u;

/** The signs that make the Indian scripts' letters join, where a joiner chooses how they do. */
const JOINS_LETTERS = /[\u094D\u09CD\u0A4D\u0ACD\u0B4D\u0C4D\u0CCD\u0D4D\u0DCA]/;
const ARABIC = /[\u0620-\u063F\u0641-\u064A\u066E-\u06D3\u06D5\u06EE\u06EF\u06FA-\u06FC\u06FF\u0750-\u077F]/;
/** Arabic letters that never join the next one: a non-joiner after one changes nothing. */
const ENDS_JOIN = /[\u0621-\u0625\u0627\u0629\u062F-\u0632\u0648\u0671-\u0677\u0688-\u0699\u06C0\u06C3-\u06CB\u06CD\u06CF\u06D2\u06D3\u06D5\u06EE\u06EF\u0759-\u075B\u076B\u076C\u0771\u0773\u0774\u0778\u0779]/;

/** Whether the joiner or non-joiner at `chars[i]` changes how the letters beside it show: after an Indian script's joining sign, or a non-joiner between
 *  two Arabic letters that would join. */
function joinerShows(chars: readonly string[], i: number): boolean {
  const next = chars[i + 1];
  let j = i - 1;
  if (next === undefined || j < 0 || !/\p{L}/u.test(next)) return false;
  if (JOINS_LETTERS.test(chars[j]!)) return next.codePointAt(0)! >> 7 === chars[j]!.codePointAt(0)! >> 7;
  while (j >= 0 && /\p{M}/u.test(chars[j]!)) j--;
  const before = chars[j] ?? "";
  return chars[i] === "\u200C" && ARABIC.test(before) && !ENDS_JOIN.test(before) && ARABIC.test(next) && next !== "\u0621" && next !== "\u0674";
}

/** The characters of a text that can't be shown safely as they are: one that shows nothing or turns the text round (unless it is a real part of an
 *  emoji, of a Han character or of a joined word), a half of a pair, one with no meaning, a blank that isn't a space, the card's own brackets, and in a
 *  word with Latin letters one of a script that has look-alikes of them. */
function unsafeIn(chars: readonly string[]): boolean[] {
  // (A flag's tag characters stay codes inside one, as the phones draw them.)
  const inEmoji = insideEmoji(chars.join(""));
  let offset = 0;
  const out = chars.map((c, i) => {
    const at = c.codePointAt(0)!, start = offset;
    offset += c.length;
    if (c === "\n" || c === "\t" || c === " " || c === "\u3000") return false;
    if (c === "⟦" || c === "⟧" || /[\p{Cs}\p{Co}\p{Cn}\p{Zs}]/u.test(c)) return true;
    if ((!hides(c) && !UNSHOWN_CHAR.test(c)) || (inEmoji.has(start) && at < 0xe0000)) return false;
    if ((at >= 0xfe00 && at <= 0xfe02) || (at >= 0xe0100 && at <= 0xe01ef)) return !/\p{Script=Han}/u.test(chars[i - 1] ?? "");
    return !((at === 0x200c || at === 0x200d) && joinerShows(chars, i));
  });
  for (let from = 0; from < chars.length; from++) {
    let to = from;
    while (to < chars.length && WORD.test(chars[to]!)) to++;
    const word = chars.slice(from, to);
    if (word.some((c) => LATIN.test(c))) word.forEach((c, i) => { if (LOOKS_LATIN.test(c)) out[from + i] = true; });
    from = to;
  }
  return out;
}

/** A text as its card shows it: the characters it is, those that can't be shown safely as `\u{…}`, with how many such codes it holds, and how many line
 *  ends are CRLF. A backslash is doubled only where it would read as such a code; long runs of blanks and of blank lines are marked. `changed`: the lines of a change,
 *  whose indentation comes after their + or -. */
function readable(text: string, changed = false): { shown: string; codes: number; crlf: number } {
  const chars = [...text], unsafe = unsafeIn(chars);
  let out = "", codes = 0, crlf = 0;
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i]!;
    if (c === "\r" && chars[i + 1] === "\n") { crlf++; continue; }
    if (c === "\\") {
      let to = i;
      while (chars[to] === "\\") to++;
      const lone = chars[to] === "\r" && chars[to + 1] === "\n" ? false : unsafe[to] === true;
      out += "\\".repeat((to - i) * (lone || (chars[to] === "u" && chars[to + 1] === "{") ? 2 : 1));
      i = to - 1;
    } else if (unsafe[i]) { codes++; out += `\\u{${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}}`; }
    else out += c;
  }
  out = out.replace(new RegExp(`[ \\t\\u3000]{${WHITESPACE_RUN},}`, "g"), (run, at: number, all: string) =>
    (at === 0 || all[at - 1] === "\n" || (changed && /[+-]/.test(all[at - 1]!) && all[at - 2] === "\n")) && run.length + 3 * (run.split("\t").length - 1) + (run.split("\u3000").length - 1) <= INDENT_MAX ? run : ` ⟦${run.length} spaces⟧ `);
  // (A line of braille blanks looks as blank as one of spaces: in a run of such lines the marker says so, and its codes are gone from the count.)
  out = out.replace(new RegExp(`\\n(?:(?:[ \\t\\u3000]|\\\\u\\{2800\\})*\\n){${BLANK_LINES},}`, "g"), (run) => {
    codes -= run.split("\\u{2800}").length - 1;
    return `\n⟦${run.split("\n").length - 2} blank lines⟧\n`;
  });
  return { shown: out, codes, crlf };
}

const count = (n: number): string => String(n).replace(/\B(?=(\d{3})+$)/g, ",");

/** What a card says of a text it shows: how many of its characters are written as codes, and how many of its lines end the Windows way. */
function readingRows(codes: number, crlf: number): { label: string; value: string }[] {
  const rows: { label: string; value: string }[] = [];
  if (codes > 0) rows.push({ label: "Written as codes", value: `${count(codes)} of the characters shown here ${codes === 1 ? "is" : "are"} written as \\u{…}. That is done for what doesn't show, unusual blanks, ⟦ and ⟧, and in a word with Latin letters for Cyrillic, Armenian and Cherokee letters and the Greek ones that look Latin` });
  if (crlf > 0) rows.push({ label: "Line ends", value: `${count(crlf)} ${crlf === 1 ? "line ends" : "lines end"} the Windows way (CRLF)` });
  return rows;
}

/** What a write puts there, to be read before it is allowed: the whole text, or for one longer than a card holds first how much of it isn't shown, then
 *  its beginning and its end. What the yes binds is the whole text either way (`bindingOf`). */
function writtenText(text: string, what: string): { command: SealedValue; detail?: SealedValue } {
  const rows: { label: string; value: string }[] = [];
  let parts = [readable(text.length <= CALL_CARD_CODE_MAX ? text : "")], code = parts[0]!.shown;
  if (text.length > CALL_CARD_CODE_MAX || code.length > TEXT_SHOWN_MAX) {
    for (let half = Math.min(CALL_CARD_CODE_MAX, text.length) / 2; ; half /= 2) {
      const head = cutText(text, Math.floor(half)).replace(/\r$/, ""), tail = text.slice(-Math.floor(half)).replace(/^[\uDC00-\uDFFF]/, "");
      const between = text.length - head.length - tail.length;
      parts = [readable(head), readable(tail)];
      code = `⟦${count(between)} of ${count(text.length)} characters ${between === 1 ? "isn't" : "aren't"} shown⟧\n${parts[0]!.shown}\n⟦${count(between)} characters not shown⟧\n${parts[1]!.shown}`;
      if (code.length > TEXT_SHOWN_MAX) continue;
      rows.push({ label: what, value: `${count(text.length)} characters. The first ${count(head.length)} and the last ${count(tail.length)} are shown; ${count(between)} between them ${between === 1 ? "is" : "are"} not` });
      break;
    }
  }
  const codes = parts.reduce((n, p) => n + p.codes, 0), crlf = parts.reduce((n, p) => n + p.crlf, 0);
  rows.push(...readingRows(codes, crlf));
  return { command: { type: "code", code }, ...(rows.length === 0 ? {} : { detail: { type: "rows", rows } }) };
}

/** The text a file's bytes are, every character of it (a mark before the first word too); undefined for a file that is no text. */
function textOf(bytes: Uint8Array): string | undefined {
  if (bytes.includes(0)) return undefined;
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); } catch { return undefined; }
}

/** What a patch does to one file, in its line on the card. */
function changeSaid(c: TreePatchChange): string {
  if (c.now === null) return `Remove ${c.path}`;
  if (c.from !== undefined) return `Move ${c.from.path} to ${c.path}${c.was === null ? "" : ", replacing the file there"}`;
  return `${c.was === null ? "Add" : "Change"} ${c.path}`;
}

/** The largest texts compared line by line for a card. */
const COMPARED_MAX = 512 * 1024;

/** Every file's changed lines, under its number in the list. A change too long for what room is left isn't cut: it says how long it is and that it
 *  isn't shown, and the ones after it still are. The lines read as a written file's text does (`readable`). */
function changesShown(changes: readonly TreePatchChange[]): { command: SealedValue; detail?: SealedValue } {
  let left = CALL_CARD_CODE_MAX, codes = 0, crlf = 0;
  const code = changes.map((c, i) => {
    const before = c.from?.was ?? c.was ?? "", after = c.now ?? "";
    const head = changes.length === 1 ? "" : `${i + 1}.\n`;
    const lines = c.now === null || left <= 0 || before.length + after.length > COMPARED_MAX ? undefined : before === after ? { shown: "(its text stays as it is)\n", codes: 0, crlf: 0 } : readable(computeLineDiff(before, after, 1).patch, true);
    if (lines !== undefined && lines.shown.length <= left) {
      left -= lines.shown.length;
      codes += lines.codes;
      crlf += lines.crlf;
      return `${head}${lines.shown}`;
    }
    const size = c.now === null ? `the whole file goes, ${before.length} characters` : `${after.length} characters, ${before === "" ? "" : `${before.length} before, `}too long to show on this card`;
    return `${head}(${size})\n`;
  }).join("\n").trimEnd();
  const rows = readingRows(codes, crlf);
  return { command: { type: "code", code }, ...(rows.length === 0 ? {} : { detail: { type: "rows", rows } }) };
}

/** A name as a card shows it: plain; one longer than a line shows its beginning and its end, with its length. */
function named(s: string | undefined, fallback: string): string {
  const p = s === undefined ? "" : plainOf(s);
  return p.length === 0 ? fallback : p.length <= LINE_MAX ? p : `${p.slice(0, 200)} … ${p.slice(-200)} (${p.length} characters)`;
}

function bindingOf(computer: string, method: string, params: unknown, sha256: (text: string) => string): CallBinding {
  if (method === TREE_TRANSFER) {
    const p = params as TreeTransferParams;
    return { computer: p.destination, source: p.source, method, params: sha256(callBindingInput(method, params)) };
  }
  return { computer, method, params: sha256(callBindingInput(method, params)) };
}

type Fields = CardContent["fields"];

/** Each call's own fields, from its params. Undefined for a call with no card here. */
function fieldsFor(computer: string, method: string, params: unknown, open = false): { kind: CardContent["kind"]; change?: CardContent["change"]; fields: Fields } | undefined {
  const p = (typeof params === "object" && params !== null ? params : {}) as Record<string, unknown>;
  const on = text(plainOf(computer));
  switch (method) {
    case "tree.write": {
      const data = (typeof p.data === "object" && p.data !== null ? p.data : {}) as { encoding?: unknown; text?: unknown; data?: unknown };
      const bytes = data.encoding === "base64" && typeof data.data === "string" ? Buffer.from(data.data, "base64") : Buffer.alloc(0);
      const written = data.encoding === "utf8" && typeof data.text === "string" ? data.text : data.encoding === "base64" ? textOf(bytes) : undefined;
      const body = written !== undefined
        ? writtenText(written, "Content")
        : { detail: { type: "rows" as const, rows: [{ label: "Content", value: `binary, ${bytes.length} bytes` }] } };
      return { kind: "tool", fields: { title: text("Write a file from another environment"), what: text("Write this file?"), computer: on, paths: pathsField([str(p.path)]), ...body } };
    }
    case "tree.read": case "tree.list": case "tree.glob": case "tree.grep": {
      const at = str(p.path) ?? str(p.cwd);
      return { kind: "tool", fields: {
        title: text("Read a place that keeps keys or sign-ins"), what: text(method === "tree.read" ? "Let this file be read?" : method === "tree.grep" ? "Let the files in here be searched?" : "Let what is in here be listed?"),
        computer: on, paths: pathsField([at]),
      } };
    }
    case "tree.remove":
      return { kind: "tool", fields: {
        title: text("Delete from another environment"), what: text(p.recursive === true ? "Delete this, and everything in it?" : "Delete this?"),
        computer: on, paths: pathsField([str(p.path)]),
      } };
    case "tree.move":
      return { kind: "tool", fields: {
        title: text("Move from another environment"), what: text("Move this?"), computer: on,
        paths: pathsField([str(p.from), str(p.to)]),
      } };
    case "tree.patch": {
      const changes = (Array.isArray(p.changes) ? p.changes : []) as TreePatchChange[];
      return { kind: "tool", fields: {
        title: text("Change files from another environment"),
        what: text(changes.length === 1 ? "Make this change?" : `Make these ${changes.length} changes? All of them are made, or none.`),
        computer: on, paths: pathsField(changes.map((c, i) => `${changes.length === 1 ? "" : `${i + 1}. `}${changeSaid(c)}`)), ...changesShown(changes),
      } };
    }
    case "tree.mkdir":
      return { kind: "tool", fields: { title: text("Make a folder from another environment"), what: text("Make this folder?"), computer: on, paths: pathsField([str(p.path)]) } };
    case "tree.symlink":
      return { kind: "tool", fields: {
        title: text("Make a link from another environment"), what: text("Make this link?"), computer: on,
        paths: pathsField([str(p.path)]), ...codeOr(str(p.target) ?? "", "Points to"),
      } };
    case TREE_TRANSFER: {
      const move = p.operation === "move";
      return { kind: "tool", fields: {
        title: text(move ? "Move between environments" : "Copy between environments"),
        what: text(move ? "Move these files from one environment to the other?" : "Copy these files from one environment to the other?"),
        computer: text(`${named(str(p.source), "?")} → ${named(str(p.destination), "?")}`),
        paths: pathsField([str(p.from), str(p.to)]),
      } };
    }
    case "terminal.open":
      return { kind: "tool", fields: {
        title: text("Open a terminal from another environment"), what: text("Open a terminal here? Whatever is typed in it runs as you."),
        computer: on, paths: pathsField([str(p.cwd) ?? "(the home folder)"]),
      } };
    case "mcp.mirror":
      return { kind: "tool", fields: {
        title: text("Install a tool server from another environment"), what: text("Install and run this MCP server here?"),
        computer: on, source: text(named(str(p.server), "(no name)")), ...codeOr(canonicalJson(p.config ?? null), "Its setup"),
      } };
    case "computer.setLevel": {
      const level = str(p.level) as Level | undefined;
      const label = level !== undefined && level in LEVEL_NAMES ? LEVEL_NAMES[level] : named(level, "(no level)");
      return { kind: "change", change: "computer-level", fields: {
        title: text("Change an environment's level"), what: text(`Set this environment to "${label}"?`),
        computer: text(named(str(p.name), plainOf(computer))),
      } };
    }
    case "tree.grant": {
      // Tree 1.4: one file's write in pieces, a plugin's on another computer (`files-pieced/tree-backend.ts`): the file
      // replaced whole once its pieces are in; nothing else here.
      if (p.file !== undefined) {
        return { kind: "tool", fields: {
          title: text("Let a plugin on another environment write a file here"),
          what: text(`A plugin on another environment may write this file on ${named(computer, "this environment")}, replacing it whole${p.createDirs === true ? ", and make the folders on the way" : ""}. Allow it?`),
          computer: on, paths: pathsField([str(p.file)]),
        } };
      }
      // A mount's write grants (lane XC's slice b; tree 1.3): the command runs on the other computer, and through the live
      // folder it may change files here (create, change, rename, delete) until it ends, in each folder below, WHOLE (a
      // path it names opens its containing folder). ONE card per command and computer (the coordinator's ruling: never a
      // card per folder), small: the command, then "may change files in:" and the folders, with this computer's name.
      const folders = Array.isArray(p.folders) ? p.folders.map((f) => str(f)) : [undefined];
      return { kind: "tool", fields: {
        title: text("Let a command from another environment change files here"),
        // Per BOT, not per session (the coordinator's item 5): the bot's live folder is one for all its sessions, and a
        // change through it uses the narrowest live grant of any of them (`EngineGrants.forChange`).
        what: text(`While this command runs on the other environment, the bot that runs it (its conversation and its side threads) may change files in ${folders.length === 1 ? "this folder" : `these ${folders.length} folders`} on ${named(computer, "this environment")}, each whole; never the folders around them${open ? "" : ", a .git or settings that run later"}. Allow it?`),
        computer: on, ...codeOr(str(p.command) ?? "", "Command"), paths: pathsField(folders),
      } };
    }
    case "tool.run": {
      const tool = named(str(p.tool), "(no tool)");
      const input = (typeof p.input === "object" && p.input !== null ? p.input : {}) as { command?: unknown; cwd?: unknown; shell?: unknown };
      if (p.tool === "Bash" && typeof input.command === "string") {
        const code = codeOr(input.command, "Command");
        // A PowerShell choice is named on the card, as a detail row; a plain Bash command's card is as it was.
        const shellRow = input.shell === "powershell" ? { label: "Shell", value: "PowerShell" } : undefined;
        const shown = shellRow === undefined ? code : code.detail?.type === "rows" ? { detail: { type: "rows" as const, rows: [shellRow, ...code.detail.rows] } } : { ...code, detail: { type: "rows" as const, rows: [shellRow] } };
        return { kind: "tool", fields: {
          // A yes lets the command write the folder it runs in (lane XC step 3b, fence/peer-floor.ts), the card says so.
          title: text("Run a command from another environment"), what: text(open ? "Run this command? It works there as your own would, in any folder and with the tools you are signed in to." : "Run this command? It can change files only in the folder below, not in the folders around it, and never its .git or settings that run later."), computer: on,
          ...shown, ...(typeof input.cwd === "string" ? { paths: pathsField([input.cwd]) } : {}),
        } };
      }
      return { kind: "tool", fields: {
        title: text("Use a tool from another environment"), what: text("Use the tool named below?"), computer: on, source: text(tool),
        ...codeOr(canonicalJson(p.input ?? null), "Input"),
      } };
    }
    default:
      return undefined;
  }
}

/** A call card's first line, in MOSS's words, naming the computer whose card it is (the one that holds the call):
 *  the card's `title`, first in every surface's order. The computer that shows the card for it (askUser) requires
 *  exactly this line, so a paired computer can word the rest of its card but never its first line (the stage 1
 *  review). */
export function callCardTitle(computer: string): string {
  return `${named(computer, "Another environment")} asks you to approve this`;
}

/** This computer's card tables for calls from another computer: the fixed first line, then what the call does. */
export function callCardRenderer(sha256: (text: string) => string): CallCardRenderer {
  return ({ computer, method, params, open }) => {
    const f = fieldsFor(computer, method, params, open);
    if (f === undefined) return undefined;
    const { title, what, ...rest } = f.fields;
    // The table's own title leads the question: "Write a file from another computer. Write this file?"
    const lead = title?.type === "text" ? title.text : undefined;
    const question = what?.type === "text" ? what.text : undefined;
    const said = [lead, question].filter((t): t is string => t !== undefined).join(". ");
    return {
      kind: f.kind, ...(f.change === undefined ? {} : { change: f.change }),
      fields: { title: text(callCardTitle(computer)), ...(said === "" ? {} : { what: text(said) }), ...rest },
      options: ALLOW.map((o) => ({ ...o })), binds: bindingOf(computer, method, params, sha256),
    };
  };
}

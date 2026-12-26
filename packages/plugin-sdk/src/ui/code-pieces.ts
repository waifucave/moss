// Code cut into pieces: words, strings, numbers, calls, types and comments, told apart by one pass of one expression per language family. No parser and
// no dependency, so a page without React (a card's sealed frame) cuts it the same way: an unknown language, or a block past `MAX_COLOURED`, stays plain.
// The words are never changed: joining the pieces gives the code back.
export type Piece = "keyword" | "string" | "number" | "call" | "type" | "comment";
/** A piece of a code: its words, what they are, and whether they are strong (a Markdown's headings and strong words). */
export interface CodePiece { text: string; is?: Piece; strong?: true }

/** Past this many characters a block stays plain: a pasted log costs nothing. */
export const MAX_COLOURED = 20_000;

const words = (list: string) => list.split(" ").join("|");
const C_LIKE = "as async await break case catch class const continue default delete do else enum export extends false final finally for from function get if implements import in instanceof interface let new null of override package private protected public readonly return set static struct super switch this throw throws true try type typeof undefined using var void while with yield";
const KEYWORDS: Record<string, string> = {
  js: C_LIKE,
  swift: `${C_LIKE} actor associatedtype defer didSet extension fileprivate func guard init inout internal is lazy nil nonisolated open protocol repeat rethrows self some subscript throws typealias unowned weak where willSet`,
  rust: "as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while",
  go: "break case chan const continue default defer else fallthrough false for func go goto if import interface map nil package range return select struct switch true type var",
  c: `${C_LIKE} auto bool char double extern float goto inline int long namespace nullptr operator register short signed sizeof template typedef union unsigned virtual volatile`,
  kotlin: `${C_LIKE} companion data fun is object sealed suspend val when`,
  python: "and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return self True try while with yield",
  ruby: "and begin break case class def do else elsif end ensure false for if in module next nil not or redo rescue retry return self super then true undef unless until when while yield",
  sql: "ADD ALTER AND AS ASC BY CASE CREATE DELETE DESC DISTINCT DROP ELSE END EXISTS FROM GROUP HAVING IN INDEX INNER INSERT INTO IS JOIN KEY LEFT LIKE LIMIT NOT NULL ON OR ORDER OUTER PRIMARY RIGHT SELECT SET TABLE THEN UNION UPDATE VALUES WHEN WHERE WITH",
  data: "true false null yes no",
};
const FAMILY: Record<string, string> = {
  javascript: "js", js: "js", jsx: "js", ts: "js", tsx: "js", typescript: "js", mjs: "js", java: "js", php: "js", dart: "js", css: "js", scss: "js",
  swift: "swift", rust: "rust", rs: "rust", go: "go", golang: "go", c: "c", h: "c", cpp: "c", "c++": "c", cc: "c", cs: "c", csharp: "c", objc: "c",
  kotlin: "kotlin", kt: "kotlin", python: "python", py: "python", ruby: "ruby", rb: "ruby", bash: "shell", sh: "shell", shell: "shell", zsh: "shell", fish: "shell",
  // (Windows' own shells: a command, what it is given, quotes, options and `$names` stand the same way in them.)
  powershell: "shell", pwsh: "shell", ps1: "shell", cmd: "shell", bat: "shell", batch: "shell",
  sql: "sql", json: "data", jsonc: "data", yaml: "data", yml: "data", toml: "data",
  markdown: "markdown", md: "markdown", mdx: "markdown",
};
const HASH_COMMENTS = new Set(["python", "ruby", "data"]);

const built = new Map<string, RegExp>();
function expression(family: string): RegExp {
  const known = built.get(family);
  if (known) return known;
  const comment = family === "sql" ? String.raw`--[^\n]*` : HASH_COMMENTS.has(family) ? String.raw`(?<![^\s])#[^\n]*` : String.raw`\/\/[^\n]*|\/\*[\s\S]*?\*\/`;
  const string = String.raw`"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|` + "`(?:\\\\[\\s\\S]|[^`\\\\])*`";
  const source = [
    `(?<comment>${comment})`,
    `(?<string>${string})`,
    String.raw`(?<number>\b(?:0[xXbBoO][\da-fA-F_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)\b)`,
    String.raw`(?<keyword>(?<![\w$.-])(?:${words(KEYWORDS[family]!)})(?![\w$-]))`,
    String.raw`(?<type>(?<![\w$])[A-Z][A-Za-z\d]*[a-z][A-Za-z\d]*(?![\w$]))`,
    String.raw`(?<call>(?<![\w$])[a-z_$][\w$]*(?=\())`,
  ].join("|");
  const made = new RegExp(source, family === "sql" ? "gi" : "gm");
  built.set(family, made);
  return made;
}

/** The code cut into pieces, each with what it is (or nothing for plain text); undefined when the language isn't one of ours. */
export function pieces(code: string, language: string | undefined): CodePiece[] | undefined {
  const family = language === undefined ? undefined : FAMILY[language.toLowerCase()];
  if (family === undefined || code.length > MAX_COLOURED) return undefined;
  if (family === "shell") return shellPieces(code);
  if (family === "markdown") return markdownPieces(code);
  const out: { text: string; is?: Piece }[] = [];
  let last = 0;
  for (const m of code.matchAll(expression(family))) {
    const is = (Object.keys(m.groups!) as Piece[]).find((k) => m.groups![k] !== undefined);
    if (is === undefined || m[0] === "") continue;
    if (m.index > last) out.push({ text: code.slice(last, m.index) });
    out.push({ text: m[0], is });
    last = m.index + m[0].length;
  }
  if (last < code.length) out.push({ text: code.slice(last) });
  return out;
}

/** A heading's line (`call`), the sign a list's line begins with (`keyword`), code within a line or between fences and an address (`string`). Everything else is words; between two stars or lines they are strong, as a heading's are. */
const MARKDOWN = /(?<string>^ {0,3}(?<fence>`{3,}|~{3,})[^\n]*(?:\n[\s\S]*?(?:^ {0,3}\k<fence>[ \t]*$|$(?![\s\S])))?|(?<tick>`+)(?!`)[^\n]*?[^`\n]\k<tick>(?!`)|<https?:[^>\s]+>|(?<=\]\()[^)\s]+)|(?<call>^ {0,3}#{1,6}[ \t][^\n]*)|(?<strong>(?<two>\*\*|__)(?![\s*_])[^\n]*?[^\s*_]\k<two>)|(?<keyword>^[ \t]*(?:[-*+]|\d{1,9}[.)])(?=[ \t]))/gm;

function markdownPieces(code: string): CodePiece[] {
  const out: CodePiece[] = [];
  let last = 0;
  for (const m of code.matchAll(MARKDOWN)) {
    const { string, call, strong } = m.groups!;
    // A list's own room before its sign stays plain.
    const room = string === undefined && call === undefined && strong === undefined ? /^[ \t]*/.exec(m[0])![0].length : 0;
    if (m.index + room > last) out.push({ text: code.slice(last, m.index + room) });
    out.push(strong !== undefined ? { text: strong, strong: true } : call !== undefined ? { text: call, is: "call", strong: true } : { text: m[0].slice(room), is: string !== undefined ? "string" : "keyword" });
    last = m.index + m[0].length;
  }
  if (last < code.length) out.push({ text: code.slice(last) });
  return out;
}

/** The pieces of each line, for what draws a line at a time: a string over several lines keeps its colour in every one. */
export function byLine(cut: readonly CodePiece[]): CodePiece[][] {
  const lines: CodePiece[][] = [[]];
  for (const p of cut) p.text.split("\n").forEach((text, i) => {
    if (i > 0) lines.push([]);
    if (text !== "") lines.at(-1)!.push({ ...p, text });
  });
  return lines;
}

/** Keywords by what may follow: a command again, the name of a loop or a function, names to set, or nothing of a command's. */
const GO_ON = new Set(words("if then elif else while until do time !").split("|"));
const NAMING = new Set(words("for select case function").split("|"));
const SETTING = new Set(words("export local readonly declare typeset").split("|"));
const ENDING = new Set(words("done fi esac return").split("|"));

/** A number a command is given on its own (`exit 1`); one in an option or a name is part of that word. */
const NUMBER = /^\d+(?:\.\d+)?$/;

/** Where the cut stands: inside double quotes, or among commands (up to `close`, in a `$( )`, a subshell or backticks). */
type ShellPlace = { quoted: true } | {
  quoted?: undefined; close?: string;
  /** The next word is a command's own. */ command: boolean;
  /** Inside a word now, and what it is. */ word: boolean; is?: Piece | undefined;
  /** After `for x` or `case x`: `in` is the language's. */ loop: 0 | 1 | 2;
  /** After `export`: `NAME=` names a variable. */ setting: boolean;
  /** After `>` or `<`: a file, wherever it stands. */ file: boolean;
  /** Between the brackets of `NAME=( )`. */ list: boolean;
  /** Brackets of their own: a subshell, or a function's. */ apart?: true;
};

/** A shell command cut into pieces: each command's own word (`call`), what it is given (`string`: words, options, paths, quoted text; a `number` on its own), variables (`type`), the
 *  language's words (`keyword`) and comments; operators, brackets and a name being set stay plain. One pass from start to end, so quotes and `$( )` inside each
 *  other, over several lines, are told apart. It only colours: what it reads wrong still says every letter. */
function shellPieces(code: string): { text: string; is?: Piece }[] {
  const out: { text: string; is?: Piece }[] = [];
  const say = (text: string, is?: Piece) => {
    const last = out.at(-1);
    if (last !== undefined && last.is === is) last.text += text;
    else if (text !== "") out.push(is === undefined ? { text } : { text, is });
  };
  const open = (close?: string, list = false): Exclude<ShellPlace, { quoted: true }> => ({ ...(close === undefined ? {} : { close }), command: !list, word: false, loop: 0, setting: false, file: false, list });
  const places: ShellPlace[] = [open()];
  const heredocs: { tag: string; tabs: boolean }[] = [];
  let i = 0;
  const at = (re: RegExp): string | undefined => { re.lastIndex = i; return re.exec(code)?.[0]; };
  const VARIABLE = /\$(?:\{[^}\n]*\}|\w+|[?$!#@*-])/y, SPACE = /(?:[ \t\r]|\\\n)+/y, REDIRECT = /\d*(?:&>>?|[<>]&(?:\d+|-)?|>>|>\||<<<|<<-?|[<>])/y, OPERATOR = /[;&|]+/y,
    TAG = /[ \t]*(['"]?)([\w.-]+)\1/y, PLAIN = /(?:\\[\s\S]|[^\s;&|()<>'"`$\\])+/y, QUOTED = /(?:\\[\s\S]|[^"\\$`])+/y;
  while (i < code.length) {
    const here = places.at(-1)!;
    const c = code[i]!;
    const inner = c === "`" ? "`" : c === "$" && code[i + 1] === "(" ? "$(" : undefined;
    if (here.quoted === true) {
      if (c === '"') { say(c, "string"); places.pop(); i += 1; continue; }
      const text = inner === undefined ? at(VARIABLE) : undefined;
      if (inner !== undefined) { say(inner); places.push(open(inner === "`" ? "`" : ")")); i += inner.length; continue; }
      if (text !== undefined) { say(text, "type"); i += text.length; continue; }
      const run = at(QUOTED) ?? c;
      say(run, "string"); i += run.length;
      continue;
    }
    const next = () => { here.word = false; here.command = !here.list; here.loop = 0; here.setting = false; here.file = false; };
    /** A word begins that isn't plain letters (a quote, a variable): it is what a command is given, or stands for the command itself. */
    const begin = () => {
      if (here.word) return;
      here.word = true;
      here.is = "string";
      if (here.file) here.file = false;
      else here.command = false;
      if (here.loop === 1) here.loop = 2;
    };
    if (c === here.close) {
      say(c); places.pop(); i += 1;
      // After a subshell, or a function's own brackets, a command begins anew.
      const outer = places.at(-1)!;
      if (here.apart && outer.quoted === undefined) Object.assign(outer, { word: false, command: !outer.list, loop: 0, setting: false, file: false });
      continue;
    }
    if (c === "\n") {
      say(c); i += 1; next();
      for (const { tag, tabs } of heredocs.splice(0)) {
        let end = i;
        while (end < code.length) {
          const stop = code.indexOf("\n", end), line = code.slice(end, stop < 0 ? code.length : stop);
          end = stop < 0 ? code.length : stop + 1;
          if ((tabs ? line.replace(/^\t+/, "") : line) === tag) { if (stop >= 0) end = stop; break; }
        }
        say(code.slice(i, end), "string"); i = end;
      }
      continue;
    }
    const space = at(SPACE);
    if (space !== undefined) { say(space); here.word = false; i += space.length; continue; }
    if (c === "#" && !here.word) { const stop = code.indexOf("\n", i); const text = code.slice(i, stop < 0 ? code.length : stop); say(text, "comment"); i += text.length; continue; }
    const into = here.word ? undefined : at(REDIRECT);
    if (into !== undefined || c === "<" || c === ">") {
      const text = into ?? c;
      say(text); i += text.length; here.word = false; here.file = !/&[\d-]+$/.test(text);
      if (/<<-?$/.test(text)) {
        TAG.lastIndex = i;
        const tag = TAG.exec(code);
        if (tag !== null) { say(tag[0], "string"); i += tag[0].length; heredocs.push({ tag: tag[2]!, tabs: text.endsWith("-") }); here.file = false; }
      }
      continue;
    }
    const operator = at(OPERATOR);
    if (operator !== undefined) { say(operator); i += operator.length; next(); continue; }
    if (c === "(") { say(c); i += 1; const list = code[i - 2] === "="; if (list) here.word = false; places.push(list ? open(")", true) : { ...open(")"), apart: true }); continue; }
    if (c === ")") { say(c); i += 1; next(); continue; }
    if (c === "'") { begin(); const stop = code.indexOf("'", i + 1); const text = code.slice(i, stop < 0 ? code.length : stop + 1); say(text, "string"); i += text.length; continue; }
    if (c === '"') { begin(); say(c, "string"); places.push({ quoted: true }); i += 1; continue; }
    if (inner !== undefined) { begin(); say(inner); places.push(open(inner === "`" ? "`" : ")")); i += inner.length; continue; }
    const variable = at(VARIABLE);
    if (variable !== undefined) { begin(); say(variable, "type"); i += variable.length; continue; }
    const run = at(PLAIN) ?? c;
    i += run.length;
    if (here.word) { say(run, here.is); continue; }
    here.word = true;
    here.is = "string";
    const ends = i >= code.length || /[\s;&|()<>]/.test(code[i]!);
    if (here.file) { here.file = false; say(run, "string"); continue; }
    const named = here.command || here.setting ? /^[A-Za-z_]\w*(?:\[[^\]]*\])?\+?=/.exec(run)?.[0] : undefined;
    if (named !== undefined) { say(named); say(run.slice(named.length), "string"); continue; }
    if (here.loop === 1) { here.loop = 2; here.is = undefined; say(run); continue; }
    if (here.loop === 2 && ends && run === "in") { here.loop = 0; here.command = false; say(run, "keyword"); continue; }
    if (!here.command) { say(run, ends && NUMBER.test(run) ? "number" : "string"); continue; }
    if (ends && (run === "{" || run === "}")) { say(run); continue; }
    // A pattern of a `case`.
    if (code[i] === ")" && here.close !== ")") { say(run, "string"); continue; }
    here.command = ends && GO_ON.has(run);
    if (ends && NAMING.has(run)) here.loop = 1;
    if (ends && SETTING.has(run)) here.setting = true;
    here.is = here.command || (ends && (NAMING.has(run) || SETTING.has(run) || ENDING.has(run))) ? "keyword" : "call";
    say(run, here.is);
  }
  return out;
}

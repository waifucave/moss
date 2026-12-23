// Colours for code a coding session shows (a finished block, a changed line): words, strings, numbers, calls, types and comments, told apart by one pass of
// one expression per language family. No parser and no dependency: an unknown language, or a block past `MAX_COLOURED`, stays plain.
// The words are never changed: joining the pieces gives the code back, so copying and searching read the same text.
import { createContext, type ReactNode } from "react";

/** Whether code blocks wear colours: on in MOSS Code's transcript, off wherever else Markdown is drawn. */
export const CodeColours = createContext(false);

export type Piece = "keyword" | "string" | "number" | "call" | "type" | "comment";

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
  shell: "case do done elif else esac export fi for function if in local return select then until while",
  sql: "ADD ALTER AND AS ASC BY CASE CREATE DELETE DESC DISTINCT DROP ELSE END EXISTS FROM GROUP HAVING IN INDEX INNER INSERT INTO IS JOIN KEY LEFT LIKE LIMIT NOT NULL ON OR ORDER OUTER PRIMARY RIGHT SELECT SET TABLE THEN UNION UPDATE VALUES WHEN WHERE WITH",
  data: "true false null yes no",
};
const FAMILY: Record<string, string> = {
  javascript: "js", js: "js", jsx: "js", ts: "js", tsx: "js", typescript: "js", mjs: "js", java: "js", php: "js", dart: "js", css: "js", scss: "js",
  swift: "swift", rust: "rust", rs: "rust", go: "go", golang: "go", c: "c", h: "c", cpp: "c", "c++": "c", cc: "c", cs: "c", csharp: "c", objc: "c",
  kotlin: "kotlin", kt: "kotlin", python: "python", py: "python", ruby: "ruby", rb: "ruby", bash: "shell", sh: "shell", shell: "shell", zsh: "shell", fish: "shell",
  sql: "sql", json: "data", jsonc: "data", yaml: "data", yml: "data", toml: "data",
};
const HASH_COMMENTS = new Set(["python", "ruby", "shell", "data"]);

const built = new Map<string, RegExp>();
function expression(family: string): RegExp {
  const known = built.get(family);
  if (known) return known;
  const comment = family === "sql" ? String.raw`--[^\n]*` : HASH_COMMENTS.has(family) ? String.raw`(?<![^\s])#[^\n]*` : String.raw`\/\/[^\n]*|\/\*[\s\S]*?\*\/`;
  const string = String.raw`"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|` + "`(?:\\\\[\\s\\S]|[^`\\\\])*`";
  const source = [
    `(?<comment>${comment})`,
    `(?<string>${string})`,
    ...(family === "shell" ? [String.raw`(?<type>\$\{[^}\n]*\}|\$\w+)`] : []),
    String.raw`(?<number>\b(?:0[xXbBoO][\da-fA-F_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)\b)`,
    String.raw`(?<keyword>(?<![\w$.-])(?:${words(KEYWORDS[family]!)})(?![\w$-]))`,
    ...(family === "shell"
      // A command's own word: the first of a line, or after what starts another command.
      ? [String.raw`(?<call>(?<=^[ \t]*|(?:[;|&(]|\b(?:do|then|else))[ \t]*)[A-Za-z_.\/~][\w.\/~+-]*(?![\w=]))`]
      : [String.raw`(?<type>(?<![\w$])[A-Z][A-Za-z\d]*[a-z][A-Za-z\d]*(?![\w$]))`, String.raw`(?<call>(?<![\w$])[a-z_$][\w$]*(?=\())`]),
  ].join("|");
  const made = new RegExp(source, family === "sql" ? "gi" : "gm");
  built.set(family, made);
  return made;
}

/** The code cut into pieces, each with what it is (or nothing for plain text); undefined when the language isn't one of ours. */
export function pieces(code: string, language: string | undefined): { text: string; is?: Piece }[] | undefined {
  const family = language === undefined ? undefined : FAMILY[language.toLowerCase()];
  if (family === undefined || code.length > MAX_COLOURED) return undefined;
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

export function coloured(code: string, language: string | undefined): ReactNode | undefined {
  const cut = pieces(code, language);
  return cut?.map((p, i) => (p.is === undefined ? p.text : <span key={i} data-code={p.is}>{p.text}</span>));
}

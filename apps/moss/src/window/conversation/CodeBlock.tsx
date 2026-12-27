import { windowText } from "../window-text";
// A block of code in a bot's answer: a bubble of its own (replyPieces.ts) with the rim, its language and the button that copies it
// above, the code below in its colours. A long line runs on under the edge: the code moves sideways by itself. The phones hold the
// same rules (`CodeColours`, `CodeBubble`), and bubble-cases.json (`code`) is the table all three are read against.
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { useMemo } from "react";
import { MAX_COLOURED, pieces, type Piece } from "../../../../../plugins/moss/plugins/conversation/client/highlight";
import type { FenceBlock } from "../../../../../plugins/moss/plugins/conversation/client/Markdown";
import { CopyButton } from "../../../../../plugins/moss/plugins/conversation/client/parts";

/** What marks a fence that stands in a bubble of its own (replyPieces.ts); its language comes after it. */
export const OWN = "bubble:";

const NAMES: Record<string, string> = {};
for (const [name, tags] of Object.entries({
  JavaScript: "javascript js jsx mjs", TypeScript: "ts tsx typescript", Java: "java", PHP: "php", Dart: "dart", CSS: "css", SCSS: "scss", Swift: "swift", Rust: "rust rs",
  Go: "go golang", C: "c h", "C++": "cpp c++ cc", "C#": "cs csharp", "Objective-C": "objc", Kotlin: "kotlin kt", Python: "python py", Ruby: "ruby rb", Shell: "bash sh shell zsh fish",
  SQL: "sql", JSON: "json jsonc", YAML: "yaml yml", TOML: "toml", HTML: "html", XML: "xml", Markdown: "markdown md", Diff: "diff", Text: "text txt plain plaintext",
})) for (const tag of tags.split(" ")) NAMES[tag] = name;

/** The language as a person writes it; one that isn't known as the bot wrote it, and none is just code. */
export const languageName = (language: string): string => language === "" ? windowText("moss.bots.dynamic.code") : NAMES[language.toLowerCase()] ?? language;

const DATA = /^(?:jsonc?|ya?ml|toml)$/i, SHELL = /^(?:bash|sh|shell|zsh|fish)$/i;
/** A shell command as the phones cut it: each command's own word, quoted text, variables, numbers and the shell's words; what else a command is given stays
 *  plain (in MOSS Code it has a colour too, after its own look). */
const SHELL_PIECES = new RegExp([
  String.raw`(?<comment>(?<![^\s])#[^\n]*)`,
  String.raw`(?<string>"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|` + "`(?:\\\\[\\s\\S]|[^`\\\\])*`)",
  String.raw`(?<type>\$\{[^}\n]*\}|\$\w+)`,
  String.raw`(?<number>\b(?:0[xXbBoO][\da-fA-F_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)\b)`,
  String.raw`(?<keyword>(?<![\w$.-])(?:case|do|done|elif|else|esac|export|fi|for|function|if|in|local|return|select|then|until|while)(?![\w$-]))`,
  String.raw`(?<call>(?<=^[ \t]*|(?:[;|&(]|\b(?:do|then|else))[ \t]*)[A-Za-z_.\/~][\w.\/~+-]*(?![\w=]))`,
].join("|"), "gm");
function shellPieces(code: string): { text: string; is?: Piece }[] {
  const out: { text: string; is?: Piece }[] = [];
  let last = 0;
  for (const m of code.matchAll(SHELL_PIECES)) {
    if (m.index > last) out.push({ text: code.slice(last, m.index) });
    out.push({ text: m[0], is: (Object.keys(m.groups!) as Piece[]).find((k) => m.groups![k] !== undefined)! });
    last = m.index + m[0].length;
  }
  if (last < code.length) out.push({ text: code.slice(last) });
  return out;
}
/** The code in its pieces; what a value is called is set apart from the value. */
export function codePieces(code: string, language: string): { text: string; is?: Piece }[] {
  if (SHELL.test(language) && code.length <= MAX_COLOURED) return shellPieces(code);
  const cut = pieces(code, language) ?? [{ text: code }];
  return DATA.test(language) ? cut.map((p, i) => p.is === "string" && /^ *:/.test(cut[i + 1]?.text ?? "") ? { ...p, is: "type" as const } : p) : cut;
}

export function CodeBlock({ fence }: { fence: FenceBlock }) {
  const { code } = fence, language = fence.language!.slice(OWN.length);
  const drawn = useMemo(() => codePieces(code, language), [code, language]);
  return <>
    <div className="code-block__bar">
      <MossIcon name="code" size={16} /><bdi>{languageName(language)}</bdi>
      <CopyButton text={code} label={windowText("moss.bots.copyCode")} />
    </div>
    <pre className="code-block__lines" tabIndex={0}><code>{drawn.map((p, i) => p.is === undefined ? p.text : <span key={i} data-code={p.is}>{p.text}</span>)}{"\n"}</code></pre>
  </>;
}

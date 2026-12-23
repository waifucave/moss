// A block of code in a bot's answer: a bubble of its own (replyPieces.ts) with the rim, its language and the button that copies it
// above, the code below in its colours. A long line runs on under the edge: the code moves sideways by itself. The phones hold the
// same rules (`CodeColours`, `CodeBubble`), and bubble-cases.json (`code`) is the table all three are read against.
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { useMemo } from "react";
import { pieces, type Piece } from "../../../../../plugins/moss/plugins/conversation/client/highlight";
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
export const languageName = (language: string): string => language === "" ? "Code" : NAMES[language.toLowerCase()] ?? language;

const DATA = /^(?:jsonc?|ya?ml|toml)$/i;
/** The code in its pieces; what a value is called is set apart from the value. */
export function codePieces(code: string, language: string): { text: string; is?: Piece }[] {
  const cut = pieces(code, language) ?? [{ text: code }];
  return DATA.test(language) ? cut.map((p, i) => p.is === "string" && /^ *:/.test(cut[i + 1]?.text ?? "") ? { ...p, is: "type" as const } : p) : cut;
}

export function CodeBlock({ fence }: { fence: FenceBlock }) {
  const { code } = fence, language = fence.language!.slice(OWN.length);
  const drawn = useMemo(() => codePieces(code, language), [code, language]);
  return <>
    <div className="code-block__bar">
      <MossIcon name="code" size={16} /><bdi>{languageName(language)}</bdi>
      <CopyButton text={code} label="Copy code" />
    </div>
    <pre className="code-block__lines" tabIndex={0}><code>{drawn.map((p, i) => p.is === undefined ? p.text : <span key={i} data-code={p.is}>{p.text}</span>)}{"\n"}</code></pre>
  </>;
}

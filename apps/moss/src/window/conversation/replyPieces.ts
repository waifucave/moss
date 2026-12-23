// A bot's reply cut into its pieces, in the order it was written: it reads like someone texting. Every paragraph stands in a
// bubble of its own, and each component (choices, links, photos, a map, a session) on its own between them, on the
// conversation's ground. What belongs together stays in one bubble: a heading with what follows it; a list or code with the
// paragraph that introduces it; a quote. A table stands in a bubble of its own, below the words that lead to it. A rule between bubbles isn't drawn: the gap is one. A block that isn't a
// component, or a malformed one, is text. Runs on the parsed reply, so the reply is still parsed once and a link definition
// or a footnote reaches every piece. The phones hold the same rules (`Markdown.pieces`, `replyPieces`).
import { parseBasicReply } from "../../shared/basic-reply";
import { setColumns } from "./replyTables";

interface Node {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: Node[];
}

const words = (n: Node): string => n.type === "text" ? n.value ?? "" : (n.children ?? []).map(words).join("");
const blank = (n: Node): boolean => n.type === "text" && words(n).trim() === "";

function isComponent(n: Node): boolean {
  const code = n.tagName === "pre" ? n.children?.find((c) => c.type === "element") : undefined;
  const tags = code?.properties?.className;
  return Array.isArray(tags) && tags.includes("language-moss-bot") && parseBasicReply(words(code!)) !== undefined;
}

const bubble = (children: Node[], ...also: string[]): Node => ({ type: "element", tagName: "div", properties: { className: ["bubble", "bubble--bot", "cl-conv-md", ...also], dataBubble: "bot" }, children });

const HEADING = /^h[1-6]$/, RICH = new Set(["ul", "ol", "pre"]);
type Kind = "paragraph" | "heading" | "rich" | "quote" | "other";
const kindOf = (n: Node): Kind => {
  const tag = n.tagName ?? "";
  return tag === "p" ? "paragraph" : HEADING.test(tag) ? "heading" : RICH.has(tag) ? "rich" : tag === "blockquote" ? "quote" : "other";
};
/** Whether a block stands in the bubble of the block before it. */
const joins = (before: Kind, kind: Kind): boolean => before === "heading" || kind === "rich" && (before === "paragraph" || before === "rich") || kind === "quote" && before === "quote";

export function replyPieces() {
  return (root: Node): void => {
    const out: Node[] = [];
    let text: Node[] = [];
    let before: Kind | undefined;
    const flush = (): void => { if (text.length > 0) out.push(bubble(text)); text = []; before = undefined; };
    for (const n of root.children ?? []) {
      if (blank(n)) continue;
      if (n.tagName === "hr") { flush(); continue; }
      if (isComponent(n)) { flush(); out.push(n); continue; }
      if (n.tagName === "table") { flush(); out.push(bubble([setColumns(n)], "bubble--table")); continue; }
      const kind = kindOf(n);
      if (before === undefined || !joins(before, kind)) flush();
      text.push(n);
      before = kind;
    }
    flush();
    root.children = out;
  };
}

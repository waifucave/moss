// A bot's reply cut into its pieces, in the order it was written: what the bot wrote as text stands in bubbles, and each
// component (choices, links, photos, a map, a session) on its own between them, on the conversation's ground. The plain
// paragraph that leads to a component gets a bubble of its own, apart from the text above it; a list, a table or code
// stays whole where it is. A block that isn't a component, or a malformed one, is text. Runs on the parsed reply, so the
// reply is still parsed once and a link definition or a footnote reaches every piece.
import { parseBasicReply } from "../../shared/basic-reply";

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

const bubble = (children: Node[]): Node => ({ type: "element", tagName: "div", properties: { className: ["bubble", "bubble--bot", "cl-conv-md"], dataBubble: "bot" }, children });

export function replyPieces() {
  return (root: Node): void => {
    const out: Node[] = [];
    let text: Node[] = [];
    const flush = (): void => { if (!text.every(blank)) out.push(bubble(text)); text = []; };
    for (const n of root.children ?? []) {
      if (!isComponent(n)) { text.push(n); continue; }
      while (text.length > 0 && blank(text[text.length - 1]!)) text.pop();
      const lead = text[text.length - 1];
      if (lead?.tagName === "p") { text.pop(); flush(); text = [lead]; }
      flush();
      out.push(n);
    }
    flush();
    root.children = out;
  };
}

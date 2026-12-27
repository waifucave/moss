// A bot's reply cut into its pieces, in the order it was written: it reads like someone texting. Every paragraph stands in a
// bubble of its own, and each component (links, photos, a map, a session) on its own between them, on the
// conversation's ground. What belongs together stays in one bubble: a heading with what follows it; a list with the
// paragraph that introduces it; a quote. A table and code stand in a bubble of their own with a rim, below the words that lead to them;
// code in a list's item too: the list goes on in the next bubble. A rule between bubbles isn't drawn: the gap is one. A block that isn't a
// component, or a malformed one, is text. Runs on the parsed reply, so the reply is still parsed once and a link definition
// or a footnote reaches every piece. The phones hold the same rules (`Markdown.pieces`, `replyPieces`).
import { parseBasicReply } from "../../shared/basic-reply";
import { OWN } from "./CodeBlock";
import { isLong, setColumns } from "./replyTables";

interface Node {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: Node[];
}

const words = (n: Node): string => n.type === "text" ? n.value ?? "" : (n.children ?? []).map(words).join("");
const blank = (n: Node): boolean => n.type === "text" && words(n).trim() === "";

const codeOf = (n: Node): Node | undefined => n.tagName === "pre" ? n.children?.find((c) => c.type === "element") : undefined;
/** The language of a block of code ("" when it has none); undefined for anything else. */
function languageOf(n: Node): string | undefined {
  const code = codeOf(n);
  if (code === undefined) return undefined;
  const tags = code.properties?.className;
  return (Array.isArray(tags) ? tags.map(String).find((t) => t.startsWith("language-")) : undefined)?.slice("language-".length) ?? "";
}

const isComponent = (n: Node): boolean => languageOf(n) === "moss-bot" && parseBasicReply(words(codeOf(n)!)) !== undefined;

/** Code that stands in a bubble of its own; an interactive block and a component that can't be read aren't it. */
const ownCode = (n: Node): boolean => { const language = languageOf(n); return language !== undefined && language !== "moss-bot" && language !== "openui-lang"; };

/** A block of code, marked for the view that draws it in its bubble (`CodeBlock`). */
function ownBlock(n: Node): Node {
  const code = codeOf(n)!;
  return { ...n, children: [{ ...code, properties: { ...code.properties, className: [`language-${OWN}${languageOf(n)!}`] } }] };
}

const BLOCK = /^(?:p|h[1-6]|ul|ol|pre|blockquote|table|hr|div)$/;
/** An item's own words as blocks: a tight list leaves them bare. */
function asBlocks(nodes: Node[]): Node[] {
  const out: Node[] = [];
  let bare: Node[] = [];
  const flush = (): void => { if (!bare.every(blank)) out.push({ type: "element", tagName: "p", properties: {}, children: bare }); bare = []; };
  for (const n of nodes) if (n.type === "element" && BLOCK.test(n.tagName ?? "")) { flush(); out.push(n); } else bare.push(n);
  flush();
  return out;
}

/** A list cut at the code in its items: the words above it, the code, and the list going on with its numbers. An item's own words after
 *  its code lead what comes next. Code an item begins with stays beside its number. */
function cutAtCode(list: Node): Node[] {
  const items = (list.children ?? []).filter((n) => n.tagName === "li");
  const at = (item: Node, from: number): number => (item.children ?? []).findIndex((n, i, all) => i >= from && ownCode(n) && !all.slice(0, i).every(blank));
  if (!items.some((item) => at(item, 0) >= 0)) return [list];
  const first = typeof list.properties?.start === "number" ? list.properties.start : 1, out: Node[] = [];
  let kept: Node[] = [], start = first;
  const flush = (next: number): void => {
    if (kept.length > 0) out.push({ ...list, properties: { ...list.properties, ...(list.tagName === "ol" ? { start } : {}) }, children: kept });
    kept = []; start = next;
  };
  items.forEach((item, n) => {
    const all = item.children ?? [];
    let from = 0;
    for (let i = at(item, 0); i >= 0; i = at(item, from)) {
      if (from === 0) kept.push({ ...item, children: all.slice(0, i) }); else out.push(...asBlocks(all.slice(from, i)));
      flush(first + n + 1);
      out.push(all[i]!);
      from = i + 1;
    }
    if (from === 0) kept.push(item); else out.push(...asBlocks(all.slice(from)));
  });
  flush(0);
  return out;
}

const bubble = (children: Node[], ...also: string[]): Node => ({ type: "element", tagName: "div", properties: { className: ["bubble", "bubble--bot", "cl-conv-md", ...also], dataBubble: "bot" }, children });

/** One line that Markdown can only turn into a single paragraph of text.
 *  Start with a letter (no list or block marker), leave formatting, escapes,
 *  entities, addresses, line breaks and trailing space to the full renderer. */
export function plainParagraph(text: string): boolean {
  return /^\p{L}[\p{L}\p{M}\p{N} .,!?'’“”‘。，、！？…—–-]*$/u.test(text) && !text.endsWith(" ") && !/www\./i.test(text);
}

const HEADING = /^h[1-6]$/, RICH = new Set(["ul", "ol", "pre"]);
type Kind = "paragraph" | "heading" | "rich" | "quote" | "other";
const kindOf = (n: Node): Kind => {
  const tag = n.tagName ?? "";
  return tag === "p" ? "paragraph" : HEADING.test(tag) ? "heading" : RICH.has(tag) ? "rich" : tag === "blockquote" ? "quote" : "other";
};
/** The line around a table and code (parts.css). An element of its own: the bubble's own edge moves as it comes and as it is scrolled. */
const rim = (): Node => ({ type: "element", tagName: "div", properties: { className: ["bubble__rim"], ariaHidden: "true" }, children: [] });
/** Whether a block stands in the bubble of the block before it. */
const joins = (before: Kind, kind: Kind): boolean => before === "heading" || kind === "rich" && (before === "paragraph" || before === "rich") || kind === "quote" && before === "quote";

/** A line of its own stays one, as someone texting breaks it: Markdown reads a single line break in a paragraph as a space. A formula and code keep
 *  their own; a break Markdown makes itself has its line's end after it, which isn't a second one. */
function keepLines(n: Node, inside = false): void {
  const kids = n.children;
  if (kids === undefined || n.tagName === "code" || n.tagName === "pre" || n.properties?.["data-formula"] !== undefined) return;
  const words = inside || n.tagName === "p";
  n.children = kids.flatMap((c, i): Node[] => {
    if (c.type !== "text") { keepLines(c, words); return [c]; }
    // (Between an item's blocks a line's end is only the source's.)
    if (!words && (n.tagName !== "li" || blank(c)) || !c.value!.includes("\n")) return [c];
    const lines = c.value!.split("\n");
    if (kids[i - 1]?.tagName === "br" && lines[0] === "") lines.shift();
    return lines.flatMap((line, k): Node[] => [...(k === 0 ? [] : [{ type: "element", tagName: "br", properties: {}, children: [] }]), ...(line === "" ? [] : [{ type: "text", value: line }])]);
  });
}

export function replyPieces() {
  return (root: Node): void => {
    keepLines(root);
    const out: Node[] = [];
    let text: Node[] = [];
    let before: Kind | undefined;
    const flush = (): void => { if (text.length > 0) out.push(bubble(text)); text = []; before = undefined; };
    for (const n of (root.children ?? []).flatMap((n) => n.tagName === "ol" || n.tagName === "ul" ? cutAtCode(n) : [n])) {
      if (blank(n)) continue;
      if (n.tagName === "hr") { flush(); continue; }
      if (isComponent(n)) { flush(); out.push(n); continue; }
      if (n.tagName === "table") { flush(); out.push(bubble([setColumns(n), rim()], "bubble--table", ...(isLong(n) ? ["bubble--long"] : []))); continue; }
      if (ownCode(n)) { flush(); out.push(bubble([ownBlock(n), rim()], "bubble--code")); continue; }
      const kind = kindOf(n);
      if (before === undefined || !joins(before, kind)) flush();
      text.push(n);
      before = kind;
    }
    flush();
    root.children = out;
  };
}

// The texts of a card that take inline Markdown: bold, italic, code and links. Everything else Markdown can draw
// (headings, lists, quotes, code blocks, rules, definitions, images) is switched off in the parser, so a string that
// holds one shows as the characters it is, never as the thing: `- a` stays "- a". Raw HTML shows as text, as it does in a
// reply. A link goes through `Link`, the one rule a reply's links use (`links.ts`); in a row that is itself a button it
// shows as its words and where it goes (a link inside a button can't be pressed on its own).
import { useContext, useMemo, type ReactNode } from "react";
import Markdown, { type Components } from "react-markdown";
import { Link } from "../Link";
import { safeLink, targetOf } from "../links";
import { BlockContext } from "./block-context";

/** What the text may contain once parsed: inline elements, and the paragraph that holds them (unwrapped below). */
const ALLOWED = ["p", "strong", "em", "code", "a"];

/** The parser's block constructs and inline images, switched off by micromark's own names. */
const OFF = ["list", "blockQuote", "codeFenced", "codeIndented", "headingAtx", "setextUnderline", "thematicBreak", "htmlFlow", "definition", "labelStartImage"];

/** A remark plugin that leaves only the inline half of Markdown in the parser. */
function inlineOnly(this: { data(): Record<string, unknown> }) {
  const data = this.data();
  const list = (data["micromarkExtensions"] as unknown[] | undefined) ?? (data["micromarkExtensions"] = [] as unknown[]);
  list.push({ disable: { null: OFF } });
}

/** A string with none of these characters has no inline Markdown in it: it is drawn as it is. */
const SIGNIFICANT = /[*_`[\\<&~]/;

function Where({ href, children }: { href: string | undefined; children?: ReactNode }) {
  const url = safeLink(href);
  const host = url === undefined ? undefined : targetOf(url);
  return (
    <>
      <span>{children}</span>
      {host !== undefined ? <bdi className="cl-conv-ui__host" dir="ltr" data-link-host="">{` (${host})`}</bdi> : null}
    </>
  );
}

/** `text` as inline Markdown. `links` false (a pressable row) draws a link as its words and its host. */
export function InlineText({ text, links = true }: { text: string; links?: boolean }) {
  const block = useContext(BlockContext);
  const open = block.open;
  const components = useMemo<Components>(
    () => ({
      a: ({ href, children }) =>
        links ? (
          <Link className="cl-conv-md__link" href={href} onOpenLink={open}>
            {children}
          </Link>
        ) : (
          <Where href={href}>{children}</Where>
        ),
      // A paragraph is no box here: a second one (a blank line in the string) follows the first after a space.
      p: ({ node, children }) => (
        <>
          {(node?.position?.start.line ?? 1) > 1 ? " " : ""}
          {children}
        </>
      ),
    }),
    [links, open],
  );
  if (!SIGNIFICANT.test(text)) return <>{text}</>;
  return (
    <Markdown remarkPlugins={[inlineOnly as never]} allowedElements={ALLOWED} unwrapDisallowed components={components}>
      {text.trim()}
    </Markdown>
  );
}

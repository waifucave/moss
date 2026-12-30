// The bot's Markdown. Raw HTML shows as the text it is, never as markup. Every link and image goes
// through `Link` (`links.ts`): only absolute http, https and mailto targets reach the host's
// `onOpenLink`, footnotes scroll inside the view, and an image is a link that never loads.
//
// A fenced block can be drawn by the host instead (`renderFence`): the conversation draws a block tagged `openui-lang`
// as live interface (`openui/`), streamed as it comes. This file imports none of that, so a client that doesn't pass
// `renderFence` (MOSS's window today) shows every block as the code it is.
import { createContext, memo, useContext, useMemo, type ReactNode } from "react";
import Markdown, { defaultUrlTransform, type Components, type Options } from "react-markdown";
import remarkGfm from "remark-gfm";
import { CodeColours, coloured } from "@waifucave/moss-plugin-sdk/code-colours";
import { shellLineAt } from "@waifucave/moss-plugin-sdk/shell-line";
import { Formula, replyMath } from "./math";
import { ReplyBoundary } from "./ReplyBoundary";
import { Link, opensFile } from "./Link";
import { wholePath } from "./links";
import { CopyButton } from "./parts";
import { ShellLine } from "./ShellLine";
import { S } from "./strings";

/** The text of a hast node, for copying a code block as written. */
interface HastNode {
  type: string;
  value?: string;
  children?: HastNode[];
  properties?: Record<string, unknown>;
}

function hastText(node: HastNode | undefined): string {
  if (!node) return "";
  if (node.type === "text") return node.value ?? "";
  return (node.children ?? []).map(hastText).join("");
}

function languageOf(node: HastNode | undefined): string | undefined {
  const cls = node?.properties?.className;
  const list = Array.isArray(cls) ? cls : typeof cls === "string" ? [cls] : [];
  for (const c of list) {
    if (typeof c === "string" && c.startsWith("language-")) return c.slice("language-".length);
  }
  return undefined;
}

/** A fenced block, as `renderFence` gets it. */
export interface FenceBlock {
  /** The fence's tag (` ```openui-lang ` gives `openui-lang`). */
  language: string | undefined;
  /** What the fence holds, without the fence lines. */
  code: string;
  /** Its closing fence has arrived. */
  closed: boolean;
  /** The text it is in is still arriving. */
  streaming: boolean;
  /** The host's send of the person's next message (`MarkdownProps.onAction`). */
  onAction?: (text: string) => void;
  onOpenLink?: (url: string) => void;
  /** The block as plain code, as it shows without a renderer. */
  fallback: ReactNode;
}

/** Draws a fenced block, or returns undefined to leave it as code. */
export type FenceRenderer = (block: FenceBlock) => ReactNode | undefined;

export interface MarkdownProps {
  text: string;
  /** The host can keep the plain text in its own bubble. */
  fallback?: ReactNode;
  onOpenLink?: (url: string) => void;
  /** Opens a file or folder the text names by its path: a link to one, or code that is one whole path (a coding session's). */
  onOpenFile?: (path: string) => void;
  onCopy?: (text: string) => void | Promise<boolean>;
  /** The text is still arriving (its last fenced block may be open; a drawn block's controls wait for the whole reply). */
  streaming?: boolean;
  /** Draws a fenced block instead of its code (the conversation's `openUIFence`). Keep it stable: a new function at
   *  each render parses the message again. */
  renderFence?: FenceRenderer;
  /** The host's own pass over the parsed reply (MOSS cuts a bot's reply into its bubbles). Keep it stable. */
  rehypePlugins?: Options["rehypePlugins"];
  /** Code without its bar: nothing to press. */
  bare?: boolean;
  /** A press inside a block `renderFence` drew: the person's next message, as plain text. Only a real press calls it. */
  onAction?: (text: string) => void;
}

/** A fence line that closes a block: three or more backticks or tildes, alone on its line. */
const CLOSING_FENCE = /\n[ \t]*(?:`{3,}|~{3,})[ \t]*$/;

/** Whether the block a `pre` node came from ends with its closing fence, read from the source text by the node's place. */
function closedAt(text: string, node: { position?: { start?: { offset?: number }; end?: { offset?: number } } } | undefined, streaming: boolean): boolean {
  const start = node?.position?.start?.offset;
  const end = node?.position?.end?.offset;
  if (start === undefined || end === undefined) return !streaming;
  return CLOSING_FENCE.test(text.slice(start, end).trimEnd());
}

const Source = createContext("");
function components({ onOpenLink, onOpenFile, onCopy, streaming, renderFence, onAction, bare }: Omit<MarkdownProps, "text">): Components {
  return {
    span: ({ node, children }) => {
      const source = node?.properties["data-formula"];
      return typeof source === "string" ? <ReplyBoundary part="formula" text={source}><Formula source={source} /></ReplyBoundary> : <span>{children}</span>;
    },
    a: ({ href, children }) => (
      <Link className="cl-conv-md__link" href={href} onOpenLink={onOpenLink} onOpenFile={onOpenFile}>
        {children}
      </Link>
    ),
    img: ({ src, alt }) => (
      <Link className="cl-conv-md__image-link" href={typeof src === "string" ? src : undefined} onOpenLink={onOpenLink}>
        {S.imageLink(alt ?? "")}
      </Link>
    ),
    pre: function Pre({ node, children }) {
      const text = useContext(Source);
      const code = (node as HastNode | undefined)?.children?.find((c) => c.type === "element");
      const language = languageOf(code);
      const shown = <pre className="cl-conv-code__pre">{language !== undefined && streaming !== true ? <Coloured code={hastText(code)} language={language}>{children as ReactNode}</Coloured> : (children as ReactNode)}</pre>;
      // A finished reply's command that can be run where the conversation runs them: exactly the line that shows.
      const at = streaming === true || bare === true ? undefined : (node as Parameters<typeof closedAt>[1])?.position?.start?.offset;
      const line = at === undefined ? undefined : shellLineAt(text, at, true);
      if (at !== undefined && line !== undefined && line === hastText(code).replace(/\n$/, "")) return <ShellLine at={at} line={line} language={language!} onCopy={onCopy}>{shown}</ShellLine>;
      const plain = (
        <div className="cl-conv-code" data-language={language}>
          {bare !== true && <div className="cl-conv-code__bar">
            <span className="cl-conv-code__lang"><bdi>{language ?? ""}</bdi></span>
            <CopyButton text={hastText(code).replace(/\n$/, "")} label={S.copyCode} onCopy={onCopy} />
          </div>}
          {shown}
        </div>
      );
      if (renderFence === undefined || language === undefined) return plain;
      const closed = closedAt(text, node as Parameters<typeof closedAt>[1], streaming === true);
      // An open block's last line may be the closing fence still arriving (one or two backticks): not code.
      const source = hastText(code).replace(/\n$/, "");
      const body = closed ? source : source.replace(/\n[ \t]*(?:`{1,2}|~{1,2})[ \t]*$/, "");
      const block = { language, code: body, closed, streaming: streaming === true, ...(onAction ? { onAction } : {}), ...(onOpenLink ? { onOpenLink } : {}), fallback: plain };
      return <ReplyBoundary part="code" text={body} fallback={plain}><Fence draw={renderFence} block={block} /></ReplyBoundary>;
    },
    ...(onOpenFile === undefined ? {} : {
      code: ({ node, className, children }) => {
        // (A block's code ends with its last line's break; code in a line has none.)
        const path = className === undefined ? wholePath(hastText(node as HastNode | undefined)) : undefined;
        return path === undefined ? <code className={className}>{children}</code> : <code className="cl-conv-md__path" {...opensFile(path, onOpenFile)}>{children}</code>;
      },
    }),
    table: function Table({ node, children }) {
      const text = useContext(Source);
      const start = node?.position?.start.offset, end = node?.position?.end.offset;
      const table = <div className="cl-conv-md__table"><table>{children}</table></div>;
      return start === undefined || end === undefined ? table : <ReplyBoundary part="table" text={text.slice(start, end)}>{table}</ReplyBoundary>;
    },
  };
}

/** Call the host inside the boundary, including the part that decides how to draw the fence. */
function Fence({ draw, block }: { draw: FenceRenderer; block: FenceBlock }) {
  const drawn = draw(block);
  return drawn === undefined ? block.fallback : drawn;
}

/** The block's code in colours where the view asks for them (`CodeColours`), else as it came. */
function Coloured({ code, language, children }: { code: string; language: string; children: ReactNode }) {
  const on = useContext(CodeColours);
  const drawn = useMemo(() => (on ? coloured(code, language) : undefined), [on, code, language]);
  return drawn === undefined ? <>{children}</> : <code>{drawn}</code>;
}

/** A link's address as it is written (`Link` says what each may open); a picture's by the renderer's own rule. */
const linksAsWritten = (url: string, key: string): string => (key === "href" ? url : defaultUrlTransform(url));

const Reader = memo(function Reader({ text, rehypePlugins, ...rest }: MarkdownProps) {
  // The same element types keep a wide block's scroll position while its source grows.
  const { onOpenLink, onOpenFile, onCopy, streaming, renderFence, onAction, bare } = rest;
  const parts = useMemo(() => components({ onOpenLink, onOpenFile, onCopy, streaming, renderFence, onAction, bare }),
    [onOpenLink, onOpenFile, onCopy, streaming, renderFence, onAction, bare]);
  return (
    <Source.Provider value={text}>
    <Markdown remarkPlugins={[remarkGfm, replyMath]} rehypePlugins={rehypePlugins} components={parts} {...(rest.onOpenFile === undefined ? {} : { urlTransform: linksAsWritten })}>
      {text}
    </Markdown>
    </Source.Provider>
  );
});

/** Memoized on its text, so a finished message never re-parses while another one streams. */
export function MarkdownText({ fallback, ...props }: MarkdownProps) {
  return <ReplyBoundary part="Markdown" text={props.text} fallback={fallback}><Reader {...props} /></ReplyBoundary>;
}

/** Where a streaming text's settled part ends: at its last blank line outside a code fence, so the words still coming
 *  are in the part after it. 0 when nothing has settled yet. */
export function settledLength(text: string): number {
  const at = text.lastIndexOf("\n\n");
  if (at <= 0) return 0;
  // A shorter fence, the other marker, or a line with a language tag is code inside the example.
  let open: { marker: string; start: number } | undefined;
  for (const match of text.slice(0, at).matchAll(/^ {0,3}(`{3,}|~{3,})(.*)$/gm)) {
    const marker = match[1]!, rest = match[2]!;
    if (open) {
      if (marker.startsWith(open.marker) && /^[ \t]*$/.test(rest)) open = undefined;
    } else if (marker[0] !== "`" || !rest.includes("`")) open = { marker, start: match.index };
  }
  if (!open) return at + 2;
  const before = text.lastIndexOf("\n\n", open.start);
  return before < 0 ? 0 : before + 2;
}

/** A streaming reply: its settled paragraphs parsed once (until another settles), the paragraph still coming parsed
 *  as it grows. A word costs the paragraph it lands in, not the whole reply; the finished reply is parsed whole. */
export function StreamingMarkdown({ text, ...rest }: Omit<MarkdownProps, "streaming">) {
  const cut = settledLength(text);
  return (
    <ReplyBoundary part="Markdown" text={text} fallback={rest.fallback}>
      {cut > 0 && <Reader text={text.slice(0, cut)} {...rest} streaming />}
      <Reader text={text.slice(cut)} {...rest} streaming />
    </ReplyBoundary>
  );
}

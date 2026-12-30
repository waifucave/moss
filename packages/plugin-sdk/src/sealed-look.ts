// The look of the app's sealed pages, in one place: the card's own tokens as custom properties (`tokenCss`), the pages' stylesheet
// (`PAGE_CSS`), the script that tells a frame how tall its page is (`SIZE_SCRIPT`), and the page's frame (`sealedPage`). The app's pages
// (apps/desktop/src/main/sealed-pages.ts) and the test layer's sealed frames (`ui/testing.tsx`) both draw from this module, so a test or
// a gallery shows a sealed frame as the app does. Moved from sealed-pages.ts without a change.
import type { TokenValue } from "./catalogs/tokens";
import { sealedEscape } from "@waifucave/moss-protocol";
import type { SealedLook } from "./api/ui-api";
import { byLine, pieces, type Piece } from "./ui/code-pieces";
import { THIN_BARS_ATTRIBUTE, THIN_BARS_VALUE, THIN_BAR_INKS, thinBarsCss } from "./scroll-bars";
// A device's add card draws the four words the same way in both apps' own card pages and in the gallery's picture of it.
export { pairWordsHtml, PAIR_WORDS_CSS, sealedEscape } from "@waifucave/moss-protocol";
// So does a card that asks whether an app may be used: its icon, the question and its note.
export { ACCESS_CARD_CSS, accessCardHtml, accessCardOf } from "@waifucave/moss-protocol";

/** The card's own tokens as the page's custom properties: `card.*` alone (§5.5 "sealed frames take only these"), and
 *  only values of the kinds the catalog lets a card take. Anything else — tags, `/*` comments, `url(`/`var(`, values
 *  with `;`, `!important` — is dropped: a value goes in, no other CSS does (S1's fix). */
export function tokenCss(tokens: Readonly<Record<string, TokenValue>> | undefined): string {
  if (tokens === undefined) return "";
  const lines: string[] = [];
  for (const [name, raw] of Object.entries(tokens)) {
    if (!name.startsWith("card.") || !/^card\.[a-z0-9.]*[a-z0-9]$/.test(name)) continue;
    if (typeof raw !== "string" || raw === "" || raw.length > 400) continue;
    const value = cssSafe(raw);
    if (value === undefined) continue;
    if (!readable(name, value)) continue;
    lines.push(`  --moss-${name.replaceAll(".", "-")}: ${value};`);
  }
  return lines.length === 0 ? "" : `:root {\n${lines.join("\n")}\n}\n`;
}

/** Sealed words stay readable whatever a token says: a text size under 11 px (or an absurd one) is dropped, and a text colour
 *  is accepted only in a syntax this reads in full: hex, `rgb()`/`rgba()`/`hsl()`/`hsla()` with every form of alpha parsed
 *  (a fourth argument or `/ a`, a number or a percentage), or a name from a short fixed list. `transparent`, `currentcolor`,
 *  `var()`, `auto`, `system` and anything else is refused, and so is a colour with less than half its alpha; the page's own
 *  default stands in. */
const TEXT_COLOURS = new Set(["card.text", "card.muted", "card.approve.text", "card.deny.text"]);
const NAMED_COLOURS = new Set(["black", "white", "gray", "grey", "silver", "red", "maroon", "orange", "yellow", "olive", "lime", "green", "aqua", "cyan", "teal", "blue", "navy", "fuchsia", "magenta", "purple", "brown", "pink", "gold", "darkgray", "darkgrey", "lightgray", "lightgrey", "dimgray", "dimgrey"]);

/** The alpha of a colour in a syntax this reads, 0 to 1; undefined for anything it doesn't read in full. */
export function colourAlpha(value: string): number | undefined {
  const v = value.trim();
  const hex = /^#([0-9a-f]{3,8})$/i.exec(v);
  if (hex !== null) {
    const h = hex[1]!;
    if (h.length === 3 || h.length === 6) return 1;
    if (h.length === 4) return parseInt(h[3]! + h[3]!, 16) / 255;
    if (h.length === 8) return parseInt(h.slice(6), 16) / 255;
    return undefined;
  }
  const fn = /^(rgba?|hsla?)\(([^()]*)\)$/i.exec(v);
  if (fn !== null) {
    const hsl = fn[1]!.toLowerCase().startsWith("hsl");
    const parts = fn[2]!.split(/[,/\s]+/).filter((x) => x !== "");
    if (parts.length !== 3 && parts.length !== 4) return undefined;
    const num = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?%?$/i;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!;
      if (hsl && i === 0 ? !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:deg|grad|rad|turn)?$/i.test(part) : !num.test(part)) return undefined;
    }
    if (parts.length === 3) return 1;
    const a = parts[3]!;
    const n = a.endsWith("%") ? Number(a.slice(0, -1)) / 100 : Number(a);
    return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : undefined;
  }
  return NAMED_COLOURS.has(v.toLowerCase()) ? 1 : undefined;
}

export function readable(name: string, value: string): boolean {
  if (name === "card.font.size") {
    const m = /^(\d*\.?\d+)(px|em|rem)$/i.exec(value.trim());
    if (m === null) return false;
    const px = Number(m[1]) * (m[2]!.toLowerCase() === "px" ? 1 : 16);
    return px >= 11 && px <= 40;
  }
  // A button never narrower than a word is wide: the cap takes a measure of 120 px to 1200 px, in px alone, so no value hides a label.
  if (name === "card.button.maxwidth") {
    const m = /^(\d*\.?\d+)px$/i.exec(value.trim());
    return m !== null && Number(m[1]) >= 120 && Number(m[1]) <= 1200;
  }
  if (TEXT_COLOURS.has(name)) {
    const a = colourAlpha(value);
    return a !== undefined && a >= 0.5;
  }
  return true;
}

const FONT_VALUE_ALLOWED = /^[a-z0-9"' ,_-]+$/i;

/** A token's value stays what the store said: one grammar's run (a colour, a measure, a simple name), escaped's only
 *  quotes out; anything whose shape is anything else (a `;`, a `-movement`, a `url(`, a `var(` — those are CSS that
 *  isn't the property's own) never lands. */
function cssSafe(text: string): string | undefined {
  if (text.includes(";") || text.includes("/*") || text.includes("!") || text.includes("$") || text.includes("`")) return undefined;
  if (/\burl\s*\(|\bvar\s*\(|\battr\s*\(|\bimage-|@|\\/i.test(text)) return undefined;
  if (/^(?:\.\d|\d+%?)(?:e-?\d+)?%?$|^\d*(?:\.\d+)?(?:px|em|rem|ch|sq|vh|vw|vmin|vmax|s|ms|deg|grad|rad|fr|turn)$/i.test(text.trim())) return text.trim();
  if (/^#[0-9a-f]{3,8}$/i.test(text)) return text;
  if (/^(?:rgba?|hsla?)\(\s*[-+0-9.,%\s/]+\)$/i.test(text)) return text;
  if (/^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(text)) return text;
  if (FONT_VALUE_ALLOWED.test(text)) return text;
  return undefined;
}

/** A field page tells its own frame how tall its words are (`postMessage`, numbers only), so the part's frame fits the
 *  words and nothing sealed is cut unseen; the document that placed the frame learns a size, never a word. */
export const SIZE_SCRIPT = `(() => {
  const send = () => { try { parent.postMessage({ mossSealedSize: { height: Math.ceil(document.body.getBoundingClientRect().height), ...(window.mossShort === true ? { short: true } : {}) } }, "*"); } catch (e) { /* no parent */ } };
  addEventListener("DOMContentLoaded", () => { new ResizeObserver(send).observe(document.body); send(); });
  addEventListener("load", send);
})();`;

/** Beside `SIZE_SCRIPT`: the page's words leave something out, which its size report says too (one flag, never a word). */
export const SHORT_MARK = "window.mossShort = true;";

/** The page's text stays text: `&`, `<`, quotes escaped once, and nothing unescapes later. */
export function esc(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

const colouredHtml = (cut: readonly { text: string; is?: Piece }[]): string =>
  cut.map((p) => (p.is === undefined ? esc(p.text) : `<span data-code="${p.is}">${esc(p.text)}</span>`)).join("");
/** The caps of the key that allows a card, drawn as marks: Command or Ctrl, then Return. */
const RETURN = `<svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8.6 1.8v2.4a1.6 1.6 0 0 1-1.6 1.6H1.6M3.7 3.6 1.5 5.8l2.2 2.2"/></svg>`;
/** Where one line ends and the next begins, in words shown on one line. Drawn, never written: on Windows the letter for it comes from a font of its own,
 *  and the first time a computer needs that font the window stands still for seconds. */
const LINE_END = `<span class="line-end" role="img" aria-label="new line" style="display:inline-block;margin:0 .5em;vertical-align:-.05em;color:var(--seal-muted)">${RETURN}</span>`;

export interface SealedButton { option: string; kind: "approve" | "deny"; label: string; look?: SealedLook; /** A glyph's mark. */ glyph?: string; quiet?: boolean; review?: boolean; /** What a menu's row does, under its label. */ says?: string; mac?: boolean }

/** A button's markup, as every sealed button is drawn: its label, and what its look adds. */
export function sealedButtonHtml(b: SealedButton): string {
  const look = b.look === "compact" || b.look === "split" || b.look === "key" || b.look === "row" || b.look === "next" ? b.look : undefined;
  const row = look === "row" || look === "next";
  const label = esc(sealedEscape(b.label));
  const wears = [b.glyph !== undefined && "glyph", b.quiet === true && !row && "quiet", look !== undefined && (row ? "row-look" : "compact"), (look === "split" || look === "key") && "split"].filter(Boolean).map((c) => ` ${c}`).join("");
  const more = look === "key" ? `<span class="caps" aria-hidden="true"><kbd>${b.mac === true ? "⌘" : "Ctrl"}</kbd><kbd>${RETURN}</kbd></span>` : b.says !== undefined ? `<span class="says">${esc(sealedEscape(b.says))}</span>` : "";
  return `<button type="button" class="seal-button${wears}"${b.review === true ? ' data-review="yes"' : ""} data-option="${esc(b.option)}" data-kind="${b.kind}" aria-label="${label}"${look === "key" ? ` aria-keyshortcuts="${b.mac === true ? "Meta" : "Control"}+Enter"` : ""}>${b.glyph ?? ""}
  <span class="label">${label}</span>${more}
</button>`;
}

/** One line of a command, in the colours code wears in the conversation. The line is escaped whole first and then cut, so what is read is, letter
 *  for letter, what the frame shows without colours. What a program is given wears one colour, what joins programs none. */
export function commandLineHtml(line: string): string {
  const shown = sealedEscape(line);
  return colouredHtml(pieces(shown, "sh") ?? [{ text: shown }]);
}

/** A command of several lines on one line, the end of each drawn between them. */
export const commandInOneLineHtml = (command: string): string => commandLinesHtml(command.split("\n")).join(LINE_END);

/** The lines of one command, each as `commandLineHtml` draws one, read together: words in quotes over several lines keep their colour in every one. */
export function commandLinesHtml(lines: readonly string[]): string[] {
  const shown = lines.map((l) => sealedEscape(l));
  const cut = shown.some((l) => l.includes("\n")) ? undefined : pieces(shown.join("\n"), "sh");
  return cut === undefined ? lines.map(commandLineHtml) : byLine(cut).map(colouredHtml);
}

/** A shown command's lines in their box: the prompt's mark before the first, and what wraps under the line's own first letter. */
export const shellLinesHtml = (lines: readonly string[]): string => commandLinesHtml(lines).map((l, i) => `<div class="line"><span class="prompt" aria-hidden="true">${i === 0 ? "$" : ""}</span><span class="text">${l}</span></div>`).join("");

/** The sealed pages' look: the card's own tokens first (a part's), then MOSS's own base theme (light and dark) where
 *  a token is not given, so a frame or the fallback card reads like the rest of the app. A diff's colours are the text
 *  colour mixed toward the mark's own, so they hold on the island's black as on a window's white. */
export const PAGE_CSS = `
:root {
  color-scheme: light;
  --seal-surface: #FFFFFF; --seal-raised: #F7F7F7; --seal-hairline: #DCDCDC; --seal-text: #1F1F1F; --seal-muted: #6B6B6B;
  --seal-control: #EDEDED; --seal-accent: #0A0A0A; --seal-accent-text: #FFFFFF;
  /* The conversation's own code colours (the base theme's plugin.moss.code tokens). */
  --seal-code-keyword: #7D3F98; --seal-code-string: #376A14; --seal-code-number: #0B6B6B; --seal-code-call: #1D5F9E; --seal-code-type: #8A5220;
  --seal-mono: ui-monospace, "SF Mono", "Cascadia Mono", "JetBrains Mono", "DejaVu Sans Mono", Menlo, Consolas, monospace;
}
/* The scheme is the app's word (data-scheme, sealed-scheme.ts); the media query is only the guess before it arrives. */
@media (prefers-color-scheme: dark) {
  :root:not([data-scheme]) { --seal-surface: #202020; --seal-raised: #2A2A2A; --seal-hairline: #3F3F3F; --seal-text: #F2F2F2; --seal-muted: #9E9E9E; --seal-control: #3B3B3B; --seal-accent: #F2F2F2; --seal-accent-text: #111111; --seal-code-keyword: #B68ACD; --seal-code-string: #A9EA7B; --seal-code-number: #84D0D0; --seal-code-call: #7CBCF8; --seal-code-type: #DBB28B; }
}
/* The root's own scheme is one word for good, the same as its frame's (SealedFrame): where the two differ Chromium lays an opaque ground behind the page,
   and they are told of a change one after the other. What the page draws has its look on the body; the app's own card is a window, with no frame. */
@media (prefers-color-scheme: dark) { :root:not([data-scheme]) body, .seal-own:not([data-scheme]) { color-scheme: dark } }
:root[data-scheme="dark"] body, .seal-own[data-scheme="dark"] { color-scheme: dark }
:root[data-scheme="dark"] { --seal-surface: #202020; --seal-raised: #2A2A2A; --seal-hairline: #3F3F3F; --seal-text: #F2F2F2; --seal-muted: #9E9E9E; --seal-control: #3B3B3B; --seal-accent: #F2F2F2; --seal-accent-text: #111111; --seal-code-keyword: #B68ACD; --seal-code-string: #A9EA7B; --seal-code-number: #84D0D0; --seal-code-call: #7CBCF8; --seal-code-type: #DBB28B; }
html, body { margin: 0; background: transparent; }
:root { accent-color: var(--seal-text); }
/* Two-tone, inside the frame (the page is iframed and a button fills it): the outline, and beside it a band of the surface colour, so the ring shows on a button filled with the accent as on one on the surface. */
:focus-visible { outline: 2px solid var(--seal-text); outline-offset: -2px; box-shadow: inset 0 0 0 4px var(--seal-surface); }
body {
  font-family: var(--moss-card-font-family, system-ui, -apple-system, "Segoe UI Variable Text", "Segoe UI", "Noto Sans", Ubuntu, Cantarell, sans-serif);
  font-size: var(--moss-card-font-size, 14px);
  line-height: 1.38;
  /* A frame of its own is drawn heavier than the page around it on a Mac: the same thin strokes on both. */
  -webkit-font-smoothing: antialiased;
  color: var(--moss-card-text, var(--seal-text));
  padding: 0;
  overflow-wrap: anywhere;
  /* The words' own margins count in the height the page tells its frame (SIZE_SCRIPT). Left out, the frame was 4 or 8 pixels short and drew a scroll
     bar; the bar took width, a line that just fitted wrapped, the frame grew, the bar went, the line fitted again: the card jumped without end. */
  display: flow-root;
}
.text { margin: 0 }
.code { margin: 0; overflow: auto; white-space: pre-wrap; font-family: var(--seal-mono); font-size: 0.93em }
.list, .rows { margin: 0; padding-inline-start: 1.2em }
.ask { margin: 0; font-weight: 600 }
.ask .target { font-weight: 700 }
.ask .by { font-weight: 700 }
.always { margin: 0 0 8px; font-size: 0.85em; line-height: 1.35 }
.ask .note, .always { color: var(--moss-card-muted, var(--seal-muted)); font-weight: 500 }
.diff, .codeblock, .plainblock, .rowsblock { margin: 0; font-family: var(--seal-mono); font-size: 0.93em; line-height: 1.45; border-radius: 8px; padding: 6px 8px; background: color-mix(in srgb, var(--moss-card-text, var(--seal-text)) 8%, transparent); }
/* A command or a file's start stands in a box of its own, with a rim: on the card's ground, or on the one a part gives it (a card that is lifted off the page). */
.codeblock { padding: 7px 12px 5px; background: var(--moss-card-code-background, transparent); border: 1px solid light-dark(color-mix(in srgb, var(--moss-card-text, var(--seal-text)) 8%, transparent), color-mix(in srgb, var(--moss-card-text, var(--seal-text)) 5.5%, transparent)) }
.plainblock { font-family: inherit }
/* Where a point isn't a whole number of the screen's pixels (another text size, Windows at 125 or 150 per cent) the page is laid out up to a pixel wider than
   the frame that shows it, and the box's end rim stood outside. */
@media not ((resolution: 1dppx) or (resolution: 2dppx) or (resolution: 3dppx)) { .codeblock { margin-inline-end: 1px } }
[data-code="keyword"] { color: var(--seal-code-keyword) }
[data-code="string"] { color: var(--seal-code-string) }
[data-code="number"] { color: var(--seal-code-number) }
[data-code="call"] { color: var(--seal-code-call) }
[data-code="type"] { color: var(--seal-code-type) }
[data-code="comment"] { color: var(--moss-card-muted, var(--seal-muted)) }
.line { display: flex; gap: 6px; white-space: pre-wrap; overflow-wrap: anywhere }
.line .prompt { flex: none; width: 1ch; margin-right: calc(1ch - 6px); color: var(--moss-card-muted, var(--seal-muted)); user-select: none }
.line .sign { flex: none; width: 1ch; opacity: 0.8 }
.line.del { color: color-mix(in srgb, var(--moss-card-text, var(--seal-text)) 45%, #E5484D); background: color-mix(in srgb, #E5484D 14%, transparent) }
.line.add { color: color-mix(in srgb, var(--moss-card-text, var(--seal-text)) 45%, #30A46C); background: color-mix(in srgb, #30A46C 14%, transparent) }
.rowsblock { font-family: inherit }
.row { display: flex; gap: 8px; }
.row .k { flex: none; color: var(--moss-card-muted, var(--seal-muted)) }
.row .v { min-width: 0; font-family: var(--seal-mono) }
.label-line { margin: 0 0 4px; color: var(--moss-card-muted, var(--seal-muted)); font-size: 0.9em }
.more { margin: 4px 0 0; color: var(--moss-card-muted, var(--seal-muted)); font-size: 0.9em }
.more.shortened { font-style: italic }
.seal-button {
  appearance: none;
  border: 1px solid var(--moss-card-button-rim, transparent);
  border-radius: var(--moss-card-button-radius, 10px);
  background: var(--moss-card-approve-background, var(--seal-accent));
  color: var(--moss-card-approve-text, var(--seal-accent-text));
  font: inherit;
  font-weight: 500;
  padding: 6px 14px;
  margin: 0;
  cursor: pointer;
  white-space: nowrap;
}
/* A button 28 high, as the window's own are, and the first half of a split one: its other half, the arrow, is the view's and stands against it. */
.seal-button.compact { display: flex; align-items: center; gap: 8px; height: 28px; padding: 0 9px; border-width: 0; border-radius: 8px; font-weight: 400; white-space: nowrap }
.seal-button.split { border-radius: 8px 0 0 8px }
.seal-button .caps { display: flex; gap: 2px }
.seal-button kbd { box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; min-width: 18px; height: 18px; padding: 0 3px; border: 1px solid color-mix(in srgb, currentColor 24%, transparent); border-radius: 4px; font: inherit; font-size: 11px; line-height: 1 }
/* A row of the menu: what it is, and under it one line of what it does. */
.seal-button.row-look { display: flex; flex-direction: column; align-items: flex-start; gap: 1px; padding: 6px 12px; border-width: 0; border-radius: 10px; background: transparent; color: var(--moss-card-text, var(--seal-text)); font-weight: 400; text-align: left; white-space: normal }
.seal-approve .seal-button.row-look:not(.glyph) { width: 100vw; max-width: none }
.seal-button.row-look:hover { background: color-mix(in srgb, var(--moss-card-text, var(--seal-text)) 8%, transparent) }
.seal-button .says { font-size: 0.93em; color: var(--moss-card-muted, var(--seal-muted)) }
.seal-button.glyph { box-sizing: border-box; display: flex; align-items: center; justify-content: center; width: 100vw; height: 100vh; min-width: 24px; min-height: 24px; padding: 0; border-radius: 50% }
.seal-button.glyph .label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap }
.seal-button.glyph svg { display: block }
body[data-answering="yes"] .seal-button.glyph { opacity: 0.6 }
body[data-answered="no"] .seal-button.glyph { outline: 2px solid #E5484D; outline-offset: -2px }
body:has(.seal-button.glyph) { overflow: hidden }
/* A button page fits its frame whole and never shows a scroll bar (lane RT): with classic scroll bars (macOS "Show scroll bars:
   Always", or a mouse with no scroll surface) a page that overflowed its frame got space-taking bars, the button showed half of
   itself, and every press was refused. The part sizes the frame to the button (the page's size report), so the button takes its
   own box (its unwrapped width, capped where the part caps a frame, 1200 px, then wrapping), and the status line takes only the
   room left over (none in a frame of the button's size: the button's title says the same). */
.seal-approve, .seal-deny { overflow: hidden; scrollbar-width: none }
.seal-approve body, .seal-deny body { box-sizing: border-box; height: 100vh; overflow: hidden; display: flex; flex-direction: column; align-items: flex-start }
.seal-approve .seal-button:not(.glyph), .seal-deny .seal-button:not(.glyph) { flex: none; box-sizing: border-box; width: max-content; max-width: min(1200px, var(--moss-card-button-maxwidth, 1200px)); white-space: normal }
.seal-approve .state, .seal-deny .state { flex: 1 1 0; min-height: 0; overflow: hidden; align-self: stretch }
/* The own card (the fallback card, the window's strip) may run taller than its window (the window's cap); it scrolls under its
   sticky buttons with no bar taking room, so its buttons never move or get cut by one. */
.seal-own { scrollbar-width: none; overflow-x: hidden }
/* The same measures as every other question's row of answers (ui/answers/answers.css). */
.own .seal-button { box-sizing: border-box; max-width: 100%; min-height: 28px; padding: 3px 9px; border-radius: 8px; font-weight: 400; white-space: normal }
body:has(.seal-button.glyph) .state { display: none }
.seal-button:disabled { opacity: 0.5; cursor: wait }
.seal-button.quiet { background: color-mix(in srgb, var(--moss-card-text, var(--seal-text)) 14%, transparent); color: var(--moss-card-text, var(--seal-text)) }
.seal-reason body, .seal-step body { color: var(--moss-card-muted, var(--seal-muted)) }
.seal-title body, .seal-computer body, .seal-expires body, .seal-source body { font-size: 0.87em; font-weight: 600; color: var(--moss-card-muted, var(--seal-muted)) }
.seal-deny .seal-button { background: var(--moss-card-deny-background, var(--seal-control)); color: var(--moss-card-deny-text, var(--seal-text)) }
.seal-button[data-again] { animation: seal-again 600ms ease-out 2 }
@keyframes seal-again { 0% { box-shadow: 0 0 0 0 var(--seal-muted, #8888) } 100% { box-shadow: 0 0 0 6px transparent } }
.state { margin: 0; font-size: 0.85em; color: var(--moss-card-muted, var(--seal-muted)); min-height: 1.2em }
.hidden { visibility: hidden }
/* The app's own card. */
/* The card is the window: a frameless transparent window holds one rounded card with a hairline rim, as the island's card is, in the
   same words and tokens; there is no bare window chrome around it. The header is where a hand takes it to move it. */
.seal-own body, body:has(.own) { background: transparent }
.own { box-sizing: border-box; min-height: 100vh; display: flex; flex-direction: column; gap: 10px; padding: 14px 16px 0; background: var(--seal-surface); border: 1px solid var(--seal-hairline); border-radius: 18px; overflow: clip }
.own-head { -webkit-app-region: drag }
/* Placed in MOSS Code's window it is the inside of the card that holds it: that one has the rim, and nothing moves it. */
.seal-own[data-framed] .own { min-height: 0; border: 0; border-radius: 0 }
.seal-own[data-framed] .own-head { -webkit-app-region: no-drag }
.own-head { display: flex; gap: 10px; align-items: flex-start }
.own-head .shield { flex: none; margin-top: 2px; color: #C27C00 }
@media (prefers-color-scheme: dark) { :root:not([data-scheme]) .own-head .shield { color: #ECD575 } }
:root[data-scheme="dark"] .own-head .shield { color: #ECD575 }
.own-words { min-width: 0 }
.own .ask { font-size: 1.07em }
.own .sub { margin: 2px 0 0; color: var(--seal-muted); font-size: 0.9em }
.own .field { margin: 0 0 10px }
.own .fname { margin: 0 0 2px; font-size: 0.78em; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; color: var(--seal-muted) }
.own details.all { border-top: 1px solid var(--seal-hairline); padding-top: 8px }
.own details.all > summary { cursor: pointer; color: var(--seal-muted); font-size: 0.92em; margin-bottom: 8px }
.own-foot { position: sticky; bottom: 0; margin: auto -16px 0; padding: 10px 16px 12px; background: var(--seal-surface); border-top: 1px solid var(--seal-hairline) }
.own .buttons { display: flex; flex-wrap: wrap; gap: 8px 12px; justify-content: flex-end }
.own .buttons > .seal-button[data-kind="approve"]:last-child:not(:first-child) { margin-left: 4px }
.own .seal-button[data-kind="deny"] { background: var(--seal-control); color: var(--seal-text) }
.own .seal-button[data-remember="always"] { background: var(--seal-control); color: var(--seal-text) }
/* A card's other plain approve (beside its primary one) is outlined: not the accent of the narrow answer, not the grey of a Deny, so no two buttons look the same. */
.own .seal-button[data-secondary="yes"] { background: transparent; color: var(--seal-text); border-color: var(--seal-muted) }
/* What a press is told stands beside the answers, and under them where they fill the width: its room is always there, so no answer moves as it is pressed. */
.own-foot[data-row] { display: flex; flex-flow: row-reverse wrap; align-items: center; gap: 0 12px }
.own-foot[data-row] > * { flex: 1 0 100% }
.own-foot[data-row] > .buttons { flex: 0 1 auto }
.own-foot[data-row] > .state { flex: 1 1 10em; min-height: 1lh; line-height: 1.25 }
.own .review { margin: 4px 0 10px; border-top: 1px solid var(--seal-hairline); padding-top: 8px }
.own .review-row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap }
.own .review-button { font: inherit; padding: 4px 12px; border-radius: 6px; border: 1px solid var(--seal-hairline); background: var(--seal-control); color: var(--seal-text); cursor: pointer }
.own .review-button:disabled { opacity: 0.6; cursor: default }
.own .review-note { font-size: 0.85em; color: var(--seal-muted) }
.own .review-report { margin: 8px 0 0; white-space: pre-wrap; font: inherit; font-size: 0.92em; color: var(--seal-text) }
.own .review-report:empty { display: none }
.own .review-head { margin: 10px 0 0; font-size: 0.78em; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; color: var(--seal-muted) }
.own .kids { margin: 0 0 10px }
.own .kids-list { list-style: none; margin: 4px 0 0; padding: 0 }
.own .kids-list[hidden] { display: none }
.own .kids-list[tabindex] { max-height: 15em; overflow-y: auto; overflow-x: hidden; border: 1px solid var(--seal-hairline); border-radius: 6px; padding: 2px 8px }
.own .kid label { display: flex; gap: 8px; align-items: flex-start; padding: 4px 0; cursor: pointer }
.own .kid input { margin: 3px 0 0; flex: none }
.own .kid-line { min-width: 0; overflow-wrap: anywhere }
.own .kids-open { font: inherit; padding: 4px 12px; border-radius: 6px; border: 1px solid var(--seal-hairline); background: var(--seal-control); color: var(--seal-text); cursor: pointer }
.own .kids-note { margin: 6px 0 0; font-size: 0.85em; color: var(--seal-muted) }
.own .kids[data-read="yes"] .kids-note { display: none }
.own .kids-why { margin: 0; color: var(--seal-text) }
/* A cut list not yet read to its end: Approve looks as it is (not yet), in colour, never opacity. */
.own:has(.kids[data-cut="yes"]:not([data-read="yes"])) .seal-button[data-kind="approve"] { background: var(--seal-control); color: var(--seal-muted); cursor: not-allowed }
`;

// Only the sealed page knows the title. Keep reporting its natural height so opening the card restores
// every line, even after the one-line frame has been resized.
const TITLE_SCRIPT = `addEventListener("DOMContentLoaded", () => {
  const title = document.querySelector("p.text");
  if (!title) return;
  const fit = () => {
    title.style.whiteSpace = "";
    const height = title.getBoundingClientRect().height;
    const folded = innerHeight > 0 && innerHeight < height && innerHeight < 2 * parseFloat(getComputedStyle(title).lineHeight);
    document.body.style.height = folded ? height + "px" : "";
    document.documentElement.style.overflow = folded ? "hidden" : "";
    title.style.maskImage = "";
    if (!folded) return;
    title.style.whiteSpace = "nowrap";
    if (title.scrollWidth > title.clientWidth + 1) title.style.maskImage = "linear-gradient(to right, #000 calc(100% - 32px), transparent)";
  };
  title.style.overflow = "hidden";
  title.title = title.textContent;
  addEventListener("resize", fit);
  fit();
});`;

/** The same sign for a style sheet, which can't hold markup. */
const LINE_END_MASK = `url("data:image/svg+xml,${encodeURIComponent(RETURN.replace("<svg ", '<svg xmlns="http://www.w3.org/2000/svg" ').replace("currentColor", "#000"))}")`;

/** For a frame a part gives less room than its words need (`lines`): the page says so itself, inside the frame, where nothing lies over it. One line
 *  (a question, or the start of a command with its line ends as marks) runs out at its end; more lines of a reason run out at their last one. The
 *  page goes on telling its whole height, so more room brings every word back. */
export const CUT_LOOK = `<style>
[data-cut], [data-cut] body { overflow: hidden }
[data-cut="one"] :is(.ask, .text) { white-space: nowrap; overflow: hidden }
[data-cut="one"] :is(.ask .note.also, .label-line, .more) { display: none }
[data-cut="one"] :is(.codeblock, .diff, .plainblock, .rowsblock) { white-space: nowrap; overflow: hidden }
[data-cut="one"] :is(.line, .row, .line .text, .line .prompt, .row .v) { display: inline; white-space: pre; background: none }
[data-cut="one"] .line:first-child .prompt::after { content: " " }
[data-cut="one"] :is(.line + .line, .row + .row)::before { content: ""; display: inline-block; width: 1.9em; height: 10px; vertical-align: -.05em; background: var(--seal-muted); mask: ${LINE_END_MASK} center / 10px 10px no-repeat }
[data-cut="one"][data-over] :is(.ask, .codeblock, .diff, .plainblock, .rowsblock) { mask-image: linear-gradient(to right, #000 calc(100% - 32px), transparent) }
.seal-reason[data-cut] :is(.text, .code) { box-sizing: border-box; height: 100vh; overflow: hidden; white-space: normal; mask-image: linear-gradient(to bottom, #000 calc(100% - 1.5em), transparent) }
</style>
<script>addEventListener("DOMContentLoaded", () => {
  const root = document.documentElement, body = document.body;
  const block = document.querySelector(".codeblock, .diff, .plainblock, .rowsblock"), words = block || document.querySelector(".ask, .text, .code");
  if (words === null) return;
  const fit = () => {
    delete root.dataset.cut; delete root.dataset.over; body.style.height = "";
    const whole = body.getBoundingClientRect().height;
    if (!(innerHeight > 0) || innerHeight >= whole - 1) return;
    const line = parseFloat(getComputedStyle(words).lineHeight) || 19;
    root.dataset.cut = innerHeight < (block ? 3 : 2) * line ? "one" : "some";
    body.style.height = whole + "px";
    if (words.scrollWidth > words.clientWidth + 1) root.dataset.over = "";
  };
  addEventListener("resize", fit);
  fit();
});</script>
`;

/** For a card that asks with its title (the no-internet card), in front of a field's words: the title is read first, and the sentence under it is a
 *  step quieter. */
export const QUESTION_STYLE = "<style>.ask, .ask .by, .ask .note { font-weight: 400 } .ask .target { font-weight: 500 }</style>\n";
/** Labelled rows as two columns from the question's own edge (a list keeps its inset: its marks stand in it), the label quiet and the value in the text's colour whatever field they stand in, and a card's second line on its own line: beside the shared sheet (its text is held still by a test). */
export const ROWS_STYLE = `<style>
.ask .note.also { display: block; margin-top: 2px }
dl.rows { display: grid; grid-template-columns: fit-content(45%) minmax(0, 1fr); gap: 2px 14px; margin: 0; padding: 0 }
body:has(> dl.rows) { font-size: var(--moss-card-font-size, 14px); font-weight: 400; color: var(--moss-card-text, var(--seal-text)) }
dl.rows dt { color: var(--moss-card-muted, var(--seal-muted)) }
dl.rows dd { margin: 0; min-width: 0; overflow-wrap: anywhere }
</style>`;
/** A card that asks with its title: the question in the text's colour and regular weight, as a tool card's question. The sentence under it is a field's plain text, on every card alike. */
export const TITLED_STYLE = "<style>.seal-title body { font-size: var(--moss-card-font-size, 14px); font-weight: 400; color: var(--moss-card-text, var(--seal-text)) }</style>\n";

/** The system's own scroll bar of a page longer than its frame, where MOSS draws no thin ones: it would follow the root's one word (a white bar on a dark
 *  card), so it has the card's own ink on a clear track, as the thin ones have. What scrolls inside the page keeps the system's, in the page's look. */
export const SYSTEM_BAR_CSS = `:root { scrollbar-color: color-mix(in srgb, var(--moss-card-text, var(--seal-text)) 34%, transparent) transparent }
body { scrollbar-color: auto }`;

/** A sealed page. With `scheme` it is born in that look (its root's `data-scheme`): a framed page can't read the window's, since its own
 *  `prefers-color-scheme` follows the one word its frame declares. With `bars` (its OS draws classic scroll bars: `thinBarsOn(process.platform)`), its root carries the thin bars' mark and the
 *  page their rule, mixed from the card's own text colour (scroll-bars.ts); without it the page is what it always was. */
export function sealedPage(input: { cardId: string; token: string; tokens?: Readonly<Record<string, TokenValue>>; bars?: boolean; scheme?: "dark" | "light" }, body: string, extraClass: string, script = false, extra = ""): string {
  const style = tokenCss(input.tokens);
  const bars = input.bars === true;
  return `<!doctype html>
<html lang="en" class="${extraClass}"${input.scheme === undefined ? "" : ` data-scheme="${input.scheme}"`}${bars ? ` ${THIN_BARS_ATTRIBUTE}="${THIN_BARS_VALUE}"` : ""}>
<head>
<meta charset="utf-8">
<meta name="color-scheme" content="${extraClass === "seal-own" ? "light dark" : "light"}">
${style === "" ? "" : `<style>${style}</style>`}
<style>${PAGE_CSS}</style>
${bars ? `<style>${thinBarsCss(THIN_BAR_INKS.sealed)}</style>\n` : `<style>${SYSTEM_BAR_CSS}</style>\n`}${script ? `<script>${extra}</script>` : ""}
${script && extraClass === "seal-title" ? `<script>${TITLE_SCRIPT}</script>` : ""}
</head>
<body data-token="${esc(input.token)}">
${body}
</body>
</html>
`;
}

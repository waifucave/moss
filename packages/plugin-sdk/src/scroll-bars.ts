// MOSS's own scroll bars where the system draws wide classic ones (Linux and Windows): thin, no arrow buttons, a clear track and a
// neutral thumb mixed from the page's own text colour (never the accent, which follows the OS's and is blue on Windows), a little
// stronger under the pointer and while dragged. macOS keeps the bars it draws itself: a sized `::-webkit-scrollbar` would turn its
// overlay bars into ones that take room, so a page there never carries the mark that turns the rule on.
//
// ONE rule (`thinBarsCss`), keyed on one mark on the document's root element (`data-moss-bars="thin"`), which whoever builds or
// boots a document sets on every OS but macOS: the layer documents (apps/desktop/src/main/ui/documents.ts), the sealed pages of
// both apps (`sealedPage` here, apps/moss/src/main/sealed-pages.ts), MOSS Code's core root (apps/desktop/src/core/root.ts), MOSS's
// window (apps/moss/src/window/App.tsx) and the gallery (plugins/moss/plugins/shell/gallery/main.tsx). The static stylesheets
// that hold the rule (layer.css, root.css, MOSS's window.css, the gallery's theme.css) hold `thinBarsCss(<their text colour>)`
// exactly; a test reads each against this function.
//
// Zero specificity (`:where`): a page's own rule for one scroller (a tab strip that hides its bar) wins, and so does a test seam that
// draws classic bars on purpose (a `::-webkit-scrollbar` rule added after it). An element that sets `scrollbar-width` or
// `scrollbar-color` itself (the island's, the pill's, a strip with `none`) keeps its own: Chromium then ignores these rules for it.

/** The attribute on a document's root element that turns the thin bars on. */
export const THIN_BARS_ATTRIBUTE = "data-moss-bars";
/** Its one value. */
export const THIN_BARS_VALUE = "thin";
/** The bar's thickness in CSS pixels, the clear inset around the thumb included (what a scrolling element gives up for it). */
export const THIN_BAR_PX = 10;
/** The thumb's share of the text colour: at rest, under the pointer, while dragged. */
export const THIN_BAR_MIX = { rest: 26, hover: 42, drag: 54 } as const;

/** Whether a document on this OS takes the thin bars, by Node's name for it (`process.platform`): every OS but macOS. */
export function thinBarsOn(platform: string): boolean {
  return platform !== "darwin";
}

/** The same, from inside a page, by `navigator.platform` (`MacIntel` on every Mac, Apple silicon too). */
export function thinBarsInPage(navigatorPlatform: string): boolean {
  return !/^mac/i.test(navigatorPlatform);
}

/** Marks a page's root element for the thin bars when its OS draws classic ones (a page's own boot calls it). */
export function markThinBars(root: { setAttribute(name: string, value: string): void }, navigatorPlatform: string): boolean {
  const on = thinBarsInPage(navigatorPlatform);
  if (on) root.setAttribute(THIN_BARS_ATTRIBUTE, THIN_BARS_VALUE);
  return on;
}

/** The rule, with `ink` the CSS colour the thumb is mixed from (the page's own text colour: a token's `var()`). */
export function thinBarsCss(ink: string): string {
  const gate = `:root[${THIN_BARS_ATTRIBUTE}="${THIN_BARS_VALUE}"]`;
  // The root element itself (a viewport's bar takes its style from the root or the body) and everything in it.
  const all = (pseudo: string) => `:where(${gate})${pseudo}, :where(${gate}) *${pseudo}`;
  const mix = (share: number) => `color-mix(in srgb, ${ink} ${share}%, transparent)`;
  return [
    `${all("::-webkit-scrollbar")} { width: ${THIN_BAR_PX}px; height: ${THIN_BAR_PX}px; background: transparent; }`,
    `${all("::-webkit-scrollbar-track")}, ${all("::-webkit-scrollbar-corner")} { background: transparent; }`,
    `${all("::-webkit-scrollbar-button")} { display: none; width: 0; height: 0; }`,
    `${all("::-webkit-scrollbar-thumb")} { border: 2px solid transparent; border-radius: ${THIN_BAR_PX}px; background-clip: padding-box; background-color: ${mix(THIN_BAR_MIX.rest)}; }`,
    `${all("::-webkit-scrollbar-thumb:hover")} { background-color: ${mix(THIN_BAR_MIX.hover)}; }`,
    `${all("::-webkit-scrollbar-thumb:active")} { background-color: ${mix(THIN_BAR_MIX.drag)}; }`,
  ].join("\n");
}

/** The text colours each stylesheet that holds the rule mixes its thumb from. */
export const THIN_BAR_INKS = {
  /** MOSS Code's layer documents and core root: the theme's text token, the system's text colour before tokens arrive. */
  layer: "var(--moss-color-text, CanvasText)",
  /** The sealed pages of both apps: the card's own text token, else the page's own default. */
  sealed: "var(--moss-card-text, var(--seal-text, CanvasText))",
  /** MOSS's window: its own text colour (window.css). */
  moss: "var(--text, CanvasText)",
  /** The gallery's stand-in for the theme engine. */
  gallery: "var(--moss-color-text, CanvasText)",
} as const;

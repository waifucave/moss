/** The apps' own logos, from the masters in assets/brand (moss/app-icon.svg, moss-code/app-icon/app-icon.svg): the cuts and the eyes
 *  are open, so whatever is behind shows through them. Plain markup without a style attribute: each app's build writes it into the
 *  window's own HTML, whose policy may refuse inline styles. */
export type Product = "MOSS" | "MOSS Code";

const cuts: Record<Product, string> = {
  MOSS: '<circle cx="50" cy="50" r="50" fill="#fff"/><path d="M-3 85L103 26" stroke="#000" stroke-width="8" fill="none"/><g transform="translate(42.9 31) rotate(-6) scale(1.19)" fill="#000"><rect x="-15.5" y="-10" width="10" height="20" rx="5"/><rect x="6" y="-9" width="9" height="18" rx="4.5"/></g>',
  "MOSS Code": '<path d="M50 0L85 14L100 50L85 86L50 100L15 86L0 50L15 14Z" fill="#fff"/><path d="M-2 51L63 47L86 10M63 47L49 103" stroke="#000" stroke-width="7" fill="none"/>',
};
const gold: Record<Product, (id: string) => string> = {
  MOSS: (id) => `<defs><radialGradient id="${id}s" cx="57%" cy="38%" r="61%"><stop stop-color="#DF8210"/><stop offset=".58" stop-color="#F6A217"/><stop offset="1" stop-color="#FFCF55"/></radialGradient></defs>
    <g mask="url(#${id}m)"><circle cx="50" cy="50" r="50" fill="url(#${id}s)"/><path d="M9 78L96 30A50 50 0 0 1 9 78" fill="#BD5600" opacity=".26"/></g>`,
  "MOSS Code": (id) => `<defs><radialGradient id="${id}s" cx="40%" cy="3%" r="96%"><stop stop-color="#FFF1A0"/><stop offset=".6" stop-color="#FFC334"/><stop offset="1" stop-color="#E5740E"/></radialGradient></defs>
    <g mask="url(#${id}m)"><path fill="url(#${id}s)" d="M50 0L85 14L100 50L85 86L50 100L15 86L0 50L15 14Z"/><path fill="#FFF7CC" d="M15 14L50 0L85 14L64 47Z" opacity=".72"/><path fill="#FFF5C3" d="M64 47L85 14L100 50L85 86Z" opacity=".36"/><path fill="#CE5700" d="M0 50L64 47L50 100L15 86Z" opacity=".36"/></g>`,
};

/** What the page holds. The sizes on the drawings keep them small even if the stylesheet never comes. */
export function startInside(product: Product, id = "start-"): string {
  return `<div class="start-page"><div class="start-mark" aria-hidden="true">
    <svg class="start-grey" width="36" height="36" viewBox="0 0 100 100"><mask id="${id}m">${cuts[product]}</mask><rect width="100" height="100" fill="currentColor" mask="url(#${id}m)"/></svg>
    <svg class="start-gold" width="36" height="36" viewBox="0 0 100 100">${gold[product](id)}</svg>
  </div></div><div class="start-drag"></div>`;
}

/** The page itself, for the window's HTML in place of `<!-- start -->`. */
export function startPage(html: string, product: Product): string {
  if (!html.includes("<!-- start -->")) throw new Error("the window's HTML has no place for the start page");
  return html.replace("<!-- start -->", () => `<div id="moss-start" class="start" data-app="${product}" data-phase="starting">${startInside(product)}</div>`);
}

// What the person points at in a page of the MOSS Browser (`browser.point`): the page's parts and where they stand, or the words of the one they
// chose. One press of theirs, one call. The script is this file's own, whatever asked, and it only reads; it runs in a world of its own in the page,
// so the page's scripts can't change what is read. A field's value is never read, only its label.
import type { BrowserPointArea as Area, BrowserPagePart as PagePart, BrowserPageReading as PageReading, BrowserPartWords as PartWords } from "@waifucave/moss-protocol";
import { BrowserError } from "./policy";

/** (The phones know it by these words.) */
export const PAGE_CHANGED = "The page has changed.";
export const PARTS_MAX = 2_000;
export const WORDS_MAX = 4_000;
const NAME_MAX = 60;
const WORLD = "moss-point";

/** Runs in the page. `ask`: nothing reads the parts; a number, the words of that part; an area, the words in it. Self-contained: its text is sent. */
export function readPage(ask: number | Area | null, partsMax: number, wordsMax: number, nameMax: number): PageReading | PartWords {
  const kept = globalThis as unknown as { __mossParts?: Element[] };
  const line = (t: string | null | undefined, max: number): string => { const flat = (t ?? "").replace(/\s+/g, " ").trim(); return flat.length > max ? flat.slice(0, max).replace(/[\uD800-\uDBFF]$/, "") : flat; };
  const fields = "input, textarea, select, [contenteditable]:not([contenteditable=false])";
  const wordsOf = (el: Element): string => el.matches(fields) ? "" : ((el as HTMLElement).innerText ?? el.textContent ?? "").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  const placeOf = (el: Element): string => {
    const steps: string[] = [];
    for (let e: Element | null = el; e !== null && e !== document.documentElement && steps.length < 6; e = e.parentElement) {
      const tag = e.tagName.toLowerCase(), id = e.id !== "" && e.id.length <= 40 && /^[\w-]+$/.test(e.id) ? `#${e.id}` : "";
      const same = e.parentElement === null ? [] : [...e.parentElement.children].filter((c) => c.tagName === e!.tagName);
      steps.unshift(`${tag}${id}${id === "" && same.length > 1 ? `:nth-of-type(${same.indexOf(e) + 1})` : ""}`);
      if (id !== "") break;
    }
    return steps.join(" > ");
  };
  if (typeof ask === "number") {
    const el = kept.__mossParts?.[ask];
    // (The page drew itself anew without it: what the person chose isn't there any more.)
    if (el?.isConnected === false) return { words: "", place: "", gone: true } as PartWords;
    return el === undefined ? { words: "", place: "" } : { words: wordsOf(el).slice(0, wordsMax), place: placeOf(el) };
  }
  if (ask !== null) {
    // The words that stand in the area, by the elements that hold them themselves.
    const said: string[] = [];
    let first: Element | undefined;
    for (const el of kept.__mossParts ?? []) {
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && (n.textContent ?? "").trim() !== "");
      if (!own || el.matches(fields)) continue;
      const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
      if (x < ask.x || y < ask.y || x > ask.x + ask.width || y > ask.y + ask.height) continue;
      const words = wordsOf(el);
      if (words === "" || said.some((s) => s.includes(words))) continue;
      first ??= el;
      said.push(words);
    }
    return { words: said.join("\n").slice(0, wordsMax), place: first === undefined ? "" : placeOf(first) };
  }
  const wide = innerWidth, high = innerHeight, elements: Element[] = [], parts: PagePart[] = [];
  const roles: Record<string, string> = { a: "link", button: "button", input: "field", textarea: "field", select: "menu", img: "picture", svg: "picture", canvas: "picture", video: "video", h1: "heading", h2: "heading", h3: "heading", h4: "heading", h5: "heading", h6: "heading", p: "text", span: "text", label: "label", li: "item", ul: "list", ol: "list", table: "table", tr: "row", td: "cell", th: "cell", nav: "navigation", form: "form", header: "header", footer: "footer", section: "section", article: "section", aside: "section", main: "section" };
  for (const el of document.querySelectorAll("body *")) {
    if (parts.length >= partsMax) break;
    // What is drawn inside a picture is the picture.
    if (el.parentElement?.closest("svg") != null) continue;
    const r = el.getBoundingClientRect(), left = Math.max(0, r.left), top = Math.max(0, r.top), right = Math.min(wide, r.right), bottom = Math.min(high, r.bottom);
    if (right - left < 4 || bottom - top < 4) continue;
    const s = getComputedStyle(el);
    if (s.visibility === "hidden" || s.opacity === "0") continue;
    // Something else lies over its middle (a dialog, a menu): it isn't what the person sees there.
    const over = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
    if (over !== null && over !== el && !el.contains(over) && !over.contains(el)) continue;
    const role = el.getAttribute("role") ?? "", tag = el.tagName.toLowerCase(), kind = roles[role] ?? (["button", "link", "heading", "tab", "menu", "dialog", "checkbox", "switch"].includes(role) ? role : roles[tag] ?? "part");
    const label = el.getAttribute("aria-label") ?? el.getAttribute("alt") ?? el.getAttribute("title") ?? el.getAttribute("placeholder");
    const small = el.childElementCount <= 3 && !el.matches(fields);
    elements.push(el);
    parts.push({ x: left, y: top, width: right - left, height: bottom - top, kind, name: line(label !== null && label.trim() !== "" ? label : small ? el.textContent : "", nameMax) });
  }
  kept.__mossParts = elements;
  return { title: line(document.title, 200), url: location.href, width: wide, height: high, parts };
}

const expression = (ask: number | Area | null): string => `((__name) => (${readPage.toString()})(${JSON.stringify(ask)}, ${PARTS_MAX}, ${WORDS_MAX}, ${NAME_MAX}))((f) => f)`;

type Cdp = (tab: string, method: string, params?: Record<string, unknown>) => Promise<unknown>;

/** The readings of the pages shown now: a chosen part is asked of the page it was read in, and of no other. */
export class PagePoints {
  readonly #worlds = new Map<string, { document: string; contextId: number }>();

  async point(cdp: Cdp, tab: string, of: number | Area | undefined): Promise<PageReading | PartWords> {
    const { frameTree } = (await cdp(tab, "Page.getFrameTree")) as { frameTree?: { frame?: { id?: string; loaderId?: string } } };
    const frame = frameTree?.frame;
    if (typeof frame?.id !== "string") throw new BrowserError("page_failed", "The tab has no page yet.");
    const document = `${frame.id} ${frame.loaderId ?? ""}`;
    let world = this.#worlds.get(tab);
    if (of === undefined) {
      const made = (await cdp(tab, "Page.createIsolatedWorld", { frameId: frame.id, worldName: WORLD })) as { executionContextId?: number };
      if (typeof made?.executionContextId !== "number") throw new BrowserError("page_failed", "The page can't be read.");
      world = { document, contextId: made.executionContextId };
      // (The last few tabs are enough: a pointing is over in moments.)
      this.#worlds.delete(tab);
      this.#worlds.set(tab, world);
      if (this.#worlds.size > 8) this.#worlds.delete(this.#worlds.keys().next().value!);
    } else if (world?.document !== document) throw new BrowserError("page_failed", PAGE_CHANGED);
    const got = (await cdp(tab, "Runtime.evaluate", { expression: expression(of ?? null), contextId: world!.contextId, returnByValue: true, awaitPromise: false, silent: true })) as { result?: { value?: unknown }; exceptionDetails?: unknown };
    if (got?.exceptionDetails !== undefined || got?.result?.value === undefined) throw new BrowserError("page_failed", "The page can't be read.");
    if ((got.result.value as { gone?: boolean }).gone === true) throw new BrowserError("page_failed", PAGE_CHANGED);
    return got.result.value as PageReading | PartWords;
  }
}

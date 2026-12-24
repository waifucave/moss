// What a press in MOSS's own window really landed on (moss-step.ts `click`). The run measures where a button stands and presses there a
// moment later; a button that moved in between gets nothing, and the row then only said, a minute or three later, that nothing came of the
// press. The page notes the press as it arrives, before anything of the window hears it. Nothing is pressed again.

/** The press as the page saw it: whether it came down on the target, on what else, and where the target stood then; and whether a click came of it. */
export interface Landed { hit: boolean; on: string; target: { top: number; left: number; bottom: number; right: number } | null; clicked: boolean }

const isIt = (selector: string, text: string | undefined): string =>
  `((t) => { const el = t instanceof Element ? t.closest(${JSON.stringify(selector)}) : null, text = ${JSON.stringify(text ?? null)}; return el !== null && (text === null || (el.innerText || el.getAttribute("aria-label") || "").includes(text)); })`;

/** Run in the page just before the press. */
export const LISTEN = (selector: string, text?: string): string => `(() => {
  const isIt = ${isIt(selector, text)}, name = (t) => t instanceof Element ? t.tagName.toLowerCase() + [...t.classList].slice(0, 3).map((c) => "." + c).join("") : "nothing";
  const seen = window.__mossPress = { hit: false, on: "", target: null, clicked: false, came: false };
  addEventListener("pointerdown", (e) => {
    const all = [...document.querySelectorAll(${JSON.stringify(selector)})].filter(isIt), r = all[0]?.getBoundingClientRect();
    Object.assign(seen, { came: true, hit: isIt(e.target), on: name(e.target), target: r === undefined ? null : { top: r.top, left: r.left, bottom: r.bottom, right: r.right } });
  }, { capture: true, once: true });
  addEventListener("click", (e) => { seen.clicked = isIt(e.target); }, { capture: true, once: true });
  return true;
})()`;
/** Run in the page just after it: undefined when the page is a new one, or saw no press. */
export const HEARD = `(() => { const s = window.__mossPress; delete window.__mossPress; return s !== undefined && s.came ? s : null; })()`;

/** What to say of a press that missed; undefined for one that landed, or that the page can't tell of any more. */
export function missed(what: string, at: { x: number; y: number }, l: Landed | null | undefined): string | undefined {
  if (l === null || l === undefined || l.hit) return undefined;
  const n = Math.round, t = l.target;
  return `the press on ${what} at ${n(at.x)},${n(at.y)} came down on ${l.on}: ${t === null ? "it was gone by then" : `by then it stood at ${n(t.left)}..${n(t.right)} by ${n(t.top)}..${n(t.bottom)}`}`;
}

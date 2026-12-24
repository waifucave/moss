// The key that presses a question's main answer: Command with Return on a Mac, Ctrl with Return elsewhere. One press answers one question, the one in
// front, once it has stood for half a second; with something in the message box the key is the box's.
import { useEffect, useRef, type RefObject } from "react";

/** How long a question stands before it takes the key: a press meant for something else doesn't answer what came up under it. */
export const FRESH_MS = 500;
export const onMac = (): boolean => /mac/i.test(navigator.platform);

export function isAnswerKey(e: Pick<KeyboardEvent, "key" | "repeat" | "altKey" | "shiftKey" | "metaKey" | "ctrlKey" | "isComposing">, mac = onMac()): boolean {
  return e.key === "Enter" && !e.repeat && !e.altKey && !e.shiftKey && !e.isComposing && (mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey);
}

/** Whether what is typed belongs to another place: the message box with words, files or pictures in it, or a field that isn't the question's own. */
function typedElsewhere(at: Element | null, own: Element | null): boolean {
  if (!(at instanceof HTMLElement) || own?.contains(at) === true) return false;
  if (at.isContentEditable || at instanceof HTMLInputElement || at instanceof HTMLSelectElement || at instanceof HTMLIFrameElement) return true;
  if (!(at instanceof HTMLTextAreaElement)) return false;
  const box = at.closest(".cl-composer");
  return box === null || at.value !== "" || box.querySelector(".cl-composer__attachments") !== null;
}

/** Whether `el`'s question is the one in front: one over the window before any other, else the first of the pane the person is in. */
function inFront(el: HTMLElement): boolean {
  let all = [...document.querySelectorAll<HTMLElement>("[data-answer-key]")].filter((x) => x.getClientRects().length > 0);
  const over = all.filter((x) => x.closest('[aria-modal="true"]') !== null);
  if (over.length > 0) return over.at(-1) === el;
  // (One that stands aside, so that what waits under it can be answered, is over nothing.)
  if ([...document.querySelectorAll('[aria-modal="true"]')].some((x) => x.closest("[hidden]") === null)) return false;
  const pane = (x: Element) => x.closest(".cl-agent-tab, .cl-window__side");
  if (new Set(all.map(pane)).size > 1) all = all.filter((x) => pane(x)?.contains(document.activeElement) === true);
  return all[0] === el;
}

/** `row` carries `data-answer-key` while `on`. `press` runs inside the person's own key press. `own` is the box whose fields are the question's
 *  (a note, an answer of one's own words): the nearest dialog or section around the row unless given. */
export function useAnswerKey(row: RefObject<HTMLElement | null>, on: boolean, press: () => void, own = '[role="dialog"], [role="alertdialog"], section'): void {
  const now = useRef(press);
  now.current = press;
  useEffect(() => {
    if (!on) return;
    const since = performance.now();
    const hear = (e: KeyboardEvent) => {
      const el = row.current;
      if (el === null || !e.isTrusted || e.defaultPrevented || !isAnswerKey(e) || performance.now() - since < FRESH_MS) return;
      if (typedElsewhere(document.activeElement, el.closest(own)) || !inFront(el)) return;
      e.preventDefault();
      e.stopPropagation();
      now.current();
    };
    window.addEventListener("keydown", hear, true);
    return () => window.removeEventListener("keydown", hear, true);
  }, [row, on, own]);
}

// Whether somebody is typing in this document. The window isn't loaded anew under them meanwhile (a plugin put in or switched on): the document they are in goes
// on whole, so Return sends, Escape closes, a search finds and a name is changed as ever. Only that it is so is told, never what is typed or where.
import { goesOnTyping } from "./hand-over";

/** After the last key: in a box whose words go over to the new document (hand-over.ts); in any other field, whose words would be lost with the old one; and in
 *  one for a longer text (a project's instructions, a message that is changed), for as long as it stands there with words in it. */
export const BOX_MS = 1_500, FIELD_MS = 10_000, TEXT_MS = 5 * 60_000;
/** Somebody who types on in such a box without a pause: they can go over to the new one while they type, so it isn't for ever. */
export const BOX_LONGEST_MS = 15_000;
/** How often it is looked whether that is over. */
export const LOOK_MS = 250;

const NOT_TYPED = new Set(["button", "submit", "reset", "checkbox", "radio", "range", "color", "file", "image", "hidden"]);
const isField = (el: EventTarget | null): el is HTMLElement => el instanceof HTMLElement
  && (el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && !NOT_TYPED.has((el as HTMLInputElement).type)) || el.isContentEditable);
/** A longer text of the person's: not the unseen field a terminal takes its keys with. */
const isText = (el: HTMLElement): el is HTMLTextAreaElement => el.tagName === "TEXTAREA" && getComputedStyle(el).opacity !== "0";

export function watchTyping(tell: (typing: boolean) => void): void {
  /** The fields typed in: since when, and the last key. */
  const fields = new Map<HTMLElement, { since: number; last: number }>();
  let putting: HTMLElement | undefined, told = false, timer: ReturnType<typeof setInterval> | undefined;
  /** Whether what is typed there is still to be waited for; a letter being put together has as long as it needs. */
  const holds = (el: HTMLElement, { since, last }: { since: number; last: number }, now: number): boolean | "gone" => {
    if (!el.isConnected) return "gone";
    if (putting === el) return true;
    if (goesOnTyping(el)) return now - last >= BOX_MS ? "gone" : now - since < BOX_LONGEST_MS;
    return now - last < FIELD_MS || (isText(el) && el.value !== "" && now - last < TEXT_MS) ? true : "gone";
  };
  const look = () => {
    let now = false;
    for (const [el, at] of fields) {
      const is = holds(el, at, Date.now());
      if (is === "gone") fields.delete(el); else now ||= is;
    }
    if (fields.size === 0) { clearInterval(timer); timer = undefined; } else timer ??= setInterval(look, LOOK_MS);
    if (now !== told) { told = now; tell(now); }
  };
  const key = (e: Event) => {
    const el = e.composedPath()[0] ?? e.target;
    if (!isField(el)) return;
    if (e.type === "compositionstart") putting = el;
    if (e.type === "compositionend") putting = undefined;
    fields.set(el, { since: fields.get(el)?.since ?? Date.now(), last: Date.now() });
    look();
  };
  for (const type of ["keydown", "input", "compositionstart", "compositionend"]) document.addEventListener(type, key, true);
}

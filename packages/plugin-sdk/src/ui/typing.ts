// Whether somebody is typing in this document. The window isn't loaded anew under them meanwhile (a plugin put in or switched on): the document they are in goes
// on whole, so Return sends, Escape closes, a search finds and a name is changed as ever. Only that it is so is told, never what is typed or where.
import { goesOnTyping } from "./hand-over";

/** After the last key, in a box whose words go over to the new document (hand-over.ts), and in any other field, whose words would be lost with the old one. */
export const BOX_MS = 1_500, FIELD_MS = 10_000;
/** Somebody who types on in such a box without a pause: they can go over to the new one while they type, so it isn't for ever. */
export const BOX_LONGEST_MS = 15_000;

const NOT_TYPED = new Set(["button", "submit", "reset", "checkbox", "radio", "range", "color", "file", "image", "hidden"]);
const isField = (el: EventTarget | null): el is HTMLElement => el instanceof HTMLElement
  && (el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && !NOT_TYPED.has((el as HTMLInputElement).type)) || el.isContentEditable);

export function watchTyping(tell: (typing: boolean) => void): void {
  let field: HTMLElement | undefined, since = 0, told = false, putting = false, timer: ReturnType<typeof setTimeout> | undefined;
  const say = (now: boolean) => { if (now !== told) { told = now; tell(now); } };
  const over = () => {
    // A letter being put together has as long as it needs.
    if (putting && field?.isConnected === true) { timer = setTimeout(over, BOX_MS); return; }
    clearTimeout(timer);
    field = undefined;
    putting = false;
    say(false);
  };
  const key = (e: Event) => {
    const el = e.composedPath()[0] ?? e.target;
    if (!isField(el)) return;
    if (field !== el) { field = el; since = Date.now(); putting = false; }
    if (e.type === "compositionstart") putting = true;
    if (e.type === "compositionend") putting = false;
    const box = goesOnTyping(el);
    clearTimeout(timer);
    timer = setTimeout(over, box ? BOX_MS : FIELD_MS);
    say(!box || putting || Date.now() - since < BOX_LONGEST_MS);
  };
  for (const type of ["keydown", "input", "compositionstart", "compositionend"]) document.addEventListener(type, key, true);
  // A field that went with what was typed (a name that was changed, a card that was answered) is no reason to wait.
  document.addEventListener("focusout", () => { setTimeout(() => { if (field !== undefined && !field.isConnected) over(); }, 0); }, true);
}

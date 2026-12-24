// A window's document that loads again (a plugin put in, switched on or off) stands on the screen until the new one has drawn all of itself. Whoever is typing
// goes on typing meanwhile: the field they are in, if it is one of those that go on (`data-moss-types-on`, its name: the message box, the start page's box),
// stays alive in the old document, and only that; each change of it is written as a note in the window's session storage, which the new document follows while it
// is still unseen: the words, where the cursor stands and what is selected. When it becomes the window its field there has the focus, and the note is gone.
//
// The note never outlives the change: the new document removes it as it becomes the window, with the keyboard or without; the old one does if the change doesn't
// come about; and one whose document isn't beside this one any more counts for nothing and is removed where it is found. For the app's own parts only.

const NOTE = "moss.typing";
/** What the window's root says to the new frame as it makes the change: it is the window now, and whether the keyboard came with it (apps/desktop/src/core/root.ts). */
export const HERE = "moss:here", KEYBOARD = "moss:keyboard";
/** The old document has waited this long: the change doesn't come about (main's own limit is 5 s). */
export const GIVEN_UP_MS = 30_000;
/** The name of a field that goes on. Only for one whose words the window keeps anyway (`useKept`): a field that may hold a secret never has it. */
const TYPES_ON = "data-moss-types-on";

interface Typing {
  /** The document it was written by. */
  doc: string;
  /** Which field, by its name. */
  name: string;
  value: string;
  start: number;
  end: number;
  dir: "forward" | "backward" | "none";
  scroll: number;
  /** Letters are being put together (an input method): the document must not change under them. */
  composing?: true;
}

/** What a document that is being replaced shows the one that replaces it, both of the same origin in one window: its id, and what its parts hold (`carried.ts`). */
interface Leaving { __mossLeaving?: string; __mossCarried?: Map<string, () => unknown> }
const here = globalThis as Leaving;

/** The document that this one replaces, while it still stands beside it. */
export function leavingDoc(): Leaving | undefined {
  const around = globalThis.window?.parent as unknown as { length: number; [i: number]: Leaving } | undefined;
  for (let i = 0; around !== undefined && i < around.length; i++) {
    try {
      const other = around[i]!;
      if ((other as unknown) !== globalThis && other.__mossLeaving !== undefined) return other;
    } catch { /* another origin's frame */ }
  }
  return undefined;
}

const goesOn = (el: Element | null): el is HTMLTextAreaElement => el?.tagName === "TEXTAREA" && el.hasAttribute(TYPES_ON);
const named = (name: string): HTMLTextAreaElement | undefined => [...document.querySelectorAll(`textarea[${TYPES_ON}]`)].filter(goesOn).find((el) => el.getAttribute(TYPES_ON) === name);

function noteOf(doc: string | undefined): Typing | undefined {
  try {
    const n = JSON.parse(globalThis.sessionStorage?.getItem(NOTE) ?? "null") as Typing | null;
    return n !== null && doc !== undefined && n.doc === doc ? n : undefined;
  } catch {
    return undefined;
  }
}
const dropNote = (): void => { try { globalThis.sessionStorage?.removeItem(NOTE); } catch { /* no storage */ } };

/** This document is being replaced: the core has let it go already, so nothing in it can be pressed. The field the person types in goes on. `last` is the one
 *  that had the focus last: it counts where nothing has it, or the frame of a card they have just pressed. */
export function leave(self: string, last?: Element | null): void {
  if (here.__mossLeaving !== undefined) return;
  here.__mossLeaving = self;
  const active = document.activeElement;
  const field = (active === null || active === document.body || active.hasAttribute("data-moss-sealed")) && last?.isConnected === true ? last : active;
  if (!goesOn(field)) {
    document.body.inert = true;
    return;
  }
  for (let el: Element = field; el !== document.body && el.parentElement !== null; el = el.parentElement) {
    for (const other of el.parentElement.children) if (other !== el) (other as HTMLElement).inert = true;
  }
  const name = field.getAttribute(TYPES_ON) ?? "";
  let composing = false, over = false;
  const write = (): void => {
    if (over) return;
    const note: Typing = {
      doc: self, name, value: field.value, start: field.selectionStart, end: field.selectionEnd, dir: field.selectionDirection, scroll: field.scrollTop,
      ...(composing ? { composing: true as const } : {}),
    };
    try { globalThis.sessionStorage?.setItem(NOTE, JSON.stringify(note)); } catch { /* no storage: the new document has the words as they were */ }
  };
  const end = (): void => { over = true; dropNote(); };
  for (const type of ["input", "keyup", "select", "scroll"]) field.addEventListener(type, write);
  document.addEventListener("selectionchange", write);
  field.addEventListener("compositionstart", () => { composing = true; write(); });
  field.addEventListener("compositionend", () => { composing = false; write(); });
  // Sending, leaving the field and closing something need the core, or a place to go: they do nothing here, as a press doesn't. The words stay in the box.
  window.addEventListener("keydown", (e) => {
    if (e.isComposing || !((e.key === "Enter" && !e.shiftKey) || e.key === "Tab" || e.key === "Escape")) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
  window.addEventListener("paste", (e) => {
    if ((e.clipboardData?.files.length ?? 0) === 0) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
  // Pressed beside it: the person has left the field.
  window.addEventListener("mousedown", (e) => { if (e.target !== field) end(); }, true);
  // The change didn't come about: no note is left behind, and the field takes no more words that nobody would keep.
  setTimeout(() => { end(); document.body.inert = true; }, GIVEN_UP_MS);
  if (active !== field && document.hasFocus()) field.focus({ preventScroll: true });
  write();
}

/** The new document's side: `focus` is told the field that is to have the focus once this document has the keyboard. */
export function follow(focus: (el: HTMLElement) => void): { /** False while the person puts letters together in the old document. */ ready(): boolean; /** This is the window now. */ arrived(keyboard: boolean): void } {
  let from = leavingDoc()?.__mossLeaving;
  let over = false;
  if (noteOf(from) === undefined) dropNote();
  /** Puts what the old document's field holds now into the same field here. */
  const take = (): HTMLTextAreaElement | undefined => {
    from ??= leavingDoc()?.__mossLeaving;
    const n = over ? undefined : noteOf(from);
    const el = n === undefined ? undefined : named(n.name);
    if (n === undefined || el === undefined) return undefined;
    if (el.value !== n.value) {
      // As typing does it, so the part that draws the field hears it.
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el) as object, "value")?.set?.call(el, n.value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }
    el.setSelectionRange(Math.min(n.start, el.value.length), Math.min(n.end, el.value.length), n.dir);
    el.scrollTop = n.scroll;
    focus(el);
    return el;
  };
  const arrived = (keyboard: boolean): void => {
    if (over) return;
    const el = take();
    over = true;
    if (noteOf(from) !== undefined) dropNote();
    if (keyboard) el?.focus({ preventScroll: true });
  };
  globalThis.addEventListener?.("storage", (e) => { if (e.key === NOTE && e.newValue !== null) take(); });
  globalThis.addEventListener?.("message", (e) => { if ((e.data === KEYBOARD || e.data === HERE) && e.source === globalThis.window?.parent) arrived(e.data === KEYBOARD); });
  return { ready: () => { take(); return over || noteOf(from)?.composing !== true; }, arrived };
}

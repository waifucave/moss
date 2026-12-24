// A window's document that loads again (a plugin put in, switched on or off) stands on the screen until the new one has drawn all of itself. Whoever is typing
// goes on typing meanwhile: the field they are in, if it is one of those that go on (`data-moss-types-on`, its name: the message box, the start page's box),
// stays alive in the old document, and only that; each change of it is written as a note in the window's
// session storage, which the new document follows while it is still unseen: the words, where the cursor stands and what is selected. When it becomes the window
// the keyboard goes to it, and the field there has the focus. What a part holds in memory only (attached files) it hands over itself (`useCarried`).

const NOTE = "moss.typing";
/** What the window's root says to the frame it gives the keyboard to (apps/desktop/src/core/root.ts). */
export const KEYBOARD = "moss:keyboard";
/** How long a note counts: longer than the old document ever waits. */
const NOTE_MS = 15_000;

interface Typing {
  /** The document it was written by. */
  doc: string;
  at: number;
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

/** The name of a field that goes on. Only for one whose words the window keeps anyway (`useKept`): a field that may hold a secret never has it. */
const TYPES_ON = "data-moss-types-on";
const goesOn = (el: Element | null): el is HTMLTextAreaElement => el?.tagName === "TEXTAREA" && el.hasAttribute(TYPES_ON);
const named = (name: string): HTMLTextAreaElement | undefined => [...document.querySelectorAll(`textarea[${TYPES_ON}]`)].filter(goesOn).find((el) => el.getAttribute(TYPES_ON) === name);

function readNote(self: string): Typing | undefined {
  try {
    const n = JSON.parse(globalThis.sessionStorage?.getItem(NOTE) ?? "null") as Typing | null;
    return n !== null && n.doc !== self && Date.now() - n.at <= NOTE_MS ? n : undefined;
  } catch {
    return undefined;
  }
}
const dropNote = (): void => { try { globalThis.sessionStorage?.removeItem(NOTE); } catch { /* no storage */ } };

interface Shared { __mossLeaving?: true; __mossCarried?: Map<string, () => unknown> }
const shared = globalThis as Shared;

/** This document is being replaced: the core has let it go already, so nothing in it can be pressed. The field the person types in goes on. `last` is the one
 *  that had the focus last: it counts where nothing has it, or the frame of a card they have just pressed. */
export function leave(self: string, last?: Element | null): void {
  if (shared.__mossLeaving === true) return;
  shared.__mossLeaving = true;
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
  let composing = false, away = false;
  const write = (): void => {
    if (away) return;
    const note: Typing = {
      doc: self, at: Date.now(), name, value: field.value, start: field.selectionStart, end: field.selectionEnd,
      dir: field.selectionDirection, scroll: field.scrollTop, ...(composing ? { composing: true as const } : {}),
    };
    try { globalThis.sessionStorage?.setItem(NOTE, JSON.stringify(note)); } catch { /* no storage: the new document has the words as they were */ }
  };
  for (const type of ["input", "keyup", "select", "scroll"]) field.addEventListener(type, write);
  document.addEventListener("selectionchange", write);
  field.addEventListener("compositionstart", () => { composing = true; write(); });
  field.addEventListener("compositionend", () => { composing = false; write(); });
  // Sending, leaving the field and closing something need the core, or a place to go: they do nothing here, as a press doesn't.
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
  window.addEventListener("mousedown", (e) => {
    if (e.target === field) return;
    away = true;
    dropNote();
  }, true);
  if (active !== field && document.hasFocus()) field.focus({ preventScroll: true });
  write();
}

/** Puts what the old document's field holds now into the same field here; the field, to be focused with the document. */
function take(self: string): HTMLTextAreaElement | undefined {
  const n = readNote(self);
  const el = n === undefined ? undefined : named(n.name);
  if (n === undefined || el === undefined) return undefined;
  if (el.value !== n.value) {
    // As typing does it, so the part that draws the field hears it.
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el) as object, "value")?.set?.call(el, n.value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }
  el.setSelectionRange(Math.min(n.start, el.value.length), Math.min(n.end, el.value.length), n.dir);
  el.scrollTop = n.scroll;
  return el;
}

/** The new document's side: `focus` is told the field that is to have the focus once this document has the keyboard. */
export function follow(self: string, focus: (el: HTMLElement) => void): { /** False while the person puts letters together in the old document. */ ready(): boolean; /** The window's keyboard is here now. */ arrived(): void; } {
  const now = (): void => { const el = take(self); if (el !== undefined) focus(el); };
  globalThis.addEventListener?.("storage", (e) => { if (e.key === NOTE && e.newValue !== null) now(); });
  const arrived = (): void => {
    const el = take(self);
    if (el === undefined) return;
    focus(el);
    el.focus({ preventScroll: true });
    dropNote();
  };
  // The root's word that it gave this frame the keyboard: with the app behind another one, no focus event comes.
  globalThis.addEventListener?.("message", (e) => { if (e.data === KEYBOARD && e.source === globalThis.window?.parent) arrived(); });
  return {
    ready: () => { now(); return readNote(self)?.composing !== true; },
    arrived,
  };
}

/** What a part held under this name in the document that this one replaces, as it was then; undefined in any other document. Read where the part begins. */
export function carriedTo<T>(name: string): T | undefined {
  try {
    const around = globalThis.window?.parent as unknown as { length: number; [i: number]: Shared } | undefined;
    if (around === undefined || (around as unknown) === globalThis) return undefined;
    for (let i = 0; i < around.length; i++) {
      try {
        const other = around[i]!;
        if ((other as unknown) === globalThis || other.__mossLeaving !== true) continue;
        const v = other.__mossCarried?.get(name)?.();
        if (v !== undefined) return structuredClone(v) as T;
      } catch { /* another origin's frame */ }
    }
  } catch { /* no window around it */ }
  return undefined;
}

/** Holds what `read` gives ready for the document that replaces this one; undone by the call it returns. */
export function carry(name: string, read: () => unknown): () => void {
  const all = (shared.__mossCarried ??= new Map());
  all.set(name, read);
  return () => { if (all.get(name) === read) all.delete(name); };
}

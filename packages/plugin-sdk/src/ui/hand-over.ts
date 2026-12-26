// A window's document that loads again (a plugin put in, switched on or off) stands on the screen until the new one has drawn all of itself. Whoever is typing
// goes on typing meanwhile: the field they are in, if it is one of those that go on (`data-moss-types-on`, its name: the message box, the start page's box),
// stays alive in the old document, and only that; each change of it is written as a note in the window's session storage: the words, where the cursor stands and
// what is selected. The new document puts them into its own field again and again while the old one still has the keyboard. Before the change the root gives it
// the word, and it says when: the person has paused and the very same words stand in both (or, when they don't pause, a letter has just come), and none is half put
// together. Then the ROOT moves the focus to it, and only when it says it has it is the change made.
//
// Never does the new document take the focus by itself: the two are one process, so the old field would have lost it before the browser knows, and what the
// browser sent there meanwhile, all that was typed while the new one drew the words, would be dropped with no word to either. Moved from the root, another
// process, the browser knows first: all that came before reaches the old field, and its note; all that comes after goes to the new document.
//
// The limit: an accent begun in the very moment the keyboard moves (some milliseconds; on a slow machine about as long as the gap between two letters), which only
// somebody meets who types on without a pause, is cut from its letter by the browser and stays beside it, "´é" for "é"; nothing is lost.
//
// The note never outlives the change: the new document removes it as it becomes the window, with the keyboard or without; the old one does if the change doesn't
// come about; and one whose document isn't beside this one any more counts for nothing and is removed where it is found. For the app's own parts only.

const NOTE = "moss.typing";
/** Between the window's root (apps/desktop/src/core/root.ts) and the new frame. The root: the change is made, the keyboard stays elsewhere; or: take the keyboard,
 *  the change waits for you. The frame: not yet (a person types on, or a letter is being put together); now, give it to me; I have it (or there is no field to
 *  give it to). The root again: it is yours. */
export const HERE = "moss:here", KEYBOARD = "moss:keyboard", WAIT = "moss:wait", NOW = "moss:now", YOURS = "moss:yours", TAKEN = "moss:taken";
/** No letter for this long is a pause. */
const PAUSE_MS = 600;
/** Somebody who types on without one: after this long the change is made just after a letter, one that came this short a while ago. */
const NO_PAUSE_MS = 3_000, JUST_MS = 20;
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
  /** When the last letter came; when the document was let go, before any. */
  at: number;
  /** Letters are being put together (an input method): the document must not change under them. */
  composing?: true;
}

/** What a document that is being replaced shows the one that replaces it, both of the same origin in one window: its id, and what its parts hold (`carried.ts`). */
interface Leaving { __mossLeaving?: string; __mossCarried?: Map<string, () => unknown> }
const here = globalThis as Leaving;

/** Whether this document is being replaced: the core hears it no more. */
export const isLeaving = (): boolean => here.__mossLeaving !== undefined;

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

/** Whether the words typed in this field go over to the document that replaces its own. */
export const goesOnTyping = (el: Element): boolean => goesOn(el);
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
/** The field a letter is being put together in: a document that is let go in the middle of one has to know. */
let putting: EventTarget | null = null;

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
  let composing = putting === field, over = false, begun = false;
  let at = 0;
  const since = Date.now();
  const write = (): void => {
    // Gone: the new document has it all.
    if (over || (begun && noteOf(self) === undefined)) return;
    begun = true;
    const note: Typing = {
      doc: self, name, value: field.value, start: field.selectionStart, end: field.selectionEnd, dir: field.selectionDirection, scroll: field.scrollTop, at: at || since,
      ...(composing ? { composing: true as const } : {}),
    };
    try { globalThis.sessionStorage?.setItem(NOTE, JSON.stringify(note)); } catch { /* no storage: the new document has the words as they were */ }
  };
  const end = (): void => { over = true; dropNote(); };
  field.addEventListener("input", () => { at = Date.now(); write(); });
  for (const type of ["keyup", "select", "scroll"]) field.addEventListener(type, write);
  document.addEventListener("selectionchange", write);
  field.addEventListener("compositionstart", () => { composing = true; write(); });
  // A letter ends with the focus, too: no word of its end comes then.
  for (const type of ["compositionend", "blur"]) field.addEventListener(type, () => { composing = false; write(); });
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
  const giveUp = (): void => {
    if (composing || Date.now() - at < PAUSE_MS) return void setTimeout(giveUp, 1_000);
    end();
    document.body.inert = true;
  };
  setTimeout(giveUp, GIVEN_UP_MS);
  if (active !== field && document.hasFocus()) field.focus({ preventScroll: true });
  write();
}

/** The new document's side: `focus` is told the field that is to have the focus once this document has the keyboard. */
export function follow(focus: (el: HTMLElement) => void): { /** False while the person puts letters together in the old document. */ ready(): boolean; /** This is the window now. */ arrived(keyboard: boolean): void } {
  document.addEventListener("compositionstart", (e) => { putting = e.target; }, true);
  document.addEventListener("compositionend", () => { putting = null; }, true);
  let from: string | undefined;
  let over = false;
  /** The root was told to move the focus here. */
  let coming = false;
  // The root's inert iframe alone doesn't prevent a focus() inside this document. A box that takes focus as it
  // mounts can finish the hand-over between beforeinput and input in the old box, consuming the note one edit early.
  // Hold focus here, before the first render, until the root gives us the keyboard or says it stays elsewhere.
  let held: HTMLElement | undefined;
  const pending = () => {
    from ??= leavingDoc()?.__mossLeaving;
    const n = noteOf(from);
    if (n !== undefined && !document.body.inert) {
      held = document.body;
      held.inert = true;
    }
    return n;
  };
  if (pending() === undefined) dropNote();
  /** Puts what the old document's field holds now into the same field here. */
  const take = (n: Typing | undefined): HTMLTextAreaElement | undefined => {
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
  const say = (word: string) => window.parent.postMessage(word, "*");
  const arrived = (keyboard: boolean): void => {
    if (over) return;
    over = true;
    if (held !== undefined) held.inert = false;
    from ??= leavingDoc()?.__mossLeaving;
    const n = noteOf(from);
    // The focus first: what comes while the last letter is drawn goes to a field that has it.
    if (keyboard && n !== undefined) named(n.name)?.focus({ preventScroll: true });
    const el = take(noteOf(from));
    if (noteOf(from) !== undefined) dropNote();
    if (keyboard) el?.focus({ preventScroll: true });
    if (coming) say(TAKEN);
  };
  /** Asked to take the keyboard: again and again until the moment is right (the root gives up when it hears nothing for a second). */
  const takeOver = (since = Date.now(), told = 0): void => {
    if (over || coming) return;
    const n = pending(), there = n === undefined ? undefined : named(n.name);
    if (n === undefined || there === undefined) { arrived(false); return say(TAKEN); }
    const now = Date.now(), paused = now - n.at > PAUSE_MS;
    if (n.composing !== true) {
      // Just after a letter the next is farthest away: one sent in the very instant the focus moves can still miss both. From then on nothing is drawn here
      // before the change, so that letter is heard of at once.
      const between = now - since > NO_PAUSE_MS && now - n.at < JUST_MS;
      if ((paused && there.value === n.value) || between) { coming = true; return say(NOW); }
      if (paused || now - since <= NO_PAUSE_MS) take(n);
    }
    if (Date.now() - told > 200) { told = Date.now(); say(WAIT); }
    setTimeout(() => takeOver(since, told), 4);
  };
  window.addEventListener("message", (e) => {
    if (e.source !== globalThis.window?.parent) return;
    if (e.data === HERE) arrived(false);
    if (e.data === KEYBOARD) takeOver();
    if (e.data === YOURS) arrived(true);
  });
  // While letters are being put together over there, nothing is moved here.
  const ready = () => {
    if (over) return true;
    const n = pending();
    if (n?.composing === true) return false;
    take(n);
    return true;
  };
  return { ready, arrived };
}

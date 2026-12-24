// A window that loads again under somebody who is typing (the SDK's hand-over.ts): the field they are in goes on in the old document, and the new one has their
// words, their cursor and their selection. One page plays both documents here; `beside` is what the new one finds next to it.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, beforeEach, expect, test } from "bun:test";

GlobalRegistrator.register();
const { follow, freeFocus, GIVEN_UP_MS, holdFocus, HERE, KEYBOARD, leave, leavingDoc, TAKEN } = await import("../../../packages/plugin-sdk/src/ui/hand-over");
const realParent = Object.getOwnPropertyDescriptor(window, "parent");
afterAll(async () => {
  if (realParent !== undefined) Object.defineProperty(window, "parent", realParent);
  await GlobalRegistrator.unregister();
});

const PAGE = (words = "") => `<div><button>Send</button><div><textarea data-moss-types-on="message:s1">${words}</textarea><button>Add</button></div></div><aside><textarea data-moss-types-on="message:s2">other</textarea></aside>`;
const $ = <T extends Element>(q: string) => document.querySelector<T>(q)!;
const box = () => $<HTMLTextAreaElement>("textarea");
const NOTE = "moss.typing";
const note = () => JSON.parse(sessionStorage.getItem(NOTE) ?? "null") as { name: string; value: string; start: number; end: number } | null;
const key = (k: string, more: KeyboardEventInit = {}) => { const e = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...more }); box().dispatchEvent(e); return e.defaultPrevented; };
/** As an input does it: at the cursor, over what is selected. */
const type = (text: string) => { const f = box(), at = f.selectionStart; f.value = f.value.slice(0, at) + text + f.value.slice(f.selectionEnd); f.setSelectionRange(at + text.length, at + text.length); f.dispatchEvent(new Event("input", { bubbles: true })); };
/** The documents beside this one, in the window's root. */
const beside = (...docs: object[]) => { Object.defineProperty(window, "parent", { configurable: true, value: Object.assign({ length: docs.length, postMessage: (m: unknown) => answers.push(m) }, docs) }); };
/** What the new document answers the root. */
let answers: unknown[] = [];
const word = (data: string, source: unknown = window.parent) => { const e = new Event("message"); Object.assign(e, { data, source }); window.dispatchEvent(e); };
/** The new document in the old one's place: its part read the words before the last ones came. */
const anew = () => { document.body.innerHTML = PAGE("Half a sen"); return box(); };
const forget = () => { delete (globalThis as { __mossLeaving?: string }).__mossLeaving; document.body.inert = false; };
let n = 0, from = "";
beforeEach(() => { freeFocus(); answers = []; sessionStorage.clear(); forget(); document.body.innerHTML = PAGE("Half a sen"); from = `old-${++n}`; beside({ __mossLeaving: from }); });

test("typed during the change, with an emoji and a composed letter: in order, exactly once, the cursor in the middle; then the note is gone", async () => {
  box().focus();
  box().setSelectionRange(4, 4);
  leave(from);
  // Only the field is alive.
  expect([...document.querySelectorAll<HTMLElement>("button")].map((b) => b.inert)).toEqual([true, true]);
  expect([$<HTMLElement>("aside").inert, box().closest("[inert]") === null && !box().inert]).toEqual([true, true]);
  type("1");
  type("🙂");
  box().dispatchEvent(new Event("compositionstart"));
  type("é");
  box().dispatchEvent(new Event("compositionend"));
  type("2");
  const now = anew(), heard: string[] = [];
  now.addEventListener("input", () => heard.push(now.value));
  const focused: Element[] = [];
  const f = follow((el) => focused.push(el));
  expect(f.ready()).toBe(true);
  expect([now.value, now.selectionStart, now.selectionEnd, document.activeElement === now]).toEqual(["Half1🙂é2 a sen", 9, 9, false]);
  // Asked to take the keyboard in the middle of the typing: not between two letters, one may be on its way to the old field, but just after the next.
  word(KEYBOARD, {});
  word(KEYBOARD);
  await Bun.sleep(60);
  expect([document.activeElement === now, answers]).toEqual([false, []]);
  sessionStorage.setItem(NOTE, JSON.stringify({ ...note(), value: "Half1🙂é23 a sen", start: 10, end: 10, at: Date.now() }));
  await Bun.sleep(60);
  expect(answers).toEqual([TAKEN]);
  expect([now.value, now.selectionStart, document.activeElement === now, focused.at(-1) === now, note()]).toEqual(["Half1🙂é23 a sen", 10, true, true, null]);
  expect(heard).toEqual(["Half1🙂é2 a sen", "Half1🙂é23 a sen"]);
  // Nothing comes a second time.
  now.value = "";
  word(KEYBOARD);
  f.arrived(true);
  expect(now.value).toBe("");
});

test("the keyboard is taken at once in a pause, and never while a letter is being put together", async () => {
  box().focus();
  leave(from);
  const now = anew();
  follow(() => undefined);
  const put = (more: object) => sessionStorage.setItem(NOTE, JSON.stringify({ ...note(), ...more }));
  put({ composing: true, value: "Half a sen´", at: Date.now() - 5_000 });
  word(KEYBOARD);
  await Bun.sleep(60);
  expect([now.value, answers]).toEqual(["Half a sen", []]);
  put({ composing: undefined, value: "Half a sené" });
  await Bun.sleep(60);
  expect([now.value, document.activeElement === now, answers, note()]).toEqual(["Half a sené", true, [TAKEN], null]);
});

test("in a window not seen yet nothing takes the keyboard; the box typed in has it at the change, or, with nobody typing, what asked last once the window has the keyboard", async () => {
  box().focus();
  leave(from);
  const now = anew(), wanted: Element[] = [];
  const f = follow((el) => wanted.push(el));
  holdFocus();
  $<HTMLElement>("button").focus();
  expect(document.activeElement === $("button")).toBe(false);
  word(KEYBOARD);
  await Bun.sleep(30);
  expect([document.activeElement === now, answers]).toEqual([true, [TAKEN]]);
  $<HTMLElement>("button").focus();
  expect(document.activeElement === $("button")).toBe(true);
  // Nobody typing.
  $<HTMLElement>("button").blur();
  beside({});
  const g = follow((el) => wanted.push(el));
  holdFocus();
  $<HTMLElement>("aside textarea").focus();
  g.arrived(true);
  expect([document.activeElement === document.body, wanted.at(-1) === $("aside textarea"), freeFocus()]).toEqual([true, true, undefined]);
  expect(f.ready()).toBe(true);
});

test("with nobody typing there is nothing to take: the root hears so at once", () => {
  document.body.innerHTML = `<button>x</button>`;
  follow(() => undefined);
  word(KEYBOARD);
  expect(answers).toEqual([TAKEN]);
});

test("a selection stays one", () => {
  box().focus();
  box().setSelectionRange(5, 6, "backward");
  leave(from);
  const now = anew();
  follow(() => undefined).arrived(true);
  expect([now.selectionStart, now.selectionEnd, now.selectionDirection]).toEqual([5, 6, "backward"]);
});

test("Enter doesn't send in the old document and doesn't look like it: the words stand in the new box, the cursor behind them; Tab and Escape do nothing, a new line and letters do", () => {
  box().focus();
  let reached = 0;
  document.addEventListener("keydown", () => reached++);
  leave(from);
  type("tence");
  expect([key("Enter"), key("Tab"), key("Escape"), reached]).toEqual([true, true, true, 0]);
  expect([key("Enter", { shiftKey: true }), key("a"), reached]).toEqual([false, false, 2]);
  expect(box().value).toBe("Half a sentence");
  const now = anew();
  follow(() => undefined).arrived(true);
  expect([now.value, now.selectionStart, document.activeElement === now]).toEqual(["Half a sentence", 15, true]);
});

test("the change waits while letters are being put together", () => {
  box().focus();
  leave(from);
  const f = follow(() => undefined);
  box().dispatchEvent(new Event("compositionstart"));
  expect(f.ready()).toBe(false);
  box().dispatchEvent(new Event("compositionend"));
  expect(f.ready()).toBe(true);
});

test("without the keyboard (the person is in one of the core's cards) the words come, the focus stays, and the note is gone", () => {
  box().focus();
  leave(from);
  type("x");
  const now = anew(), focused: Element[] = [];
  follow((el) => focused.push(el));
  word(HERE);
  expect([now.value, document.activeElement === now, focused.at(-1) === now, note()]).toEqual(["Half a senx", false, true, null]);
});

test("a change that doesn't come about leaves no note, and the field takes no more words", () => {
  const real = globalThis.setTimeout, waits: [() => void, number][] = [];
  globalThis.setTimeout = ((fn: () => void, ms: number) => { waits.push([fn, ms]); return 0; }) as never;
  try {
    box().focus();
    leave(from);
  } finally { globalThis.setTimeout = real; }
  expect([note()?.name, waits.map((w) => w[1])]).toEqual(["message:s1", [GIVEN_UP_MS]]);
  waits[0]![0]();
  type("x");
  expect([note(), document.body.inert]).toEqual([null, true]);
});

test("a note whose document isn't beside this one counts for nothing and is removed; one for another box is never put into this one", () => {
  const left = JSON.stringify({ doc: "long gone", name: "message:s1", value: "old words", start: 0, end: 0, dir: "none", scroll: 0 });
  for (const docs of [[], [{}], [{ __mossLeaving: from }]]) {
    beside(...docs);
    sessionStorage.setItem(NOTE, left);
    const f = follow(() => undefined);
    expect(note()).toBeNull();
    f.arrived(true);
    expect(box().value).toBe("Half a sen");
  }
  sessionStorage.setItem(NOTE, JSON.stringify({ ...JSON.parse(left), doc: from, name: "message:s3" }));
  follow(() => undefined).arrived(true);
  expect([[...document.querySelectorAll("textarea")].map((t) => t.value), note()]).toEqual([["Half a sen", "other"], null]);
});

test("with the focus anywhere else the whole old document is inert and nothing is noted: a button, a secret's field, a box that doesn't ask to go on", () => {
  for (const html of [`<button>x</button>`, `<input type="password" value="dummy">`, `<textarea>{"key":"dummy"}</textarea>`]) {
    forget();
    document.body.innerHTML = html;
    (document.body.firstElementChild as HTMLElement).focus();
    leave(from);
    expect([document.body.inert, note()]).toEqual([true, null]);
  }
});

test("a card pressed while a sentence stands in the box: the box they were last in goes on; from any other element it doesn't", () => {
  box().focus();
  box().setSelectionRange(2, 4);
  $("aside").innerHTML = `<button data-moss-sealed="button:ok">OK</button><button>Other</button>`;
  $<HTMLElement>("[data-moss-sealed]").focus();
  leave(from, box());
  expect([note()?.name, note()?.start, note()?.end]).toEqual(["message:s1", 2, 4]);
  forget();
  sessionStorage.clear();
  document.body.innerHTML = PAGE("Half a sen");
  $<HTMLElement>("button").focus();
  leave(from, box());
  expect([document.body.inert, note()]).toEqual([true, null]);
});

test("pressed beside the field, the person has left it: the new document takes no focus", () => {
  box().focus();
  leave(from);
  document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  type("x");
  let focused = false;
  follow(() => { focused = true; }).ready();
  expect([focused, note()]).toEqual([false, null]);
});

test("the document that leaves is found among the window's frames, past those of another origin", () => {
  const old = { __mossLeaving: from };
  const other = {};
  Object.defineProperty(other, "__mossLeaving", { get: () => { throw new Error("another origin's"); } });
  beside(other, {}, old);
  expect(leavingDoc() === old).toBe(true);
  beside(other, {});
  expect(leavingDoc()).toBeUndefined();
});

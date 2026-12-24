// A window that loads again under somebody who is typing (the SDK's hand-over.ts): the field they are in goes on in the old document, and the new one has their
// words, their cursor and their selection. One document plays both here: what the old one wrote is read by another id.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, beforeEach, expect, test } from "bun:test";

GlobalRegistrator.register();
const { carriedTo, carry, follow, KEYBOARD, leave } = await import("../../../packages/plugin-sdk/src/ui/hand-over");
afterAll(async () => { await GlobalRegistrator.unregister(); });

const PAGE = (words = "") => `<div><button>Send</button><div><textarea data-moss-types-on="message:s1">${words}</textarea><button>Add</button></div></div><aside><textarea data-moss-types-on="message:s2">other</textarea></aside>`;
const $ = <T extends Element>(q: string) => document.querySelector<T>(q)!;
const key = (k: string, more: KeyboardEventInit = {}) => { const e = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...more }); $("textarea").dispatchEvent(e); return e.defaultPrevented; };
let n = 0;
/** The old document's id, and the new one's. */
let from = "", to = "";
beforeEach(() => { sessionStorage.clear(); delete (globalThis as { __mossLeaving?: true }).__mossLeaving; document.body.inert = false; document.body.innerHTML = PAGE("Half a sen"); from = `old-${++n}`; to = `new-${n}`; });

test("what is typed in the old document stands in the new one's field, with the cursor and the selection, and that field gets the focus", () => {
  const field = $<HTMLTextAreaElement>("textarea");
  field.focus();
  leave(from);
  // Only the field is alive.
  expect([...document.querySelectorAll<HTMLElement>("button")].map((b) => b.inert)).toEqual([true, true]);
  expect([$<HTMLElement>("aside").inert, field.closest("[inert]") === null && !field.inert]).toEqual([true, true]);
  field.value = "Half a sentence";
  field.setSelectionRange(5, 6, "backward");
  field.dispatchEvent(new Event("input", { bubbles: true }));
  // The new document, whose part read the words before the last ones came.
  document.body.innerHTML = PAGE("Half a sen");
  const now = $<HTMLTextAreaElement>("textarea"), heard: string[] = [], focused: Element[] = [];
  now.addEventListener("input", () => heard.push(now.value));
  const f = follow(to, (el) => focused.push(el));
  expect(f.ready()).toBe(true);
  expect([now.value, now.selectionStart, now.selectionEnd, heard]).toEqual(["Half a sentence", 5, 6, ["Half a sentence"]]);
  f.arrived();
  expect([focused.at(-1) === now, sessionStorage.length]).toEqual([true, 0]);
  // Later returns of the keyboard find nothing to put in.
  now.value = "";
  f.arrived();
  expect(now.value).toBe("");
});

test("sending, leaving the field and closing do nothing in the old document; a new line and letters do", () => {
  $<HTMLTextAreaElement>("textarea").focus();
  leave(from);
  expect([key("Enter"), key("Tab"), key("Escape"), key("Enter", { shiftKey: true }), key("a")]).toEqual([true, true, true, false, false]);
});

test("the root's word that the keyboard is here puts the focus into the field, with the last letters; the same word from anyone else does nothing", () => {
  $<HTMLTextAreaElement>("textarea").focus();
  leave(from);
  follow(to, () => undefined);
  document.body.innerHTML = PAGE("Half a sen");
  const now = $<HTMLTextAreaElement>("textarea");
  sessionStorage.setItem("moss.typing", JSON.stringify({ ...JSON.parse(sessionStorage.getItem("moss.typing")!), value: "Half a sent", start: 11, end: 11 }));
  const word = (source: unknown) => { const e = new Event("message"); Object.assign(e, { data: KEYBOARD, source }); window.dispatchEvent(e); };
  word({});
  expect([now.value, document.activeElement === now]).toEqual(["Half a sen", false]);
  word(window.parent);
  expect([now.value, now.selectionStart, document.activeElement === now, sessionStorage.length]).toEqual(["Half a sent", 11, true, 0]);
});

test("the change waits while letters are being put together", () => {
  const field = $<HTMLTextAreaElement>("textarea");
  field.focus();
  leave(from);
  const f = follow(to, () => undefined);
  field.dispatchEvent(new Event("compositionstart"));
  expect(f.ready()).toBe(false);
  field.dispatchEvent(new Event("compositionend"));
  expect(f.ready()).toBe(true);
});

test("with the focus anywhere else the whole old document is inert and nothing is noted: a button, a secret's field, a box that doesn't ask to go on", () => {
  for (const [n, html] of [`<button>x</button>`, `<input type="password" value="dummy">`, `<textarea>{"key":"dummy"}</textarea>`].entries()) {
    delete (globalThis as { __mossLeaving?: true }).__mossLeaving;
    document.body.inert = false;
    document.body.innerHTML = html;
    (document.body.firstElementChild as HTMLElement).focus();
    leave(`${from}-${n}`);
    expect([document.body.inert, sessionStorage.length]).toEqual([true, 0]);
  }
});

test("a card pressed while a sentence stands in the box: the box they were last in goes on; from any other element it doesn't", () => {
  const field = $<HTMLTextAreaElement>("textarea");
  field.focus();
  field.setSelectionRange(2, 4);
  $("aside").innerHTML = `<button data-moss-sealed="button:ok">OK</button><button>Other</button>`;
  $<HTMLElement>("[data-moss-sealed]").focus();
  leave(from, field);
  const note = JSON.parse(sessionStorage.getItem("moss.typing")!) as { name: string; start: number; end: number };
  expect([note.name, note.start, note.end]).toEqual(["message:s1", 2, 4]);
  delete (globalThis as { __mossLeaving?: true }).__mossLeaving;
  sessionStorage.clear();
  document.body.innerHTML = PAGE("Half a sen");
  $<HTMLElement>("button").focus();
  leave(from, $("textarea"));
  expect([document.body.inert, sessionStorage.length]).toEqual([true, 0]);
});

test("pressed beside the field, the person has left it: the new document takes no focus", () => {
  $<HTMLTextAreaElement>("textarea").focus();
  leave(from);
  document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  let focused = false;
  follow(to, () => { focused = true; }).ready();
  expect([focused, sessionStorage.length]).toEqual([false, 0]);
});

test("a part gets what it held in the document that leaves, a copy of its own, and nothing from any other", () => {
  const data = new Uint8Array([1, 2, 3]);
  const other = { __mossCarried: new Map([["p:files", () => [{ name: "a.png", data }]]]) } as { __mossLeaving?: true; __mossCarried: Map<string, () => unknown> };
  const real = Object.getOwnPropertyDescriptor(window, "parent");
  Object.defineProperty(window, "parent", { configurable: true, value: { length: 2, get 0() { throw new Error("another origin's"); }, 1: other } });
  try {
    expect(carriedTo("p:files")).toBeUndefined();
    other.__mossLeaving = true;
    const came = carriedTo<{ name: string; data: Uint8Array }[]>("p:files")!;
    expect([came[0]!.name, [...came[0]!.data], came[0]!.data === data, carriedTo("p:other")]).toEqual(["a.png", [1, 2, 3], false, undefined]);
  } finally {
    if (real !== undefined) Object.defineProperty(window, "parent", real);
  }
  const stop = carry("p:x", () => 1);
  const held = (globalThis as { __mossCarried?: Map<string, unknown> }).__mossCarried!;
  expect(held.has("p:x")).toBe(true);
  stop();
  expect(held.has("p:x")).toBe(false);
});

import { expect, test } from "bun:test";
import { followAppearance, ownAppearance } from "../../vendor/craft/own-appearance";

const settle = () => new Promise((r) => setTimeout(r, 12));

function stand() {
  const listeners = new Set<() => void>();
  const asked: unknown[] = [];
  const editor = {
    status: "loading",
    refuse: 0,
    asked,
    onChange(fn: () => void) { listeners.add(fn); return () => listeners.delete(fn); },
    call: async (_: "execute", args: unknown[]) => { asked.push(args); if (editor.refuse-- > 0) throw new Error("not now"); },
    is(status: string) { editor.status = status; for (const fn of listeners) fn(); },
  };
  const scheme = new EventTarget();
  const doc = Object.assign(new EventTarget(), { hidden: false, defaultView: { matchMedia: () => scheme } });
  return { editor, doc, scheme, follow: (id: string) => followAppearance(id, editor, doc as unknown as Document, 2, 2) };
}

test("an editor takes MOSS's appearance once it is ready, and each change while it is open", async () => {
  const { editor, follow } = stand();
  const f = follow("wordcraft");
  f.set("dark");
  await settle();
  expect(editor.asked).toEqual([]);
  editor.is("ready");
  await settle();
  expect(editor.asked).toEqual([["ui.dark", { value: true }]]);
  editor.is("ready");
  f.set("light");
  await settle();
  expect(editor.asked).toEqual([["ui.dark", { value: true }], ["ui.dark", { value: false }]]);
  f.stop();
  f.set("dark");
  await settle();
  expect(editor.asked).toHaveLength(2);
});

test("Slides is asked again once the browser's own light or dark has changed too", async () => {
  const { editor, scheme, follow } = stand();
  const f = follow("deckcraft");
  f.set("light");
  editor.is("ready");
  await settle();
  f.set("dark");
  await settle();
  scheme.dispatchEvent(new Event("change"));
  await settle();
  expect(editor.asked).toEqual([["view.dark", { on: false }], ["view.dark", { on: true }], ["view.dark", { on: true }]]);
  f.stop();
  scheme.dispatchEvent(new Event("change"));
  await settle();
  expect(editor.asked).toHaveLength(3);
});

test("an editor that can't take it is asked again, and one that started again too", async () => {
  const { editor, follow } = stand();
  editor.refuse = 2;
  const f = follow("filmcraft");
  f.set("light");
  editor.is("ready");
  await settle();
  await settle();
  expect(editor.asked).toEqual(Array(3).fill(["view.theme.light", {}]));
  editor.is("loading");
  editor.is("ready");
  await settle();
  expect(editor.asked).toHaveLength(4);
  f.stop();
});

test("a hidden panel's editor is dressed when it shows", async () => {
  const { editor, doc, follow } = stand();
  doc.hidden = true;
  const f = follow("wordcraft");
  f.set("dark");
  editor.is("ready");
  await settle();
  expect(editor.asked).toEqual([]);
  doc.hidden = false;
  doc.dispatchEvent(new Event("visibilitychange"));
  await settle();
  expect(editor.asked).toEqual([["ui.dark", { value: true }]]);
  f.stop();
});

test("an editor told MOSS's whole theme is asked for nothing", () => {
  for (const id of ["gridcraft", "figcraft", "vectorcraft", "pdfcraft", "lightcraft"]) expect(ownAppearance(id, "dark")).toBeUndefined();
});

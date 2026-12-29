// A file's tab closed with changes the person discards (window/FileTabs.tsx, editor/Deck.tsx): its editor is told first, so that its copy of them goes too.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, expect, test } from "bun:test";

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });
const { act, cleanup, render } = await import("@testing-library/react");
const { createElement: h } = await import("react");
const { sentFile, useFileTabs } = await import("../src/window/FileTabs");
const { Catalogue, EditorDeck } = await import("../src/window/editor/Deck");
const { sample } = await import("./editor-sample");
type Tabs = import("../src/window/FileTabs").Tabs;

afterEach(cleanup);

async function opened() {
  let tabs!: Tabs;
  (window as unknown as { moss: unknown }).moss = { editorOpen: async () => "moss-editor://one/", editorClose: () => {} };
  const asked: string[] = [];
  window.confirm = (text?: string) => { asked.push(String(text)); return true; };
  function Page() { tabs = useFileTabs(); return h(Catalogue.Provider, { value: sample }, h(EditorDeck, { tabs })); }
  const r = render(h(Page));
  await act(async () => tabs.open({ ...sentFile("luna", { name: "Plan.docx", kind: "file" }), key: "one", draft: true }));
  await act(async () => { await Bun.sleep(5); });
  const told: unknown[] = [], frame = r.container.querySelector("iframe")!;
  Object.defineProperty(frame, "contentWindow", { value: { postMessage: (m: unknown, to: string) => told.push([m, to]) } });
  return { tabs: () => tabs, told, asked, frame: () => r.container.querySelector("iframe") };
}

test("the editor hears that its changes are discarded, and the tab is gone once it holds nothing", async () => {
  const w = await opened();
  act(() => w.tabs().held("one", true));
  act(() => w.tabs().close("one"));
  expect([w.asked.length, w.told, w.frame() !== null]).toEqual([1, [[{ closing: true }, "moss-editor://one"]], true]);
  act(() => w.tabs().held("one", false));
  expect([w.frame(), w.tabs().files]).toEqual([null, []]);
});

test("one that never answers is closed all the same, and one without changes at once", async () => {
  const w = await opened();
  act(() => w.tabs().held("one", true));
  act(() => w.tabs().close("one"));
  await act(async () => { await Bun.sleep(1_050); });
  expect(w.tabs().files).toEqual([]);
  cleanup();
  const x = await opened();
  act(() => x.tabs().close("one"));
  expect([x.asked, x.told, x.tabs().files]).toEqual([[], [], []]);
});

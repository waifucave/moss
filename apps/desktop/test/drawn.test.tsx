// When a document says that it has drawn all it shows first (`useDrawing`): once, and only when no spot, no plugin's frame and no part of it waits any more.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, expect, test } from "bun:test";
import type { LayerBridge, LayerMessage, SpotView } from "@waifucave/moss-plugin-sdk/ui/bridge";

GlobalRegistrator.register({ settings: { navigation: { disableChildFrameNavigation: true } } });
process.env.RTL_SKIP_AUTO_CLEANUP = "true";
const { act, cleanup, render } = await import("@testing-library/react");
const ui = await import("@waifucave/moss-plugin-sdk/ui");
const { createElement: h, useState } = await import("react");
afterAll(async () => {
  cleanup();
  await GlobalRegistrator.unregister();
});

test("a document says it has drawn once its spots are answered, a plugin's frame has its size and its parts have read what they show, and says it once", async () => {
  const context = { os: "macos" as const, material: "vibrancy" as const, safeMode: false, window: { narrow: false } };
  const listeners = new Set<(m: LayerMessage) => void>();
  let answer: (v: SpotView) => void = () => undefined, drawn = 0;
  const bridge = new Proxy({ token: "t", resolve: () => new Promise<SpotView>((r) => { answer = r; }), onMessage: (l: (m: LayerMessage) => void) => { listeners.add(l); return () => listeners.delete(l); }, reportDrawn: () => { drawn++; } } as Record<string, unknown>,
    { get: (t, k: string) => (k in t ? t[k] : () => undefined) }) as unknown as LayerBridge;
  let read: (b: boolean) => void = () => undefined;
  const Page = () => {
    const [waits, set] = useState(true);
    read = (done) => set(!done);
    ui.useDrawing(waits);
    return h(ui.Spot, { name: "main" });
  };
  ui.configureLayer({ bridge, modules: { p: { Page } }, sleepAfterMs: 60_000 });
  render(h(ui.LayerRoot, { info: { mount: "m1", pluginId: "p", entryId: "page", component: "Page", spot: "app.root", props: {}, tokens: {}, context, css: [] } }));
  /** Twice: what the first changes is drawn as it ends, and the word comes a moment after. */
  const pass = async (fn: () => void = () => undefined) => { for (const f of [fn, () => undefined]) await act(async () => { f(); await new Promise((r) => setTimeout(r, 400)); }); };
  await pass();
  expect(drawn).toBe(0);
  await pass(() => read(true));
  expect(drawn).toBe(0);
  await pass(() => answer({ spot: "main", shape: "keyed", items: [{ kind: "frame", mount: "f1", ref: "x#page", pluginId: "x", entryId: "page", url: "moss-plugin://x/?mount=t2", layer: "x" }], hidden: false, conflict: false } as unknown as SpotView));
  expect(drawn).toBe(0);
  await pass(() => { for (const l of listeners) l({ type: "child-size", child: "f1", height: 300 }); });
  expect(drawn).toBe(1);
  await pass(() => read(false));
  await pass(() => read(true));
  expect(drawn).toBe(1);
});

test("between two of a part's reads nothing waits for a moment: the word on its way from before is not said then, only once nothing has waited since", async () => {
  // (A window that isn't on the screen gets no animation frame: the word comes a moment later by the clock.)
  const frames = globalThis.requestAnimationFrame;
  Object.assign(globalThis, { requestAnimationFrame: () => 0 });
  try {
    let drawn = 0, waits: (b: boolean) => void = () => undefined;
    const bridge = new Proxy({ token: "t", onMessage: () => () => undefined, reportDrawn: () => { drawn++; } } as Record<string, unknown>, { get: (t, k: string) => (k in t ? t[k] : () => undefined) }) as unknown as LayerBridge;
    const Page = () => { const [on, set] = useState(false); waits = set; ui.useDrawing(on); return h("p", null, "page"); };
    ui.configureLayer({ bridge, modules: { p: { Page } }, sleepAfterMs: 60_000 });
    render(h(ui.LayerRoot, { info: { mount: "between", pluginId: "p", entryId: "page", component: "Page", spot: "app.root", props: {}, tokens: {}, context: { os: "macos", material: "vibrancy", safeMode: false, window: { narrow: false } }, css: [] } }));
    const after = async (ms: number, on?: boolean) => act(async () => { await new Promise((r) => setTimeout(r, ms)); if (on !== undefined) waits(on); });
    // Read once, and again: the pause between them is shorter than the word takes from its end on.
    await after(100, true);
    await after(100, false);
    await after(200, true);
    await after(300);
    expect(drawn).toBe(0);
    await after(0, false);
    await after(700);
    expect(drawn).toBe(1);
  } finally { Object.assign(globalThis, { requestAnimationFrame: frames }); }
}, 15_000);

test("a layer set up after another in the same process says its own word: what the first one said, or still waits for, is not its", async () => {
  const words: string[] = [];
  const layer = (name: string) => {
    const bridge = new Proxy({ token: name, onMessage: () => () => undefined, reportDrawn: () => { words.push(name); } } as Record<string, unknown>, { get: (t, k: string) => (k in t ? t[k] : () => undefined) }) as unknown as LayerBridge;
    const Page = () => { ui.useDrawing(name === "waits"); return h("p", null, name); };
    ui.configureLayer({ bridge, modules: { p: { Page } }, sleepAfterMs: 60_000 });
    render(h(ui.LayerRoot, { info: { mount: name, pluginId: "p", entryId: "page", component: "Page", spot: "app.root", props: {}, tokens: {}, context: { os: "macos", material: "vibrancy", safeMode: false, window: { narrow: false } }, css: [] } }));
  };
  const said = async (n: number) => { for (const end = Date.now() + 10_000; words.length < n && Date.now() < end; ) await new Promise((r) => setTimeout(r, 20)); };
  layer("first");
  await said(1);
  layer("waits");
  layer("third");
  await said(2);
  expect(words).toEqual(["first", "third"]);
}, 25_000);

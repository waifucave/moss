// `useSpotEntries` when an answer is late or fails (a panel a plugin adds after the window loaded): a read that failed because the
// document was loading again is asked again, and an older answer never writes over a newer one. A fake bridge stands in for the
// main process; the retry timers are held so no row waits a real second.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, describe, expect, test } from "bun:test";
import type { LayerBridge, LayerMessage, SpotEntryView, SpotView } from "@waifucave/moss-plugin-sdk/ui/bridge";

GlobalRegistrator.register({ settings: { navigation: { disableChildFrameNavigation: true } } });
process.env.RTL_SKIP_AUTO_CLEANUP = "true";
const { act, cleanup, render } = await import("@testing-library/react");
const ui = await import("@waifucave/moss-plugin-sdk/ui");
const { createElement: h, useState } = await import("react");

afterAll(async () => {
  cleanup();
  await GlobalRegistrator.unregister();
});

const CTX = { os: "macos" as const, material: "vibrancy" as const, safeMode: false, window: { narrow: false } };
const entry = (ref: string): SpotEntryView => ({ ref, id: ref.split("#")[1]!, pluginId: ref.split("#")[0]!, pluginName: ref, bundled: false, key: ref.split("#")[1]!, fields: { title: ref } });
/** The words the main process gives a read made while the window's document is loading again (runtime.ts requireDoc / partIn). */
const UNBOUND = "Error invoking remote method 'moss:entries': LayerError: this document isn't bound to a mount";
const SCHEDULE = [1000, 2000, 4000, 8000, 16000, 30000];

type Read = { args: unknown[]; resolve: (e: readonly SpotEntryView[]) => void; reject: (e: Error) => void };
const reads: Read[] = [];
const listeners = new Set<(m: LayerMessage) => void>();
type Resolve = { resolve: (v: SpotView) => void; reject: (e: Error) => void };
const resolves: Resolve[] = [];
const released: string[][] = [];
const bridge = new Proxy({ token: "t",
  resolve: () => new Promise<SpotView>((resolve, reject) => resolves.push({ resolve, reject })),
  release: (mounts: string[]) => { released.push([...mounts]); }, onMessage: (l: (m: LayerMessage) => void) => { listeners.add(l); return () => listeners.delete(l); },
  entries: (...args: unknown[]) => new Promise<readonly SpotEntryView[]>((resolve, reject) => reads.push({ args, resolve, reject })) } as Record<string, unknown>, {
  get: (t, k: string) => (k in t ? t[k] : () => undefined),
}) as unknown as LayerBridge;

const seen: { refs: string[]; loaded: boolean } = { refs: [], loaded: false };
let spot: [string, string | undefined, { forSessionKind?: string }] = ["panel", "*", { forSessionKind: "code" }];
const Probe = () => {
  const list = ui.useSpotEntries(...spot);
  seen.refs = list.entries.map((e) => e.ref);
  seen.loaded = list.loaded;
  return h("p", null, "probe");
};
let spotKeyTo: (key: string) => void = () => undefined;
const SpotProbe = () => {
  const [spotKey, set] = useState("sheets");
  spotKeyTo = set;
  return h(ui.Spot, { name: "panel", spotKey });
};
const SmallProbe = () => h(ui.Spot, { name: "composer.action", spotKey: "voice" });
ui.configureLayer({ bridge, modules: { "late-plugin": { Probe, SpotProbe, SmallProbe } }, sleepAfterMs: 30 });
const info = (mount: string, component = "Probe") => ({ mount, pluginId: "late-plugin", entryId: "page", component, spot: "main", props: {}, tokens: {}, context: CTX, css: [] });

function heldTimers() {
  const real = globalThis.setTimeout;
  const realClear = globalThis.clearTimeout;
  const waits: number[] = [];
  const queue = new Map<number, () => void>();
  let next = 1;
  globalThis.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) => {
    if (typeof ms === "number" && SCHEDULE.includes(ms)) {
      waits.push(ms);
      const id = next++;
      queue.set(id, () => fn(...(rest as [])));
      return id as unknown as ReturnType<typeof setTimeout>;
    }
    return real(fn, ms, ...rest);
  }) as unknown as typeof setTimeout;
  globalThis.clearTimeout = ((id?: unknown) => {
    if (typeof id === "number" && queue.has(id)) { queue.delete(id); return; }
    realClear(id as Parameters<typeof clearTimeout>[0]);
  }) as typeof clearTimeout;
  return {
    waits,
    pending: () => queue.size,
    fire: async () => {
      const now = [...queue.values()];
      queue.clear();
      await act(async () => {
        for (const run of now) run();
        await new Promise((r) => real(r, 5));
      });
    },
    restore: () => { globalThis.setTimeout = real; globalThis.clearTimeout = realClear; },
  };
}
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 5)); });
const respot = () => act(async () => { listeners.forEach((l) => l({ type: "respot" })); });
const answer = async (i: number, e: readonly SpotEntryView[]) => { await act(async () => { reads[i]!.resolve(e); await Promise.resolve(); }); };
const refuse = async (i: number, why: string) => { await act(async () => { reads[i]!.reject(new Error(why)); await Promise.resolve(); }); };
function begin(mount: string, s: typeof spot = ["panel", "*", { forSessionKind: "code" }]) {
  cleanup();
  reads.length = 0;
  spot = s;
  return render(h(ui.LayerRoot, { info: info(mount) }));
}

describe("a spot's list after a late contribution", () => {
  test("cause 1: a read that failed after a respot (the document was loading again) is asked again and the late entry shows", async () => {
    const t = heldTimers();
    try {
      const view = begin("m-c1");
      await settle();
      await answer(0, []);
      expect(seen.loaded).toBe(true);
      await respot();
      expect(reads.length).toBe(2);
      await refuse(1, UNBOUND);
      expect(t.pending()).toBe(1);
      await t.fire();
      expect(reads.length).toBe(3);
      await answer(2, [entry("office#sheets")]);
      expect(seen.refs).toEqual(["office#sheets"]);
      expect(t.waits).toEqual([1000]);
      view.unmount();
    } finally { t.restore(); }
  });

  test("the same for any spot, with no key and no session kind (the sidebar's buttons)", async () => {
    const t = heldTimers();
    try {
      const view = begin("m-any", ["sidebar.app", undefined, {}]);
      await settle();
      await refuse(0, "the connection closed");
      await t.fire();
      await answer(1, [entry("office#app")]);
      expect(seen.refs).toEqual(["office#app"]);
      view.unmount();
    } finally { t.restore(); }
  });

  test("the schedule is the SDK's own (1, 2, 4, 8, 16 s, then 30 s), at most 10 asks again, then it stops", async () => {
    const t = heldTimers();
    try {
      const view = begin("m-sched");
      await settle();
      await refuse(0, UNBOUND);
      for (let i = 1; i <= 12 && t.pending() > 0; i++) { await t.fire(); await refuse(i, UNBOUND); }
      expect(t.waits).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000, 30000, 30000]);
      expect(reads.length).toBe(11);
      view.unmount();
    } finally { t.restore(); }
  });

  test("a clear refusal is not asked again", async () => {
    const t = heldTimers();
    try {
      const view = begin("m-refused");
      await settle();
      await refuse(0, "that spot is refused for this plugin");
      expect(t.pending()).toBe(0);
      expect(reads.length).toBe(1);
      expect(seen.loaded).toBe(true);
      view.unmount();
    } finally { t.restore(); }
  });

  test("the wait is taken back when the part unmounts, and when the question changes", async () => {
    const t = heldTimers();
    try {
      const view = begin("m-gone");
      await settle();
      await refuse(0, UNBOUND);
      expect(t.pending()).toBe(1);
      view.unmount();
      expect(t.pending()).toBe(0);
      const second = begin("m-changed");
      await settle();
      await refuse(0, UNBOUND);
      expect(t.pending()).toBe(1);
      spot = ["panel", "*", { forSessionKind: "bot" }];
      second.rerender(h(ui.LayerRoot, { info: info("m-changed") }));
      await settle();
      expect(t.pending()).toBe(0);
      second.unmount();
    } finally { t.restore(); }
  });

  test("cause 4: an older answer that lands after a newer one does not write over it", async () => {
    const view = begin("m-order");
    await settle();
    await respot();
    expect(reads.length).toBe(2);
    await answer(1, [entry("office#sheets")]);
    await answer(0, []);
    expect(seen.refs).toEqual(["office#sheets"]);
    view.unmount();
  });

  test("an older failure after a newer answer neither asks again nor hides the newer list", async () => {
    const t = heldTimers();
    try {
      const view = begin("m-order-fail");
      await settle();
      await respot();
      await answer(1, [entry("office#sheets")]);
      await refuse(0, UNBOUND);
      expect(t.pending()).toBe(0);
      expect(seen.refs).toEqual(["office#sheets"]);
      view.unmount();
    } finally { t.restore(); }
  });

  test("a first read that fails not-ready is not an answer: not loaded while it waits, loaded with the entries when a try answers", async () => {
    const t = heldTimers();
    try {
      const view = begin("m-first");
      await settle();
      await refuse(0, UNBOUND);
      expect(seen).toEqual({ refs: [], loaded: false });
      await t.fire();
      await answer(1, [entry("office#sheets")]);
      expect(seen).toEqual({ refs: ["office#sheets"], loaded: true });
      view.unmount();
    } finally { t.restore(); }
  });

  test("a read after a respot that fails not-ready keeps the old entries and stays loaded while it waits", async () => {
    const t = heldTimers();
    try {
      const view = begin("m-after");
      await settle();
      await answer(0, [entry("old#panel")]);
      await respot();
      await refuse(1, UNBOUND);
      expect(t.pending()).toBe(1);
      expect(seen).toEqual({ refs: ["old#panel"], loaded: true });
      view.unmount();
    } finally { t.restore(); }
  });

  test("a refusal that is not retried reads loaded at once, with the entries it had", async () => {
    const t = heldTimers();
    try {
      const view = begin("m-keep");
      await settle();
      await answer(0, [entry("old#panel")]);
      await respot();
      await refuse(1, "that spot is refused for this plugin");
      expect(seen).toEqual({ refs: ["old#panel"], loaded: true });
      view.unmount();
    } finally { t.restore(); }
  });

  test("when the tries run out, it reads loaded", async () => {
    const t = heldTimers();
    try {
      const view = begin("m-out");
      await settle();
      await refuse(0, UNBOUND);
      for (let i = 1; i <= 10; i++) {
        expect(seen.loaded).toBe(false);
        await t.fire();
        await refuse(i, UNBOUND);
      }
      expect(t.pending()).toBe(0);
      expect(seen).toEqual({ refs: [], loaded: true });
      view.unmount();
    } finally { t.restore(); }
  });
});

describe("a <Spot>'s places after a late contribution", () => {
  const frameView = (mount: string): SpotView => ({ spot: "panel", key: "sheets", shape: "keyed", hidden: false, conflict: false, items: [{ kind: "frame", mount, ref: "office#sheets", pluginId: "office", entryId: "sheets", layer: "office", url: `moss-plugin://office/?mount=${mount}` }] } as unknown as SpotView);
  const emptyView = { spot: "panel", key: "sheets", shape: "keyed", hidden: false, conflict: false, items: [] } as unknown as SpotView;
  const begun = (mount: string) => { cleanup(); resolves.length = 0; released.length = 0; return render(h(ui.LayerRoot, { info: info(mount, "SpotProbe") })); };
  const settleAll = (fn: () => void) => act(async () => { fn(); await Promise.resolve(); });

  test("an older answer that lands after a newer one does not write over it, and does not let the newer one's place go", async () => {
    const view = begun("m-spot-order");
    await settle();
    await respot();
    expect(resolves.length).toBe(2);
    await settleAll(() => resolves[1]!.resolve(frameView("mp1")));
    await settleAll(() => resolves[0]!.resolve(emptyView));
    expect(document.querySelector('[data-moss-entry="office#sheets"]')).not.toBeNull();
    expect(released.flat()).not.toContain("mp1");
    view.unmount();
  });

  const shows = () => document.querySelector('[data-moss-entry="office#sheets"]') !== null;
  const refuseSpot = (i: number, why: string) => act(async () => { resolves[i]!.reject(new Error(why)); await Promise.resolve(); });

  test("what shows stays while the document is loading again: the window is never emptied before the new document has drawn", async () => {
    const t = heldTimers();
    try {
      const view = begun("m-spot-stays");
      await settle();
      await settleAll(() => resolves[0]!.resolve(frameView("mp1")));
      await respot();
      await refuseSpot(1, UNBOUND);
      expect([shows(), t.pending(), released.flat()]).toEqual([true, 1, []]);
      view.unmount();
    } finally { t.restore(); }
  });

  test("the very ask that has the document loaded anew draws nothing of the new part here: what shows stays, and a spot that showed nothing stays empty", async () => {
    const view = begun("m-spot-anew");
    await settle();
    await settleAll(() => resolves[0]!.resolve(frameView("mp1")));
    await respot();
    await settleAll(() => resolves[1]!.resolve({ ...frameView("mp2"), loadsAnew: true } as SpotView));
    expect([...document.querySelectorAll("iframe")].map((f) => f.getAttribute("data-moss-mount"))).toEqual(["mp1"]);
    view.unmount();
    const empty = begun("m-spot-anew-empty");
    await settle();
    await settleAll(() => resolves[0]!.resolve(emptyView));
    await respot();
    await settleAll(() => resolves[1]!.resolve({ ...frameView("mp2"), loadsAnew: true } as SpotView));
    expect(document.querySelector("iframe")).toBeNull();
    empty.unmount();
  });

  test("any other refusal empties the spot, as before", async () => {
    const view = begun("m-spot-refused");
    await settle();
    await settleAll(() => resolves[0]!.resolve(frameView("mp1")));
    await respot();
    await refuseSpot(1, "bad request");
    expect(shows()).toBe(false);
    view.unmount();
  });

  test("a place shown for one key never stays under another whose ask found the document loading again", async () => {
    const t = heldTimers();
    try {
      const view = begun("m-spot-other");
      await settle();
      await settleAll(() => resolves[0]!.resolve(frameView("mp1")));
      await act(async () => { spotKeyTo("slides"); });
      await refuseSpot(1, UNBOUND);
      expect([shows(), t.pending()]).toEqual([false, 1]);
      view.unmount();
    } finally { t.restore(); }
  });

  test("a resolve that failed while the document was loading again is asked again, and the place shows", async () => {
    const t = heldTimers();
    try {
      const view = begun("m-spot-retry");
      await settle();
      await act(async () => { resolves[0]!.reject(new Error(UNBOUND)); await Promise.resolve(); });
      expect(t.pending()).toBe(1);
      await t.fire();
      expect(resolves.length).toBe(2);
      await settleAll(() => resolves[1]!.resolve(frameView("mp2")));
      expect(document.querySelector('[data-moss-entry="office#sheets"]')).not.toBeNull();
      view.unmount();
    } finally { t.restore(); }
  });

  const line = () => document.querySelector(".moss-part-missing")?.textContent ?? "";
  const tryAgain = () => act(async () => { document.querySelector<HTMLButtonElement>(".moss-part-missing button")!.click(); });
  /** The warnings of a row, which the app's log takes. */
  const warned = async (run: () => Promise<void>) => {
    const real = console.warn, said: string[] = [];
    console.warn = (...a: unknown[]) => { said.push(a.map(String).join(" ")); };
    try { await run(); } finally { console.warn = real; }
    return said.filter((x) => x.startsWith("the part "));
  };

  test("refused for good, a page or a panel says so in one line, and Try again brings it", async () => {
    const said = await warned(async () => {
      const view = begun("m-spot-says");
      await settle();
      expect(line()).toBe("");
      await refuseSpot(0, "bad request");
      expect(line()).toBe("This part couldn't load. Try again");
      await tryAgain();
      expect(resolves.length).toBe(2);
      await settleAll(() => resolves[1]!.resolve(frameView("mp1")));
      expect([shows(), line()]).toEqual([true, ""]);
      view.unmount();
    });
    expect(said).toEqual(["the part panel:sheets of late-plugin stopped: the app refused it (bad request)"]);
  });

  test("the line goes by itself when the app asks its parts anew, and another page asked for here never shows it", async () => {
    await warned(async () => {
      const view = begun("m-spot-back");
      await settle();
      await refuseSpot(0, "bad request");
      await respot();
      await settleAll(() => resolves[1]!.resolve(frameView("mp1")));
      expect([shows(), line()]).toEqual([true, ""]);
      await respot();
      await refuseSpot(2, "bad request");
      expect(line()).not.toBe("");
      await act(async () => { spotKeyTo("slides"); });
      expect(line()).toBe("");
      view.unmount();
    });
  });

  test("asked ten times more and refused each time: only then does it say so, and Try again starts over", async () => {
    const t = heldTimers();
    try {
      await warned(async () => {
        const view = begun("m-spot-tries");
        await settle();
        for (let i = 0; i < 10; i++) {
          await refuseSpot(i, UNBOUND);
          expect([line(), t.pending()]).toEqual(["", 1]);
          await t.fire();
        }
        await refuseSpot(10, UNBOUND);
        expect([line(), t.pending()]).toEqual(["This part couldn't load. Try again", 0]);
        await tryAgain();
        await settleAll(() => resolves[11]!.resolve(frameView("mp1")));
        expect([shows(), line()]).toEqual([true, ""]);
        view.unmount();
      });
    } finally { t.restore(); }
  });

  test("a part that is only slow shows nothing, and a small one that is refused stays empty and is named to the log", async () => {
    const slow = begun("m-spot-slow");
    await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
    expect(document.body.textContent).toBe("");
    slow.unmount();
    const said = await warned(async () => {
      cleanup();
      resolves.length = 0;
      const view = render(h(ui.LayerRoot, { info: info("m-spot-small", "SmallProbe") }));
      await settle();
      await refuseSpot(0, "bad request");
      expect(document.body.textContent).toBe("");
      view.unmount();
    });
    expect(said).toEqual(["the part composer.action:voice of late-plugin stopped: the app refused it (bad request)"]);
  });

  test("a clear refusal of a resolve is not asked again", async () => {
    const t = heldTimers();
    try {
      const view = begun("m-spot-refused");
      await settle();
      await act(async () => { resolves[0]!.reject(new Error("that spot is refused for this plugin")); await Promise.resolve(); });
      expect(t.pending()).toBe(0);
      expect(resolves.length).toBe(1);
      view.unmount();
    } finally { t.restore(); }
  });
});

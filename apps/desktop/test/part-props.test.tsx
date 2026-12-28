// A plugin's part in a frame of its own is drawn first when its props are there, against the real runtime (no Electron): the document that places it
// says them a moment after it made the frame, and the frame's own document can be ready before that (run 52327365520, the preview of a workbook).
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { LayerBridge, LayerMessage, MountInfo } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { readUiEntry, readUiPlugins, type UiPlugin } from "../src/main/ui/model";
import { UiRuntime, type FrameRef } from "../src/main/ui/runtime";
import { alphaView, mossViews } from "./fake-core/registry";

GlobalRegistrator.register({ settings: { navigation: { disableChildFrameNavigation: true } } });
process.env.RTL_SKIP_AUTO_CLEANUP = "true";
const { act, cleanup, render } = await import("@testing-library/react");
const ui = await import("@waifucave/moss-plugin-sdk/ui");
const { createElement: h } = await import("react");

afterEach(cleanup);
afterAll(async () => { await GlobalRegistrator.unregister(); });

const office = {
  id: "acc-office", topId: "acc-office", layer: "acc-office", treeHash: "0".repeat(64), assetBase: "/plugins/acc-office", css: [], source: "installed", enabledAt: 1000, capabilities: new Set(["sessions.read"]),
  bots: "all", isBot: false, themes: [], locales: [], dataFiles: [], entries: [readUiEntry("acc-office", { spot: "conversation.message.extra", component: "Preview" })!],
} as UiPlugin;
/** Reads its props at once, as a preview of a file does; a name no preview can draw makes it throw. */
let drawn: string[] = [];
const Preview = ({ props }: { props: { path: string } }) => {
  const name = props.path.slice(props.path.lastIndexOf("/") + 1);
  if (name === "broken.xlsx") throw new Error("not a workbook");
  drawn.push(name);
  return h("p", null, name);
};

let pid = 40_000;
const frameAt = (url: string, parent: FrameRef | null = null): FrameRef => ({ processId: ++pid, routingId: ++pid, url, osPid: pid, parent });

/** The part placed in a conversation, its frame loaded, and nothing said of its props yet. */
function world() {
  drawn = [];
  const heard = new Map<number, Set<(m: LayerMessage) => void>>();
  let n = 0;
  const rt = new UiRuntime({ os: "macos", platform: "darwin", token: () => `t${++n}`, send: (f, m) => { for (const l of heard.get(f.processId) ?? []) l(m); } });
  rt.setRegistry([...readUiPlugins([...mossViews(), alphaView()] as never), office]);
  rt.openWindow(1, { material: "vibrancy" });
  const load = (item: { layer?: string; url?: string }, parent: FrameRef) => {
    const token = new URL(item.url!).searchParams.get("mount")!;
    rt.serveDocument(item.layer!, token);
    return { frame: frameAt(item.url!, parent), token };
  };
  const rootFrame = frameAt("moss-core://app/");
  const root = rt.describe(rootFrame, 1, undefined);
  const shell = load(rt.resolve(rootFrame, root.mount, "app.root").items[0] as never, rootFrame);
  const shellInfo = rt.describe(shell.frame, 1, shell.token);
  const tab = rt.resolve(shell.frame, shellInfo.mount, "main", "agent").items[0]!;
  const conv = rt.resolve(shell.frame, tab.mount, "conversation").items[0]!;
  const item = rt.resolve(shell.frame, conv.mount, "conversation.message.extra", undefined, { session: "coding" }).items.find((i) => i.pluginId === "acc-office")!;
  const child = load(item as never, shell.frame);
  const listeners = new Set<(m: LayerMessage) => void>();
  heard.set(child.frame.processId, listeners);
  const bridge = new Proxy({ token: child.token, onMessage: (l: (m: LayerMessage) => void) => { listeners.add(l); return () => { listeners.delete(l); }; } } as Record<string, unknown>, {
    get: (t, k: string) => (k in t ? t[k] : () => undefined),
  }) as unknown as LayerBridge;
  return {
    shellInfo, bridge,
    describe: () => rt.describe(child.frame, 1, child.token),
    say: (props: unknown) => rt.setProps(shell.frame, item.mount, props),
    dropped: () => rt.propsDropped(shell.frame, item.mount),
    draw: (info: MountInfo, early?: readonly LayerMessage[]) => {
      ui.configureLayer({ bridge, modules: { "acc-office": { Preview } }, ...(early !== undefined ? { early } : {}) });
      return render(h(ui.LayerRoot, { info }));
    },
  };
}
const text = () => document.body.textContent;
/** React prints what a part threw: expected in the rows where one stops. */
const quietly = async (run: () => Promise<void>) => { const real = console.error; console.error = () => undefined; try { await run(); } finally { console.error = real; } };

describe("a part in a frame of its own and its props", () => {
  test("the frame is ready before its props are said: nothing is drawn, and with the props the part is", async () => {
    await quietly(async () => {
      const w = world();
      w.draw(w.describe());
      expect(text()).toBe("");
      await act(async () => w.say({ path: "notes/budget.xlsx" }));
      expect(text()).toBe("budget.xlsx");
      expect(drawn).not.toContain("");
    });
  });

  test("props said while the frame's code is still loading are not lost", async () => {
    await quietly(async () => {
      const w = world();
      const early: LayerMessage[] = [];
      const stop = w.bridge.onMessage((m) => { early.push(m); });
      const info = w.describe();
      w.say({ path: "notes/budget.xlsx" });
      stop();
      w.draw(info, early);
      await act(async () => undefined);
      expect(text()).toBe("budget.xlsx");
    });
  });

  test("props said before the frame asks what it is come with the answer; a part with none, and one whose props were too large, are drawn all the same", async () => {
    const w = world();
    w.say({ path: "notes/budget.xlsx" });
    const info = w.describe();
    expect(info.propsWait).toBeUndefined();
    w.draw(info);
    expect(text()).toBe("budget.xlsx");
    // The window's own part has no document that says any.
    expect(w.shellInfo.propsWait).toBeUndefined();
    for (const say of [(x: ReturnType<typeof world>) => x.say({}), (x: ReturnType<typeof world>) => x.dropped()]) {
      const none = world(), heard: LayerMessage[] = [];
      none.bridge.onMessage((m) => { heard.push(m); });
      expect(none.describe().propsWait).toBe(true);
      say(none);
      expect(heard.filter((m) => m.type === "props")).toHaveLength(1);
    }
  });

  test("a part that stopped is drawn again when it is given another file, and stays stopped with the same one", async () => {
    await quietly(async () => {
      const w = world();
      w.say({ path: "notes/broken.xlsx" });
      w.draw(w.describe());
      expect(text()).toBe("This part stopped.");
      await act(async () => w.say({ path: "notes/broken.xlsx" }));
      expect(text()).toBe("This part stopped.");
      await act(async () => w.say({ path: "notes/budget.xlsx" }));
      expect(text()).toBe("budget.xlsx");
    });
  });
});

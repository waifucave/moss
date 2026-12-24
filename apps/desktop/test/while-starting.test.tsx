// The window open first and the engine's bot side late: the sidebar, on the SDK's own API, over the engine's own router and areas. What stands
// in is the main process between them (an error as Electron hands it to a page: its name and message) and the bot side, with one list of sessions.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { SessionView } from "@waifucave/moss-plugin-sdk";
import type { LayerBridge, LayerMessage } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { ContractError } from "../../../packages/core/src/contracts/common";
import { areasParts, type AreaServices } from "../../../packages/core/src/plugin-host/api/areas";
import { createApiRouter } from "../../../packages/core/src/plugin-host/api/router";
import { toMethodError } from "../../../packages/core/src/rpc/handler";
import { RpcCallError } from "../src/main/protocol/client";
import { forPage } from "../src/main/ui/not-yet";

GlobalRegistrator.register({ settings: { navigation: { disableChildFrameNavigation: true } } });
process.env.RTL_SKIP_AUTO_CLEANUP = "true";
const { act, cleanup, render } = await import("@testing-library/react");
const ui = await import("@waifucave/moss-plugin-sdk/ui");
const { SidebarEntry } = await import("../../../plugins/moss/plugins/sidebar/client/entry");
const { createElement: h } = await import("react");
afterEach(() => cleanup());
afterAll(async () => { await GlobalRegistrator.unregister(); });

// An id no other row uses: the UI kit remembers for the life of the process which areas a plugin follows.
const PLUGIN = "moss/sidebar-while-starting";
const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const session = (id: string, title: string): SessionView => ({ id, kind: "coding", computer: "Studio", root: "home/Studio/moss", title, status: "idle", startedAt: 0, updatedAt: 0 }) as SessionView;

/** The engine, its bot side not up yet. `startWaitMs`: how long it holds a call while it starts. `older`: an engine before `not_yet`. */
function engine(o: { startWaitMs: number; older?: boolean }) {
  const sessions: SessionView[] = [];
  const watchers = new Set<(v: SessionView) => void>();
  const host = { list: () => sessions, get: (id: string) => sessions.find((s) => s.id === id), watch: (fn: (v: SessionView) => void) => (watchers.add(fn), () => watchers.delete(fn)) };
  let bots: unknown;
  let starting: Promise<void> | undefined;
  let ended!: () => void;
  if (o.older !== true) starting = new Promise((r) => { ended = r; });
  const services = { bots: () => bots, node: () => undefined, links: () => undefined, ...(o.older === true ? {} : { starting: () => starting }) } as unknown as AreaServices;
  const record = { id: PLUGIN, enabled: true, state: "running", granted: ["sessions.read", "computers.read"] };
  const router = createApiRouter({ registry: { get: () => record as never }, handlers: [areasParts(services).handlers], starting: () => starting, startWaitMs: o.startWaitMs });
  const listeners = new Set<(m: LayerMessage) => void>();
  const asked: string[] = [];
  let next = 0;
  const serve = async (method: string, params: { call: string; args: unknown[] }): Promise<unknown> => {
    if (method === "events.subscribe" || method === "plugin.layer.unwatch") return {};
    if (method === "card.pending") return { cards: [] };
    if (method !== "plugin.layer.call" && method !== "plugin.layer.watch") throw new ContractError("not_found", `${method} isn't here`);
    asked.push(`${method}:${params.call}`);
    const call = { pluginId: PLUGIN, process: "ui" as const, path: params.call, caller: { kind: "plugin" as const, pluginId: PLUGIN } };
    if (method === "plugin.layer.call") return { result: await router({ ...call, args: params.args }) };
    const watch = `w_${++next}`;
    const send = (value: unknown): void => { for (const l of listeners) l({ type: "api-event", pluginId: PLUGIN, method: "core.event", params: { type: "plugin_api_event", pluginId: PLUGIN, watch, value } }); };
    await router({ ...call, args: params.args.map((a) => (a === null ? send : a)) });
    return { watch };
  };
  const bridge = new Proxy({
    token: "t",
    onMessage: (l: (m: LayerMessage) => void) => { listeners.add(l); return () => listeners.delete(l); },
    entries: async () => [],
    api: (_mount: string, method: string, params: never) => serve(method, params).catch((err: unknown) => {
      const e = toMethodError(err);
      throw new Error(`Error invoking remote method 'moss:api': ${String(forPage(new RpcCallError(e.code, e.message, e.data)))}`);
    }),
  } as Record<string, unknown>, { get: (t, k: string) => (k in t ? t[k] : () => undefined) }) as unknown as LayerBridge;
  return {
    bridge, asked,
    up: () => { bots = { host }; starting = undefined; ended?.(); },
    /** The start is over and the bot side didn't come up. */
    without: () => { starting = undefined; ended(); },
    begin: async (v: SessionView) => { sessions.push(v); await act(async () => { for (const fn of watchers) fn(v); }); },
  };
}

let seq = 0;
async function open(e: ReturnType<typeof engine>): Promise<{ rows: () => string[] }> {
  ui.configureLayer({ bridge: e.bridge, modules: { [PLUGIN]: { Sidebar: SidebarEntry } } });
  const info = { mount: `starting-${++seq}`, pluginId: PLUGIN, entryId: "sidebar", component: "Sidebar", spot: "sidebar", props: { route: { route: "canvas", params: {} }, navigate: () => {} }, tokens: {}, context: { os: "macos" as const, material: "vibrancy" as const, safeMode: false, window: { narrow: false } }, css: [] };
  const { container } = render(h(ui.LayerRoot, { info: info as never }));
  await wait(20);
  return { rows: () => [...container.querySelectorAll("[data-session]")].map((r) => r.getAttribute("data-session")!) };
}

describe("the window is open before the engine's bot side is up", () => {
  test("a session begun after the start stands in the sidebar, and one that was there before too; once open, nothing is asked again", async () => {
    const e = engine({ startWaitMs: 5_000 });
    const w = await open(e);
    expect(w.rows()).toEqual([]);
    e.up();
    await wait(20);
    await e.begin(session("s_new", "Begun after the start"));
    expect(w.rows()).toEqual(["s_new"]);
    const count = e.asked.length;
    await wait(1_200);
    expect([e.asked.length, e.asked.filter((x) => x === "plugin.layer.watch:sessions.watch").length]).toEqual([count, 1]);
  });

  test("a start longer than the engine holds a call: asked again, until the side is up", async () => {
    const e = engine({ startWaitMs: 50 });
    const w = await open(e);
    await wait(1_200);
    expect(e.asked.filter((x) => x === "plugin.layer.watch:sessions.watch").length).toBeGreaterThan(1);
    e.up();
    await wait(1_200);
    await e.begin(session("s_new", "Begun after a long start"));
    expect(w.rows()).toEqual(["s_new"]);
  });

  test("a side that didn't come up is a refusal: it isn't asked for again", async () => {
    const e = engine({ startWaitMs: 5_000 });
    await open(e);
    e.without();
    await wait(1_300);
    expect(e.asked.filter((x) => x === "plugin.layer.watch:sessions.watch")).toHaveLength(1);
  });

  test("an older engine says it in a sentence, which still counts", async () => {
    const e = engine({ startWaitMs: 5_000, older: true });
    const w = await open(e);
    e.up();
    await wait(1_300);
    await e.begin(session("s_new", "On an older engine"));
    expect(w.rows()).toEqual(["s_new"]);
  });
});

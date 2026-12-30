// The panels plugins add beside a coding session, listed for the person's phone and drawn as a tab it watches: which there are, one drawn once and shown again
// in a new size, and nobody else sees it.
import { describe, expect, test } from "bun:test";
import type { MossConn } from "../../src/ipc/moss";
import { pluginPanelMethods, pluginPanels } from "../../src/browser/plugin-panels";
import { BrowserService } from "../../src/browser/service";
import type { PluginRegistry } from "../../src/contracts/plugin-registry";
import type { TabView } from "../../src/browser";
import { FakeApp } from "./fakes";

const ui = (pluginId: string, value: Record<string, unknown>, state = "active") => ({ pluginId, state, value: { spot: "panel", ...value } });
const registry = { entries: () => [
  ui("office", { key: "sheets", title: "Sheets" }), ui("acme/charts", { key: "charts", title: { en: "Charts", ja: "グラフ" }, when: { session: ["coding"] }, order: 100 }),
  ui("moss/panel-terminal", { key: "terminal", title: "Terminal" }), ui("moss/screen-view", { key: "screen", title: "Screen" }), ui("preview", { key: "preview", title: "Preview", simulator: {} }),
  ui("off", { key: "off", title: "Off" }, "waiting"), ui("luna", { key: "stage", title: "Stage", when: { bot: "luna" } }), ui("agents", { key: "agents", title: "Agents", when: { session: "agent" } }), ui("bare", { key: "bare" }),
] } as unknown as Pick<PluginRegistry, "entries">;

class PanelApp extends FakeApp {
  drawn: { id: string; panel: string; viewport: { width: number; height: number } }[] = [];
  async openPanel(a: { id: string; session: string; panel: string; title: string; viewport: { width: number; height: number } }): Promise<TabView> {
    this.drawn.push({ id: a.id, panel: a.panel, viewport: a.viewport });
    const view: TabView = { ...(await this.open({ id: a.id, owner: { kind: "plugin", plugin: a.panel.split("#")[0]! }, place: "headless" })), title: a.title, viewport: a.viewport };
    this.tabs.set(a.id, view);
    return view;
  }
}
const phone = { connId: 1, role: "remote", caller: { kind: "user", client: "ios", device: "p".repeat(32) }, follows: new Map() } as unknown as MossConn;

describe("a plugin's panels on a phone", () => {
  test("those that show beside a coding session are listed in their order; one with a view of its own on a phone, a stock one and one that is off aren't", () => {
    expect(pluginPanels(registry)).toEqual([{ id: "acme/charts#charts", plugin: "acme/charts", title: "Charts" }, { id: "office#sheets", plugin: "office", title: "Sheets" }]);
  });

  test("one opens as a tab on the environment, opened again it is the same one in the new size, and the session's agent has no such tab", async () => {
    const app = new PanelApp(), service = new BrowserService({ computer: "Studio", app: () => app });
    const calls = pluginPanelMethods({ forSession: (id) => (id === "code" ? registry : undefined), open: (session, panel, viewport) => service.openPanel(session, panel, viewport) });
    const call = async (name: string, params: object) => calls[`session.${name}`]!(phone, params) as Promise<{ tab: TabView; panels: unknown[] }>;
    expect((await call("pluginPanels", { id: "elsewhere" })).panels).toEqual([]);
    expect((await call("pluginPanels", { id: "code" })).panels).toHaveLength(2);
    const first = (await call("openPluginPanel", { id: "code", panel: "office#sheets", width: 390, height: 700 })).tab;
    expect([first.title, first.owner, first.viewport]).toEqual(["Sheets", { kind: "plugin", plugin: "office" }, { width: 390, height: 700 }]);
    const again = (await call("openPluginPanel", { id: "code", panel: "office#sheets", width: 700, height: 390 })).tab;
    expect([again.id, again.viewport, app.drawn.map((d) => d.id)]).toEqual([first.id, { width: 700, height: 390 }, [first.id, first.id]]);
    expect(service.tabs({ kind: "user" }).map((t) => t.id)).toEqual([first.id]);
    expect(service.tabs({ kind: "agent", session: "code" })).toEqual([]);
    await expect(call("openPluginPanel", { id: "code", panel: "gone#gone", width: 390, height: 700 })).rejects.toThrow("isn't here any more");
    await expect(call("openPluginPanel", { id: "elsewhere", panel: "office#sheets", width: 390, height: 700 })).rejects.toThrow("isn't here any more");
    // The app starts anew: a panel has no address to open again, so it is gone.
    app.tabs.clear();
    expect(await service.reconnect()).toEqual([]);
    expect(service.tabs({ kind: "user" })).toEqual([]);
  });
});

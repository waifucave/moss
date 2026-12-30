// The panels plugins add beside a coding session, for the person's phone: which there are, and one of them drawn on this environment, out of sight, to be
// watched and used as a browser tab is (`browser.picture`, `browser.stream`, `browser.take`). Its frame shows no card to answer (the app draws it as it draws a
// render window), and as the plugin's own tab no session and no bot sees it.
import { SESSIONS_METHODS as M, type TabView } from "@waifucave/moss-protocol";
import { isAddedKey } from "@waifucave/moss-plugin-sdk";
import { ContractError } from "../contracts/common";
import type { PluginRegistry } from "../contracts/plugin-registry";
import type { MossConn, MossHandler } from "../ipc/moss";
import { handler } from "../rpc/handler";
import { isPhoneCaller } from "../rpc/phone-door";

/** Panels a phone has a view of its own for: an environment's screen. (A device's preview says so itself, in its `simulator` field.) */
const OWN_VIEW: ReadonlySet<string> = new Set(["moss/screen-view#screen"]);

export interface PluginPanel { id: string; plugin: string; title: string }

const said = (v: unknown): string => (typeof v === "string" ? v : typeof v === "object" && v !== null ? String((v as Record<string, unknown>).en ?? "") : "").trim().slice(0, 200);
const fits = (session: unknown): boolean => session === undefined || session === "coding" || (Array.isArray(session) && session.includes("coding"));

/** The panels of the plugins that are on that show beside a coding session, as MOSS Code's window lists them. */
export function pluginPanels(registry: Pick<PluginRegistry, "entries">): PluginPanel[] {
  const found = new Map<string, PluginPanel & { order: number }>();
  for (const c of registry.entries("ui")) {
    const v = c.value as { spot?: string; key?: string; title?: unknown; order?: unknown; simulator?: unknown; when?: { session?: unknown; bot?: unknown } };
    if (c.state !== "active" || v.spot !== "panel" || !isAddedKey("panel", v.key) || v.simulator !== undefined || v.when?.bot !== undefined || !fits(v.when?.session)) continue;
    const id = `${c.pluginId}#${v.key}`, title = said(v.title);
    if (title !== "" && !OWN_VIEW.has(id) && !found.has(id)) found.set(id, { id, plugin: c.pluginId, title, order: typeof v.order === "number" ? v.order : 500 });
  }
  return [...found.values()].sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1)).slice(0, 64).map(({ order: _o, ...p }) => p);
}

export function pluginPanelMethods(o: {
  /** The plugins, where the person's coding session runs here; undefined for any other session. */
  forSession(id: string): Pick<PluginRegistry, "entries"> | undefined;
  open(session: string, panel: PluginPanel, viewport: { width: number; height: number }): Promise<TabView>;
}): Record<string, MossHandler> {
  const list = (c: MossConn, id: string): PluginPanel[] => {
    if (c.role !== "remote" || !isPhoneCaller(c.caller) || !c.caller.device) throw new ContractError("refused", "A panel is opened from one of your phones.");
    const plugins = o.forSession(id);
    return plugins === undefined ? [] : pluginPanels(plugins);
  };
  return {
    [M.sessionPluginPanels.name]: (c, raw) => handler(M.sessionPluginPanels, ({ id }) => ({ panels: list(c, id) }))(raw, { caller: c.caller }),
    [M.sessionOpenPluginPanel.name]: (c, raw) => handler(M.sessionOpenPluginPanel, async ({ id, panel, width, height }) => {
      const it = list(c, id).find((p) => p.id === panel);
      if (it === undefined) throw new ContractError("not_found", "That panel isn't here any more.");
      return { tab: await o.open(id, it, { width, height }) };
    })(raw, { caller: c.caller }),
  };
}

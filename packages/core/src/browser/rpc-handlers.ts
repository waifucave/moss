// The MOSS server's `browser.*` methods (`BROWSER_METHODS`), for a live view: a component is a plugin's layer, which
// calls the core on its plugin's own connection (role `layer`, `caller: { kind: "plugin", pluginId }`), and the
// capability gate has already checked that the plugin holds `browser`. This door adds the rest:
//
// * who may reach it: the app's own connection (the person), and the layer of any plugin that holds `browser` now (F5:
//   by capability, never by a plugin's id), acting for the person. A layer whose plugin doesn't hold it has no tabs.
// * what a call can do: the nine DevTools methods the browser passes (`TOOL_CDP_METHODS`) and the live view's three
//   for its device preview (`PANEL_CDP_METHODS`), whatever the protocol lets through; the tool's own door
//   (`api-handlers.ts`) keeps a bot to its own tab and to the nine.
// * what a live view hears: the tab changes arrive as core events (`daemon.ts` sends `tab_changed` and `tab_closed` to
//   the app and to the layers of plugins holding `browser`, never to another plugin).
import { BROWSER_METHODS, MOSS_ERR, ERR } from "@waifucave/moss-protocol";
import { MossRpcError, type MossConn, type MossHandler } from "../ipc/moss";
import { PagePoints } from "./point-page";
import { BrowserError } from "./policy";
import type { BrowserCaller, BrowserService } from "./service";
import { cdpMethodsFor } from "./api-handlers";

/** Whether a plugin holds `browser` now (its grant in force: on, running, OK'd). */
export type HoldsBrowser = (pluginId: string) => boolean;

/** Whom a connection's calls act for: the person's app, or the layer of a plugin holding `browser` (a live view). */
export function panelCaller(conn: Pick<MossConn, "role" | "caller">, holds: HoldsBrowser): BrowserCaller {
  if (conn.role === "app" && conn.caller.kind === "user") return { kind: "user" };
  if (conn.role === "layer" && conn.caller.kind === "plugin" && holds(conn.caller.pluginId)) return { kind: "user" };
  throw new MossRpcError(MOSS_ERR.ROLE_REFUSED, "the MOSS Browser's tabs are the person's: only the app and a plugin holding the browser capability reach them");
}

/** The connections a tab change goes to: the app, and the layers of plugins holding `browser`. No other plugin hears a tab. */
export const hearsTabsOf = (holds: HoldsBrowser) => (conn: Pick<MossConn, "role" | "caller">): boolean =>
  conn.role === "app" || (conn.role === "layer" && conn.caller.kind === "plugin" && holds(conn.caller.pluginId));

const M = BROWSER_METHODS;

export function browserRpcHandlers(
  getService: () => BrowserService | undefined,
  bundled: HoldsBrowser,
  /** `browser.giveBack` from any role but a layer: another device that took the tab (`methods.ts`, `browserTakeHandlers`). */
  deviceGiveBack?: MossHandler,
  /** `browser.point` from a phone (`methods.ts`). */
  devicePoint?: MossHandler,
): Record<string, MossHandler> {
  const svc = (): BrowserService => {
    const s = getService();
    if (s === undefined) throw new MossRpcError(ERR.RETRY, "the browser isn't up yet", { code: "not_yet" });
    return s;
  };
  const points = new PagePoints();
  const guard = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (e) {
      if (e instanceof BrowserError) throw new MossRpcError(ERR.INVALID_PARAMS, e.message, { code: e.code });
      throw e;
    }
  };
  const parse = <S extends { parse(v: unknown): unknown }>(schema: S, raw: unknown): ReturnType<S["parse"]> => {
    try {
      return schema.parse(raw) as ReturnType<S["parse"]>;
    } catch {
      throw new MossRpcError(ERR.INVALID_PARAMS, "the browser call's parameters aren't what it takes");
    }
  };
  return {
    [M.browserTabs.name]: (conn, raw) => {
      const caller = panelCaller(conn, bundled);
      const p = parse(M.browserTabs.params, raw) as { owner?: Parameters<BrowserService["list"]>[1] extends infer F ? (F extends { owner?: infer O } ? O : never) : never; computer?: string };
      return guard(async () => ({ tabs: await svc().list(caller, { ...(p.owner !== undefined ? { owner: p.owner } : {}), ...(p.computer !== undefined ? { computer: p.computer } : {}) }) }));
    },
    [M.browserOpen.name]: (conn, raw) => {
      const caller = panelCaller(conn, bundled);
      const p = parse(M.browserOpen.params, raw) as Parameters<BrowserService["open"]>[1];
      return guard(async () => ({ tab: await svc().open(caller, p) }));
    },
    [M.browserClose.name]: (conn, raw) => {
      const caller = panelCaller(conn, bundled);
      const p = parse(M.browserClose.params, raw) as { id: string };
      return guard(async () => { await svc().close(caller, p.id); return { ok: true }; });
    },
    [M.browserNavigate.name]: (conn, raw) => {
      const caller = panelCaller(conn, bundled);
      const p = parse(M.browserNavigate.params, raw) as { id: string; url: string };
      return guard(async () => ({ tab: await svc().navigate(caller, p.id, p.url) }));
    },
    [M.browserShow.name]: (conn, raw) => {
      const caller = panelCaller(conn, bundled);
      const p = parse(M.browserShow.params, raw) as { id: string; view: string; viewport: { width: number; height: number } };
      return guard(async () => ({ tab: await svc().show(caller, p.id, p.view, p.viewport) }));
    },
    [M.browserHide.name]: (conn, raw) => {
      const caller = panelCaller(conn, bundled);
      const p = parse(M.browserHide.params, raw) as { id: string };
      return guard(async () => ({ tab: await svc().hide(caller, p.id) }));
    },
    // The browser view's "Give back": the person lets go of a tab they took over. It only ever sets `held: false`, so it can never
    // take a tab (taking is `browser.hold`, the app's own); like the other verbs it acts for the person through `panelCaller`, so
    // a plugin without `browser` has no tab to give back.
    [M.browserGiveBack.name]: (conn, raw) => {
      if (conn.role !== "layer" && deviceGiveBack !== undefined) return deviceGiveBack(conn, raw);
      panelCaller(conn, bundled);
      const p = parse(M.browserGiveBack.params, raw) as { id: string };
      return guard(async () => { svc().hold(p.id, false); return { ok: true }; });
    },
    // The person points at a part of the page their panel shows: read with the engine's own script, one call for each press of theirs.
    [M.browserPoint.name]: (conn, raw) => {
      if (conn.role === "remote" && devicePoint !== undefined) return devicePoint(conn, raw);
      const caller = panelCaller(conn, bundled);
      const p = parse(M.browserPoint.params, raw) as { id: string; of?: number | { x: number; y: number; width: number; height: number } };
      return guard(() => points.point((tab, method, params) => svc().cdp(caller, tab, method, params), p.id, p.of));
    },
    [M.browserScreenshot.name]: (conn, raw) => {
      const caller = panelCaller(conn, bundled);
      const p = parse(M.browserScreenshot.params, raw) as { id: string; format?: "png" | "jpeg" | "webp"; quality?: number };
      return guard(() => svc().screenshot(caller, p.id, { ...(p.format !== undefined ? { format: p.format } : {}), ...(p.quality !== undefined ? { quality: p.quality } : {}) }));
    },
    [M.browserCdp.name]: (conn, raw) => {
      const caller = panelCaller(conn, bundled);
      const p = parse(M.browserCdp.params, raw) as { id: string; method: string; params?: Record<string, unknown>; viewport?: { width: number; height: number } };
      if (!cdpMethodsFor(true).includes(p.method)) throw new MossRpcError(ERR.INVALID_PARAMS, `${p.method} isn't one the Browser uses`, { code: "method_refused" });
      return guard(async () => ({ result: await svc().cdp(caller, p.id, p.method, p.params, p.viewport !== undefined ? { viewport: p.viewport } : {}) }));
    },
  };
}

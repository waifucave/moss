// The switch of a provider's WebSocket mode (`websocket` among its plugin's settings, on where nothing is set): one connection per
// conversation, each step's new items alone sent. Every provider whose catalog says its Responses API takes the mode has it, and no other
// (`generate.ts`). A code plugin reads its own (`overWebSocket`); for a provider a session reaches itself, its thread is told and opens
// no more connections from the next step on (`turn-way-thread.ts`), and the catalog the session is given leaves the mode out.
import { loadCatalog, type WinterCatalog } from "@waifucave/clover-provider-catalog";
import { WEBSOCKET_SETTING } from "@waifucave/moss-plugin-sdk/model-socket";
import { activeCatalog } from "./catalog-source";

export const websocketTitle = "Keep a connection open";
export const websocketHelp = "A conversation stays on one connection (WebSocket) and sends only what is new, which makes work with many steps faster. If answers from this provider stall or fail, turn it off: each step is then a request of its own.";

/** Azure's: at a classic address there is no such connection. */
export const azureWebsocketHelp = `${websocketHelp} A classic deployment (with an API version) never uses one.`;

/** The setting, in the manifest of each plugin whose provider takes the mode. */
export const websocketSettings = { [WEBSOCKET_SETTING]: { type: "boolean", title: websocketTitle, description: websocketHelp, scope: "account", default: true } };

export const takesWebSocket = (p: { websocket?: string } | undefined): boolean => p?.websocket === "responses";

/** `catalog` without the mode for these providers. */
export function withoutWebSocket(catalog: WinterCatalog, providers: readonly string[]): WinterCatalog {
  if (providers.length === 0) return catalog;
  return { ...catalog, providers: catalog.providers.map((p) => {
    if (!providers.includes(p.id) || p.websocket === undefined) return p;
    // `continuity` rests on the connection: a catalog with it alone is refused whole.
    const { websocket: _websocket, continuity: _continuity, ...rest } = p;
    return rest;
  }) };
}

/** Where a session's own turns with this provider go, where its Responses API takes the mode. */
export function addressOfTurns(provider: string): string | undefined {
  const p = loadCatalog().providers.find((x) => x.id === provider && takesWebSocket(x));
  return p?.defaultEndpoints.api === undefined ? undefined : `${p.defaultEndpoints.api.replace(/\/$/, "")}/responses`;
}

/** The provider a turn's address is of, among those whose Responses API takes the mode at an address of the maker's own, and whether the
 *  person turned it off. */
export function providerOfTurn(url: string): { id: string; off: boolean } | undefined {
  const known = new Set(loadCatalog().providers.filter(takesWebSocket).map((p) => p.id));
  const p = activeCatalog().providers.find((x) => known.has(x.id) && x.defaultEndpoints.api !== undefined && url === `${x.defaultEndpoints.api.replace(/\/$/, "")}/responses`);
  return p === undefined ? undefined : { id: p.id, off: !takesWebSocket(p) };
}

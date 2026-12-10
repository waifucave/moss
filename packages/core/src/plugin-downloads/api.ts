// `downloads.status` and `downloads.fetch` (the plugin API, both halves, no capability: the OK card names each download).
// A plugin reaches only the downloads its own manifest names, read from its record as the registry validated it, never
// from the call: the name is all the call gives.
import type { Download } from "@waifucave/moss-plugin-sdk";
import { ContractError } from "../contracts/common";
import { stringArg, type ApiCallContext, type ApiHandlers } from "../plugin-host/api/router";
import type { PluginDownloads } from "./store";

/** The download `name` of the calling plugin's own manifest, or `not_found`. */
function ownDownload(ctx: ApiCallContext, args: readonly unknown[]): { name: string; d: Download } {
  const name = stringArg(args, 0, "a download's name", 32);
  const all = ctx.record.manifest?.downloads;
  const d = all !== undefined && Object.hasOwn(all, name) ? all[name] : undefined;
  if (d === undefined) throw new ContractError("not_found", `${ctx.pluginId}'s manifest names no download "${name}"`);
  return { name, d };
}

export function downloadsApi(store: Pick<PluginDownloads, "status" | "fetch">): ApiHandlers {
  return {
    "downloads.status": (ctx, args) => {
      const { name, d } = ownDownload(ctx, args);
      return store.status(ctx.pluginId, name, d);
    },
    "downloads.fetch": (ctx, args) => {
      const { name, d } = ownDownload(ctx, args);
      return store.fetch(ctx.pluginId, name, d);
    },
  };
}

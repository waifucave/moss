// `downloads.status` and `downloads.fetch` (the plugin API, both halves, no capability: the OK card names each download).
// A plugin reaches only the downloads its own manifest names, read from its record as the registry validated it, never
// from the call: the name is all the call gives.
import { downloadIsFor, type Download } from "@waifucave/moss-plugin-sdk";
import { thisPlatform } from "../registry/core";
import { ContractError } from "../contracts/common";
import { stringArg, type ApiCallContext, type ApiHandlers } from "../plugin-host/api/router";
import type { PluginDownloads } from "./store";

/** The download `name` of the calling plugin's own manifest, or `not_found`; one for another platform is refused. */
function ownDownloadFor(ctx: ApiCallContext, args: readonly unknown[], platform: string): { name: string; d: Download } {
  const name = stringArg(args, 0, "a download's name", 32);
  const all = ctx.record.manifest?.downloads;
  const d = all !== undefined && Object.hasOwn(all, name) ? all[name] : undefined;
  if (d === undefined) throw new ContractError("not_found", `${ctx.pluginId}'s manifest names no download "${name}"`);
  if (!downloadIsFor(d, platform)) throw new ContractError("refused", `${name} is not for this computer (it is for ${[d.platform].flat().join(", ")}; this is ${platform})`);
  return { name, d };
}

export function downloadsApi(store: Pick<PluginDownloads, "status" | "fetch" | "read">, o: { platform?: string } = {}): ApiHandlers {
  const platform = o.platform ?? thisPlatform();
  const ownDownload = (ctx: ApiCallContext, args: readonly unknown[]) => ownDownloadFor(ctx, args, platform);
  return {
    "downloads.list": (ctx) => Object.entries(ctx.record.manifest?.downloads ?? {}).filter(([, d]) => downloadIsFor(d, platform)).map(([name]) => name),
    "downloads.status": (ctx, args) => {
      const { name, d } = ownDownload(ctx, args);
      return store.status(ctx.pluginId, name, d);
    },
    "downloads.fetch": (ctx, args) => {
      const { name, d } = ownDownload(ctx, args);
      return store.fetch(ctx.pluginId, name, d);
    },
    "downloads.read": (ctx, args) => {
      const { name, d } = ownDownload(ctx, args);
      const path = stringArg(args, 1, "a file's path", 4096);
      const encoding = (args[2] as { encoding?: unknown } | undefined)?.encoding;
      if (encoding !== undefined && encoding !== "utf8") throw new ContractError("invalid", "downloads.read's encoding is \"utf8\", or none for bytes");
      return store.read(ctx.pluginId, name, d, path, encoding);
    },
  };
}

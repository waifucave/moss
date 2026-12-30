// `downloads.status` and `downloads.fetch` (the plugin API, both halves, no capability: the OK card names each download).
// `downloads.program`: a program file of its own download, for a host half that runs programs (`host.process: "own"`
// with `host.programs: true`) to run itself; it is the file `program.ts` checks for `outside.run` too. For a plugin of MOSS's own
// build, `staged:<folder>` in the name's place is a folder that build staged: its program is checked as `outside.run`'s is.
// A plugin reaches only the downloads its own manifest names, read from its record as the registry validated it, never
// from the call: the name is all the call gives.
import { chmodSync } from "node:fs";
import { dirname } from "node:path";
import { downloadIsFor, hostProgramsDeclared, hostProgramsPicksViaFilesOf, STAGED_PROGRAM_PREFIX, type Download } from "@waifucave/moss-plugin-sdk";
import { thisPlatform } from "../registry/core";
import { ContractError } from "../contracts/common";
import { stringArg, type ApiCallContext, type ApiHandlers } from "../plugin-host/api/router";
import { downloadNameFolder } from "./paths";
import type { PluginDownloads } from "./store";

/** The download `name` of the calling plugin's own manifest, or `not_found`; one for another platform is refused. */
function ownDownloadFor(ctx: ApiCallContext, args: readonly unknown[], platform: string): { name: string; d: Download } {
  const name = stringArg(args, 0, "a download's name", 32);
  const all = ctx.record.manifest?.downloads;
  const d = all !== undefined && Object.hasOwn(all, name) ? all[name] : undefined;
  if (d === undefined) throw new ContractError("not_found", `${ctx.pluginId}'s manifest names no download "${name}"`);
  if (!downloadIsFor(d, platform)) throw new ContractError("refused", `${name} is not for this environment (it is for ${[d.platform].flat().join(", ")}; this is ${platform})`);
  return { name, d };
}

/** Whether a plugin's host half runs programs: a process of its own with `host.programs` (which the check allows only
 *  a top-level plugin or a child of MOSS's own). */
export function hostRunsPrograms(manifest: unknown): boolean {
  const host = (manifest as { host?: { process?: unknown; programs?: unknown } } | undefined)?.host;
  return host?.process === "own" && hostProgramsDeclared(host.programs);
}

/** Whether a programs host keeps the person's picks out of its fence (`host.programs: { picks: "files" }`): they reach it
 *  through `files.*`, and a pick never starts its process again. */
export function hostProgramsPicksViaFiles(manifest: unknown): boolean {
  const host = (manifest as { host?: { process?: unknown; programs?: unknown } } | undefined)?.host;
  return host?.process === "own" && hostProgramsPicksViaFilesOf(host.programs);
}

/** The folders a host process that runs programs reads of its own downloads (`downloads.program`): one per download
 *  name for `platform`, so a new pin of a name needs no restart. None for a plugin whose host doesn't run programs. */
export function programDownloadFolders(home: string, pluginId: string, manifest: { downloads?: Record<string, Download> } | undefined, platform: string): string[] {
  if (!hostRunsPrograms(manifest)) return [];
  return Object.entries(manifest?.downloads ?? {}).filter(([, d]) => downloadIsFor(d, platform)).map(([name]) => downloadNameFolder(home, pluginId, name));
}

export function downloadsApi(store: Pick<PluginDownloads, "status" | "fetch" | "read" | "program"> & Partial<Pick<PluginDownloads, "prepare">>, o: {
  platform?: string;
  /** Where the program `staged:<path>` of a plugin of MOSS's build is, once its folder is checked; throws why it doesn't run. */
  staged?: (program: string, pluginId: string) => Promise<string>;
} = {}): ApiHandlers {
  const platform = o.platform ?? thisPlatform();
  const ownDownload = (ctx: ApiCallContext, args: readonly unknown[]) => ownDownloadFor(ctx, args, platform);
  return {
    "downloads.list": (ctx) => Object.entries(ctx.record.manifest?.downloads ?? {}).filter(([, d]) => downloadIsFor(d, platform)).map(([name]) => name),
    "downloads.status": (ctx, args) => {
      const { name, d } = ownDownload(ctx, args);
      return store.prepare?.(ctx.pluginId, name, d) ?? store.status(ctx.pluginId, name, d);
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
    "downloads.program": async (ctx, args) => {
      if (!hostRunsPrograms(ctx.record.manifest)) {
        throw new ContractError("refused", `${ctx.pluginId}'s host half doesn't run programs: its manifest's host needs "process": "own" and "programs": true (or { "picks": "files" })`);
      }
      if (typeof args[0] === "string" && args[0].startsWith(STAGED_PROGRAM_PREFIX)) {
        const program = `${stringArg(args, 0, "a staged folder's name", 512)}/${stringArg(args, 1, "a file's path", 4096)}`;
        if (o.staged === undefined) throw new ContractError("refused", `${program} is a file MOSS's build stages, and there is none here, so it doesn't run`);
        const at = await o.staged(program, ctx.pluginId);
        return { path: at, dir: dirname(at) };
      }
      const { name, d } = ownDownload(ctx, args);
      const path = stringArg(args, 1, "a file's path", 4096);
      // The file the download placed, of the size and time it had then, through no link (L8's check, `program.ts`).
      const placed = store.program(ctx.pluginId, name, d, path);
      // Executable for its own process (a mode change keeps the time the check reads).
      chmodSync(placed.path, 0o755);
      return { path: placed.path, dir: placed.folder };
    },
  };
}

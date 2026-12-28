// The web plugin's host half (moss/web): serves the `web` MCP server, whose tools are `WebSearch` and `WebFetch`
// (mcp__moss__WebSearch, mcp__moss__WebFetch). The tools live in src/tools.ts; this file hands each transport to
// a server over them, with the plugin API's fetch (the core's, which keeps the network floors; search runs on Exa's
// anonymous tier, since the plugin declares no key). A video site's address, or a page that shows a video, is saved by
// the helper programs it stages (yt-dlp, started by command line through the `programs()` seam in src/programs.ts), which is why
// this host runs in a process of its own with `programs: true`. A site that refuses without the person's sign-in is
// tried once more with that site's cookies from their browser, which MOSS's sign-in child reads (src/signin.ts).
//
// Exports (lane B's `HostModule`):
//   start(api) / stop(reason)   the host half's lifecycle
//   mcp.web                     serves the `web` MCP server (moss.json) on one in-process transport
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serveMcp, type McpServerTransport } from "../src/server";
import type { HostPluginApi, ModelApi, SettingsApi } from "@waifucave/moss-plugin-sdk";
import { closeSharedJobs } from "@waifucave/clover-web/media";
import { guardedCookieFetch, pointSignIn } from "../src/signin";
import { WEB_TOOLS, webTools } from "../src/tools";

/** The parts of the plugin API this half uses. Each call goes to the daemon and answers later. `model` is the
 *  reader for a WebFetch `prompt`: the engine runs it under the serving session's provider credentials, so this
 *  half never sees a key. It is feature-read (`"model" in api` would throw on a stand-in): a host half built
 *  before the call existed simply has no reader, and WebFetch says so in its answer. */
type WebPluginApi = { readonly net: Pick<HostPluginApi["net"], "fetch"> } & { readonly settings?: Pick<SettingsApi, "get">; readonly points?: Pick<HostPluginApi["points"], "entries" | "call">; readonly model?: Partial<ModelApi> };

/** The `blockedDomains` setting's value as domains: a string of domains split at commas or white space (a setting
 *  has no list type), or a list. */
export function domainList(v: unknown): readonly string[] {
  const parts = typeof v === "string" ? v.split(/[\s,]+/) : Array.isArray(v) ? v : [];
  return parts.filter((d): d is string => typeof d === "string").map((d) => d.trim().toLowerCase()).filter((d) => d !== "");
}

const servers = new Set<{ close(): Promise<void>; closed: Promise<void> }>();

function instructions(): string | undefined {
  try {
    return readFileSync(join(import.meta.dir, "..", "instructions.md"), "utf8");
  } catch {
    return undefined;
  }
}

/** A cookie jar a host half before this one left behind (it stopped mid-run): removed before anything runs. */
export function sweepJars(dir: string = tmpdir()): void {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const n of names) if (/^signin-[A-Za-z0-9]+$/.test(n)) rmSync(join(dir, n), { recursive: true, force: true });
}

export async function start(_api: WebPluginApi): Promise<void> {
  sweepJars();
}

export async function stop(_reason?: "reload" | "stop" | "removed"): Promise<void> {
  const all = [...servers];
  servers.clear();
  await Promise.allSettled(all.map((s) => s.close()));
  // A download in progress stops with this host half; its partial file stays, and the next host half continues it.
  await closeSharedJobs();
}

export const mcp = {
  web: async (transport: McpServerTransport, api: WebPluginApi): Promise<void> => {
    // The user's extra blocked domains (the `blockedDomains` setting, a string of domains): every plugin-API call is
    // the daemon's, so it answers later, and it is read again before each call. A read that fails keeps the last list;
    // it never rejects unawaited.
    let blockedNow: readonly string[] = [];
    let maxVideoNow: unknown;
    const readBlocked = async (): Promise<void> => {
      try {
        blockedNow = domainList(await api.settings?.get("blockedDomains"));
      } catch {
        // keeps the last list
      }
      try {
        maxVideoNow = await api.settings?.get("maxVideoMB");
      } catch {
        // keeps the last value
      }
    };
    await readBlocked();
    const tools = webTools({
      // The core would otherwise attach a plugin's sole credential by default.
      fetch: (url, init, opts) => api.net.fetch(url, init, { ...opts, auth: false }),
      xApi: (url, init) => {
        if (new URL(url).origin !== "https://api.x.com") throw new Error("Expected an X API address.");
        return api.net.fetch(url, { ...init, redirect: "error" }, { auth: "x-replies" });
      },
      blockedDomains: () => blockedNow,
      maxVideoMB: () => maxVideoNow,
      ...(api.points === undefined ? {} : {
        video: {
          signIn: pointSignIn(api.points, guardedCookieFetch((url, init) => api.net.fetch(url, init, { auth: false }), () => blockedNow)),
        },
      }),
      ...(api.model?.complete === undefined ? {} : { complete: (req) => api.model!.complete!(req, { timeoutMs: 240_000 }) }),
      ...(api.model && "background" in api.model ? { background: (req) => api.model!.background!(req) } : {}),
    });
    const text = instructions();
    const call = async (n: string, a: unknown, s: AbortSignal) => {
      await readBlocked();
      return tools.call(n, a, s);
    };
    const server = await serveMcp(transport, { name: "moss-web", version: "1", ...(text === undefined ? {} : { instructions: text }), tools: WEB_TOOLS, call });
    servers.add(server);
    void server.closed.then(async () => {
      servers.delete(server);
      await tools.close().catch(() => {});
    });
  },
};

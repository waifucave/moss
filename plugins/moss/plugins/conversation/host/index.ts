// The conversation plugin's host half: the live lookups behind the coding widgets' Refresh button.
//
// A widget whose source the person has given a key for in Settings (this plugin's `auth` entries)
// refreshes here instead of asking the agent for a new snapshot. The host never holds the key:
// every request goes through the core's keyed fetch with the source's secret named (`src/live.ts`),
// which adds the person's key, reaches only the manifest's declared hosts, and refuses at once when
// no key is saved. Only display data crosses back to the window.
import type { HostPluginApi } from "@waifucave/moss-plugin-sdk";
import { LIVE_KINDS, liveSnapshot, type LiveKind, type LiveSnapshot } from "../src/live";

/** What this handler uses of the plugin API (`HandlerContext` in the plugin SDK). */
export interface LiveContext {
  readonly signal: AbortSignal;
  readonly api: Pick<HostPluginApi, "net">;
}

const isLiveKind = (v: unknown): v is LiveKind => typeof v === "string" && (LIVE_KINDS as readonly string[]).includes(v);

/** Fresh display data for one widget (`args.kind`, `args.props` as the widget drew them). */
export async function liveFeed(args: unknown, ctx: LiveContext): Promise<LiveSnapshot> {
  const a = args !== null && typeof args === "object" ? (args as { kind?: unknown; props?: unknown }) : {};
  if (!isLiveKind(a.kind)) throw new Error("that source has no live lookup");
  return liveSnapshot(a.kind, a.props, (secret) => (url, init) => ctx.api.net.fetch(url, init, { auth: secret }), ctx.signal);
}

/** The plugin's ui table (`host.call`): the widgets' Refresh buttons. */
export const ui = { liveFeed };

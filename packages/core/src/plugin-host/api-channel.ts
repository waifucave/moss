// The daemon's end of `pluginHost.api` and `pluginHost.unwatch` (spec §5.2, §5.4; the protocol's plugin-host channel):
// one connection per plugin-host process, bound by its token to that process (`HostProcess`), never to anything the
// process says.
//
// * The call's `pluginId` is the one the host stamped from its own worker table (review S3); `guardApiRouter` (in front
//   of the router this takes) refuses one that doesn't run in this connection's process.
// * The caller is bound here from the core's own record (`InvocationTable`, R7): `invocation` names the open call it
//   was made inside, or nothing, and the call then acts as the plugin.
// * A listener can't cross the pipe: the host sends `{ "$listener": true }` in its place, the daemon puts a function
//   there that sends each value back as `pluginHost.deliver` on a new subscription, and the call's result is
//   `{ subscription }`. `pluginHost.unwatch` ends it, and so does the connection's close (`closeAll`).
import { PLUGINS_METHODS, type HostProcess } from "@waifucave/moss-protocol";
import { randomUUID } from "node:crypto";
import { ContractError } from "../contracts/common";
import type { ApiRouter } from "../contracts/plugin-host";
import { handler, type MethodHandler } from "../rpc/handler";
import { fetchChannel, type FetchChannelOptions } from "./fetch-daemon";
import { socketChannel } from "./socket-daemon";
import type { InvocationTable } from "./invocations";
import { LISTENER_ARG } from "./api-members";

export { LISTENER_ARG };

/** The mark is looked for first: bytes have a key for each byte, so counting the keys of a 1 MB piece held the engine for a tenth of a second and more. */
const isListenerArg = (v: unknown) => typeof v === "object" && v !== null && (v as Record<string, unknown>)[LISTENER_ARG] === true && !Array.isArray(v) && Object.keys(v).length === 1;

export interface ApiChannelOptions {
  /** The process this connection belongs to, from the token it connected with. */
  process: HostProcess;
  router: ApiRouter;
  invocations: InvocationTable;
  /** Sends `pluginHost.deliver` on this connection. */
  deliver(pluginId: string, subscription: string, value: unknown): void;
  /** Sends a notification on this connection: with it, the connection also carries the plugins' `net.fetch`
   *  (`fetchChannel`, fetch-daemon.ts) and `net.socket` (`socketChannel`, socket-daemon.ts). */
  send?(method: string, params: unknown): void;
  /** Tests only: smaller fetch limits (fetch-daemon.ts). */
  fetchLimits?: FetchChannelOptions["limits"];
  /** Whether a plugin runs in this connection's process (`fetchChannel`'s `owns`). */
  owns?: (pluginId: string) => boolean;
  /** Whether a plugin brings models (`socketChannel`'s `models`). */
  models?: (pluginId: string) => boolean;
}

export interface ApiChannel {
  methods: Record<string, MethodHandler>;
  /** A plugin's key was replaced (`SocketChannel.keyReplaced`). */
  keyReplaced(pluginId: string): { closed: number; after: number };
  /** The connection closed: every watch it opened ends. */
  closeAll(): void;
  /** Open watches, for tests and status. */
  readonly watches: number;
  /** Open fetches, for tests and status. */
  readonly fetches: number;
  /** Open sockets, likewise. */
  readonly sockets: number;
}

export function apiChannel(o: ApiChannelOptions): ApiChannel {
  const M = PLUGINS_METHODS;
  const subs = new Map<string, { pluginId: string; stop: () => void }>();
  /** Subscriptions whose call is still opening its source. */
  const opening = new Set<string>();
  const methods: Record<string, MethodHandler> = {
    [M.pluginHostApi.name]: handler(M.pluginHostApi, async (p) => {
      // Its own messages carry it, with its limits: as a call's answer an open socket would go nowhere.
      if (p.call === "net.socket") throw new ContractError("refused", "net.socket opens with pluginHost.socketOpen");
      const caller = o.invocations.callerFor(p.pluginId, p.invocation);
      const raw = Array.isArray(p.args) ? p.args : p.args === undefined ? [] : [p.args];
      let subscription: string | undefined;
      const args = raw.map((a) => {
        if (!isListenerArg(a)) return a;
        if (subscription !== undefined) throw new ContractError("invalid", "a call takes one listener");
        const id = (subscription = `sub_${randomUUID()}`);
        // A value the source gives while it opens (a turn granted at once) goes too: the host keeps it for the
        // subscription its answer names.
        opening.add(id);
        return (value: unknown) => {
          if (subs.has(id) || opening.has(id)) o.deliver(p.pluginId, id, value);
        };
      });
      let result: unknown;
      try {
        const invocation = o.invocations.infoFor(p.pluginId, p.invocation);
        result = await o.invocations.within(p.invocation, () => o.router({ pluginId: p.pluginId, process: o.process, path: p.call, args, caller, ...(invocation !== undefined ? { invocation } : {}) }));
      } finally {
        if (subscription !== undefined) opening.delete(subscription);
      }
      if (subscription === undefined) return { result };
      if (typeof result !== "function") throw new ContractError("failed", `${p.call} took a listener but opened no watch`);
      subs.set(subscription, { pluginId: p.pluginId, stop: result as () => void });
      return { result: { subscription } };
    }),
    [M.pluginHostUnwatch.name]: handler(M.pluginHostUnwatch, (p) => {
      const sub = subs.get(p.subscription);
      if (sub !== undefined && sub.pluginId === p.pluginId) {
        subs.delete(p.subscription);
        sub.stop();
      }
      return { ok: true as const };
    }),
  };
  const send = o.send;
  const fetches = send === undefined ? undefined : fetchChannel({ process: o.process, router: o.router, invocations: o.invocations, send, ...(o.fetchLimits !== undefined ? { limits: o.fetchLimits } : {}), ...(o.owns !== undefined ? { owns: o.owns } : {}) });
  if (fetches !== undefined) Object.assign(methods, fetches.methods);
  const sockets = send === undefined ? undefined : socketChannel({ process: o.process, router: o.router, invocations: o.invocations, send, ...(o.owns !== undefined ? { owns: o.owns } : {}), ...(o.models !== undefined ? { models: o.models } : {}) });
  if (sockets !== undefined) Object.assign(methods, sockets.methods);
  return {
    methods,
    closeAll() {
      for (const [id, sub] of subs) {
        subs.delete(id);
        sub.stop();
      }
      fetches?.closeAll();
      sockets?.closeAll();
    },
    keyReplaced: (pluginId) => sockets?.keyReplaced(pluginId) ?? { closed: 0, after: 0 },
    get watches() {
      return subs.size;
    },
    get fetches() {
      return fetches?.open ?? 0;
    },
    get sockets() {
      return sockets?.open ?? 0;
    },
  };
}

// A code model plugin's adapter, reached through the plugin host (spec §5.2 "Where adapters run: in the plugin host";
// lane B's `PluginHost` contract, its fake until B-M2). Owner: lane A.
//
// The plugin's `models[].adapter` names an export of its host module, an object of handlers (provider-runtime's
// `modelAdapterHandlers`): `describe`, `streamTurn`, `listModels`, `validateCredential`, `countTokens`. This module is
// the core's side of that: `describeModelAdapter` asks once, when the plugin loads, and `pluginHostModelAdapter` is
// the `HostModelAdapter` the core serves to sessions (provider-runtime's `createHostModelAdapterServer`), each call a
// `PluginHost.invoke` or, for a turn, a `PluginHost.stream`.
//
// * A turn has no time limit while it streams: the stream keeps its own limit (`ownLimit`), as a tool call does, and
//   the session's abort cancels it. Discovery and credential checks keep the plugin API's own limits.
// * The caller is the session the call is for (R7: a call a plugin makes while it serves one acts as that session);
//   the core stamps it, never the plugin.
// * Everything that crosses is structured-clone data: the turn's request without its signal, the connection, the
//   events. The plugin's key never does: the plugin reaches its provider through the core's keyed fetch (§5.4).
import type { Caller } from "@waifucave/moss-protocol";
import { MODEL_ADAPTER_INTERFACE_VERSION, ProviderRequestError, type HostModelAdapter, type HostModelAdapterContext, type ModelAdapterDescription, type ProviderEvent, type TurnRequest } from "@waifucave/clover-provider-runtime";
import { ContractError, isContractError } from "../../contracts/common";
import type { PluginHost } from "../../contracts/plugin-host";
import { TURN_WAY_EVENT, type TurnWayEvent } from "@waifucave/moss-plugin-sdk/model-socket";

/** A turn may stream this long at most before the host gives up on it (the adapter's own stall watchdog ends a silent one far sooner). */
export const MODEL_TURN_LIMIT_MS = 6 * 60 * 60_000;

export interface PluginAdapterRef {
  pluginId: string;
  /** The export the manifest names (`models[].adapter`). */
  handler: string;
}

/** Asks the plugin's adapter who it is. Refuses an adapter on another interface version than this core's. */
export async function describeModelAdapter(host: PluginHost, ref: PluginAdapterRef, opts: { timeoutMs?: number } = {}): Promise<ModelAdapterDescription> {
  // The call's limit covers starting the plugin's worker too, which on the first start after an install is cold (a
  // new tree, every bundled plugin starting at once): the caller gives it room.
  const d = await host.invoke<ModelAdapterDescription>({ pluginId: ref.pluginId, handler: ref.handler, method: "describe", args: undefined, caller: { kind: "core" }, ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}) });
  if (d === null || typeof d !== "object" || typeof d.id !== "string" || typeof d.version !== "string") throw new ContractError("failed", `${ref.pluginId}'s adapter did not describe itself`);
  if (d.interfaceVersion !== MODEL_ADAPTER_INTERFACE_VERSION) throw new ContractError("failed", `${ref.pluginId}'s adapter speaks model adapter interface ${String(d.interfaceVersion)}, and this core speaks ${MODEL_ADAPTER_INTERFACE_VERSION}`);
  return d;
}

function withoutSignal(req: TurnRequest): Omit<TurnRequest, "signal"> {
  const { signal: _signal, ...rest } = req;
  return rest;
}

/**
 * What the user reads when the plugin itself fails a call (not its provider): it crashed or its host went away mid-
 * reply (the crash rules start it again), it is stopped, or it couldn't start. A provider's own error (a 429, a bad key)
 * and the session's own cancel pass through as they are. Bounded: the plugin host fails a dead plugin's calls at once.
 */
export function pluginFailure(err: unknown, name: string): unknown {
  if (!isContractError(err) || err.code === "cancelled") return err;
  const reason = err.message.replace(/^plugin stopped: /, "").replace(/^the plugin crashed: /, "");
  if (err.code === "plugin_stopped") {
    return new ProviderRequestError({ code: "server", retryable: false, message: `The ${name} model plugin is stopped (${reason}), so this reply couldn't run. Turn it on in Settings → Plugins, then send again.` });
  }
  if (err.code === "failed" && /^the plugin crashed/.test(err.message)) {
    return new ProviderRequestError({ code: "server", retryable: false, message: `The ${name} model plugin stopped during this reply (${reason}). MOSS starts it again: send again to retry.` });
  }
  if (err.code === "not_installed" || err.code === "failed" || err.code === "refused" || err.code === "timeout") {
    return new ProviderRequestError({ code: "server", retryable: false, message: `The ${name} model plugin couldn't run this reply (${err.message}). Send again to retry, or check it in Settings → Plugins.` });
  }
  return err;
}

/** A stream whose plugin-side failure reads as `pluginFailure` says. */
async function* readable<T>(stream: AsyncIterable<T>, name: string): AsyncGenerator<T, void, undefined> {
  try {
    yield* stream;
  } catch (err) {
    throw pluginFailure(err, name);
  }
}

/** The plugin's adapter as the core serves it to one session. `name`: the plugin's, as the user knows it. `went`: told how a turn
 *  goes, for the conversation it is of (`turn-ways.ts`), where the plugin says it (`overWebSocket`). */
export function pluginHostModelAdapter(host: PluginHost, ref: PluginAdapterRef, opts: { caller: Caller; session?: string; countTokens?: boolean; name?: string; went?: (conversation: string, way: unknown) => void }): HostModelAdapter {
  const name = opts.name ?? ref.pluginId;
  const plain = <T>(p: Promise<T>): Promise<T> => p.catch((err: unknown) => { throw pluginFailure(err, name); });
  const base = { pluginId: ref.pluginId, handler: ref.handler, caller: opts.caller, ...(opts.session !== undefined ? { session: opts.session } : {}) };
  // The A-M2 review: a connection's own `headers` (a user's gateway headers, for the core's generic adapters) never
  // cross to a code plugin; none of the bundled ones reads them, and a header value can be a credential.
  const callArgs = (ctx: HostModelAdapterContext) => {
    const { headers: _headers, ...connection } = ctx.connection as typeof ctx.connection & { headers?: unknown };
    return { connection, stallTimeoutMs: ctx.stallTimeoutMs };
  };
  const adapter: HostModelAdapter = {
    async *streamTurn(req: TurnRequest, ctx: HostModelAdapterContext): AsyncGenerator<ProviderEvent, void, undefined> {
      const events = readable(host.stream<ProviderEvent | TurnWayEvent, void>({ ...base, method: "streamTurn", args: { ...callArgs(ctx), req: withoutSignal(req) }, signal: ctx.signal, timeoutMs: MODEL_TURN_LIMIT_MS, ownLimit: true }), name);
      for await (const event of events) {
        if (event.type === TURN_WAY_EVENT) opts.went?.(req.cacheKey ?? opts.session ?? "", event.way);
        else yield event;
      }
    },
    listModels: (ctx) => plain(host.invoke({ ...base, method: "listModels", args: { ...callArgs(ctx), limits: ctx.limits }, signal: ctx.signal, timeoutMs: ctx.limits.timeoutMs })),
    validateCredential: (ctx) => plain(host.invoke({ ...base, method: "validateCredential", args: callArgs(ctx), signal: ctx.signal })),
  };
  if (opts.countTokens === true) adapter.countTokens = (req, ctx) => plain(host.invoke<number>({ ...base, method: "countTokens", args: { ...callArgs(ctx), req: withoutSignal(req) }, signal: ctx.signal }));
  return adapter;
}

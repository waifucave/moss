// The `streams` area of the plugin API (spec §5.4 "Streams"), served to both halves of a plugin: `open` and `accept` (the
// two ends' watches) and `write`, `end`, `cancel` and `ack` over the daemon's one hub (`./hub.ts`). No capability: a
// stream connects only one plugin's own two halves, so the caller's own plugin is all it names. The SDK makes the Web
// streams a plugin sees from these (`@waifucave/moss-plugin-sdk/streams`).
import { ContractError } from "../contracts/common";
import { listenerArg, stringArg, type ApiCallContext, type ApiHandlers } from "../plugin-host/api/router";
import type { StreamEvent, StreamHub } from "./hub";

export interface StreamsApiOptions {
  hub: StreamHub;
  /** Starts a plugin's host half that isn't up yet, and settles once it runs: true when it wasn't up, false when it was, or there is none.
   *  A component's stream brings its other half up, as its `host.call` does. */
  startHost?(pluginId: string): Promise<boolean>;
}

/** How long a host half that has just started has to say it accepts the stream. */
const ACCEPT_AFTER_START_MS = 2_000;

const who = (ctx: ApiCallContext) => ({ pluginId: ctx.pluginId, side: ctx.process });

/** `streams.fromEngine` / `streams.intoEngine`: a named stream a core feature offers (`StreamHub.offer`), opened by a component or a
 *  host half that holds the offer's capability (its OK granted it). The plugin never learns what feature serves it. */
function engineOpen(o: StreamsApiOptions, dir: "from" | "into", ctx: ApiCallContext, args: readonly unknown[]): () => void {
  const name = stringArg(args, 0, "a stream's name", 128);
  const opts = args[1];
  if (opts !== undefined && opts !== null && (typeof opts !== "object" || Array.isArray(opts))) throw new ContractError("invalid", "a stream's options are an object: { meta? }");
  const found = o.hub.offerFor(name);
  if (found === undefined) throw new ContractError("not_found", `no stream named "${name}" is offered`);
  const { capability, allows } = found.offer;
  if (allows !== undefined) {
    if (!allows.call(found.offer, who(ctx), found.rest)) throw new ContractError("refused", `the stream "${name}" isn't open to this caller`);
  } else if (capability === undefined || !ctx.record.granted.includes(capability)) {
    throw new ContractError("refused", `a stream named "${name}" is for a plugin that holds ${capability ?? "a capability"}; its OK doesn't`);
  }
  const open = dir === "from" ? found.offer.from : found.offer.into;
  if (open === undefined) throw new ContractError("not_found", `the stream "${name}" isn't offered ${dir === "from" ? "to read" : "to write"}`);
  return open.call(found.offer, who(ctx), found.rest, listenerArg<StreamEvent>(args, 2));
}

export function streamsApi(o: StreamsApiOptions): ApiHandlers {
  return {
    "streams.fromEngine": (ctx, args) => engineOpen(o, "from", ctx, args),
    "streams.intoEngine": (ctx, args) => engineOpen(o, "into", ctx, args),
    "streams.accept": (ctx, args) => o.hub.accept(who(ctx), stringArg(args, 0, "a stream's name", 128), listenerArg<StreamEvent>(args, 1)),
    "streams.open": (ctx, args) => {
      const name = stringArg(args, 0, "a stream's name", 128);
      const opts = args[1];
      if (opts !== undefined && opts !== null && (typeof opts !== "object" || Array.isArray(opts))) throw new ContractError("invalid", "a stream's options are an object: { meta? }");
      const listener = listenerArg<StreamEvent>(args, 2);
      const open = () => o.hub.open(who(ctx), name, (opts as { meta?: unknown } | null | undefined)?.meta, listener);
      if (ctx.process !== "ui" || o.startHost === undefined || o.hub.accepts(who(ctx), name)) return open();
      return o.startHost(ctx.pluginId).then((started) => (started ? o.hub.accepted(who(ctx), name, ACCEPT_AFTER_START_MS) : undefined)).then(open);
    },
    "streams.write": (ctx, args) => o.hub.write(stringArg(args, 0, "a stream's id", 128), who(ctx), args[1]),
    "streams.end": (ctx, args) => {
      o.hub.end(stringArg(args, 0, "a stream's id", 128), who(ctx), args[1]);
    },
    "streams.cancel": (ctx, args) => {
      const reason = args[1];
      if (reason !== undefined && reason !== null && typeof reason !== "string") throw new ContractError("invalid", "a cancel's reason is a string");
      o.hub.cancel(stringArg(args, 0, "a stream's id", 128), who(ctx), reason ?? undefined);
    },
    "streams.ack": (ctx, args) => {
      o.hub.ack(stringArg(args, 0, "a stream's id", 128), who(ctx), args[1]);
    },
  };
}

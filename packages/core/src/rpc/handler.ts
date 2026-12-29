// The helpers every lane's protocol methods are written with (H-M1's ask: lanes D and H each had a copy): a handler
// checks its params with the method's own schema, acts as the caller the server gives it, and fails with the JSON-RPC
// code a client branches on. The server (lane C's endpoint, the link's peer side) applies the allow lists, the
// capabilities and `userOnly` before a handler runs; handlers check the caller again where they change something.
// Owner: lane B, for every lane that serves methods.
import { MOSS_ERR, ERR, type DEVICES_METHODS, type Caller, type Level, type MethodSpec } from "@waifucave/moss-protocol";
import type { z } from "zod";
import { ContractError, isContractError, RPC_ERROR_OF, type Unsubscribe } from "../contracts/common";

/** A JSON-RPC failure with the code a client branches on. Its message never holds a secret. */
export class MethodError extends Error {
  constructor(readonly code: number, message: string, readonly data?: Record<string, unknown>) {
    super(message);
    this.name = "MethodError";
  }
}

/** The JSON-RPC error for anything a handler throws: a contract's failure by its code (`RPC_ERROR_OF`, or the detail's
 *  own `rpc`), anything else internal. */
export function toMethodError(err: unknown): MethodError {
  if (err instanceof MethodError) return err;
  if (isContractError(err)) {
    const rpc = typeof err.detail?.rpc === "number" ? err.detail.rpc : undefined;
    const code = rpc ?? RPC_ERROR_OF[err.code] ?? {
      not_found: ERR.NOT_FOUND, invalid: ERR.INVALID_PARAMS, invalid_args: ERR.INVALID_PARAMS, refused: ERR.INVALID_REQUEST, closed: ERR.INVALID_REQUEST,
      conflict: ERR.INVALID_REQUEST, timeout: ERR.INTERNAL, cancelled: ERR.INTERNAL,
    }[err.code as string] ?? ERR.INTERNAL;
    // `invalid_args` carries where the args failed, so a client can point at the field (never the value).
    const where = err.code === "invalid_args" ? { path: err.detail?.path, keyword: err.detail?.keyword } : {};
    // What a refused start is about (`START_ABOUT`), so a page says it at the right place.
    const about = typeof err.detail?.about === "string" ? { about: err.detail.about } : {};
    // A call that had gone out when the link was lost: what it asked for may be done.
    const flight = err.detail?.lostInFlight === true ? { lostInFlight: true } : {};
    // The same failure in MOSS's words alone, where the message ends in what something else threw: a tool says this one.
    const said = typeof err.detail?.said === "string" ? { said: err.detail.said } : {};
    return new MethodError(code, err.message, { code: err.code, ...where, ...about, ...flight, ...said });
  }
  return new MethodError(ERR.INTERNAL, err instanceof Error ? err.message : String(err));
}

/** Who calls, and for a connection that takes events (`session.attach`), where they go: the connection's sender and
 *  what it follows, each with the unsubscribe the connection's close runs. */
export interface MethodContext {
  caller: Caller;
  /** What the connection's client said it can do (`MossHelloParams.features`). */
  features?: readonly string[];
  stream?: { send(event: unknown): void; follows: Map<string, Unsubscribe> };
  /** The person made the call on another of their environments (its device), which carried it here (links/one-door.ts); `phone`: from a phone there. */
  from?: { device: string; phone?: true };
  /** The engine makes the person's start for a session whose agent asked for it (`Sessions`): that session, and the level it never works above. */
  by?: { session: string; atMost: Level };
  /** An agent chose what it starts with and its name, so it isn't what the person started last. Neither is ever taken from a connection here. */
  named?: { title?: string };
  /** A session of the person's whose whole conversation this start begins with (`agents/begins-knowing.ts`). The engine's own word too, never a connection's. */
  copyOf?: string;
  /** The start's own id, from the environment it was pressed at (`Lives.once`): asked again under it, also after this engine started again, it is the
   *  same session. */
  once?: string;
  /** The person's message as it came to the environment that carried it here: from which device, whose signature it bears, and when. */
  sent?: SentFrom;
  /** It was made in a window of MOSS Code, here or on the environment that carried it (`mcp-apps/window-words.ts`). */
  window?: true;
  /** The window or phone it was made in, or was carried from, can show a tool's page (MCP Apps): MOSS's own window, MOSS Code's, or a phone that says
   *  so (`mcp-pages`). A server is told only of the person's own turn from one (`WindowWords`). */
  pages?: true;
  /** A message of the person's own: the environment that carried it here took it from them itself, never from a bot, a session or a plugin. Read from
   *  the one door alone (`KeptAct.person`), never from a connection here. */
  person?: true;
  /** What was said stands in its conversation: the next call about that session may go (`links/in-order.ts`), before this one is answered. */
  stands?: () => void;
}

/** What goes with a carried message beside the message itself (`peer.session.send`'s other params). */
export type SentFrom = Pick<z.output<typeof DEVICES_METHODS.peerSessionDeliver.params>, "device" | "sentAt" | "spoken">;

export type MethodHandler = (params: unknown, ctx: MethodContext) => Promise<unknown>;

export interface HandlerOptions {
  /** A method of the plugin-host link (the core and a plugin-host process), never the public RPC: a failure crosses as
   *  the contract's error with its `detail` (the link's `errorToWire` carries it; the keyed fetch's own code rides in
   *  `detail.fetch`), and bad params as `invalid`, instead of being mapped to a JSON-RPC code that drops the detail. */
  link?: boolean;
}

/** Wraps an implementation in the method's params check and the error mapping. */
export function handler<S extends MethodSpec>(
  spec: S,
  impl: (params: z.output<S["params"]>, ctx: MethodContext) => Promise<z.input<S["result"]>> | z.input<S["result"]>,
  opts: HandlerOptions = {},
): MethodHandler {
  return async (raw, ctx) => {
    const parsed = spec.params.safeParse(raw);
    if (!parsed.success) {
      const message = `${spec.name}: ${parsed.error.issues.map((i) => `${i.path.join(".") || "params"}: ${i.message}`).join("; ")}`;
      throw opts.link === true ? new ContractError("invalid", message) : new MethodError(ERR.INVALID_PARAMS, message);
    }
    try {
      return await impl(parsed.data as z.output<S["params"]>, ctx);
    } catch (err) {
      if (opts.link === true && isContractError(err)) throw err;
      throw toMethodError(err);
    }
  };
}

/** Refuses anyone but the user (`NOT_THE_USER`). */
export function requireUser(ctx: MethodContext, what: string): Extract<Caller, { kind: "user" }> {
  if (ctx.caller.kind !== "user") throw new MethodError(MOSS_ERR.NOT_THE_USER, `only the user can ${what}`);
  return ctx.caller;
}

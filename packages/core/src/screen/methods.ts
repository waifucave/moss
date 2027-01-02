// The calls another of the person's devices makes to watch and drive this computer's screen (protocol `screen.ts`):
// `screen.displays`, `screen.watch` and `screen.stop`, for a phone's link and for `peer.call`. Also the app's two calls for the
// macOS grants of the helper: `screen.permissions` (reads, never prompts) and `screen.ask` (the person's own press). The server applies the
// allow list and `noSessions` before a handler runs; here the device is taken from the authenticated
// link the call came on, never from the params, and a call that didn't come on a device's link is refused.
import { ERR, MOSS_ERR, SCREEN_METHODS } from "@waifucave/moss-protocol";
import { handler, MethodError, requireUser, type MethodContext, type MethodHandler } from "../rpc/handler";
import { awayReader } from "./away";
import { onlyHere, viewerOf } from "../links/through-here";
import { ScreenError, type ScreenErrorCode, type ScreenHost } from "./host";

export interface ScreenMethodOptions {
  host: ScreenHost;
  /** This environment's name now. */
  self?: () => string;
  /** Who watches, from the authenticated link (`viewerOf` by default). */
  deviceOf?: (ctx: MethodContext) => string | undefined;
  /** A viewer behind another environment is linked to that one through a relay, or isn't (`ThroughHere.relayed`). */
  relayed?: (viewer: string, on: boolean) => void;
  /** What can't be done from elsewhere while no one is here (`away.ts`). */
  away?: () => Promise<string[]>;
}

const CODES: Readonly<Record<ScreenErrorCode, number>> = {
  unavailable: ERR.INVALID_REQUEST,
  no_display: ERR.INVALID_PARAMS,
  busy: ERR.INVALID_REQUEST,
  offline: MOSS_ERR.COMPUTER_OFFLINE,
  failed: ERR.INVALID_REQUEST,
  not_found: ERR.NOT_FOUND,
  closed: ERR.INVALID_REQUEST,
};

async function run<T>(work: () => Promise<T> | T): Promise<T> {
  try {
    return await work();
  } catch (e) {
    if (e instanceof ScreenError) throw new MethodError(CODES[e.code], e.message, { code: e.code });
    throw e;
  }
}

/** The answer with its reason cut to the protocol's length. */
function withReason<T extends { reason?: string }>(a: T): T {
  return a.reason === undefined ? a : { ...a, reason: a.reason.slice(0, 256) };
}

export function screenMethodHandlers(o: ScreenMethodOptions): Record<string, MethodHandler> {
  const { host } = o;
  const M = SCREEN_METHODS;
  const away = o.away ?? awayReader(host.os);
  const deviceOf = (ctx: MethodContext): string => {
    const device = o.deviceOf?.(ctx) ?? viewerOf(ctx);
    if (device === undefined) throw new MethodError(MOSS_ERR.ROLE_REFUSED, "a screen goes to a device: this call didn't come on a device's link");
    return device;
  };
  const asked = (p: { computer?: string }): void => { try { onlyHere(p.computer, o.self?.()); } catch (e) { throw new MethodError(ERR.INVALID_REQUEST, (e as Error).message, { code: "refused" }); } };
  return {
    [M.screenDisplays.name]: handler(M.screenDisplays, async (p, ctx) => {
      deviceOf(ctx);
      asked(p);
      const [out, lines] = await Promise.all([host.displays(), away()]);
      return { ...(o.self === undefined ? {} : { computer: o.self() }), displays: out.displays, ...(out.reason !== undefined ? { reason: out.reason.slice(0, 256) } : {}), os: host.os, ...(out.displays.length > 0 && lines.length > 0 ? { away: lines } : {}) };
    }),
    [M.screenWatch.name]: handler(M.screenWatch, async (p, ctx) => {
      const device = deviceOf(ctx);
      asked(p);
      o.relayed?.(device, p.relayed === true && ctx.from !== undefined);
      return run(() => host.watch({ device, display: p.display, ...(p.preview ? { preview: true } : {}), ...(p.maxKbps !== undefined ? { maxKbps: p.maxKbps } : {}), ...(p.window !== undefined ? { window: p.window } : {}), ...(p.codecs !== undefined ? { codecs: p.codecs } : {}) }));
    }),
    [M.screenPermissions.name]: handler(M.screenPermissions, async (p) => withReason(await host.permissions({ kept: p.fresh !== true }))),
    [M.screenAsk.name]: handler(M.screenAsk, async (_p, ctx) => {
      // The only call that makes macOS prompt: the server has already limited it to the person's own window; this checks the caller too.
      requireUser(ctx, "ask macOS to allow screen viewing");
      return withReason(await host.ask());
    }),
    [M.screenStop.name]: handler(M.screenStop, async (p, ctx) => {
      const device = deviceOf(ctx);
      asked(p);
      return run(() => {
        host.stop({ device, stream: p.stream });
        return { ok: true as const };
      });
    }),
  };
}

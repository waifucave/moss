// The browser's protocol methods as the daemon's server serves them (plan §4 L; lane B's `handler`, lane C's endpoint):
// `browser.tabs`, `open`, `close`, `navigate`, `show`, `hide`, `hold`, `screenshot`, `cdp`, `stream` and the app's
// `browser.report`. Each handler acts as the caller the server gives it (`browserCallerOf`) and fails with the JSON-RPC
// code a client branches on (a refusal carries the browser's own code in `data.code`). The server applies the role and
// capability lists and `userOnly` before a handler runs (`BROWSER_METHODS`); `hold` (the person) and `report` (the app's own connection) check the caller again.
//
//   const handlers = browserMethodHandlers({ service: browser.service });
//   for (const [name, fn] of Object.entries(handlers)) server.serve(name, fn);   // lane INT
//
// What the daemon registers from here (`daemon-parts.ts`): `browserViewerHandlers` (`browser.watchable` and
// `browser.stream`, for a phone's link and `peer.call`, so another of the person's devices can watch a tab) and
// `browserStreamDataHandlers` (`browser.stream.data`, the app's encoded chunks, from the pages' owner only).
import { BROWSER_METHODS, BROWSER_POINT_PICTURE_B64_MAX, MOSS_ERR, ERR, type Caller } from "@waifucave/moss-protocol";
import { decodeStrictBase64 } from "../agent/stage-image";
import { MossRpcError, type MossConn, type MossHandler } from "../ipc/moss";
import { handler, MethodError, type MethodContext, type MethodHandler } from "../rpc/handler";
import { MAX_VIEWPORT_PIXELS, type AppTabEvent, type StreamChunk } from "./contract";
import { onlyHere, viewerOf } from "../links/through-here";
import { BrowserError, type BrowserErrorCode } from "./policy";
import type { DeviceViews } from "./device-view";
import { PagePoints } from "./point-page";
import type { RemoteTake } from "./remote-take";
import { browserCallerOf, type BrowserCaller, type BrowserService, type ProtocolCaller } from "./service";

export interface BrowserMethodOptions {
  service: BrowserService;
  /** The session a plugin is serving a tool call for, when the call is one (R7): the core binds it from the tool
   *  call's own context, never from anything the plugin says. */
  servingToolCall?: (ctx: MethodContext) => Extract<ProtocolCaller, { kind: "session" | "peer" }> | undefined;
  /** Who a `browser.stream` goes to, from the authenticated link, never from the params (`viewerOf` by default). */
  deviceOf?: (ctx: MethodContext) => string | undefined;
  /** This environment's name now. */
  self?: () => string;
  /** A viewer behind another environment is linked to that one through a relay, or isn't (`ThroughHere.relayed`). */
  relayed?: (viewer: string, on: boolean) => void;
}

const NOT_FOUND: ReadonlySet<BrowserErrorCode> = new Set(["no_tab", "tab_closed"]);

/** A browser refusal as the JSON-RPC error a client branches on, its own code kept in `data.code`. */
function failure(e: unknown): never {
  if (e instanceof BrowserError) {
    throw new MethodError(NOT_FOUND.has(e.code) ? ERR.NOT_FOUND : e.code === "needs_ok" ? MOSS_ERR.CAPABILITY_REFUSED : ERR.INVALID_REQUEST, e.message, { code: e.code });
  }
  throw e;
}

async function run<T>(work: () => Promise<T> | T): Promise<T> {
  try {
    return await work();
  } catch (e) {
    return failure(e);
  }
}

const asked = (o: Pick<BrowserMethodOptions, "self">, p: { computer?: string }): void => { try { onlyHere(p.computer, o.self?.()); } catch (e) { throw new MethodError(ERR.INVALID_REQUEST, (e as Error).message, { code: "refused" }); } };

export function browserMethodHandlers(o: BrowserMethodOptions): Record<string, MethodHandler> {
  const { service } = o;
  const caller = (ctx: MethodContext): BrowserCaller => browserCallerOf(ctx.caller as ProtocolCaller, o.servingToolCall?.(ctx));
  // A viewer's calls (`browser.watchable`, `browser.picture`, `browser.stream`): the person on their phone is the person (their link
  // says so), and so is the person at another of their computers (`peer.call`'s `as.kind: "user"`, from the device the
  // link authenticated): all of this computer's tabs, a bot's, a coding session's and their own. Another computer's
  // session (`as.kind: "session"`) is held to its own tabs, as for every other call of a peer.
  const viewer = (ctx: MethodContext): BrowserCaller => {
    const c = ctx.caller as Caller;
    return c.kind === "peer" && c.asKind === "user" && o.servingToolCall?.(ctx) === undefined ? { kind: "user" } : caller(ctx);
  };
  const M = BROWSER_METHODS;
  const handlers: Record<string, MethodHandler> = {};
  const add = (name: string, fn: MethodHandler): void => {
    handlers[name] = fn;
  };
  add(M.browserTabs.name, handler(M.browserTabs, async (p, ctx) => ({ tabs: await run(() => service.list(caller(ctx), { ...(p.owner !== undefined ? { owner: p.owner } : {}), ...(p.computer !== undefined ? { computer: p.computer } : {}) })) })));
  add(M.browserOpen.name, handler(M.browserOpen, async (p, ctx) => ({
    tab: await run(() => service.open(caller(ctx), { owner: p.owner, ...(p.url !== undefined ? { url: p.url } : {}), ...(p.computer !== undefined ? { computer: p.computer } : {}), ...(p.show !== undefined ? { show: p.show } : {}) })),
  })));
  add(M.browserClose.name, handler(M.browserClose, async (p, ctx) => {
    await run(() => service.close(caller(ctx), p.id));
    return { ok: true as const };
  }));
  add(M.browserNavigate.name, handler(M.browserNavigate, async (p, ctx) => ({ tab: await run(() => service.navigate(caller(ctx), p.id, p.url)) })));
  add(M.browserShow.name, handler(M.browserShow, async (p, ctx) => ({ tab: await run(() => service.show(caller(ctx), p.id, p.view, p.viewport)) })));
  add(M.browserHide.name, handler(M.browserHide, async (p, ctx) => ({ tab: await run(() => service.hide(caller(ctx), p.id)) })));
  add(M.browserHold.name, handler(M.browserHold, async (p, ctx) => {
    // The person's gesture in the view, seen by the app's own connection (§5.5's rule for sends).
    if ((ctx.caller as Caller).kind !== "user") throw new MethodError(MOSS_ERR.NOT_THE_USER, "only the user can take or give back a tab");
    await run(() => service.hold(p.id, p.held));
    return { ok: true as const };
  }));
  add(M.browserScreenshot.name, handler(M.browserScreenshot, async (p, ctx) => run(() => service.screenshot(caller(ctx), p.id, { ...(p.format !== undefined ? { format: p.format } : {}), ...(p.quality !== undefined ? { quality: p.quality } : {}) }))));
  add(M.browserCdp.name, handler(M.browserCdp, async (p, ctx) => ({ result: await run(() => service.cdp(caller(ctx), p.id, p.method, p.params, p.viewport !== undefined ? { viewport: p.viewport } : {})) })));
  add(M.browserWatchable.name, handler(M.browserWatchable, async (p, ctx) => { asked(o, p); return { tabs: service.tabs(viewer(ctx)), ...(o.self === undefined ? {} : { computer: o.self() }) }; }));
  add(M.browserPicture.name, handler(M.browserPicture, async (p, ctx) => { asked(o, p); return run(() => service.picture(viewer(ctx), p.id, p.after)); }));
  add(M.browserStream.name, handler(M.browserStream, async (p, ctx) => {
    const device = o.deviceOf?.(ctx) ?? viewerOf(ctx);
    if (device === undefined) throw new MethodError(MOSS_ERR.ROLE_REFUSED, "a stream goes to a device: this call didn't come on a device's link");
    asked(o, p);
    if (p.on) o.relayed?.(device, p.relayed === true && ctx.from !== undefined);
    return run(() => service.stream(viewer(ctx), p.id, { on: p.on, ...(p.maxKbps !== undefined ? { maxKbps: p.maxKbps } : {}), ...(p.codecs !== undefined ? { codecs: p.codecs } : {}), ...(p.window !== undefined ? { window: p.window } : {}) }, device));
  }));
  add(M.browserReport.name, handler(M.browserReport, async (p, ctx) => {
    // Only the app's own connection tells the core what happened to its tabs.
    const c = ctx.caller as Caller;
    if (c.kind !== "user" || c.client !== "app") throw new MethodError(MOSS_ERR.ROLE_REFUSED, "only the app reports on its tabs");
    service.report(p.events as AppTabEvent[]);
    return { ok: true as const };
  }));
  return handlers;
}

/** The calls another device of the person makes to watch a tab, and nothing else of `browser.*` (the app's and the
 *  layers' calls have their own doors, `rpc-handlers.ts` and `app-port.ts`): `browser.watchable`, `browser.picture` and `browser.stream`,
 *  for a phone's link and for `peer.call`. Register them by these names, never the whole record. */
export function browserViewerHandlers(o: BrowserMethodOptions): Record<string, MethodHandler> {
  const all = browserMethodHandlers(o);
  const names = [BROWSER_METHODS.browserWatchable.name, BROWSER_METHODS.browserPicture.name, BROWSER_METHODS.browserStream.name];
  return Object.fromEntries(names.map((n) => [n, all[n]!]));
}

/** `browser.take` and a device's `browser.giveBack` (a phone's link, or another computer's `peer.call`): the person takes over a
 *  tab they are watching, and gives it back. Only the person's own call: a session's, a plugin's or the core's (here, or on the
 *  calling computer) is refused, and the device is the one the authenticated link says, never a param. `giveBack` is also the
 *  layer's (`rpc-handlers.ts`), which hands every other role to this one. */
export function browserTakeHandlers(o: { take: RemoteTake; views?: DeviceViews } & Pick<BrowserMethodOptions, "deviceOf" | "self"> & Partial<Pick<BrowserMethodOptions, "service">>): Record<"browser.take" | "browser.giveBack" | "browser.device" | "browser.point", MethodHandler> {
  const M = BROWSER_METHODS;
  const person = (ctx: MethodContext): string => {
    const c = ctx.caller as Caller;
    const own = c.kind === "user" || (c.kind === "peer" && c.asKind === "user" && c.sessionId === undefined);
    if (!own) throw new MethodError(MOSS_ERR.NOT_THE_USER, "taking over a tab is the person's own");
    const device = o.deviceOf?.(ctx) ?? viewerOf(ctx);
    if (device === undefined) throw new MethodError(MOSS_ERR.ROLE_REFUSED, "a take comes from a device: this call didn't come on a device's link");
    return device;
  };
  const points = new PagePoints();
  return {
    // The person shows a tab they watch as a phone's or a tablet's page (`device-view.ts`).
    [M.browserDevice.name]: handler(M.browserDevice, async (p, ctx) => {
      const device = person(ctx);
      asked(o, p);
      if (o.views === undefined) throw new MethodError(ERR.INVALID_REQUEST, "this environment shows no page as a device", { code: "refused" });
      await run(() => o.views!.show(device, p.id, p.stream, p.device));
      return { ok: true as const };
    }),
    // The person points at a part of a page from their phone: the desktop panel's reading, with the picture they point in.
    [M.browserPoint.name]: handler(M.browserPoint, async (p, ctx) => {
      person(ctx);
      asked(o, p);
      const service = o.service;
      if (service === undefined) throw new MethodError(ERR.INVALID_REQUEST, "this environment has no browser", { code: "refused" });
      return run(async () => {
        const said = await points.point((tab, method, params) => service.cdp({ kind: "user" }, tab, method, params), p.id, p.of);
        return p.of === undefined ? { ...said, picture: await pictureFor(service, p.id) } : said;
      });
    }),
    [M.browserTake.name]: handler(M.browserTake, async (p, ctx) => {
      const device = person(ctx);
      asked(o, p);
      await run(() => o.take.take(device, p.id, p.stream));
      return { ok: true as const };
    }),
    [M.browserGiveBack.name]: handler(M.browserGiveBack, async (p, ctx) => {
      const device = person(ctx);
      asked(o, p);
      await run(() => o.take.giveBack(device, p.id));
      return { ok: true as const };
    }),
  } as Record<"browser.take" | "browser.giveBack" | "browser.device" | "browser.point", MethodHandler>;
}

/** The page's picture for a phone, as good as one frame of its link takes. */
async function pictureFor(service: Pick<BrowserService, "screenshot">, tab: string): Promise<{ format: "jpeg"; data: string }> {
  for (const quality of [80, 60, 40, 20]) {
    const shot = await service.screenshot({ kind: "user" }, tab, { format: "jpeg", quality });
    if (shot.format === "jpeg" && shot.data.length <= BROWSER_POINT_PICTURE_B64_MAX) return { format: "jpeg", data: shot.data };
  }
  throw new BrowserError("page_failed", "The page is too large to point at from the phone. Choose a smaller size for it.");
}

/** `browser.stream.data`: the encoded chunks of a streamed tab, from the connection that runs the browser's pages (the
 *  same rule as `host.tab.frame`: role `app`, and `owner`, the daemon's `pagesOwner`), fed to the service's stream
 *  sender. A chunk for a stream the sender doesn't know (it ended, or it is a window's own picture stream) is dropped
 *  and answered ok. */
export function browserStreamDataHandlers(getService: () => BrowserService | undefined, owner: (conn: MossConn) => boolean = () => true): Record<"browser.stream.data", MossHandler> {
  return {
    "browser.stream.data": async (conn, raw) => {
      if (conn.role !== "app" || !owner(conn)) throw new MossRpcError(MOSS_ERR.NOT_THE_USER, "a tab's stream comes from the program that runs the browser's pages");
      const p = BROWSER_METHODS.browserStreamData.params.safeParse(raw);
      if (!p.success) throw new MossRpcError(ERR.INVALID_PARAMS, "browser.stream.data takes a stream and a chunk");
      const service = getService();
      if (service === undefined) throw new MossRpcError(ERR.RETRY, "the browser isn't up yet", { code: "not_yet" });
      const chunk = chunkOf(p.data.chunk);
      if (chunk === undefined) throw new MossRpcError(ERR.INVALID_PARAMS, "the chunk isn't what its kind says");
      service.streamData(p.data.stream, chunk);
      return { ok: true };
    },
  };
}

/** A wire chunk as the stream sender takes it: a frame's bytes decoded, a config within the viewport's area. */
function chunkOf(c: { kind: "config"; codec: "h264" | "vp8" | "jpeg"; width: number; height: number; codecString: string } | { kind: "frame"; key: boolean; timestamp: number; data: string } | { kind: "ended"; reason: "stopped" | "closed" | "failed"; message?: string | undefined }): StreamChunk | undefined {
  switch (c.kind) {
    case "config":
      return c.width * c.height <= MAX_VIEWPORT_PIXELS ? { kind: "config", codec: c.codec, width: c.width, height: c.height, codecString: c.codecString } : undefined;
    case "frame": {
      const data = decodeStrictBase64(c.data);
      return data === undefined ? undefined : { kind: "frame", key: c.key, timestamp: c.timestamp, data };
    }
    case "ended":
      return c.message !== undefined ? { kind: "ended", reason: c.reason, message: c.message } : { kind: "ended", reason: c.reason };
  }
}

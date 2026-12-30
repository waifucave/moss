// The engine's door for the background host (spec revision 19, §3.1, §3.4, §12.1, items 111 and 112; lane HS): the
// host's own calls (`host.ready`, `host.exiting`, `host.menu`), the windows' views of its tabs (`browser.view.*`), and
// the `host_changed` event, over the `EngineHostSupervisor`.
//
// * Only the host's program calls the host's methods: the connection's program is `host` (`MossConn.program`, lane RT's
//   surface door: the signed identity on macOS, the hello's surface plus the caller check where the OS signs no running
//   image). Every `app` connection may reach these methods by the role's allow list; this is the check.
// * One host connection at a time: its close (its process ended, or the heartbeat ended it) is the supervisor's `exited`,
//   a crash unless it said `host.exiting` first. The daemon hands every close to `closed` (the MOSS server's `onClosed`).
// * `browser.view.input` is the person's input: only from a window's program (`code` or `moss`, whose main process saw
//   the press come from the hardware), only on a stream that connection opened, and only to a tab that window may take
//   input on: MOSS Code's, a code session's tab or the person's own; MOSS's (the bots app), a bot's tab. Taking a bot's
//   tab over from MOSS's window is the owner's ruling of 2026-12-10 (the spec's browser section); MOSS Code's sees no
//   bot's tab once the bots are MOSS's.
import { screenFilled } from "./full-screen";
import { ERR, MOSS_ERR, HOST_METHODS, type HostExitReason, type MidWork, type MossWindow, type Program, type TabInputEvent, type TabView } from "@waifucave/moss-protocol";
import { randomUUID } from "node:crypto";
import { MossRpcError, type MossConn, type MossHandler } from "../ipc/moss";
import type { HostStatus } from "../contracts/host-supervisor";
import type { EngineHostSupervisor } from "./supervisor";
import type { EngineTabFrames, TabFrame, TabFrames } from "./tab-frames";

/** How long the host has to take one batch of the person's input. */
export const HOST_TAB_INPUT_TIMEOUT_MS = 5_000;
/** How long the host has to answer `host.stop` (it then exits; its close is what the supervisor waits for). */
export const HOST_STOP_TIMEOUT_MS = 5_000;

/** The program a connection is (lane RT's door put it there at the hello); never a call's own word. */
export function programOf(conn: MossConn): Program | undefined {
  return conn.program;
}

/** Where the bots live (lane BT's one switch, `bots/source.ts`): `code` while MOSS Code's window still shows them (the
 *  switch at its default, `plugins`), `moss` once they are served as records to the MOSS app. The controller's ruling:
 *  the views' rule follows it, here and nowhere else. */
export type BotsShownIn = "code" | "moss";

/** Which tabs a window may see. While MOSS Code shows the bots, its window sees every tab as today's does (and MOSS's
 *  sees bots' tabs). Once the bots are MOSS's: MOSS Code's window code sessions' and the person's own, MOSS's bots'. */
export function viewMayShow(program: Program | undefined, tab: Pick<TabView, "owner">, bots: BotsShownIn = "moss"): boolean {
  if (program === "moss") return tab.owner.kind === "bot";
  if (program === "code") return tab.owner.kind === "session" || tab.owner.kind === "user" || (bots === "code" && tab.owner.kind === "bot");
  return false;
}

/** Which tabs take the person's input from a view: MOSS Code's, on a code session's tab or the person's own, and on a
 *  bot's while MOSS Code still shows the bots (today's rule, unchanged); MOSS's (the bots app), on a bot's tab (the
 *  person takes over the browser the bot is controlling). */
export function viewTakesInput(program: Program | undefined, tab: Pick<TabView, "owner">, bots: BotsShownIn = "moss"): boolean {
  if (program === "moss") return tab.owner.kind === "bot";
  return program === "code" && (tab.owner.kind === "session" || tab.owner.kind === "user" || (bots === "code" && tab.owner.kind === "bot"));
}

export interface HostDoorDeps {
  supervisor: EngineHostSupervisor;
  /** Sends `host_changed` to the connections that may have it. */
  emit(event: { type: "host_changed"; state: HostStatus["state"]; crashes: number; release?: string; bundlePath?: string; since: number; gaveUp?: boolean }): void;
  /** R12: where the host's surfaces are now (`host.surfaces`), or none once it is gone: this computer's MOSS windows. */
  surfacesAt?(windows: readonly MossWindow[]): void;
  /** The supervisor's state changed: the windows' mounts and the pair follow (the MOSS server's `hostScreen`). */
  screenChanged?(status: HostStatus): void;
  now(): number;
  /** The pid holding the host lock (the host's own process), when the OS has a lock. */
  lockPid(): number | null;
  /** Whether a `host.ready`'s peer (its program's file identity, read at its hello from the pid the server read off the socket) is the installed host's (`host-image.ts`:
   *  Windows and Linux; macOS's signed program is named at the hello). Left out: not checked (the tests'). */
  hostImage?(peerImageId: string | undefined, peerImageName?: string): { ok: true } | { ok: false; why: string; kind: "other" | "unknown" };
  /** The engine could not confirm a `host.ready`'s program (not a verdict on it): the person is told, once per reason. */
  hostUnconfirmed?(why: string): void;
  /** The pid of the host process that holds the host's place now (macOS: the lock's holder; elsewhere the pid the engine recorded when it
   *  accepted a host), and the way to end it. A refused ready from that very pid is an old host (an update replaced its file): it is ended
   *  so the current host can start, instead of the person waiting behind one that will never be accepted. */
  heldHostPid?(): number | null;
  endHost?(pid: number): void;
  ask(conn: MossConn, method: string, params: unknown, timeoutMs: number): Promise<unknown>;
  /** What is mid-work now, for "quit everything". */
  midWork(): MidWork;
  /** Opens MOSS or MOSS Code: shows its window if it runs, else starts it through the OS. */
  openApp(program: "moss" | "code", target?: { session: string } | { newSession: true }): Promise<void>;
  /** Which of the two are on this environment: installed, or running now. */
  apps?(): ("moss" | "code")[];
  /** Stops the host, both apps and the engine (after the answer to the click has gone). */
  quitEverything(): void;
  /** Where the bots are shown now (lane BT's switch); default `moss`, the rule after the bots have left MOSS Code. */
  botsShownIn?(): BotsShownIn;
  /** Whether a window of the product is focused and visible now (the router's `front()`); the host hears it on ready. */
  windowFront?(): boolean;
  /** Whether MOSS or MOSS Code runs (apps-run.ts). */
  appsRun?(): boolean;
  /** Whether another program fills the screen (full-screen.ts). */
  screenFilled?(): boolean;
  /** A tab the browser knows, by id (the MOSS Browser's `BrowserService`). */
  tab(id: string): TabView | undefined;
  /** Gives a tab the person holds back to its bot (`BrowserService.hold(id, false)`): called when the window whose view of it
   *  closes, or whose connection goes away, leaves it held, so the bot is told and isn't left waiting on a tab nobody can give back. */
  releaseTab?(tab: string): void;
  /** A tab's pictures (`tab-frames.ts`); `accept` takes `host.tab.frame`. */
  frames: TabFrames & Pick<EngineTabFrames, "accept" | "ownerGone" | "reown">;
  /** The tabs shown here that run in another environment's browser (`browser/elsewhere.ts`): their pictures come over the link and the person's input goes back
   *  there, so neither needs the host. */
  away?(): AwayTabs | undefined;
  log?(line: string): void;
}

/** What the door needs of `TabsElsewhere`. */
export interface AwayTabs {
  view(id: string): TabView | undefined;
  subscribe(id: string, fn: (frame: TabFrame) => void): () => void;
  input(id: string, events: readonly TabInputEvent[]): Promise<void>;
}

export interface HostDoor {
  readonly handlers: Readonly<Record<string, MossHandler>>;
  /** The live host's connection, if any. */
  hostConn(): MossConn | undefined;
  /** The person's input to a tab, from another of their devices (`browser.take`, `remote-take.ts`), to the host that runs the
   *  pages (`host.tab.input`, the path `browser.view.input` takes). False when no host is connected: the input then goes as
   *  DevTools input. At most 256 events a call. */
  tabInput(tabId: string, events: TabInputEvent[]): Promise<boolean>;
  /** Whether this window connection has a view of the tab open that it may take input on: the right to give the tab back
   *  (`browser.hold` with `held: false` from a window that does not run the pages). A window with no such view, and any
   *  other program, has none. */
  viewing(conn: MossConn, tabId: string): boolean;
  /** Sends the live host `host.stop`; false when none is connected. */
  stopHost(reason: HostExitReason): boolean;
  /** A connection closed (the MOSS server's `onClosed`): the host's is its exit; a window's views and a pages owner's
   *  streams end with it. */
  closed(conn: MossConn): void;
  /** The router's `front()` changed: the live host hears it (`host.front`). */
  frontChanged(front: boolean): void;
  /** MOSS or MOSS Code connected or went: the live host hears whether either runs, when that changed. */
  appsChanged(): void;
  dispose(): void;
}

interface ViewStream { connId: number; tab: string; watch?: true; program: Program | undefined; stop?: () => void }

export function hostDoor(deps: HostDoorDeps): HostDoor {
  const log = deps.log ?? (() => {});
  let host: MossConn | undefined;
  let since = deps.now();
  let lastState: HostStatus["state"] | undefined;
  const views = new Map<string, ViewStream>();
  const awayTab = (id: string): TabView | undefined => deps.away?.()?.view(id);
  const tabOf = (id: string): TabView | undefined => deps.tab(id) ?? awayTab(id);

  const statusNow = (s: HostStatus) => ({ state: s.state, crashes: s.crashes, ...(s.release !== undefined ? { release: s.release } : {}), ...(s.bundlePath !== undefined ? { bundlePath: s.bundlePath } : {}), since, ...(s.gaveUp === true ? { gaveUp: true } : {}) });
  const unwatch = deps.supervisor.watch((s) => {
    if (s.state !== lastState) { lastState = s.state; since = deps.now(); }
    deps.emit({ type: "host_changed", ...statusNow(s) });
    deps.screenChanged?.(s);
  });

  const fromHost = (conn: MossConn, method: string): void => {
    if (conn.role !== "app" || programOf(conn) !== "host") throw new MossRpcError(MOSS_ERR.NOT_THE_USER, `${method} is the background host's alone`);
  };

  const closeView = (id: string): void => {
    const v = views.get(id);
    if (!v) return;
    views.delete(id);
    try { v.stop?.(); } catch { /* the host is gone */ }
  };

  /** A window left a tab (its view closed, or its connection went): a tab still held, with no other view of it open, is given back. */
  const leftTab = (tabId: string): void => {
    if (deps.releaseTab === undefined) return;
    for (const v of views.values()) if (v.tab === tabId && v.watch !== true) return;
    if (tabOf(tabId)?.heldByUser !== true) return;
    try { deps.releaseTab(tabId); } catch (e) { log(`[host] giving tab ${tabId} back after its view closed failed: ${(e as Error).message}`); }
  };

  const hostClosed = (conn: MossConn): void => {
    if (host?.connId !== conn.connId) return;
    host = undefined;
    for (const [id, v] of [...views]) if (awayTab(v.tab) === undefined) closeView(id);
    deps.surfacesAt?.([]);
    deps.supervisor.exited();
  };

  let appsTold: boolean | undefined;
  const tellFront = (conn: MossConn, front: boolean): void => {
    appsTold = deps.appsRun?.();
    deps.ask(conn, HOST_METHODS.hostFront.name, { front, ...(appsTold !== undefined ? { apps: appsTold } : {}) }, HOST_STOP_TIMEOUT_MS).catch((e: unknown) => log(`[host] host.front went unanswered: ${(e as Error).message}`));
  };

  const stopHost = (reason: HostExitReason): boolean => {
    const conn = host;
    if (conn === undefined) return false;
    deps.ask(conn, HOST_METHODS.hostStop.name, { reason }, HOST_STOP_TIMEOUT_MS).catch((e: unknown) => log(`[host] host.stop went unanswered: ${(e as Error).message}`));
    return true;
  };

  const handlers: Record<string, MossHandler> = {
    [HOST_METHODS.hostReady.name]: (conn, raw) => {
      fromHost(conn, "host.ready");
      const p = HOST_METHODS.hostReady.params.parse(raw);
      // A stand-in that holds the token and says hello as the host never takes the host's place: refused before anything is recorded, so the
      // real host's own `host.ready` is not turned away behind it and the supervisor's grace and start are not touched.
      const image = deps.hostImage?.(conn.peerImageId, conn.peerImageName);
      if (image !== undefined && !image.ok && image.kind === "unknown") {
        // Not a verdict on the program (it could not be read, or no installed host is known): the host is not sent away for the engine's
        // doubt. It gets no place (nothing is recorded), the engine says so in the log and to the person, and the host stays running.
        log(`[host] a host.ready from pid ${conn.peerPid ?? "?"} could not be confirmed: ${image.why}`);
        try { deps.hostUnconfirmed?.(image.why); } catch { /* the notice is best effort */ }
        deps.supervisor.unconfirmed();
        throw new MossRpcError(MOSS_ERR.HOST_UNCONFIRMED, "the engine could not confirm this program is the installed host");
      }
      if (image !== undefined && !image.ok) {
        const old = conn.peerPid !== undefined && conn.peerPid > 0 && deps.heldHostPid?.() === conn.peerPid;
        log(`[host] a host.ready from pid ${conn.peerPid ?? "?"} was refused: ${image.why}${old ? "; it holds the host's place, so it is ended for the current host to start" : ""}`);
        if (old) { try { deps.endHost?.(conn.peerPid!); } catch { /* gone already */ } }
        throw new MossRpcError(MOSS_ERR.PROCESS_REFUSED, "host.ready is the installed host program's alone");
      }
      if (host !== undefined && host.connId !== conn.connId) {
        // The server lets only one host connection live; a ready from another means the first one's close is still on its way.
        throw new MossRpcError(ERR.RETRY, "another host connection is still live");
      }
      host = conn;
      // The pages' owner may have changed (a host took them from the window): open views' streams move to it.
      queueMicrotask(() => deps.frames.reown());
      // Whether a window is in front now, on every ready (a host that comes up under a window in front hides its strip line at
      // once; one that reconnected forgets what it heard on its last connection).
      if (deps.windowFront !== undefined) queueMicrotask(() => { if (host?.connId === conn.connId) tellFront(conn, deps.windowFront!()); });
      deps.supervisor.ready({ pid: deps.lockPid() ?? conn.peerPid ?? 0, release: p.release, bundlePath: p.bundlePath, safeMode: p.safeMode });
      log(`[host] ready: ${p.parts.surfaces} surfaces, ${p.parts.background} background parts, ${p.parts.tabs.length} tabs${p.safeMode ? ", in safe mode" : ""}`);
      return { ok: true };
    },
    [HOST_METHODS.hostExiting.name]: (conn, raw) => {
      fromHost(conn, "host.exiting");
      const p = HOST_METHODS.hostExiting.params.parse(raw);
      if (host?.connId === conn.connId) deps.supervisor.exiting(p.reason);
      return { ok: true };
    },
    [HOST_METHODS.hostMenu.name]: async (conn, raw) => {
      fromHost(conn, "host.menu");
      const p = HOST_METHODS.hostMenu.params.parse(raw);
      // The menu acts (it opens an app, it quits everything): only the host the door accepted, never a host-surface connection that was not
      // confirmed (or has not said ready).
      if (host?.connId !== conn.connId) throw new MossRpcError(ERR.RETRY, "the host says it is ready first");
      if (p.action === "open-moss" || p.action === "open-code") {
        // (With a session, `open-moss` is at that session's bot: a click on a notification about it.)
        if (p.action === "open-moss") await (p.session ? deps.openApp("moss", { session: p.session }) : deps.openApp("moss"));
        else if (p.session) await deps.openApp("code", { session: p.session });
        else if (p.newSession) await deps.openApp("code", { newSession: true });
        else await deps.openApp("code");
        return { done: true };
      }
      const working = deps.midWork();
      if (p.confirmed !== true && (working.turns > 0 || working.agents > 0 || working.routines > 0)) return { done: false, working };
      // After the answer has gone: the host is told to stop as part of quitting everything.
      setTimeout(() => deps.quitEverything(), 0);
      return { done: true };
    },
    [HOST_METHODS.hostScreenFilled.name]: (conn) => {
      fromHost(conn, "host.screenFilled");
      return { filled: (deps.screenFilled ?? screenFilled)() };
    },
    [HOST_METHODS.hostSurfaces.name]: (conn, raw) => {
      fromHost(conn, "host.surfaces");
      const p = HOST_METHODS.hostSurfaces.params.parse(raw);
      if (host?.connId !== conn.connId) throw new MossRpcError(ERR.RETRY, "the host says it is ready first");
      deps.surfacesAt?.(p.windows);
      log(`[host] surfaces: ${p.windows.length} on the screen (${p.windows.map((w) => w.id).join(", ").slice(0, 200)})${p.outOfPictures !== undefined && p.outOfPictures.length > 0 ? `; and out of every picture of the screen: ${p.outOfPictures.join(", ").slice(0, 200)}` : ""}`);
      return { ok: true };
    },
    [HOST_METHODS.hostStatus.name]: (_conn, raw) => {
      HOST_METHODS.hostStatus.params.parse(raw ?? {});
      return { ...statusNow(deps.supervisor.status()), ...(deps.apps === undefined ? {} : { apps: deps.apps() }) };
    },
    [HOST_METHODS.hostTabFrame.name]: (conn, raw) => {
      const p = HOST_METHODS.hostTabFrame.params.parse(raw);
      if (conn.role !== "app" || programOf(conn) === "moss") throw new MossRpcError(MOSS_ERR.NOT_THE_USER, "a tab's pictures come from the program that runs the pages");
      // A refused frame is answered as refused, so a sender that isn't the owner hears it; a dropped one is fine.
      if (deps.frames.accept(conn, p) === "refused") throw new MossRpcError(ERR.INVALID_PARAMS, "frame refused");
      return { ok: true };
    },
    [HOST_METHODS.browserViewOpen.name]: async (conn, raw) => {
      const p = HOST_METHODS.browserViewOpen.params.parse(raw);
      const program = programOf(conn);
      if (conn.role !== "app" || (program !== "moss" && program !== "code")) throw new MossRpcError(MOSS_ERR.NOT_THE_USER, "a tab's view is a window's");
      const tab = tabOf(p.tab), away = awayTab(p.tab) === undefined ? undefined : deps.away?.();
      if (tab === undefined) throw new MossRpcError(ERR.INVALID_PARAMS, "no such tab");
      if (!viewMayShow(program, tab, deps.botsShownIn?.())) throw new MossRpcError(MOSS_ERR.NOT_THE_USER, program === "moss" ? "MOSS's window shows only bots' tabs" : "MOSS Code's window shows no bot's tab");
      if (host === undefined && away === undefined) throw new MossRpcError(ERR.RETRY, "the background host isn't running; it starts again by itself");
      const stream = `view-${randomUUID()}`;
      const view: ViewStream = { connId: conn.connId, tab: tab.id, program, ...(p.watch === true ? { watch: true as const } : {}) };
      views.set(stream, view);
      // Each frame goes on as this view's own picture: the window hears its stream id, never the tab stream's.
      const give = (f: TabFrame): void => {
        try { conn.notify("picture.frame", { stream, seq: f.seq, format: f.format, width: f.width, height: f.height, data: f.data, at: f.at }); } catch { /* it just closed */ }
      };
      view.stop = away !== undefined ? away.subscribe(tab.id, give) : deps.frames.subscribe(tab.id, give, p.maxFps !== undefined ? { maxFps: p.maxFps } : {});
      return { stream };
    },
    [HOST_METHODS.browserViewClose.name]: (conn, raw) => {
      const p = HOST_METHODS.browserViewClose.params.parse(raw);
      const v = views.get(p.stream);
      if (v === undefined || v.connId !== conn.connId) throw new MossRpcError(ERR.INVALID_PARAMS, "no such view on this connection");
      closeView(p.stream);
      if (v.watch !== true) leftTab(v.tab);
      return { ok: true };
    },
    [HOST_METHODS.browserViewInput.name]: async (conn, raw) => {
      const p = HOST_METHODS.browserViewInput.params.parse(raw);
      const program = programOf(conn);
      if (conn.role !== "app" || (program !== "code" && program !== "moss")) throw new MossRpcError(MOSS_ERR.NOT_THE_USER, "only a MOSS window forwards the person's input");
      const v = views.get(p.stream);
      if (v === undefined || v.connId !== conn.connId || v.watch === true) throw new MossRpcError(MOSS_ERR.NOT_THE_USER, "input goes only to a view this window opened to take it");
      const tab = tabOf(v.tab);
      if (tab === undefined) throw new MossRpcError(ERR.INVALID_PARAMS, "the tab is gone");
      if (!viewTakesInput(program, tab, deps.botsShownIn?.())) throw new MossRpcError(MOSS_ERR.NOT_THE_USER, "this tab takes no input from a view");
      if (awayTab(tab.id) !== undefined) {
        try { await deps.away!()!.input(tab.id, p.events as TabInputEvent[]); } catch (e) { throw new MossRpcError(ERR.INVALID_REQUEST, (e as Error).message); }
        return { ok: true };
      }
      const h = host;
      if (h === undefined) throw new MossRpcError(ERR.RETRY, "the background host isn't running");
      await deps.ask(h, HOST_METHODS.hostTabInput.name, { id: tab.id, events: p.events as TabInputEvent[] }, HOST_TAB_INPUT_TIMEOUT_MS);
      return { ok: true };
    },
  };

  return {
    handlers,
    hostConn: () => host,
    async tabInput(tabId, events) {
      const h = host;
      if (h === undefined) return false;
      await deps.ask(h, HOST_METHODS.hostTabInput.name, { id: tabId, events: events.slice(0, 256) }, HOST_TAB_INPUT_TIMEOUT_MS);
      return true;
    },
    viewing(conn, tabId) {
      const program = programOf(conn);
      if (conn.role !== "app" || (program !== "code" && program !== "moss")) return false;
      const tab = tabOf(tabId);
      if (tab === undefined || !viewTakesInput(program, tab, deps.botsShownIn?.())) return false;
      for (const v of views.values()) if (v.connId === conn.connId && v.tab === tabId && v.watch !== true) return true;
      return false;
    },
    stopHost,
    closed(conn) {
      const left = new Set<string>();
      for (const [id, v] of [...views]) if (v.connId === conn.connId) { closeView(id); if (v.watch !== true) left.add(v.tab); }
      for (const tabId of left) leftTab(tabId);
      deps.frames.ownerGone(conn.connId);
      hostClosed(conn);
      deps.frames.reown();
    },
    frontChanged(front) {
      if (host !== undefined) tellFront(host, front);
    },
    appsChanged() {
      if (host !== undefined && deps.appsRun !== undefined && deps.appsRun() !== appsTold) tellFront(host, deps.windowFront?.() ?? false);
    },
    dispose() {
      unwatch();
      for (const id of [...views.keys()]) closeView(id);
    },
  };
}

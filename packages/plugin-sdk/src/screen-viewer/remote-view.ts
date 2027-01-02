// A remote screen in a window of the app's own (MOSS's side panel, MOSS Code's floating picture), the window's half without React (so a test drives it with a fake port): it starts a session
// through the bridge's remote-screen port and hands the shared viewer (`viewer.ts`) the session's bytes,
// acknowledges what the viewer consumed back to main, and gives the viewer's acks and inputs to the uplink. Closing the view ends the
// session on both computers; a session that ends on its own is told to the viewer, which shows why.
import type { RemoteDisplay, RemoteDisplays, RemoteScreenPort } from "./port";
import { decodable, ScreenViewer, type ViewerOptions } from "./viewer";

/** The port the bridge serves, if main serves one. */
export function remoteScreenPort(bridge: object): RemoteScreenPort | undefined {
  const port = (bridge as { remoteScreen?: RemoteScreenPort }).remoteScreen;
  return port !== undefined && typeof port.watch === "function" && typeof port.environments === "function" ? port : undefined;
}

export interface RemoteView {
  viewer: ScreenViewer;
  session: string;
  stream?: string;
  /** Ends the view: the viewer releases what it holds and the session is stopped on the engine. */
  close(): Promise<void>;
}

/** The viewer's callbacks (what draws and what is told) the view's page gives; the transport ones are made here. */
export type RemoteViewHooks = Pick<ViewerOptions, "draw" | "onState" | "onCursor" | "onNumbers" | "decoders" | "moveEveryMs" | "now">;

export type RemoteStarted = { ok: true; view: RemoteView; display: RemoteDisplay; away?: string[] } | { ok: false; why: string };

/** The most bytes kept for sessions this window has no viewer for yet (the engine writes as soon as a session attaches, before `watch` has answered). */
const EARLY_BYTES = 4 * 1024 * 1024;

/** Starts a session on the display asked for, or the only one, of `computer` and makes its viewer; several and none asked for are the answer. The port is listened to BEFORE the session is asked for: main forwards the
 *  downlink as soon as the engine writes, which can be before `watch` answers, and a viewer that missed the config would parse from the middle. */
export async function startRemoteView(port: RemoteScreenPort, computer: string, asked: RemoteDisplay, hooks: RemoteViewHooks): Promise<RemoteStarted>;
export async function startRemoteView(port: RemoteScreenPort, computer: string, asked: RemoteDisplay | undefined, hooks: RemoteViewHooks): Promise<RemoteStarted | RemoteDisplays>;
/** `main`: of several displays the main one. */
export async function startRemoteView(port: RemoteScreenPort, computer: string, asked: RemoteDisplay | undefined, hooks: RemoteViewHooks, main: true | undefined): Promise<RemoteStarted | RemoteDisplays>;
export async function startRemoteView(port: RemoteScreenPort, computer: string, asked: RemoteDisplay | undefined, hooks: RemoteViewHooks, main?: true): Promise<RemoteStarted | RemoteDisplays> {
  let viewer: ScreenViewer | undefined;
  let session: string | undefined;
  const early = new Map<string, Uint8Array[]>();
  let earlyBytes = 0;
  const earlyEnd = new Map<string, string>();
  const offData = port.onData((s, bytes) => {
    if (viewer !== undefined && s === session) {
      viewer.feed(bytes);
      // The window has the bytes: the engine's flow control moves on.
      port.consumed(s, bytes.byteLength);
      return;
    }
    if (viewer !== undefined || earlyBytes + bytes.byteLength > EARLY_BYTES) return;
    earlyBytes += bytes.byteLength;
    early.set(s, [...(early.get(s) ?? []), bytes]);
  });
  const offEnd = port.onEnd((s, why) => {
    if (viewer !== undefined && s === session) viewer.lost(new Error(why));
    else if (viewer === undefined) earlyEnd.set(s, why);
  });
  const codecs = await decodable(hooks.decoders);
  const w = await port.watch(computer, asked?.id, main, codecs);
  const off = (): void => { offData(); offEnd(); };
  if (!w.ok || "displays" in w) { off(); return w; }
  const display = asked ?? w.only;
  if (display === undefined) {
    off();
    await port.stop(w.session);
    return { ok: false, why: `${computer} didn't say which display it shows.` };
  }
  const id = w.session;
  const made = new ScreenViewer({
    ...hooks,
    display: { width: display.width, height: display.height },
    window: w.window,
    relayed: w.relayed,
    stills: w.stills,
    codecs,
    ...(display.os !== undefined ? { os: display.os } : {}),
    send: (bytes) => port.write(id, bytes),
    stop: () => port.stop(id),
  });
  session = id;
  viewer = made;
  // What came before the answer, in order, then what ended.
  for (const bytes of early.get(id) ?? []) {
    made.feed(bytes);
    port.consumed(id, bytes.byteLength);
  }
  early.clear();
  const ended = earlyEnd.get(id);
  if (ended !== undefined) made.lost(new Error(ended));
  return {
    ok: true, display, ...(w.away !== undefined ? { away: w.away } : {}),
    view: {
      viewer: made, session: id, ...(w.stream !== undefined ? { stream: w.stream } : {}),
      close: async () => {
        offData();
        offEnd();
        await made.close();
      },
    },
  };
}

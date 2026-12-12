// A remote screen in MOSS's side panel, the window's half without React (so a test drives it with a fake port): it starts a session
// through the bridge's remote-screen port and hands the shared viewer (`@waifucave/moss-plugin-sdk/screen-viewer`) the session's bytes,
// acknowledges what the viewer consumed back to main, and gives the viewer's acks and inputs to the uplink. Closing the view ends the
// session on both computers; a session that ends on its own is told to the viewer, which shows why.
import { ScreenViewer, type ViewerOptions } from "@waifucave/moss-plugin-sdk/screen-viewer";
import type { RemoteDisplay, RemoteScreenPort } from "../../shared/remote-screen";

/** The port the bridge serves, if main serves one. */
export function remoteScreenPort(bridge: object): RemoteScreenPort | undefined {
  const port = (bridge as { remoteScreen?: RemoteScreenPort }).remoteScreen;
  return port !== undefined && typeof port.watch === "function" && typeof port.displays === "function" ? port : undefined;
}

export interface RemoteView {
  viewer: ScreenViewer;
  session: string;
  /** Ends the view: the viewer releases what it holds and the session is stopped on the engine. */
  close(): Promise<void>;
}

/** The viewer's callbacks (what draws and what is told) the view's page gives; the transport ones are made here. */
export type RemoteViewHooks = Pick<ViewerOptions, "draw" | "onState" | "onCursor" | "decoders" | "moveEveryMs" | "now">;

export type Started = { ok: true; view: RemoteView } | { ok: false; why: string };

/** Starts a session on `display` of `computer` and makes its viewer. */
export async function startRemoteView(port: RemoteScreenPort, computer: string, display: RemoteDisplay, hooks: RemoteViewHooks): Promise<Started> {
  const w = await port.watch(computer, display.id);
  if (!w.ok) return w;
  const session = w.session;
  const viewer = new ScreenViewer({
    ...hooks,
    display: { width: display.width, height: display.height },
    window: w.window,
    relayed: w.relayed,
    stills: w.stills,
    send: (bytes) => port.write(session, bytes),
    stop: () => port.stop(session),
  });
  const offData = port.onData((s, bytes) => {
    if (s !== session) return;
    viewer.feed(bytes);
    // The window has the bytes: the engine's flow control moves on.
    port.consumed(session, bytes.byteLength);
  });
  const offEnd = port.onEnd((s, why) => {
    if (s === session) viewer.lost(new Error(why));
  });
  return {
    ok: true,
    view: {
      viewer, session,
      close: async () => {
        offData();
        offEnd();
        await viewer.close();
      },
    },
  };
}

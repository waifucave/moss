import { saidWords } from "@waifucave/moss-plugin-sdk/ui";
import { windowText } from "./window-text";
// A remote screen session in this plugin's component, without React (so a test drives it with fakes): the engine calls are the app's door for
// parts (`useCore().call` of `screen.remote.watch` and `.stop`; the app's `tree-calls.ts` must class them, each by the capability
// `screen.remote`, or the call goes to the layer door, which refuses an app-only call); the session's frames
// are the plugin API's streams (`streams.fromEngine` for the downlink, `streams.intoEngine` for the uplink) on `screen.remote/<session>/<viewer>`,
// the viewer token being the window's own answer to this plugin's `watch`, which names this plugin as the one viewer. The shared viewer
// (`@waifucave/moss-plugin-sdk/screen-viewer`) decodes, draws, acknowledges and maps input; closing ends the session on both computers.
import { decodable, ScreenViewer, type ViewerOptions } from "@waifucave/moss-plugin-sdk/screen-viewer";
import type { Core, Display, Streams } from "./types";

/** The plugin this component is: the one viewer a session it starts may be opened by. */
export const VIEWER_PLUGIN = "moss/screen-view";

export interface SessionDeps {
  core: Core;
  streams: Streams;
  /** This plugin's id, named in `watch` as the session's one viewer. */
  plugin?: string;
}

const said = (e: unknown, lead: string): string => {
  const m = e instanceof Error ? e.message.trim() : typeof e === "string" ? e.trim() : "";
  return m === "" ? lead : `${lead} ${saidWords(m)}`;
};

export interface SessionView {
  viewer: ScreenViewer;
  session: string;
  /** That computer's own name for the watch, which taking its screen over goes by. */
  stream?: string;
  close(): Promise<void>;
}

/** The viewer's callbacks (what draws and what is told) the component gives; the transport ones are made here. */
export type SessionHooks = Pick<ViewerOptions, "draw" | "onState" | "onCursor" | "onNumbers" | "decoders" | "player" | "moveEveryMs" | "now">;

export type Started = { ok: true; view: SessionView; display: Display; away?: string[] } | { ok: false; why: string };
/** No display was named and the computer has none or several: nothing is watched. */
export type Listed = { ok: true; displays: Display[]; reason?: string; away?: string[] };

/** The displays of an answer, each with the kind of its computer, and the lines about no one being there. */
function displaysOf(r: { displays?: unknown; reason?: unknown; os?: unknown; away?: unknown } | undefined): Listed {
  const os = r?.os === "macos" || r?.os === "windows" || r?.os === "linux" ? r.os : undefined;
  const all = Array.isArray(r?.displays) ? r.displays as Display[] : [];
  return { ok: true, displays: os === undefined ? all : all.map((d) => ({ ...d, os })), ...(typeof r?.reason === "string" ? { reason: r.reason } : {}), ...(Array.isArray(r?.away) ? { away: r.away.filter((l): l is string => typeof l === "string") } : {}) };
}

/** The pictures this window lets the computer have on the way: enough for a far link; the computer sends fewer when they would queue. */
const WINDOW = 8;

export async function startSession(deps: SessionDeps, computer: string, asked: Display, hooks: SessionHooks): Promise<Started>;
export async function startSession(deps: SessionDeps, computer: string, asked: Display | undefined, hooks: SessionHooks): Promise<Started | Listed>;
/** `main`: of several displays the main one. */
export async function startSession(deps: SessionDeps, computer: string, asked: Display | undefined, hooks: SessionHooks, main: true | undefined): Promise<Started | Listed>;
export async function startSession(deps: SessionDeps, computer: string, asked: Display | undefined, hooks: SessionHooks, main?: true): Promise<Started | Listed> {
  const codecs = await decodable(hooks.decoders);
  let a: { session: string; stream?: string; viewer: string; window: number; relayed?: true; mode?: "stills"; only?: Display; displays?: Display[]; os?: unknown; away?: unknown };
  try {
    a = await deps.core.call("screen.remote.watch", { computer, ...(asked !== undefined ? { display: asked.id } : main === true ? { main } : {}), window: WINDOW, ...(codecs.length > 0 ? { codecs } : {}), viewerPlugin: deps.plugin ?? VIEWER_PLUGIN });
  } catch (e) {
    return { ok: false, why: said(e, windowText("moss.screen-view.dynamic.unavailable", { computer })) };
  }
  if (a.displays !== undefined) return displaysOf(a);
  const { displays: [only], away } = displaysOf({ ...a, displays: a.only !== undefined ? [a.only] : [] });
  const display = asked ?? only;
  const stop = (): Promise<unknown> => Promise.resolve(deps.core.call("screen.remote.stop", { session: a.session })).catch(() => undefined);
  if (display === undefined) { await stop(); return { ok: false, why: windowText("moss.screen-view.dynamic.missing", { computer }) }; }
  const name = `screen.remote/${a.session}/${a.viewer}`;
  let read: ReadableStream<Uint8Array>;
  let write: WritableStream<Uint8Array>;
  try {
    read = await deps.streams.fromEngine(name);
    write = await deps.streams.intoEngine(name);
  } catch (e) {
    // A session whose streams didn't open is ended at once, not left to wait out its attach.
    await stop();
    return { ok: false, why: said(e, windowText("moss.screen-view.dynamic.openFailed", { computer })) };
  }
  const writer = write.getWriter();
  const reader = read.getReader();
  const viewer = new ScreenViewer({
    ...hooks,
    display: { width: display.width, height: display.height },
    window: a.window,
    relayed: a.relayed === true,
    stills: a.mode === "stills",
    codecs,
    ...(display.os !== undefined ? { os: display.os } : {}),
    send: (bytes) => writer.write(bytes),
    stop: async () => {
      await writer.close().catch(() => undefined);
      await stop();
    },
  });
  // The downlink's pieces go to the viewer in order until it ends; a stream that ends without an `ended` frame is a failure the viewer says.
  void (async () => {
    try {
      for (;;) {
        const r = await reader.read();
        if (r.done) return viewer.lost();
        viewer.feed(r.value);
      }
    } catch (e) {
      viewer.lost(e instanceof Error ? e : new Error(String(e)));
    }
  })();
  return {
    ok: true, display, ...(away !== undefined ? { away } : {}),
    view: {
      viewer,
      session: a.session,
      ...(a.stream !== undefined ? { stream: a.stream } : {}),
      close: async () => {
        await viewer.close();
        await reader.cancel().catch(() => undefined);
      },
    },
  };
}

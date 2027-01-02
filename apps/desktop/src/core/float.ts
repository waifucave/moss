// The floating picture's page (main/float/): a canvas with the live picture, a cross, the corner that draws it larger, and a dot while a card
// or a question of its session waits. It draws only what comes, at the window's own size, and nothing while it can't be seen.
import { startRemoteView, type RemoteScreenPort, type RemoteView, type RemoteWatch } from "@waifucave/moss-plugin-sdk/screen-viewer";
import type { FloatBridge } from "../float";

const api = (window as unknown as { mossFloat: FloatBridge }).mossFloat;
const get = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = get<HTMLCanvasElement>("picture");
const ctx = canvas.getContext("2d", { alpha: false })!;

/** Never more pixels than the window has: a large page drawn small costs what the small one does. */
function draw(image: CanvasImageSource, width: number, height: number): void {
  const most = window.devicePixelRatio || 1;
  const k = Math.min(1, (window.innerWidth * most) / width, (window.innerHeight * most) / height);
  const w = Math.max(1, Math.round(width * k)), h = Math.max(1, Math.round(height * k));
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  ctx.drawImage(image, 0, 0, w, h);
}

document.documentElement.toggleAttribute("data-own-corner", api.ownCorner);

const seenNow = (): boolean => !document.hidden && !document.documentElement.hasAttribute("data-moss-paused");
let view: RemoteView | undefined;
function saySeen(): void {
  const on = seenNow();
  if (on) view?.viewer.show(); else view?.viewer.hide();
  api.say({ op: "seen", on });
}
document.addEventListener("visibilitychange", saySeen);
document.addEventListener("moss:visibilitychange", saySeen);

let onData: ((session: string, bytes: Uint8Array) => void) | undefined;
let onEnd: ((session: string, why: string) => void) | undefined;
const port: RemoteScreenPort = {
  environments: async () => [],
  watch: (_computer, _display, _main, codecs) => api.watch(codecs) as Promise<RemoteWatch>,
  write: (session, bytes) => api.write(session, bytes),
  consumed: (session, bytes) => api.consumed(session, bytes),
  // Ending is the window's: when it goes, main ends the session.
  stop: async () => {},
  onData: (fn) => { onData = fn; return () => { onData = undefined; }; },
  onEnd: (fn) => { onEnd = fn; return () => { onEnd = undefined; }; },
};

async function screen(computer: string, display: { id: number; width: number; height: number; os?: string }): Promise<void> {
  let size = "";
  const started = await startRemoteView(port, computer, display as never, {
    draw: (p) => {
      if (`${p.width}x${p.height}` !== size) { size = `${p.width}x${p.height}`; api.say({ op: "size", width: p.width, height: p.height }); }
      draw(p.image as CanvasImageSource, p.width, p.height);
    },
    onState: (s) => { if (s.phase === "ended") api.say({ op: "ended", ...(s.message === undefined ? {} : { why: s.message }) }); },
  });
  if (!started.ok) { api.say({ op: "ended", why: started.why }); return; }
  view = started.view;
  view.viewer.setSound(false);
}

api.onMessage((m) => {
  if (m.type === "picture") {
    void createImageBitmap(new Blob([m.data as BlobPart], { type: `image/${m.format}` })).then((image) => {
      draw(image, image.width, image.height);
      image.close();
    }, () => undefined).finally(() => api.say({ op: "drawn", seq: m.seq }));
  } else if (m.type === "waiting") get("waiting").hidden = !m.on;
  else if (m.type === "screen") void screen(m.computer, m.display);
  else if (m.type === "screen-data") onData?.(m.session, m.bytes);
  else if (m.type === "screen-end") onEnd?.(m.session, m.why);
});

// A hand on it: main reads the pointer, so the page only says that it went down, moved or let go.
function hand(el: HTMLElement, how: "move" | "size"): void {
  el.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    api.say({ op: "hand", phase: "down", how });
  });
  el.addEventListener("pointermove", (e) => { if (el.hasPointerCapture(e.pointerId)) api.say({ op: "hand", phase: "move" }); });
  // A hand taken away (a touch cancelled) is a move that ends, never a press.
  el.addEventListener("pointerup", () => api.say({ op: "hand", phase: "up" }));
}
hand(get("back"), "move");
hand(get("corner"), "size");
get("close").addEventListener("click", () => api.say({ op: "close" }));
get("waiting").addEventListener("click", () => api.say({ op: "waiting" }));
document.addEventListener("contextmenu", (e) => e.preventDefault());
api.say({ op: "ready" });

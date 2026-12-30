// The drawn half of `remote-view.ts` (lane HS): the same viewport page a local tab uses (`viewport-page/`), in an
// app-owned view over the panel's frame, drawing the engine's pictures of a tab the background host runs. Its partition
// is the viewport's own (no network, its page only), so lane E's guards leave it to this module as they do a local one.
import { BrowserWindow, ipcMain, nativeImage, WebContentsView, type IpcMainEvent } from "electron";
import { pictureFit, pictureOffset } from "./picture-offset";
import { RealInput } from "./remote-input";
import type { RemoteTarget, RemoteViewport } from "./remote-view";
import { BROWSER_WEBRTC_POLICY, prepareViewportSession, VIEWPORT_PARTITION } from "./session";
import { atScale } from "./view-scale";
import { VIEWPORT_CHANNEL, type ViewportAssets, type ViewportInput } from "./viewport";

export function electronRemoteViewport(assets: ViewportAssets, o: { log?: (line: string) => void; testPress?: boolean; /** "Take over" in the app's language. */ takeOver?: () => string } = {}): RemoteViewport {
  prepareViewportSession(assets.html);
  const view = new WebContentsView({
    webPreferences: { partition: VIEWPORT_PARTITION, preload: assets.preload, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, backgroundThrottling: false, spellcheck: false },
  });
  view.setBackgroundColor("#00000000");
  const wc = view.webContents;
  const scaled = atScale(wc);
  wc.on("will-navigate", (e) => e.preventDefault());
  wc.on("will-frame-navigate", (e) => { if (!e.isMainFrame) e.preventDefault(); });
  wc.on("will-attach-webview", (e) => e.preventDefault());
  wc.setWindowOpenHandler(() => ({ action: "deny" }));
  wc.setWebRTCIPHandlingPolicy(BROWSER_WEBRTC_POLICY);
  const real = new RealInput();
  // What came into this view's own contents from the browser process (the hardware's input; no page or plugin posts here).
  wc.on("before-mouse-event", (_e, m) => {
    if (m.type === "mouseDown") real.saw("down");
    else if (m.type === "mouseUp") real.saw("up");
    else if (m.type === "mouseWheel") real.saw("wheel");
  });
  wc.on("before-input-event", (_e, i) => { if (i.type === "keyDown" || i.type === "keyUp") real.saw("key"); });
  let parent: BrowserWindow | undefined;
  let seq = 0;
  let picture: { width: number; height: number } | undefined;
  let whole: { w: number; h: number } | undefined;
  let listener: ((ev: ViewportInput, focused: boolean) => void) | undefined;
  const ready = wc.loadFile(assets.html).then(() => { if (!wc.isDestroyed()) wc.send(`${VIEWPORT_CHANNEL}:control`, true); }, () => undefined);
  const onInput = (e: IpcMainEvent, ev: ViewportInput): void => { if (e.sender === wc) listener?.(ev, wc.isFocused()); };
  ipcMain.on(`${VIEWPORT_CHANNEL}:input`, onInput);
  // The page's own size, where it lays its picture out: a window out of sight can hold a new place before its page has it.
  let laidOut: { w: number; h: number } | undefined;
  const onSize = (e: IpcMainEvent, s: { w: number; h: number }): void => { if (e.sender === wc) laidOut = s; };
  ipcMain.on(`${VIEWPORT_CHANNEL}:size`, onSize);
  // The page says each picture it has drawn: from the first on there is something to press.
  let drew = false;
  const onAck = (e: IpcMainEvent): void => { if (e.sender !== wc || drew) return; drew = true; o.log?.(`browser: the panel drew the host's tab (${picture?.width ?? 0}x${picture?.height ?? 0})`); };
  ipcMain.on(`${VIEWPORT_CHANNEL}:ack`, onAck);
  return {
    real,
    place(target: RemoteTarget) {
      const win = BrowserWindow.fromId(target.windowId);
      if (win === null || win.isDestroyed()) return;
      if (parent !== win) {
        if (parent !== undefined && !parent.isDestroyed()) parent.contentView.removeChildView(view);
        win.contentView.addChildView(view);
        parent = win;
      }
      const b = target.bounds;
      view.setBounds({ x: Math.round(b.x), y: Math.round(b.y), width: Math.max(0, Math.round(b.width)), height: Math.max(0, Math.round(b.height)) });
      scaled(target.scale);
    },
    draw(frame) {
      void ready.then(() => {
        if (wc.isDestroyed()) return;
        const image = nativeImage.createFromBuffer(Buffer.from(frame.data, "base64"));
        if (image.isEmpty()) return;
        picture = image.getSize();
        whole = frame.whole === true ? { w: frame.width, h: frame.height } : undefined;
        const { width, height } = picture;
        wc.send(`${VIEWPORT_CHANNEL}:frame`, { seq: ++seq, fullW: width, fullH: height, x: 0, y: 0, w: width, h: height, ...(whole !== undefined ? { page: whole } : {}) }, image.toBitmap());
      });
    },
    setLoading(on: boolean) { void ready.then(() => { if (!wc.isDestroyed()) wc.send(`${VIEWPORT_CHANNEL}:loading`, on); }); },
    setTake(on: boolean) { void ready.then(() => { if (!wc.isDestroyed()) wc.send(`${VIEWPORT_CHANNEL}:take`, on ? o.takeOver?.() ?? "Take over" : null); }); },
    onInput(fn) { listener = fn; },
    ...(o.testPress === true ? {
      press(x: number, y: number, typed?: string) {
        if (wc.isDestroyed() || picture === undefined || !drew) return;
        // The fixture supplies page coordinates. The actual click lands in the containing view, where its page drew them.
        const placed = view.getBounds(), bounds = { width: laidOut?.w ?? placed.width, height: laidOut?.h ?? placed.height };
        if (bounds.height !== Math.round(placed.height)) o.log?.(`browser: the panel's page is ${bounds.width}x${bounds.height}, its place ${placed.width}x${placed.height}`);
        if (whole !== undefined) {
          const at = pictureFit({ w: bounds.width, h: bounds.height }, whole);
          x = at.left + (x * at.w) / whole.w;
          y = at.top + (y * at.h) / whole.h;
        } else {
          x += pictureOffset(bounds.width, picture.width);
          y += pictureOffset(bounds.height, picture.height);
        }
        // (The view's own points, where its page is drawn larger or smaller.)
        x *= wc.getZoomFactor();
        y *= wc.getZoomFactor();
        wc.focus();
        wc.sendInputEvent({ type: "mouseDown", x: Math.round(x), y: Math.round(y), button: "left", clickCount: 1 });
        wc.sendInputEvent({ type: "mouseUp", x: Math.round(x), y: Math.round(y), button: "left", clickCount: 1 });
        for (const keyCode of typed ?? "") {
          wc.sendInputEvent({ type: "keyDown", keyCode });
          wc.sendInputEvent({ type: "char", keyCode });
          wc.sendInputEvent({ type: "keyUp", keyCode });
        }
      },
    } : {}),
    destroy() {
      ipcMain.removeListener(`${VIEWPORT_CHANNEL}:input`, onInput);
      ipcMain.removeListener(`${VIEWPORT_CHANNEL}:size`, onSize);
      ipcMain.removeListener(`${VIEWPORT_CHANNEL}:ack`, onAck);
      if (parent !== undefined && !parent.isDestroyed()) parent.contentView.removeChildView(view);
      parent = undefined;
      if (!wc.isDestroyed()) wc.close();
    },
  };
}

import { MenuFlight } from "./menu-flight";
import { release } from "node:os";
import { join } from "node:path";
import { BrowserWindow, screen, type Rectangle } from "electron";
import { PanelMotion, panelFrame, panelTarget, panelMaterial } from "../../../../packages/app-release/src/menu-motion";
import { shardPixels, recentCode, type CodeView } from "../code-menu";
import type { AtWorkRow } from "../../../../packages/app-release/src/menu-work";
import { UI_PARTITION } from "./identity";
import { webPreferences } from "./window";
import type { SendGate } from "./ui/brokers";
import type { DaemonClient } from "./protocol/client";

const url = "moss-core://app/menu.html";
export class CodePanel {
  private window?: BrowserWindow;
  private closePanel?: () => void;
  private blurred = 0;
  design?: string;
  language: () => string = () => "en";
  /** Who uses this computer now, and the person's Stop for one of them (index.ts). */
  atWork: AtWorkRow[] = [];
  stopWork: (session: string) => void = () => {};

  constructor(private here: string, private client: () => DaemonClient | undefined, private sends: SendGate,
    private open: (id?: string) => Promise<void>) {}

  destroy() { this.window?.destroy(); }

  toggle(item: Rectangle, swap: (open: boolean) => void) {
    if (Date.now() - this.blurred < 180) return;
    if (this.window) { this.closePanel?.(); return; }
    const area = screen.getDisplayMatching(item).workArea;
    const motion = new PanelMotion();
    let height = 180, reduced = false;
    const material = panelMaterial(process.platform, release());
    const win = this.window = new BrowserWindow({
      width: 340, height, show: false, frame: false, skipTaskbar: true,
      ...material,
      fullscreenable: false, maximizable: false, minimizable: false, roundedCorners: true,
      webPreferences: { additionalArguments: "vibrancy" in material || "backgroundMaterial" in material ? [] : ["--moss-solid-panel"], ...webPreferences({ preload: join(this.here, "preload.cjs"), partition: UI_PARTITION, headless: false, offscreen: false }) },
    });
    if (process.platform !== "linux") win.setOpacity(0);
    const id = win.id;
    const flight = new MenuFlight(win, item, white => shardPixels(white, this.design), swap);
    const paint = () => {
      const target = panelTarget(item, area, height);
      const frame = panelFrame(item, target, motion.progress, reduced);
      flight.paint(target, motion.progress);
      win.setBounds(frame.bounds);
      if (process.platform === "linux") win.webContents.send("moss:panel-alpha", frame.alpha);
      else win.setOpacity(frame.alpha);
    };
    const close = this.closePanel = () => {
      if (motion.closing || win.isDestroyed()) return;
      if (!motion.progress) win.destroy();
      else motion.move(true, reduced, paint, () => win.destroy());
    };
    win.on("closed", () => {
      motion.stop();
      this.window = this.closePanel = undefined;
      this.sends.forget(id);
    });
    win.on("blur", () => {
      if (!motion.closing) { this.blurred = Date.now(); close(); }
    });
    const wc = win.webContents;
    const frame = () => wc.mainFrame.processId + ":" + wc.mainFrame.routingId;
    wc.on("before-input-event", (e, input) => {
      if (input.type !== "keyDown" || input.isAutoRepeat) return;
      if (input.key === "Escape") { e.preventDefault(); close(); return; }
      if (wc.focusedFrame === wc.mainFrame) this.sends.press(id, { kind: "key", key: input.key, frames: [frame()] });
    });
    wc.on("before-mouse-event", (_, mouse) => {
      if (mouse.type === "mouseDown" && mouse.button === "left") this.sends.press(id, { kind: "mouse", key: "left" });
    });
    wc.ipc.on("moss:press-seen", event => {
      if (event.senderFrame === wc.mainFrame && wc.mainFrame.url === url) this.sends.seen(id, [frame()]);
    });
    let rows: CodeView["sessions"] = [];
    wc.ipc.handle("moss:code-menu", async (event, a) => {
      if (event.senderFrame !== wc.mainFrame || wc.mainFrame.url !== url || motion.closing) return;
      if (a.action === "resize" && Number.isFinite(a.height)) {
        reduced = a.reduced === true;
        height = Math.min(620, Math.max(100, a.height));
        if (!win.isVisible()) {
          void flight.start(reduced, () => {
            paint();
            win.show();
            win.focus();
            motion.move(false, reduced, paint, () => {});
          });
        } else if (motion.progress === 1) paint();
        return;
      }
      const client = this.client();
      if (a.action === "read") {
        if (!client) throw new Error("Offline");
        const result = await client.request<{ sessions: Parameters<typeof recentCode>[0] }>("session.list", { kinds: ["coding"] }, 5000);
        rows = recentCode(result.sessions);
        return { sessions: rows, language: this.language(), design: this.design, atWork: this.atWork };
      }
      if ((a.action !== "open" && a.action !== "stop") || a.active !== true || !win.isFocused()) return false;
      if (a.action === "stop" ? !this.atWork.some(w => w.session === a.id) : a.id !== undefined && !rows.some(row => row.id === a.id)) return false;
      const arrived = Date.now();
      await this.sends.settle(id);
      if (win.isDestroyed() || !this.sends.takeIn(id, frame(), arrived)) return false;
      if (a.action === "stop") { this.stopWork(a.id); return true; }
      await this.open(a.id);
      close();
      return true;
    });
    void win.loadURL(url).catch(() => { if (!win.isDestroyed()) win.destroy(); });
  }
}

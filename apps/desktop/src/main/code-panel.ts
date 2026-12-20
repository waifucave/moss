import { MenuFlight } from "./menu-flight";
import { release } from "node:os";
import { basename, join } from "node:path";
import { BrowserWindow, dialog, screen, type Rectangle } from "electron";
import { PanelMotion, panelFrame, panelTarget, panelMaterial } from "../../../../packages/app-release/src/menu-motion";
import { shardPixels, activeCode, type CodeView } from "../code-menu";
import { UI_PARTITION } from "./identity";
import { webPreferences } from "./window";
import { homeTreePathOf } from "./ui/tree-calls";
import type { SendGate } from "./ui/brokers";
import type { DaemonClient } from "./protocol/client";

const url = "moss-core://app/menu.html";
type Agent = { id: string; userStartable?: boolean; computers: { computer: string; installed: boolean }[] };

export class CodePanel {
  private window?: BrowserWindow;
  private closePanel?: () => void;
  private blurred = 0;
  private folder?: string;

  constructor(private here: string, private client: () => DaemonClient | undefined, private sends: SendGate,
    private open: (id?: string) => void) {}

  destroy() { this.window?.destroy(); }

  toggle(item: Rectangle, swap: (open: boolean) => void) {
    if (Date.now() - this.blurred < 180) return;
    if (this.window) { this.closePanel?.(); return; }
    const area = screen.getDisplayMatching(item).workArea;
    const motion = new PanelMotion();
    let height = 180, reduced = false, picking = false, starting = false;
    const material = panelMaterial(process.platform, release());
    const win = this.window = new BrowserWindow({
      width: 340, height, show: false, frame: false, skipTaskbar: true,
      ...material,
      fullscreenable: false, maximizable: false, minimizable: false, roundedCorners: true,
      webPreferences: { additionalArguments: "vibrancy" in material || "backgroundMaterial" in material ? [] : ["--moss-solid-panel"], ...webPreferences({ preload: join(this.here, "preload.cjs"), partition: UI_PARTITION, headless: false, offscreen: false }) },
    });
    if (process.platform !== "linux") win.setOpacity(0);
    const id = win.id;
    const flight = new MenuFlight(win, item, shardPixels, swap);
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
      if (!picking && !motion.closing) { this.blurred = Date.now(); close(); }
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
    let agents: string[] = [], computer: string | undefined;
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
        if (!computer || !agents.length) {
          const [machines, list] = await Promise.all([
            client.request<{ computers: { name: string; link: string }[] }>("computer.list", {}, 5000),
            client.request<{ backends: Agent[] }>("agent.backends", {}, 5000),
          ]);
          computer = machines.computers.find(m => m.link === "self")?.name;
          agents = list.backends.filter(b => b.userStartable !== false && b.computers.some(c => c.installed && c.computer === computer)).map(b => b.id);
        }
        const result = await client.request<{ sessions: Parameters<typeof activeCode>[0] }>("session.list", { kinds: ["coding"] }, 5000);
        rows = activeCode(result.sessions);
        return { sessions: rows, agents, folder: this.folder && basename(this.folder) };
      }
      if (a.active !== true || !win.isFocused() || !this.sends.takeIn(id, frame(), Date.now())) return false;
      if (a.action === "open" && (a.id === undefined || rows.some(row => row.id === a.id))) {
        this.open(a.id);
        close();
      }
      if (a.action === "pick" && !picking) {
        picking = true;
        try {
          const choice = await dialog.showOpenDialog(win, { properties: ["openDirectory"] });
          if (!choice.canceled && choice.filePaths[0]) this.folder = choice.filePaths[0];
          return this.folder && basename(this.folder);
        } finally { picking = false; }
      }
      if (a.action === "start" && !starting && client && computer && this.folder && agents.includes(a.backend)
        && typeof a.prompt === "string" && a.prompt.trim() && a.prompt.length <= 100000) {
        const root = homeTreePathOf(this.folder, computer);
        if (!root) return false;
        starting = true;
        try {
          await client.request("agent.start", { root, computer, backend: a.backend, prompt: a.prompt.trim() }, 30000);
          return true;
        } finally { starting = false; }
      }
      return false;
    });
    void win.loadURL(url).catch(() => { if (!win.isDestroyed()) win.destroy(); });
  }
}

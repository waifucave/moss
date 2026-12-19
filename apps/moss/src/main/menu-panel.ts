import { app, BrowserWindow, globalShortcut, nativeImage, nativeTheme, screen, Tray, type BrowserWindowConstructorOptions } from "electron";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { MenuPreferences, MossView } from "../shared/view";
import { botPixels, currentBot, needsAttention } from "./bot-item";
import { panelFrame, panelTarget } from "./menu-motion";

const shortcutPattern = /^Command\+Option\+Shift\+[A-Z]$/;

export class MenuPanel {
  window?: BrowserWindow;
  picking = false;
  private tray?: Tray;
  private registered?: string;
  private iconKey = "";
  private file = join(app.getPath("userData"), "bot-menu.json");
  private prefs: MenuPreferences = { enabled: true, shortcut: "Command+Option+Shift+M", tip: true };
  private reduced = false;
  private progress = 0;
  private closing = false;
  private timer?: ReturnType<typeof setTimeout>;
  private height = 0;
  private lastBlur = 0;
  private refresh = () => this.update(this.view());

  constructor(private view: () => MossView, private options: BrowserWindowConstructorOptions, private pending: () => boolean, private wire: (w: BrowserWindow) => void) {
    try {
      const saved = JSON.parse(readFileSync(this.file, "utf8")) as MenuPreferences;
      if (typeof saved.enabled === "boolean" && shortcutPattern.test(saved.shortcut)) this.prefs = saved;
    } catch { /* first launch */ }
    this.configure(this.prefs.enabled, this.prefs.shortcut);
    nativeTheme.on("updated", this.refresh);
    app.once("will-quit", () => {
      nativeTheme.off("updated", this.refresh);
      this.configure(false, this.prefs.shortcut, false);
    });
  }

  get settings(): MenuPreferences {
    return { ...this.prefs, unavailable: this.prefs.enabled && !this.registered };
  }

  private save() {
    try { writeFileSync(this.file, JSON.stringify(this.prefs), { mode: 0o600 }); }
    catch { console.warn("MOSS could not save the menu bar settings."); }
  }

  configure(enabled: boolean, shortcut: string, persist = true) {
    if (!shortcutPattern.test(shortcut)) return;
    if (this.registered && (!enabled || shortcut !== this.registered)) {
      globalShortcut.unregister(this.registered);
      this.registered = undefined;
    }
    this.prefs.enabled = enabled;
    this.prefs.shortcut = shortcut;
    if (persist) this.save();
    if (!enabled) {
      this.window?.destroy();
      this.tray?.destroy();
      this.tray = undefined;
      this.iconKey = "";
      return;
    }
    this.refresh();
    if (!this.registered && globalShortcut.register(shortcut, this.toggle)) this.registered = shortcut;
  }

  update(v: MossView) {
    if (!this.prefs.enabled) return;
    const bot = currentBot(v.bots, this.prefs.selected);
    const lit = needsAttention(v.bots, this.pending() || v.cards.length > 0);
    const dark = nativeTheme.shouldUseDarkColors;
    const key = JSON.stringify([bot?.name, bot?.face, lit, dark]);
    if (key === this.iconKey) return;
    const image = nativeImage.createFromBitmap(botPixels(bot, lit, dark), { width: 48, height: 36, scaleFactor: 2 });
    image.setTemplateImage(!lit);
    if (!this.tray) {
      this.tray = new Tray(image);
      this.tray.on("click", () => {
        if (Date.now() - this.lastBlur > 180) this.toggle();
      });
    } else this.tray.setImage(image);
    this.tray.setToolTip(bot?.name ?? "MOSS");
    this.iconKey = key;
  }

  select(id: string) {
    if (this.prefs.selected === id) return;
    this.prefs.selected = id;
    this.refresh();
  }

  dismiss() {
    this.prefs.tip = false;
    this.save();
  }

  private toggle = () => {
    if (this.window) {
      if (this.closing) { this.window.focus(); this.animate(false); }
      else this.close();
      return;
    }
    this.height = this.progress = 0;
    this.closing = false;
    const w = this.window = new BrowserWindow({
      ...this.options, width: 340, height: 185, show: false, frame: false, type: "panel",
      transparent: true, backgroundColor: "#00000000", vibrancy: "hud", visualEffectState: "active",
      roundedCorners: true, skipTaskbar: true, fullscreenable: false, maximizable: false, minimizable: false,
    });
    w.setOpacity(0);
    this.wire(w);
    w.on("blur", () => {
      if (this.picking || this.closing) return;
      this.lastBlur = Date.now();
      this.close();
    });
    w.on("closed", () => {
      clearTimeout(this.timer);
      this.window = undefined;
      this.picking = false;
    });
    void w.loadURL("moss-app://app/index.html#menu").catch(() => { if (!w.isDestroyed()) w.destroy(); });
  };

  close() {
    if (!this.window || this.closing) return;
    if (!this.progress) this.window.destroy();
    else this.animate(true);
  }

  resize(height: number, reduced: boolean) {
    this.reduced = reduced;
    const w = this.window;
    if (!w || this.closing || !Number.isFinite(height)) return;
    this.height = Math.max(100, Math.min(620, height));
    if (!w.isVisible()) this.animate(false);
    else if (this.progress === 1) this.draw(false);
  }

  private draw(reduced: boolean) {
    const item = this.tray!.getBounds();
    const area = screen.getDisplayMatching(item).workArea;
    const target = panelTarget(item, area, this.height);
    const { bounds, alpha } = panelFrame(item, target, this.progress, reduced);
    const w = this.window!;
    w.setBounds(bounds);
    w.setOpacity(alpha);
  }

  private animate(close: boolean) {
    this.closing = close;
    clearTimeout(this.timer);
    const reduced = this.reduced;
    const start = performance.now();
    const from = this.progress;
    const tick = () => {
      const w = this.window;
      if (!w) return;
      const elapsed = (performance.now() - start) / (reduced ? 150 : close ? 270 : 360);
      this.progress = Math.max(0, Math.min(1, from + (close ? -elapsed : elapsed)));
      this.draw(reduced);
      if (!close && !w.isVisible()) w.show();
      if (close && this.progress === 0) w.destroy();
      else if (close || this.progress < 1) this.timer = setTimeout(tick, 16);
    };
    tick();
  }
}

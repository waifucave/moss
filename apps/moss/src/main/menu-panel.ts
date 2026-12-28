import { MenuFlight, downImage, menuImage } from "../../../desktop/src/main/menu-flight";
import { workSign } from "../../../desktop/src/main/work-sign";
import { linuxSession } from "../../../desktop/src/main/window";
import { workPixels } from "../../../../packages/app-release/src/menu-work";
import { release } from "node:os";
import { app, BrowserWindow, globalShortcut, nativeTheme, screen, Tray, type BrowserWindowConstructorOptions } from "electron";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { MenuPreferences, MossView } from "../shared/view";
import { botPixels, currentBot, needsAttention } from "./bot-item";
import { panelFrame, panelTarget, PanelMotion, panelMaterial, trayAnchor } from "../../../../packages/app-release/src/menu-motion";

const shortcutPattern = process.platform !== "darwin" ? /^Control\+Alt\+Shift\+[A-Z]$/ : /^Command\+Option\+Shift\+[A-Z]$/;

export class MenuPanel {
  window?: BrowserWindow;
  picking = false;
  private tray?: Tray;
  private registered?: string;
  private iconKey = "";
  private opened = false;
  private flight?: MenuFlight;
  private file = join(app.getPath("userData"), "bot-menu.json");
  private prefs: MenuPreferences = { enabled: true, shortcut: process.platform === "darwin" ? "Command+Option+Shift+M" : "Control+Alt+Shift+M", tip: true };
  private reduced = false;
  private motion = new PanelMotion();
  private height = 0;

  get settled() { return this.motion.progress === 1 && !this.motion.closing; }

  private lastBlur = 0;
  private anchor?: Electron.Rectangle;
  private area?: Electron.Rectangle;
  private refresh = () => this.update(this.view());
  private sign = workSign(this.refresh);

  constructor(private view: () => MossView, private options: BrowserWindowConstructorOptions, private pending: () => boolean, private wire: (w: BrowserWindow) => void) {
    try {
      const saved = JSON.parse(readFileSync(this.file, "utf8")) as MenuPreferences;
      if (typeof saved.enabled === "boolean" && shortcutPattern.test(saved.shortcut)) this.prefs = saved;
    } catch { /* first launch */ }
    this.configure(this.prefs.enabled, this.prefs.shortcut, false);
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
      this.sign.show(false);
      return;
    }
    this.refresh();
    if (!this.registered && globalShortcut.register(shortcut, this.toggle)) this.registered = shortcut;
  }

  update(v: MossView) {
    if (!this.prefs.enabled) return;
    const bot = currentBot(v.bots, this.prefs.selected);
    // While the panel is open its own line says it, and the item is the chevron that closes it.
    const working = (v.atWork?.length ?? 0) > 0 && !this.opened;
    if (working !== this.sign.on) { this.sign.show(working); return; }
    const press = this.sign.press;
    const lit = needsAttention(v.bots, this.pending() || v.cards.length > 0);
    const dark = process.platform === "win32" ? nativeTheme.shouldUseDarkColorsForSystemIntegratedUI : process.platform !== "darwin" && nativeTheme.shouldUseDarkColors;
    const key = JSON.stringify([bot?.name, lit, dark, this.opened, working, press]);
    if (key === this.iconKey) return;
    const image = this.opened ? downImage() : menuImage((white, scale) => working ? workPixels(botPixels(lit, white, scale), white, scale, press) : botPixels(lit, white, scale));
    if (!this.tray) {
      try { this.tray = new Tray(image); } catch { return; }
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
    this.save();
    this.refresh();
  }

  dismiss() {
    this.prefs.tip = false;
    this.save();
  }

  private toggle = () => {
    if (this.window) {
      if (this.motion.closing) { this.window.focus(); this.animate(false); }
      else this.close();
      return;
    }
    this.anchor = trayAnchor(this.tray, screen, linuxSession(process.env) ?? process.platform);
    this.area = screen.getDisplayMatching(this.anchor).workArea;
    this.height = this.motion.progress = 0;
    this.motion.closing = false;
    const material = panelMaterial(process.platform, release());
    const w = this.window = new BrowserWindow({
      ...this.options, webPreferences: { ...this.options.webPreferences, additionalArguments: "vibrancy" in material || "backgroundMaterial" in material ? [] : ["--moss-solid-panel"] },
      width: 340, height: 185, show: false, frame: false,
      ...material,
      roundedCorners: true, skipTaskbar: true, fullscreenable: false, maximizable: false, minimizable: false,
    });
    if (process.platform !== "linux") w.setOpacity(0);
    this.wire(w);
    const v = this.view();
    const filled = needsAttention(v.bots, this.pending() || v.cards.length > 0);
    this.flight = new MenuFlight(w, this.anchor, white => botPixels(filled, white, 2), open => {
      this.opened = open;
      if (this.tray && !this.tray.isDestroyed()) this.refresh();
    });
    w.on("blur", () => {
      if (this.picking || this.motion.closing) return;
      this.lastBlur = Date.now();
      this.close();
    });
    w.on("closed", () => {
      this.motion.stop();
      this.flight = undefined;
      this.window = undefined;
      this.picking = false;
    });
    void w.loadURL("moss-app://app/index.html#menu").catch(() => { if (!w.isDestroyed()) w.destroy(); });
  };

  close() {
    if (!this.window || this.motion.closing) return;
    if (!this.motion.progress) this.window.destroy();
    else this.animate(true);
  }

  resize(height: number, reduced: boolean) {
    this.reduced = reduced;
    const w = this.window;
    if (!w || this.motion.closing || !Number.isFinite(height)) return;
    this.height = Math.max(100, Math.min(620, height));
    if (!w.isVisible()) {
      void this.flight?.start(reduced, () => {
        this.draw(reduced);
        w.show();
        w.focus();
        this.animate(false);
      });
    }
    else if (this.motion.progress === 1) this.draw(false);
  }

  private draw(reduced: boolean) {
    const item = this.anchor!;
    const area = this.area!;
    const target = panelTarget(item, area, this.height);
    const { bounds, alpha } = panelFrame(item, target, this.motion.progress, reduced);
    const w = this.window!;
    w.setBounds(bounds);
    this.flight?.paint(target, this.motion.progress);
    if (process.platform === "linux") w.webContents.send("moss:panel-alpha", alpha);
    else w.setOpacity(alpha);
  }

  private animate(close: boolean) {
    this.motion.move(close, this.reduced, () => this.draw(this.reduced), () => this.window?.destroy());
  }
}

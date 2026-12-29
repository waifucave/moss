// The menu-bar icon (macOS) or tray icon (Windows, Linux), spec §3.1: the app always runs there, with no window until
// the user opens one, and its Quit stops both halves. On a Linux desktop with no tray, the launcher's Quit action runs
// `moss --quit`, which reaches the running app as a second instance (index.ts). Never made in a headless run.
//
// Its image is the moss (docs/moss-brand.md): macOS's menu-bar template, which the bar tints itself; on Windows
// and Linux the shape in white on a dark taskbar and in dark on a light one, swapped when the theme changes.
import { downImage, menuImage } from "./menu-flight";
import { trayAnchor } from "../../../../packages/app-release/src/menu-motion";
import { shardPixels } from "../code-menu";
import type { CodePanel } from "./code-panel";
import { workPixels } from "../../../../packages/app-release/src/menu-work";
import { workSign } from "./work-sign";
import { join } from "node:path";
import { Menu, Tray, nativeImage, nativeTheme, screen } from "electron";
import { trayIconFile } from "./icons";
import { linuxSession } from "./window";
import { trayMenu, type TrayActions, type TrayState } from "./tray-menu";
import type { MenuItemConstructorOptions } from "electron";

/** Windows themes the taskbar apart from apps (`shouldUseDarkColorsForSystemIntegratedUI`); elsewhere it follows the OS. */
function darkTaskbar(): boolean {
  return process.platform === "win32" ? nativeTheme.shouldUseDarkColorsForSystemIntegratedUI : nativeTheme.shouldUseDarkColors;
}

/** Builds the menu from the state and the actions: MOSS Code's (`trayMenu`), or the background host's (`hostTrayMenu`,
 *  lane HS: the one menu-bar icon once a host runs, item 112). */
export type TrayMenuBuilder<A> = (state: TrayState, actions: A) => MenuItemConstructorOptions[];

export class AppTray<A extends { open?(): void } = TrayActions> {
  private tray: Tray | undefined;
  private panel?: CodePanel;
  private opened = false;
  private working = false;
  private context?: Menu;

  withPanel(panel: CodePanel) {
    this.panel = panel;
    return this;
  }

  setShard(value?: string) {
    if (!this.panel || this.panel.design === value) return;
    this.panel.design = value;
    this.retint();
  }

  private readonly sign = workSign(() => this.retint());

  private readonly retint = () => this.tray?.setImage(this.image());

  /** `icons` is the folder of the app's own icons (out/main/icons). */
  constructor(private readonly icons: string, private readonly actions: A, private readonly log: (line: string) => void,
    private readonly menu: TrayMenuBuilder<A> = trayMenu as unknown as TrayMenuBuilder<A>, private readonly tooltip = "MOSS Code") {}

  show(state: TrayState): void {
    this.working = (state.atWork?.length ?? 0) > 0;
    this.sign.show(this.working && !this.opened);
    try {
      if (this.tray === undefined) {
        this.tray = new Tray(this.image());
        if (process.platform !== "darwin") nativeTheme.on("updated", this.retint);
        this.tray.setToolTip(this.tooltip);
        if (this.panel) {
          this.tray.on("click", () => { if (this.tray) this.panel?.toggle(trayAnchor(this.tray, screen, linuxSession(process.env) ?? process.platform), open => {
            this.opened = open;
            this.sign.show(this.working && !open);
            this.retint();
          }); });
          this.tray.on("right-click", () => this.tray?.popUpContextMenu(this.context));
        } else if (process.platform !== "darwin") this.tray.on("click", () => this.actions.open?.());
      }
      this.context = Menu.buildFromTemplate(this.menu(state, this.actions));
      if (!this.panel) this.tray.setContextMenu(this.context);
    } catch (err) {
      // No tray on this desktop: the launcher's actions and the window's menu stand in.
      this.log(`tray: none here (${err instanceof Error ? err.message : String(err)})`);
    }
  }

  private image(): Electron.NativeImage {
    if (this.opened) return downImage();
    if (this.sign.on) return menuImage((white, scale) => workPixels(shardPixels(white, this.panel?.design, scale), white, scale, this.sign.press));
    if (this.panel) {
      return menuImage((white, scale) => shardPixels(white, this.panel?.design, scale));
    }
    const image = nativeImage.createFromPath(join(this.icons, trayIconFile(process.platform, darkTaskbar())));
    // The name ends in "Template" already; said again so a renamed file can't lose it.
    if (process.platform === "darwin") image.setTemplateImage(true);
    return image;
  }

  destroy(): void {
    this.sign.show(false);
    nativeTheme.off("updated", this.retint);
    this.panel?.destroy();
    this.tray?.destroy();
    this.tray = undefined;
  }
}

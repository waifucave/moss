import { BrowserWindow, nativeImage, nativeTheme, type Rectangle } from "electron";
import { chevronPixels } from "./icons";
import { markFrame } from "../../../../packages/app-release/src/menu-motion";

export function menuImage(draw: (white: boolean, scale: 1 | 2) => Uint8Array) {
  const white = process.platform === "win32" ? nativeTheme.shouldUseDarkColorsForSystemIntegratedUI : process.platform !== "darwin" && nativeTheme.shouldUseDarkColors;
  const bitmap = (s: 1 | 2) => nativeImage.createFromBitmap(Buffer.from(draw(white, s)), { width: 18 * s, height: 18 * s });
  const image = bitmap(1);
  image.addRepresentation({ scaleFactor: 2, buffer: bitmap(2).toPNG() });
  if (process.platform === "darwin") image.setTemplateImage(true);
  return image;
}

export const downImage = () => menuImage(chevronPixels);

/** The material stays inside its system corners. A transparent, click-through 18–34 pt
 * window carries just the mark above the bar. It has no preload or app connection. */
export class MenuFlight {
  private sprite?: BrowserWindow;
  private sheet?: Promise<string>;
  private preparing = false;
  private finished = false;

  constructor(private panel: BrowserWindow, private item: Rectangle,
    private draw: (white: boolean) => Uint8Array, private swap: (open: boolean) => void) {
    panel.once("closed", () => {
      this.finished = true;
      this.sprite?.destroy();
      this.swap(false);
    });
  }

  private showFace(show: boolean) {
    const wc = this.panel.webContents;
    if (show && this.sheet) {
      void this.sheet.then(key => { if (!wc.isDestroyed()) return wc.removeInsertedCSS(key); }).catch(() => {});
      this.sheet = undefined;
    } else if (!show && !this.sheet) {
      this.sheet = wc.insertCSS(".menu-face { opacity: 0 !important }");
      void this.sheet.catch(() => {});
    }
  }

  async start(reduced: boolean, begin: () => void) {
    if (this.preparing) return;
    this.preparing = true;
    if (!reduced) {
      try {
        const image = nativeImage.createFromBitmap(Buffer.from(this.draw(process.platform === "win32" ? nativeTheme.shouldUseDarkColorsForSystemIntegratedUI : nativeTheme.shouldUseDarkColors)), { width: 36, height: 36 });
        const w = this.sprite = new BrowserWindow({
          ...this.item, show: false, frame: false, transparent: true, backgroundColor: "#00000000",
          hasShadow: false, focusable: false, skipTaskbar: true, roundedCorners: false,
          ...(process.platform === "darwin" ? { type: "panel", enableLargerThanScreen: true } : {}),
          webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, partition: "menu-flight" },
        });
        w.setIgnoreMouseEvents(true);
        w.setAlwaysOnTop(true, "pop-up-menu");
        const html = '<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'"><style>body{margin:0;overflow:hidden}img{width:100%;height:100vh;display:block}</style><img alt="" src="' + image.toDataURL() + '">';
        await w.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
        if (this.finished) return;
        this.showFace(false);
        await this.sheet;
      } catch {
        if (!this.sprite?.isDestroyed()) this.sprite?.destroy();
        this.sprite = undefined;
        if (!this.finished) this.showFace(true);
      }
    }
    if (this.finished) return;
    this.swap(true);
    begin();
  }

  paint(target: Rectangle, progress: number) {
    const w = this.sprite;
    if (!w || w.isDestroyed()) return;
    const { opacity, ...bounds } = markFrame(this.item, target, progress);
    this.showFace(progress >= .79);
    if (!opacity) { w.hide(); return; }
    w.setBounds(bounds);
    if (process.platform !== "linux") w.setOpacity(opacity);
    if (!w.isVisible()) w.showInactive();
  }
}

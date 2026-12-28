// Hosted runners only, through nativeDay. Capture the window including its system controls.
// No debug port on the visible app. The contents are fixtures in the acceptance run's home.
import { nativeImage, nativeTheme, type BrowserWindow, type WebFrameMain } from "electron";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFile, spawnSync } from "node:child_process";
import { promisify } from "node:util";

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function ready(description: string, probe: () => Promise<boolean>) {
  const end = Date.now() + 90000;
  do {
    if (await probe()) return;
    await delay(150);
  } while (Date.now() < end);
  throw new Error(description + " did not appear");
}

async function nativeShot(win: BrowserWindow, path: string) {
  const bounds = win.getBounds();
  if (process.platform === "win32") {
    const handle = win.getNativeWindowHandle().readBigUInt64LE().toString();
    // PrintWindow sends WM_PRINT to this thread. Keep pumping its message loop.
    await promisify(execFile)("powershell.exe", ["-NoProfile", "-NonInteractive", "-File", process.env.MOSS_WINDOW_CAPTURE!, handle, path], { windowsHide: true, timeout: 30000 });
  } else if (process.platform === "darwin") {
    const r = spawnSync("screencapture", ["-x", "-o", "-t", "png", "-l", win.getMediaSourceId().split(":")[1]!, path], { timeout: 15000 });
    if (r.status !== 0) throw new Error("macOS could not capture the native window");
  } else {
    const r = spawnSync("import", ["-window", win.getNativeWindowHandle().readUInt32LE().toString(), "PNG24:" + path], { timeout: 20000 });
    if (r.status !== 0) throw new Error("X11 could not capture the native window");
  }
  const image = nativeImage.createFromPath(path);
  const size = image.getSize(), k = process.platform === "darwin" ? 2 : 1;
  if (image.isEmpty() || size.width < bounds.width * k - 2 || size.height < bounds.height * k - 2) throw new Error("Incomplete window " + JSON.stringify(size));
  const sample = image.resize({ width: 180 }).toBitmap();
  const values = new Set<number>();
  for (let at = 0; at < sample.length; at += 4) values.add(sample[at]!);
  if (values.size < 12) throw new Error("Native capture was blank");
  // Use one PNG encoding across systems, retaining the native capture's dimensions.
  writeFileSync(path, image.toPNG());
}

export async function pictureEditors(win: BrowserWindow, home: string, theme: { held?: "light" | "dark" }) {
  const folder = join(home, "editor-shots");
  mkdirSync(folder, { recursive: true });
  const page = (js: string) => win.webContents.executeJavaScript(js);
  const editor = async (): Promise<WebFrameMain | undefined> => {
    const src = await page("document.querySelector('.editor-tab:not([hidden]) iframe')?.src");
    return win.webContents.mainFrame.frames.find(f => !f.detached && f.url.split(/[?#]/)[0] === src);
  };
  const still = "(async () => { await document.fonts.ready; for(let i=0;i<12;i++) await new Promise(requestAnimationFrame); return true })()";
  const sizes = [{ width: 1512, height: 949, name: "wide" }, { width: 760, height: 680, name: "narrow" }];
  const capture = async (label: string, tabs: number) => {
    for (const size of sizes) {
      win.setMinimumSize(640, 480);
      win.setBounds({ x: 0, y: process.platform === "darwin" ? 33 : 0, width: size.width, height: size.height }, false);
      if (win.getBounds().width < size.width) win.setMinimumSize(size.width, size.height);
      win.show();
      win.focus();
      const wide = size.name === "wide";
      await ready(label + " layout " + size.name, async () => {
        const b = win.getBounds();
        return b.width === size.width && b.height === size.height && await page(`(() => {
          const tabs = [...document.querySelectorAll('.top-tab')];
          if (tabs.length !== ${tabs}) return false;
          const scroll = document.querySelector('.cl-library__page');
          const close = document.querySelector('.side__head--over button');
          if (!${tabs} && (!scroll || !close || close.getBoundingClientRect().right > scroll.getBoundingClientRect().left + scroll.clientWidth + 1)) return false;
          const frame = document.querySelector('.editor-tab:not([hidden]) iframe');
          if (${tabs} && (!frame || frame.clientWidth < 350 || !!frame.closest('[data-wide]') !== ${wide})) return false;
          if (${tabs} && !document.querySelector('.top-tab[data-unsaved]')) return false;
          const area = navigator.windowControlsOverlay?.getTitlebarAreaRect();
          const action = document.querySelector('.window > .conversation__actions, .file-page > .conversation__actions, .conversation:not([hidden]) .conversation__actions');
          const end = area?.width ? area.right : innerWidth;
          if (action && action.getBoundingClientRect().right > end + 1) return false;
          return tabs.every(t => {
            const b = t.getBoundingClientRect();
            return b.top >= -1 && b.left >= (area?.left || 0) - 1 && b.right <= end + 1 && (!action || b.right <= action.getBoundingClientRect().left + 1);
          });
        })()`);
      });
      for (const look of ["light", "dark"] as const) {
        theme.held = look;
        nativeTheme.themeSource = look;
        const dark = look === "dark", frame = await editor();
        const matches = "matchMedia('(prefers-color-scheme: dark)').matches === " + dark;
        await ready("appearance " + look, async () => await page(matches) && (!frame || await frame.executeJavaScript(matches)));
        await page(still);
        if (frame) await frame.executeJavaScript(still);
        await win.webContents.capturePage();
        await nativeShot(win, join(folder, [label, size.name, look].join("-") + ".png"));
      }
    }
  };
  const library = async () => {
    await page('window.__mossTest.go({bot:"alpha", panel:true, side:"files", guide:false, calm:true})');
    await ready("Library", () => page("document.querySelectorAll('.cl-page__make').length === 7 && document.querySelectorAll('.cl-library__file').length >= 3"));
    await page("Promise.all(document.getAnimations().filter(a => a instanceof CSSTransition && a.playState === 'running').map(a => a.finished.catch(()=>{}))).then(()=>true)");
  };
  const open = async (name: string, app: string) => {
    await page(`document.querySelector('.cl-library__file[title="${name}"]').click()`);
    await ready(name + " open action", () => page("[...document.querySelectorAll('.cl-library__act')].some(b=>b.textContent === 'Open')"));
    await page("[...document.querySelectorAll('.cl-library__act')].find(b=>b.textContent === 'Open').click()");
    await ready(name, async () => {
      const f = await editor();
      if (!f) return false;
      const test = app === "filmcraft" ? "!!document.querySelector('[data-media-state=ready] .moss-quiet__dot')" :
        `!!document.querySelector('[data-office-panel=${app}][data-office-state=ready]') && document.body.innerText.includes('${name}')`;
      return (await f.executeJavaScript(test).catch(() => false)) === true;
    });
    await ready("the sidebar slides away", () => page("!document.querySelector('.side__page')"));
  };
  await ready("MOSS conversation", () => page("!!window.__mossTest && !!document.querySelector('[data-bot-row=alpha]')"));
  await library();
  await capture("library", 0);
  await open("Scene.webm", "filmcraft");
  await library();
  await open("Report.docx", "wordcraft");
  await capture("document", 2);
  await page("document.querySelector('.top-tab:not([data-front]) .top-tab__show').click()");
  await ready("video in front", async () => !!await (await editor())?.executeJavaScript("!!document.querySelector('[data-media-state=ready]')"));
  await capture("video", 2);
  await page("document.querySelector('.top-tab:not([data-front]) .top-tab__close').click()");
  await library();
  await open("Budget.xlsx", "gridcraft");
  await capture("sheet", 2);
  writeFileSync(join(home, "editor-done"), "16");
}

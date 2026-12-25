// Electron, offscreen: `electron simulator-panel-shot.cjs <page.html> <out folder>` pictures the panel's page in light and dark (simulator-real.ts, on a runner).
const { app, BrowserWindow } = require("electron");
const { writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { pathToFileURL } = require("node:url");
const [page, out] = process.argv.slice(-2);
app.commandLine.appendSwitch("force-device-scale-factor", "2");
app.dock?.hide();
// One window after the other: the first one closing isn't the end.
app.on("window-all-closed", () => {});
app.whenReady().then(async () => {
  for (const theme of ["light", "dark"]) {
    const win = new BrowserWindow({ show: false, width: 460, height: 960, webPreferences: { offscreen: true } });
    win.webContents.on("console-message", (e) => console.error(`page: ${e.message}`));
    await win.loadURL(`${pathToFileURL(page).href}?theme=${theme}`);
    let ready = false;
    for (let i = 0; i < 150 && !ready; i++) {
      ready = await win.webContents.executeJavaScript("window.PANEL_READY === true");
      if (!ready) await new Promise((r) => setTimeout(r, 200));
    }
    if (!ready) console.error(`page: not ready: ${await win.webContents.executeJavaScript("document.body.innerText.slice(0, 300)")}`);
    writeFileSync(join(out, `${theme}.jpg`), (await win.webContents.capturePage()).toJPEG(88));
    win.destroy();
    if (!ready) return app.exit(1);
  }
  app.exit(0);
}).catch((err) => { console.error(err); app.exit(1); });

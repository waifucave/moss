// The app's own card window put away while it is about to be shown, in a real Electron, over and over: the product's own net (fallback-net.ts) and its own
// step from the page's load to the first sight (card-window.ts), with the window the app makes for a card. Each round closes it a little later than the one
// before. What the window says of itself is written down before it is shown, so a round that ends the process is the last line of the file.
import { app, BrowserWindow } from "electron";
import { appendFileSync } from "node:fs";
import { readThenShow } from "../../src/main/card-window";
import { FallbackNet } from "../../src/main/fallback-net";

const out = process.env.MOSS_CLOSING_OUT!, rounds = Number(process.env.MOSS_CLOSING_ROUNDS);
const say = (o: object) => appendFileSync(out, `${JSON.stringify(o)}\n`);
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const PAGE = `data:text/html;charset=utf-8,${encodeURIComponent("<!doctype html><meta charset=utf-8><style>html,body{margin:0;background:transparent}main{height:230px;border-radius:18px;background:#202020}</style><main>Allow this?</main>")}`;
app.dock?.hide?.();
app.on("window-all-closed", () => undefined);

void app.whenReady().then(async () => {
  for (let i = 0; i < rounds; i++) {
    // From "at once" to well after the page has answered, in steps finer than a frame; every third round closes it while the page still loads.
    const after = (i % 40) * 0.5, early = i % 3 === 2;
    let shown = false, known = "";
    const done = new Promise<void>((end) => {
      const net: FallbackNet<BrowserWindow> = new FallbackNet<BrowserWindow>({
        delayMs: 1, closeWindow: (w) => w.close(), isAlive: (w) => !w.isDestroyed(),
        show: (id) => {
          const win = new BrowserWindow({ width: 440, height: 280, useContentSize: true, show: false, resizable: false, frame: false, transparent: true, hasShadow: true, skipTaskbar: true, backgroundColor: "#00000000", webPreferences: { sandbox: true, contextIsolation: true } });
          const entry = net.get(id)!;
          win.on("closed", () => { if (net.get(id)?.win === win) net.delete(id); end(); });
          const put = () => setTimeout(() => net.disarm(id), after);
          if (early) put();
          win.loadURL(PAGE).then(async () => {
            if (win.isDestroyed()) return;
            if (!early) put();
            await readThenShow(win, {
              ours: () => net.get(id)?.win === win,
              fit: (h) => win.setContentSize(440, h),
              show: () => {
                const contents = win.webContents as Electron.WebContents | null | undefined;
                known = `ours ${net.get(id)?.win === win}, destroyed ${win.isDestroyed()}, contents ${contents === null || contents === undefined ? "none" : contents.isDestroyed() ? "destroyed" : "there"}`;
                say({ round: i, after, early, showing: known });
                win.showInactive();
                shown = true;
              },
            });
          }).catch(() => { if (!win.isDestroyed()) win.close(); });
          entry.win = win;
        },
      });
      net.arm("card");
    });
    const ended = await Promise.race([done.then(() => true), wait(10_000).then(() => false)]);
    say({ round: i, after, early, shown, known, ended });
  }
  // A card that is not put away is shown, and stays.
  const win = new BrowserWindow({ width: 440, height: 280, useContentSize: true, show: false, frame: false, transparent: true, webPreferences: { sandbox: true, contextIsolation: true } });
  await win.loadURL(PAGE);
  await readThenShow(win, { ours: () => true, fit: (h) => win.setContentSize(440, h), show: () => win.showInactive() });
  await wait(300);
  say({ kept: true, visible: win.isVisible(), height: win.getContentSize()[1] });
  app.exit(0);
});

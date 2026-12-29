// The app's own card window put away while it is about to be shown, in a real Electron, over and over: the product's own net (fallback-net.ts) and its own
// step from the page's load to the first sight (card-window.ts), with the window the app makes for a card. The window is put away as its page answers, and the
// answer is handed on at a moment of its going: at once, a little later (`hold`), or as its contents go. What the window says of itself is written down before
// it is shown, so a round that ends the process is the last line of the file.
import { app, BrowserWindow, type WebContents } from "electron";
import { appendFileSync } from "node:fs";
import { readThenShow } from "../../src/main/card-window";
import { FallbackNet } from "../../src/main/fallback-net";

const out = process.env.MOSS_CLOSING_OUT!, rounds = Number(process.env.MOSS_CLOSING_ROUNDS);
const say = (o: object) => appendFileSync(out, `${JSON.stringify(o)}\n`);
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
// Taller than the window's first size, as a card with much to say is.
const PAGE = `data:text/html;charset=utf-8,${encodeURIComponent("<!doctype html><meta charset=utf-8><style>html,body{margin:0;background:transparent}main{height:330px;border-radius:18px;background:#202020}</style><main>Allow this?</main>")}`;
app.dock?.hide?.();
app.on("window-all-closed", () => undefined);

type When = "stays" | "at once" | "later" | "contents gone";
const WHEN: When[] = ["stays", "at once", "later", "contents gone"];

async function round(i: number): Promise<void> {
  const when = WHEN[i % 4]!, hold = Math.floor(i / 4) % 12;
  let shown = false, known = "", visible = false, height = 0;
  let over: () => void = () => undefined;
  const closed = new Promise<void>((r) => { over = r; });
  const stepped = new Promise<void>((settled) => {
    const net: FallbackNet<BrowserWindow> = new FallbackNet<BrowserWindow>({
      delayMs: 1, closeWindow: (w) => w.close(), isAlive: (w) => !w.isDestroyed(),
      show: (id) => {
        const win = new BrowserWindow({ width: 440, height: 280, useContentSize: true, show: false, resizable: false, frame: false, transparent: true, hasShadow: true, skipTaskbar: true, backgroundColor: "#00000000", webPreferences: { sandbox: true, contextIsolation: true } });
        win.on("closed", () => { if (net.get(id)?.win === win) net.delete(id); over(); });
        const contents: WebContents = win.webContents, ask = contents.executeJavaScript.bind(contents);
        const gone = new Promise<void>((r) => { contents.once("destroyed", () => r()); });
        contents.executeJavaScript = async (code: string) => {
          const answer: unknown = await ask(code);
          if (when !== "stays") net.disarm(id); // its buttons are in sight in the window again
          if (when === "later") await wait(hold);
          if (when === "contents gone") await gone;
          return answer;
        };
        win.loadURL(PAGE).then(() => readThenShow(win, {
          ours: () => net.get(id)?.win === win,
          fit: (h) => win.setContentSize(440, h),
          show: () => {
            const now = win.webContents as WebContents | null | undefined;
            known = `ours ${net.get(id)?.win === win}, contents ${now === null || now === undefined ? "none" : now.isDestroyed() ? "destroyed" : "there"}`;
            say({ round: i, when, hold, showing: known });
            win.showInactive();
            shown = true;
          },
        })).then(async () => {
          if (when === "stays") { await wait(30); visible = win.isVisible(); height = win.getContentSize()[1]!; net.disarm(id); }
        }).catch((err: unknown) => { known = String(err).slice(0, 200); if (!win.isDestroyed()) win.close(); }).finally(settled);
        net.get(id)!.win = win;
      },
    });
    net.arm("card");
  });
  const ended = await Promise.race([Promise.all([stepped, closed]).then(() => true), wait(10_000).then(() => false)]);
  say({ round: i, when, hold, shown, known, visible, height, ended });
}

void app.whenReady().then(async () => {
  for (let i = 0; i < rounds; i++) await round(i);
  app.exit(0);
});

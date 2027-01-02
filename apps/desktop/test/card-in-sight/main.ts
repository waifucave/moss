// Draws each case of page.tsx in a real Electron that is never on screen, in windows of several sizes, and writes down where the question and its answers stand.
import { app, BrowserWindow, protocol } from "electron";
import { appendFileSync, readFileSync } from "node:fs";

const { cases, sizes, code, moss } = JSON.parse(readFileSync(process.env.MOSS_SIGHT_IN!, "utf8")) as { cases: { app: "code" | "moss" }[]; sizes: [number, number][]; code: string; moss: string };
const script = readFileSync(process.env.MOSS_SIGHT_PAGE!, "utf8");
app.dock?.hide?.();
app.disableHardwareAcceleration();
app.on("window-all-closed", () => undefined);
protocol.registerSchemesAsPrivileged([{ scheme: "sight", privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

void app.whenReady().then(async () => {
  protocol.handle("sight", (r) => {
    const u = new URL(r.url);
    if (u.pathname === "/page.js") return new Response(script, { headers: { "content-type": "text/javascript" } });
    return new Response(`<!doctype html><meta charset=utf-8><style>${u.host === "moss" ? moss : code} html,body,#root{height:100%;margin:0}</style><div id="root"></div><script src="/page.js"></script>`, { headers: { "content-type": "text/html;charset=utf-8" } });
  });
  const win = new BrowserWindow({ show: false, width: 1280, height: 820, useContentSize: true, webPreferences: { offscreen: true, backgroundThrottling: false } });
  win.webContents.on("console-message", (e) => { process.stderr.write(`page: ${e.message.slice(0, 300)}\n`); });
  for (const which of ["code", "moss"] as const) {
    await win.loadURL(`sight://${which}/`);
    for (const [width, height] of sizes) {
      win.setContentSize(width, height);
      for (let i = 0; i < 100 && (await win.webContents.executeJavaScript("innerHeight")) !== height; i++) await new Promise((r) => setTimeout(r, 20));
      for (const c of cases.filter((x) => x.app === which)) {
        const place = await win.webContents.executeJavaScript(`play(${JSON.stringify(c)})`).catch((err: unknown) => ({ error: String(err) })) as object;
        appendFileSync(process.env.MOSS_SIGHT_OUT!, `${JSON.stringify({ ...c, size: [width, height], ...place })}\n`);
      }
    }
  }
  app.exit(0);
});

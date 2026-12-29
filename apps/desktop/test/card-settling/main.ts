// The island's card coming in, in a real Electron that is never on screen: what its button's page reads of itself as the shape swings past its size and settles.
// `steps`: moment by moment, each held until the page had the time to read it. `plays`: as fast as it comes, over and over.
import { app, BrowserWindow, protocol } from "electron";
import { appendFileSync, readFileSync } from "node:fs";

const out = process.env.MOSS_SETTLING_OUT!, script = readFileSync(process.env.MOSS_SETTLING_PAGE!, "utf8"), plays = Number(process.env.MOSS_SETTLING_PLAYS);
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
app.dock?.hide?.();
app.disableHardwareAcceleration();
app.on("window-all-closed", () => undefined);
const privileges = { standard: true, secure: true, supportFetchAPI: true };
protocol.registerSchemesAsPrivileged([{ scheme: "settle-root", privileges }, { scheme: "settle-page", privileges }]);
const html = (s: string) => new Response(s, { headers: { "content-type": "text/html;charset=utf-8" } });
// The page's own observer, as buttonPage's.
const PAGE = `<!doctype html><meta charset=utf-8><style>body{margin:0}</style><button class="seal-button" style="width:84px;height:35px">Allow</button><script>
new IntersectionObserver((es)=>{const e=es[es.length-1];fetch("/said?seen="+(e.intersectionRatio>=1&&e.isVisible===true?1:0));},{threshold:[0,.25,.5,.75,1],trackVisibility:true,delay:200}).observe(document.querySelector(".seal-button"));</script>`;

void app.whenReady().then(async () => {
  let said: boolean[] = [], loaded = false;
  protocol.handle("settle-root", (r) => (new URL(r.url).pathname === "/page.js" ? new Response(script, { headers: { "content-type": "text/javascript" } }) : html(`<!doctype html><meta charset=utf-8><style>body{margin:0;background:#888}#root{position:relative;width:400px;height:460px;overflow:hidden}</style><div id=root></div><script src="/page.js"></script>`)));
  protocol.handle("settle-page", (r) => {
    const u = new URL(r.url);
    if (u.pathname !== "/said") return html(PAGE);
    said.push(u.searchParams.get("seen") === "1");
    return new Response("");
  });
  const win = new BrowserWindow({ show: false, width: 400, height: 460, webPreferences: { offscreen: true, backgroundThrottling: false } });
  win.webContents.on("did-frame-finish-load", (_e, main) => { if (!main) loaded = true; });
  win.webContents.on("console-message", (e) => { process.stderr.write(`page: ${e.message.slice(0, 300)}\n`); });
  await win.loadURL("settle-root://root/");
  const run = (js: string) => win.webContents.executeJavaScript(js) as Promise<unknown>;
  const until = async (is: () => boolean, ms: number) => { for (const end = Date.now() + ms; !is() && Date.now() < end;) await wait(5); return is(); };
  const fresh = async () => { said = []; loaded = false; await run("fresh()"); await until(() => loaded && said.length > 0, 15_000); };
  const say = (o: object) => appendFileSync(out, `${JSON.stringify(o)}\n`);

  await fresh();
  await run("at(0.94)");
  const came = await until(() => said.at(-1) === true, 15_000);
  const from = said.length;
  for (const s of [0.98, 1.03, 1.08, 1.12, 1.35]) { await run(`at(${s})`); await until(() => said.slice(from).includes(false), 1_000); }
  await until(() => said.at(-1) === true, 5_000);
  say({ kind: "steps", came, went: said.slice(from).includes(false), ends: said.at(-1) === true });
  for (let i = 0; i < plays; i++) {
    await fresh();
    await run("play()");
    const ends = await until(() => said.at(-1) === true, 5_000);
    await wait(250);
    say({ kind: "plays", came: said.includes(true), went: said.some((x, k) => !x && said.slice(0, k).includes(true)), ends });
  }
  app.exit(0);
});

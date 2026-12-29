// A card's button page in a frame of another origin, in a real Electron that is never on screen, with the product's own steps for one that hasn't said it shows
// (sealed-redraw.ts). `slides`: the button comes into its place as the mark passes, as a card does when it comes in. `covered`: something lies over it.
// `no room`: its frame has no size. What the page read, and what was done, are written down.
import { app, BrowserWindow, protocol, webFrameMain, type WebFrameMain } from "electron";
import { appendFileSync } from "node:fs";
import { hasRoom, hideScript, lookAgainScript, redraw } from "../../src/main/sealed-redraw";

const out = process.env.MOSS_REDRAW_OUT!, rounds = Number(process.env.MOSS_REDRAW_ROUNDS);
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
app.dock?.hide?.();
app.disableHardwareAcceleration();
app.on("window-all-closed", () => undefined);
const privileges = { standard: true, secure: true, supportFetchAPI: true };
protocol.registerSchemesAsPrivileged([{ scheme: "redraw-root", privileges }, { scheme: "redraw-page", privileges }]);
const html = (s: string) => new Response(s, { headers: { "content-type": "text/html;charset=utf-8" } });
const ROOT = `<!doctype html><meta charset=utf-8><style>body{margin:0}#box{position:relative;width:200px;height:60px;overflow:hidden}iframe{position:absolute;left:10px;top:40px;width:84px;height:35px;border:0}#over{position:absolute;inset:0;background:#333;z-index:2}</style>
<div id=box></div><script>function put(kind){const f=document.createElement("iframe");f.src="redraw-page://button/"+Math.random();if(kind==="no room")f.style.cssText="width:0;height:0;top:10px";document.querySelector("#box").replaceChildren(f);
if(kind==="covered"){const o=document.createElement("div");o.id="over";document.querySelector("#box").append(o);f.style.top="10px";}}
function arrive(){document.querySelector("iframe").style.top="10px"}</script>`;
// The page's own observer, as buttonPage's.
const PAGE = `<!doctype html><meta charset=utf-8><style>body{margin:0}</style><button class="seal-button" style="width:84px;height:35px">Allow</button><script>
new IntersectionObserver((es)=>{const e=es[es.length-1];fetch("redraw-page://said/?ratio="+e.intersectionRatio+"&seen="+(e.intersectionRatio>=1&&e.isVisible===true?1:0));},{threshold:[0,.25,.5,.75,1],trackVisibility:true,delay:200}).observe(document.querySelector(".seal-button"));</script>`;

void app.whenReady().then(async () => {
  let said: { ratio: number; seen: boolean }[] = [];
  protocol.handle("redraw-root", () => html(ROOT));
  protocol.handle("redraw-page", (r) => {
    const u = new URL(r.url);
    if (u.host !== "said") return html(PAGE);
    said.push({ ratio: Number(u.searchParams.get("ratio")), seen: u.searchParams.get("seen") === "1" });
    return new Response("");
  });
  const win = new BrowserWindow({ show: false, width: 300, height: 200, webPreferences: { offscreen: true, backgroundThrottling: false } });
  await win.loadURL("redraw-root://root/");
  const until = async (is: () => boolean, ms = 15_000) => { for (const end = Date.now() + ms; !is() && Date.now() < end;) await wait(5); return is(); };
  for (let i = 0; i < rounds; i++) {
    const kind = i % 6 === 4 ? "covered" : i % 6 === 5 ? "no room" : "slides";
    said = [];
    let frame: WebFrameMain | undefined;
    const loaded = (_e: unknown, main: boolean, p: number, r: number) => { if (!main) frame = webFrameMain.fromId(p, r) ?? undefined; };
    win.webContents.on("did-frame-finish-load", loaded);
    await win.webContents.executeJavaScript(`put(${JSON.stringify(kind)})`);
    const came = await until(() => frame !== undefined && said.length > 0);
    win.webContents.off("did-frame-finish-load", loaded);
    if (kind === "slides") {
      await until(() => said.some((x) => x.ratio > 0));
      await win.webContents.executeJavaScript("arrive()");
    }
    const f = frame!;
    const did = !came ? "never came" : await redraw({
      settled: () => said.some((x) => x.seen),
      hasRoom: () => said.some((x) => hasRoom({ ratio: x.ratio })),
      // The rule is what is read here, not how fast a busy runner is: a page that will answer has the time for it.
      lookAgain: async () => (await f.executeJavaScript(lookAgainScript(kind === "slides" ? 10_000 : 500))) === true,
      hide: async () => (await f.parent!.executeJavaScript(hideScript(f.url))) === true,
    });
    if (kind === "slides") await until(() => said.at(-1)?.seen === true);
    await wait(400);
    const back = await win.webContents.executeJavaScript(`document.querySelector("iframe").style.visibility`) as string;
    appendFileSync(out, `${JSON.stringify({ round: i, kind, did, back, said: said.map((x) => `${x.ratio.toFixed(2)}${x.seen ? " shows" : ""}`), went: said.some((x, n) => !x.seen && said.slice(0, n).some((y) => y.seen)) })}\n`);
  }
  app.exit(0);
});

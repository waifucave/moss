// Draws the stores' pictures from the built extension, in a headless browser: node store/pictures.mjs <dist folder> <out folder>
// Its own page, menu and pill are the real ones (dist/<flavor>); the window around them is a plain drawing, no browser's own look.
import { readFileSync, readdirSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const [, , dist, out] = process.argv;
const bun = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "node_modules", ".bun");
const { chromium } = createRequire(join(bun, readdirSync(bun).find((d) => /^playwright@/.test(d)), "node_modules", "playwright", "package.json"))("playwright");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png" };
const connected = { state: "connected", title: "Connected", line: "Agents in MOSS can work in this browser, in tabs of their own.", waiting: [], driven: 0, needs: [], other: false };
const pill = /"(An agent is working[^"]*)"/.exec(readFileSync(join(dist, "store", "background.js"), "utf8"))[1];

const css = `*{box-sizing:border-box;margin:0}body{width:1280px;height:800px;overflow:hidden;font:16px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#1b1d21;background:linear-gradient(180deg,#dcecff,#f6faff 70%);display:flex;flex-direction:column;align-items:center}
h1{margin:52px 0 6px;font-size:46px;line-height:1.1;letter-spacing:-.02em;font-weight:680}.sub{font-size:20px;color:#4d5562;margin-bottom:34px}
.win{position:relative;width:1080px;height:640px;border-radius:14px 14px 0 0;background:#fff;box-shadow:0 24px 70px rgba(30,60,110,.22),0 0 0 1px rgba(30,60,110,.1);overflow:hidden}
.tabs{height:46px;background:#e6ebf2;display:flex;align-items:flex-end;gap:4px;padding:0 14px;font-size:13px}.tab{height:36px;padding:0 14px;display:flex;align-items:center;gap:8px;border-radius:10px 10px 0 0;color:#5a6270;white-space:nowrap}.tab.on{background:#fff;color:#1b1d21}
.dot{width:12px;height:12px;border-radius:4px;background:#b8c2cf}.group{height:24px;margin:0 4px 6px;padding:0 10px;border-radius:7px;background:#2f73e6;color:#fff;font-weight:600;display:flex;align-items:center}.of{border-bottom:3px solid #2f73e6;height:36px}
.bar{height:48px;display:flex;align-items:center;gap:12px;padding:0 16px;border-bottom:1px solid #e4e8ee}.addr{flex:1;height:32px;border-radius:16px;background:#f0f3f7;display:flex;align-items:center;padding:0 16px;color:#5a6270;font-size:14px}
.btn{position:relative;width:26px;height:26px}.btn img{width:26px;height:26px}.stop{position:absolute;right:-9px;bottom:-6px;background:#c62828;color:#fff;font-size:10px;font-weight:700;border-radius:4px;padding:1px 4px}
.body{position:absolute;inset:94px 0 0;overflow:hidden}.txt{padding:44px 120px}.l{height:12px;border-radius:6px;background:#e9edf2;margin:14px 0}.t{font-size:28px;font-weight:650;margin-bottom:8px}
table{width:100%;border-collapse:collapse;font-size:15px}td{padding:13px 10px;border-bottom:1px solid #edf0f4}td:last-child{text-align:right;color:#b1541b}
.glow{position:absolute;inset:0;box-shadow:inset 0 0 0 3px rgba(96,148,255,.95),inset 0 0 28px 8px rgba(96,148,255,.35)}.pill{position:absolute;right:16px;bottom:16px;font:600 12px/1 -apple-system,sans-serif;color:#fff;background:rgba(30,40,60,.88);border:1px solid rgba(96,148,255,.9);border-radius:999px;padding:7px 12px}
.menu{position:absolute;right:14px;top:88px;border-radius:12px;box-shadow:0 14px 44px rgba(20,40,80,.28),0 0 0 1px rgba(20,40,80,.1);width:300px}`;
const lines = (n) => Array.from({ length: n }, (_, i) => `<div class="l" style="width:${[96, 88, 93, 60, 90, 97, 84, 45][i % 8]}%"></div>`).join("");
const recipe = `<div class="txt"><div class="t">Lemon and thyme focaccia</div>${lines(12)}</div>`;
const orders = `<div class="txt"><div class="t">Orders</div><table>${[["#1042", "Two linen shirts", "Unpaid"], ["#1039", "Oak shelf", "Unpaid"], ["#1036", "Tea set", "Unpaid"], ["#1031", "Desk lamp", "Unpaid"]].map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</table></div>`;
const win = (o) => `<div class="win"><div class="tabs"><div class="tab ${o.on === 0 ? "on" : ""}"><i class="dot"></i>Lemon and thyme focaccia</div><div class="tab"><i class="dot"></i>Weekend in Porto</div>${o.group ? `<div class="group">OpenSky · Unpaid orders</div><div class="tab of ${o.on === 2 ? "on" : ""}"><i class="dot"></i>Orders</div>` : ""}${o.on === 3 ? `<div class="tab on"><i class="dot" style="background:#5aa6f8"></i>${o.name}</div>` : ""}</div>
<div class="bar"><div class="addr">${o.addr}</div><div class="btn"><img src="/icons/48.png">${o.stop ? '<span class="stop">STOP</span>' : ""}</div></div><div class="body">${o.body}</div>${o.over ?? ""}</div>`;

const b = await chromium.launch({ headless: true });
for (const flavor of ["store", "edge"]) {
  const dir = join(dist, flavor), to = join(out, flavor === "store" ? "chrome" : "edge");
  mkdirSync(to, { recursive: true });
  const name = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")).name;
  const open = async (width, height, html, scale = 1) => {
    const c = await b.newContext({ viewport: { width, height }, deviceScaleFactor: scale, colorScheme: "light" });
    await c.route("http://ext.local/**", (r) => { const f = new URL(r.request().url()).pathname; if (f === "/shot") return r.fulfill({ body: html, contentType: "text/html; charset=utf-8" }); try { return r.fulfill({ body: readFileSync(join(dir, f)), contentType: TYPES[extname(f)] }); } catch { return r.fulfill({ status: 404, body: "" }); } });
    await c.addInitScript((s) => { window.chrome = { runtime: { sendMessage: async () => s }, tabs: { query: async () => [] }, permissions: { contains: async () => false } }; }, connected);
    return [c, await c.newPage()];
  };
  const real = async (file, width, height) => { const [c, p] = await open(width, height, "", 2); await p.goto(`http://ext.local/${file}`); await p.waitForTimeout(250); const png = await p.screenshot({ fullPage: file === "popup.html" }); await c.close(); return `data:image/png;base64,${png.toString("base64")}`; };
  const page = await real("page.html", 1080, 546), menu = await real("popup.html", 300, 150);
  const shots = {
    "1-tabs-of-their-own": ["Agents get tabs of their own", "You go on with what you do.", { on: 0, group: true, stop: true, addr: "bread.example/focaccia", body: recipe }],
    "2-at-work": ["They use the sites you are signed in to", "And you always see where one is at work.", { on: 2, group: true, stop: true, addr: "shop.example/admin/orders", body: `${orders}<div class="glow"></div><div class="pill">${pill}</div>` }],
    "3-connected": ["It says when it is connected", "It connects to the MOSS app on this computer.", { on: 3, name, addr: name, body: `<img src="${page}" style="width:1080px">` }],
    "4-you-decide": ["You decide", "One click stops an agent. One switch ends the connection.", { on: 0, addr: "bread.example/focaccia", body: recipe, over: `<img class="menu" src="${menu}">` }],
  };
  for (const [file, [h, sub, w]] of Object.entries(shots)) {
    const [c, p] = await open(1280, 800, `<!doctype html><style>${css}</style><h1>${h}</h1><p class="sub">${sub}</p>${win(w)}`);
    await p.goto("http://ext.local/shot"); await p.waitForTimeout(200); await p.screenshot({ path: join(to, `${file}.png`) }); await c.close();
  }
  const svg = `data:image/svg+xml;base64,${readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "assets", "icon.svg")).toString("base64")}`;
  for (const [file, width, height, icon, words] of [["tile-440x280", 440, 280, 92, true], ["logo-300", 300, 300, 300, false]]) {
    if (file === "logo-300" && flavor === "store") continue;
    const [c, p] = await open(width, height, `<!doctype html><style>*{margin:0}body{width:${width}px;height:${height}px;display:grid;place-content:center;justify-items:center;gap:16px;${words ? "background:linear-gradient(180deg,#cfe4ff,#f6faff);" : ""}font:650 25px -apple-system,sans-serif;color:#1b1d21}</style><img src="${svg}" width="${icon}">${words ? `<p>${name}</p>` : ""}`);
    await p.goto("http://ext.local/shot"); await p.waitForTimeout(150); await p.screenshot({ path: join(to, `${file}.png`), omitBackground: !words }); await c.close();
  }
}
await b.close();

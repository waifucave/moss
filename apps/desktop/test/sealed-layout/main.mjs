// Lays out sealed pages in a real Electron, never on screen (an offscreen window that is never shown), and measures inside each
// page (sealed-layout.test.ts). A button page sits in a frame sized the way a part sizes it (the page's own size report,
// clamped as the plugin SDK clamps it); an own card page in a window of the fallback card's width at its reported height,
// clamped as the app clamps it. Each is measured twice: as laid out, and with classic scroll bars forced on its own document
// (`::-webkit-scrollbar` with a width, which makes Chromium draw space-taking bars as "Show scroll bars: Always" does), never
// touching a system setting.
import { app, BrowserWindow, nativeTheme } from "electron";
import { readFileSync, writeFileSync } from "node:fs";

const input = JSON.parse(readFileSync(process.env.MOSS_LAYOUT_IN, "utf8"));
const out = process.env.MOSS_LAYOUT_OUT;
app.dock?.hide?.();
app.disableHardwareAcceleration();

const STUB = `<script>window.mossSealed = { answer: async () => ({ accepted: false }), visible: () => {}, fresh: () => {}, seen: () => {}, size: (h) => { window.__ownSize = h; } };</script>`;
const withStub = (html) => html.replace("<head>", `<head>${STUB}`);
const CLASSIC = "::-webkit-scrollbar { width: 15px; height: 15px; background: #888 } ::-webkit-scrollbar-thumb { background: #444 }";

const PARENT = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0} iframe{border:0;display:block}</style></head><body><iframe id="f"></iframe><script>
window.__size = null;
addEventListener("message", (e) => { const s = e.data && e.data.mossSealedSize; if (s) window.__size = s; });
</script></body></html>`;

const MEASURE = `(() => {
  const d = document.documentElement;
  const b = document.querySelector(".seal-button");
  const r = b ? b.getBoundingClientRect() : null;
  const buttons = [...document.querySelectorAll(".seal-button")].map((x) => { const q = x.getBoundingClientRect(); return { left: q.left, top: q.top, right: q.right, bottom: q.bottom, option: x.dataset.option, background: getComputedStyle(x).backgroundColor, text: x.textContent.trim() }; });
  // What a press is told, in the card's status line: whether an answer moves for it.
  const st = document.querySelector(".own .state"), at = () => [...document.querySelectorAll(".seal-button")].map((x) => Math.round(x.getBoundingClientRect().top)).join();
  let moved = false;
  if (st) { const was = st.textContent, before = at(); for (const said of ["Not ready yet — press again.", "準備中です。もう一度押してください。"]) { st.textContent = said; moved ||= at() !== before; } st.textContent = was; }
  return { moved, scrollWidth: d.scrollWidth, clientWidth: d.clientWidth, scrollHeight: d.scrollHeight, clientHeight: d.clientHeight, innerWidth, innerHeight, button: r ? { width: r.width, height: r.height } : null, buttons };
})()`;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function inFrame(win, html, classic) {
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(PARENT)}`);
  await win.webContents.executeJavaScript(`(() => { const f = document.getElementById("f"); f.srcdoc = ${JSON.stringify(withStub(html))}; })()`);
  let size = null;
  for (let i = 0; i < 100 && size === null; i++) { await wait(20); size = await win.webContents.executeJavaScript("window.__size"); }
  if (size === null) return { error: "no size report" };
  // As the plugin SDK does: a button frame takes the reported box, each side clamped (1200 by 4000).
  const width = Math.min(Math.ceil(size.width ?? 0), 1200);
  const height = Math.min(Math.ceil(size.height ?? 0), 4000);
  await win.webContents.executeJavaScript(`(() => { const f = document.getElementById("f"); f.style.width = "${width}px"; f.style.height = "${height}px"; })()`);
  await wait(150);
  const frame = win.webContents.mainFrame.frames[0];
  if (classic) await frame.executeJavaScript(`(() => { const s = document.createElement("style"); s.textContent = ${JSON.stringify(CLASSIC)}; document.head.append(s); })()`);
  await wait(150);
  return { frame: { width, height }, ...(await frame.executeJavaScript(MEASURE)) };
}

// A field's page as a part places it (SealedFrame): as wide as the part gives it and as high as the page says, on every report it makes. With
// classic bars the page has them from the start, as on a computer that always shows them. `reports` is how many came once it had time to settle.
async function asField(win, html, classic) {
  const parent = PARENT.replace("window.__size = s;", 'window.__size = s; window.__reports = (window.__reports ?? 0) + 1; const f = document.getElementById("f"); f.style.height = Math.min(Math.ceil(s.height), 4000) + "px";').replace("iframe{border:0;display:block}", "iframe{border:0;display:block;width:368px;height:0}");
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(parent)}`);
  const page = classic ? withStub(html).replace("</head>", `<style>${CLASSIC}</style></head>`) : withStub(html);
  await win.webContents.executeJavaScript(`(() => { document.getElementById("f").srcdoc = ${JSON.stringify(page)}; })()`);
  await wait(500);
  const said = "window.__reports ?? 0";
  const before = await win.webContents.executeJavaScript(said);
  if (before === 0) return { error: "no size report" };
  await wait(400);
  const reports = (await win.webContents.executeJavaScript(said)) - before;
  const height = await win.webContents.executeJavaScript('document.getElementById("f").clientHeight');
  return { frame: { width: 368, height }, reports, ...(await win.webContents.mainFrame.frames[0].executeJavaScript(MEASURE)) };
}

async function asWindow(win, html, classic, o) {
  win.setContentSize(o.width, o.minHeight);
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(withStub(html))}`);
  await wait(200);
  const reported = await win.webContents.executeJavaScript("window.__ownSize ?? null");
  const h = Math.min(o.maxHeight, Math.max(o.minHeight, reported ?? o.minHeight));
  win.setContentSize(o.width, h);
  await wait(150);
  if (classic) await win.webContents.executeJavaScript(`(() => { const s = document.createElement("style"); s.textContent = ${JSON.stringify(CLASSIC)}; document.head.append(s); })()`);
  await wait(150);
  return { frame: { width: o.width, height: h }, ...(await win.webContents.executeJavaScript(MEASURE)) };
}

// A card's whole answer row, as a part draws it: the surface's own markup and stylesheet (the host page), one frame per sealed button
// holding the core's real button page, each frame sized by the page's own report as the plugin SDK sizes it (clamped 1200 by 4000).
// Measured: the card's box, every frame's box, where each frame is hit (the element at its centre is the frame itself, not something
// laid over it), and inside each frame the button's own look and words.
const INSIDE = `(() => {
  const b = document.querySelector(".seal-button");
  const q = b.getBoundingClientRect();
  const d = document.documentElement;
  const cs = getComputedStyle(b);
  return { option: b.dataset.option, text: b.textContent.trim(), background: cs.backgroundColor, color: cs.color, button: { left: q.left, top: q.top, right: q.right, bottom: q.bottom }, scrollWidth: d.scrollWidth, clientWidth: d.clientWidth, scrollHeight: d.scrollHeight, clientHeight: d.clientHeight };
})()`;

async function asRow(win, c, classic) {
  win.setContentSize(1400, 1000);
  const host = c.host.replace("</head>", `<script>
window.__sizes = {};
addEventListener("message", (e) => { const s = e.data && e.data.mossSealedSize; if (!s) return; for (const f of document.querySelectorAll("iframe[data-moss-sealed]")) if (f.contentWindow === e.source) window.__sizes[f.dataset.mossSealed] = s; });
</script></head>`);
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(host)}`);
  const pages = Object.fromEntries(Object.entries(c.pages).map(([k, v]) => [k, withStub(v)]));
  const count = await win.webContents.executeJavaScript(`(() => { const pages = ${JSON.stringify(pages)}; const fs = [...document.querySelectorAll("iframe[data-moss-sealed]")]; for (const f of fs) f.srcdoc = pages[f.dataset.mossSealed.replace(/^button:/, "")]; return fs.length; })()`);
  // As the SDK does, on every report, until the sizes stop moving.
  let last = "";
  for (let i = 0; i < 40; i++) {
    await wait(100);
    const said = await win.webContents.executeJavaScript("JSON.stringify(window.__sizes)");
    if (Object.keys(JSON.parse(said)).length === count) {
      await win.webContents.executeJavaScript(`(() => { const s = window.__sizes; for (const f of document.querySelectorAll("iframe[data-moss-sealed]")) { const r = s[f.dataset.mossSealed]; if (r) { const glyph = f.dataset.look && f.dataset.look !== "label"; f.style.width = (glyph ? 30 : Math.min(Math.ceil(r.width ?? 0), 1200)) + "px"; f.style.height = (glyph ? 30 : Math.min(Math.ceil(r.height ?? 0), 4000)) + "px"; } } })()`);
      if (said === last) break;
      last = said;
    }
  }
  await wait(200);
  const frames = win.webContents.mainFrame.frames;
  if (classic) for (const f of frames) await f.executeJavaScript(`(() => { const s = document.createElement("style"); s.textContent = ${JSON.stringify(CLASSIC)}; document.head.append(s); })()`);
  await wait(150);
  const outer = await win.webContents.executeJavaScript(`(() => {
    const rect = (el) => { const q = el.getBoundingClientRect(); return { left: q.left, top: q.top, right: q.right, bottom: q.bottom }; };
    const card = document.getElementById("card");
    return { card: rect(card), frames: [...document.querySelectorAll("iframe[data-moss-sealed]")].map((f) => {
      const q = f.getBoundingClientRect();
      const at = document.elementFromPoint(q.left + q.width / 2, q.top + q.height / 2);
      return { id: f.dataset.mossSealed, ...rect(f), hit: at === f };
    }), scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth };
  })()`);
  const inside = [];
  for (const f of frames) inside.push(await f.executeJavaScript(INSIDE));
  return { frame: { width: 0, height: 0 }, ...outer, inside };
}

// A card's page in its frame while the look changes: the window's look and the app's word to the page come one after the other, so each is set apart from
// the other here, both ways. Read off the drawn picture: the ground inside the frame, at its empty end, beside the window's own just past it.
const GROUND = "#336699";
async function asLook(win, c) {
  win.setContentSize(600, 200);
  nativeTheme.themeSource = c.window;
  const parent = `<!doctype html><html><head><meta charset="utf-8"><style>:root{color-scheme:light dark} html,body{margin:0;background:${GROUND}} iframe{position:absolute;left:20px;top:20px;width:400px;height:60px}</style></head><body><iframe id="f" style="border:none;display:block;color-scheme:${c.frame}"></iframe></body></html>`;
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(parent)}`);
  await win.webContents.executeJavaScript(`new Promise((r) => { const f = document.getElementById("f"); f.onload = () => r(true); f.srcdoc = ${JSON.stringify(withStub(c.html))}; })`);
  const frame = win.webContents.mainFrame.frames[0];
  const tell = async (look) => { if (look !== undefined) await frame.executeJavaScript(`document.documentElement.setAttribute("data-scheme", ${JSON.stringify(look)})`); };
  await tell(c.before);
  await wait(200);
  if (c.then !== undefined) nativeTheme.themeSource = c.then;
  await tell(c.told);
  const look = c.then ?? c.window;
  for (let i = 0; i < 100 && (await win.webContents.executeJavaScript("matchMedia('(prefers-color-scheme: dark)').matches")) !== (look === "dark"); i++) await wait(20);
  await wait(400);
  const image = await win.webContents.capturePage();
  const { width, height } = image.getSize(), bits = image.toBitmap(), scale = width / 600;
  const at = (x, y) => { const i = (Math.round(y * scale) * width + Math.round(x * scale)) * 4; return [bits[i + 2], bits[i + 1], bits[i]]; };
  // The right side of the frame, where a page longer than it has its scroll bar: how much of it is the window's own ground.
  const ground = at(430, 25), side = Array.from({ length: 56 }, (_, i) => at(415, 22 + i));
  const clear = side.filter((p) => p.every((v, i) => Math.abs(v - ground[i]) <= 2)).length / side.length;
  return { size: [width, height], clear, inside: at(410, 25), beside: ground, text: await frame.executeJavaScript(`getComputedStyle(document.body).color`) };
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1400, height: 1000, useContentSize: true, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true } });
  const results = [];
  for (const c of input.cases) {
    for (const classic of c.kind === "row" || c.kind === "look" ? [false] : [false, true]) {
      try {
        const m = c.kind === "look" ? await asLook(win, c) : c.kind === "row" ? await asRow(win, c, classic) : c.kind === "field" ? await asField(win, c.html, classic) : c.kind === "own" ? await asWindow(win, c.html, classic, input.own) : await inFrame(win, c.html, classic);
        results.push({ name: c.name, classic, ...m });
      } catch (err) {
        results.push({ name: c.name, classic, error: String(err) });
      }
    }
  }
  writeFileSync(out, JSON.stringify(results, null, 1));
  app.exit(0);
});

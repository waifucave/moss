// Lays out sealed pages in a real Electron, never on screen (an offscreen window that is never shown), and measures inside each
// page (sealed-layout.test.ts). A button page sits in a frame sized the way a part sizes it (the page's own size report,
// clamped as the plugin SDK clamps it); an own card page in a window of the fallback card's width at its reported height,
// clamped as the app clamps it. Each is measured twice: as laid out, and with classic scroll bars forced on its own document
// (`::-webkit-scrollbar` with a width, which makes Chromium draw space-taking bars as "Show scroll bars: Always" does), never
// touching a system setting.
import { app, BrowserWindow } from "electron";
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
  return { scrollWidth: d.scrollWidth, clientWidth: d.clientWidth, scrollHeight: d.scrollHeight, clientHeight: d.clientHeight, innerWidth, innerHeight, button: r ? { width: r.width, height: r.height } : null, buttons };
})()`;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// A frame's own script, asked of the page's first child frame as it is NOW: on a loaded runner the frame the page just made is not yet a document of its
// own (Electron says "Failed to load iframe page", NotSupportedError, or hands none back), and the answer is to ask again until it is, within a bound,
// never to wait a fixed time. A different error, or one that lasts past the bound, goes up as it was.
async function inChild(win, js, boundMs = 20000) {
  const end = Date.now() + boundMs;
  for (;;) {
    try {
      const frame = win.webContents.mainFrame.frames[0];
      if (frame !== undefined) return await frame.executeJavaScript(js);
      if (Date.now() > end) throw new Error("the page's frame never became a document");
    } catch (err) {
      if (Date.now() > end || !/Failed to load iframe page|NotSupportedError|Render frame was disposed|frame.*(detached|disposed)/i.test(String(err && err.message ? err.message : err))) throw err;
    }
    await wait(50);
  }
}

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
  if (classic) await inChild(win, `(() => { const s = document.createElement("style"); s.textContent = ${JSON.stringify(CLASSIC)}; document.head.append(s); })()`);
  await wait(150);
  return { frame: { width, height }, ...(await inChild(win, MEASURE)) };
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

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1400, height: 1000, useContentSize: true, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true } });
  const results = [];
  for (const c of input.cases) {
    for (const classic of c.kind === "row" ? [false] : [false, true]) {
      try {
        const m = c.kind === "row" ? await asRow(win, c, classic) : c.kind === "own" ? await asWindow(win, c.html, classic, input.own) : await inFrame(win, c.html, classic);
        results.push({ name: c.name, classic, ...m });
      } catch (err) {
        results.push({ name: c.name, classic, error: String(err) });
      }
    }
  }
  writeFileSync(out, JSON.stringify(results, null, 1));
  app.exit(0);
});

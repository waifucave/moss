// A window with MOSS's mockup page (mock/serve.ts must run) and Apple's own glass for the message box. For looking at only.
//   Electron mock/glass/main.cjs [--dark] [--clear]      GLASS_ADDON: the built glass.mm
const { app, BrowserWindow, ipcMain, nativeTheme } = require("electron");
const { join } = require("node:path");
const place = require(process.env.GLASS_ADDON);
const dark = process.argv.includes("--dark"), clear = process.argv.includes("--clear") ? 1 : 0;
const page = `http://127.0.0.1:4178/app?look=${dark ? "dark" : "light"}`;
app.setName("MOSS glass test");
if (process.env.GLASS_DATA) app.setPath("userData", process.env.GLASS_DATA);
app.whenReady().then(async () => {
  nativeTheme.themeSource = dark ? "dark" : "light";
  const prefs = { preload: join(__dirname, "preload.cjs"), sandbox: false, backgroundThrottling: false };
  const win = new BrowserWindow({ x: 120, y: 60, width: 1180, height: 780, title: "MOSS glass test", show: false, titleBarStyle: "hiddenInset", trafficLightPosition: { x: 15, y: 15 }, backgroundColor: dark ? "#000000" : "#FFFFFF", webPreferences: prefs });
  // The words and buttons of the message box, in a see-through window of their own over the page's box.
  const over = new BrowserWindow({ parent: win, width: 768, height: 46, show: false, frame: false, transparent: true, hasShadow: false, resizable: false, movable: false, minimizable: false, fullscreenable: false, skipTaskbar: true, roundedCorners: false, type: "panel",
    webPreferences: { ...prefs, additionalArguments: ["--over"] } });
  place(over.getNativeWindowHandle());
  const none = Buffer.alloc(0);
  // The bell, the sidebar's button and the bot's name: glass with the page's own icon or words drawn on it.
  const tops = {};
  ipcMain.on("top", (_e, t) => { tops[t.id] = t; t.said = place(win.getNativeWindowHandle(), t.x, t.y, Math.max(1, t.w), Math.max(1, t.h), t.h / 2, clear, t.away ? 0 : 1, t.id, t.png ? Buffer.from(t.png, "base64") : none); });
  let at, told = "", room = 0;
  const lay = () => {
    if (!at) return;
    const c = win.getContentBounds();
    if (room !== c.height) over.webContents.send("room", room = c.height);
    const said = place(win.getNativeWindowHandle(), at.x, at.y, Math.max(1, at.w), Math.max(1, at.h), Math.min(23, at.h / 2), clear, at.away ? 0 : 1, 0, none);
    if (said !== told) { told = said; console.log(said); }
    if (at.away) { over.hide(); return; }
    over.setBounds({ x: Math.round(c.x + at.x), y: Math.round(c.y + at.y), width: Math.round(at.w), height: Math.round(at.h) });
    if (win.isVisible() && !over.isVisible()) over.showInactive();
  };
  // GLASS_KEYS: which of the two windows has the keyboard, in turn, to see that the glass stays awake in both.
  if (process.env.GLASS_KEYS) { setTimeout(() => { app.focus({ steal: true }); win.focus(); }, 5000); setTimeout(async () => {
    // Types as a keyboard does, into whatever holds it.
    over.focus(); over.webContents.focus();
    await over.webContents.executeJavaScript("document.querySelector('textarea').focus()");
    for (const keyCode of "Hello there") over.webContents.sendInputEvent({ type: "char", keyCode });
    setTimeout(async () => { lay(); console.log("focused", win.isFocused(), over.isFocused(), await over.webContents.executeJavaScript("[document.hasFocus(), document.querySelector('textarea').value]")); }, 400);
  }, 7000); }
  // GLASS_CHORDS: presses the window's keys in the small window and says what the page did.
  if (process.env.GLASS_CHORDS) setTimeout(async () => {
    const say = async (what) => console.log(what, await win.webContents.executeJavaScript("JSON.stringify({ bot: document.querySelector('[data-bot-row][aria-current]')?.dataset.botRow, open: document.querySelector('[role=dialog]')?.getAttribute('aria-label') ?? null, side: document.querySelector('.window').dataset.side ?? null })"), await over.webContents.executeJavaScript("JSON.stringify([document.querySelector('[data-bot-row][aria-current]')?.dataset.botRow, document.querySelector('.composer__box textarea').value, document.hasFocus()])"));
    const press = async (w, what, keyCode, modifiers = []) => { for (const type of ["keyDown", ...(modifiers.length === 0 && keyCode.length === 1 ? ["char"] : []), "keyUp"]) w.webContents.sendInputEvent({ type, keyCode, modifiers }); await new Promise((r) => setTimeout(r, 900)); await say(what); };
    // What a mouse's press meets at the middle of each piece, and where the pieces stand after the window took another size.
    const pieces = async (what) => { await new Promise((r) => setTimeout(r, 700)); const c = win.getContentBounds(), o = over.getBounds(); console.log(what, "| box off by", o.x - c.x - Math.round(at.x), o.y - c.y - Math.round(at.y), o.width - Math.round(at.w), "|", Object.values(tops).map((t) => `${t.id}: ${t.said} ${Math.round(t.x)},${Math.round(t.y)}`).join(" | "), await win.webContents.executeJavaScript("[...document.querySelectorAll('[data-on-glass]')].map((e) => { const r = e.getBoundingClientRect(); return Math.round(r.x) + ',' + Math.round(r.y); }).join(' ')")); };
    await pieces("usual");
    for (const [w, h] of [[900, 640], [620, 560], [1400, 860], [1180, 780]]) { win.setSize(w, h); await pieces(`${w}x${h}`); }
    await toBox(); await say("start");
    await press(over, "cmd 3", "3", ["meta"]); await press(over, "alt up", "Up", ["alt"]); await press(over, "cmd k", "K", ["meta"]); await press(win, "escape", "Escape");
    win.focus(); win.webContents.focus(); await press(win, "letter on the page", "h"); await press(over, "cmd return", "Enter", ["meta"]); await press(over, "second line", "i"); console.log("box", over.getBounds().height, at.h);
  }, 4000);
  for (const w of [win, over]) for (const e of ["focus", "blur"]) w.on(e, () => setTimeout(lay, 30));
  win.on("resize", lay);
  win.on("move", lay);
  let bot;
  ipcMain.on("page", (_e, m) => { at = m; lay(); setTimeout(lay, 50); if (m.bot && m.bot !== bot) { bot = m.bot; over.webContents.send("bot", bot); } });
  let small = "";
  ipcMain.on("page", (_e, m) => { const now = JSON.stringify([m.small, m.about]); if (now !== small) { small = now; over.webContents.send("small", m.small, m.about); } });
  over.webContents.on("did-finish-load", () => { small = ""; });
  let dragged;
  ipcMain.on("drag", async (e, said) => {
    const path = await (await fetch("http://127.0.0.1:4178/copy", { method: "POST", body: said })).text();
    dragged = { said, path };
    e.sender.startDrag({ file: path, icon: await app.getFileIcon(path, { size: "normal" }) });
  });
  // One let go of over the small view is the page's to take: it knows which conversation is open.
  ipcMain.handle("dropped", (e, path) => { const said = dragged?.path === path ? dragged.said : undefined; if (said && e.sender === over.webContents) win.webContents.send("dropped", said); return said; });
  let side;
  let answers; ipcMain.on("page", (_e, m) => { if (m.answers !== answers) { answers = m.answers; over.webContents.send("answers", answers); } });
  ipcMain.on("page", (_e, m) => { if (m.side !== side) { side = m.side; over.webContents.send("side", side); } });
  // The page takes the key; what it opens (a search, a dialog) keeps the keyboard, otherwise the box has it back.
  ipcMain.on("key", (_e, k) => {
    win.focus(); win.webContents.focus();
    const keyCode = /^(?:Digit|Key)(.)$/.exec(k.code)?.[1] ?? { Comma: ",", ArrowUp: "Up", ArrowDown: "Down", Escape: "Escape", Enter: "Return" }[k.code];
    const modifiers = [...(k.meta ? ["meta"] : []), ...(k.alt ? ["alt"] : [])];
    for (const type of ["keyDown", "keyUp"]) win.webContents.sendInputEvent({ type, keyCode, modifiers });
    setTimeout(async () => { if (await win.webContents.executeJavaScript("document.querySelector('[role=dialog], dialog[open]') === null && !document.activeElement?.matches('.ask__own input')")) toBox(); }, 350);
  });
  const toBox = () => { over.focus(); over.webContents.focus(); return over.webContents.executeJavaScript("document.querySelector('.composer__box textarea')?.focus()"); };
  ipcMain.on("letter", async (_e, k) => { await toBox(); over.webContents.sendInputEvent({ type: "char", keyCode: k.key }); });
  ipcMain.on("over", (_e, m) => win.webContents.send("height", m.height));
  for (const c of [win.webContents, over.webContents]) c.on("console-message", (e) => { if (e.level === "error") console.log(e.message); });
  // What each view hides is put in at every load: the mockup reloads both when it starts again, and a style put in once goes with the old page.
  const hides = [[win, "[data-glass] .conversation[data-floating] .composer__box { background: none !important; backdrop-filter: none !important; box-shadow: none !important; height: var(--glass-box, 46px) } [data-glass] .conversation[data-floating] > .composer[data-small] .composer__box { background: color-mix(in srgb, var(--bot-bg) 90%, transparent) !important } [data-glass] .composer__box > * { visibility: hidden } [data-glass] { --glass: 1 } [data-on-glass] { background: none !important; backdrop-filter: none !important; box-shadow: none !important } [data-on-glass] > * { visibility: hidden } .round-button[data-on-glass]:hover { background: var(--hover) !important }"], [over, "html, body, #mock, .window, .middle { background: transparent !important; box-shadow: none !important } body * { visibility: hidden } .composer__box, .composer__box * { visibility: visible } .conversation[data-floating] .composer__box { position: fixed !important; inset: 0; background: none !important; backdrop-filter: none !important; box-shadow: none !important } textarea:placeholder-shown { height: 46px !important }"]];
  for (const [view, css] of hides) view.webContents.on("dom-ready", () => void view.webContents.insertCSS(css));
  // A reloaded page says again where its box stands; the small view goes to the open bot again.
  over.webContents.on("did-finish-load", () => { room = 0; if (bot) over.webContents.send("bot", bot); lay(); });
  await Promise.all([win.loadURL(page), over.loadURL(page)]);
  // It never takes the keyboard from what the person is doing; --front is for when they asked to see it.
  if (process.argv.includes("--front")) { win.show(); app.focus({ steal: true }); } else win.showInactive();
  lay();
  setTimeout(() => { if (bot) over.webContents.send("bot", bot); lay(); console.log("window", win.getMediaSourceId()); }, 1500);
  // GLASS_FOCUS: wakes the small window as the system does, then a Tab as the person would, and says what holds the keyboard each time.
  if (process.env.GLASS_FOCUS) {
    const who = () => over.webContents.executeJavaScript("(() => { const a = document.activeElement; return [a.tagName, a.getAttribute('aria-label'), a.matches(':focus-visible')].join(' '); })()");
    setTimeout(async () => {
      console.log("opened:", await who());
      over.focus(); over.webContents.focus();
      setTimeout(async () => {
        console.log("woken:", await who());
        for (const type of ["keyDown", "keyUp"]) over.webContents.sendInputEvent({ type, keyCode: "Tab", modifiers: ["shift"] });
        setTimeout(async () => { console.log("after a Tab:", await who()); app.quit(); }, 250);
      }, 400);
    }, 2200);
  }
  // Something under the box from the start, to see the glass by.
  setTimeout(() => void win.webContents.executeJavaScript("(() => { const m = document.querySelector('.messages'); m.scrollTop = m.scrollHeight - m.clientHeight - 150; document.activeElement?.blur(); })()"), 1800);
});
app.on("window-all-closed", () => app.quit());

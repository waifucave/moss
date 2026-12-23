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
  const win = new BrowserWindow({ x: 120, y: 60, width: 1180, height: 780, title: "MOSS glass test", show: false, titleBarStyle: "hiddenInset", trafficLightPosition: { x: 10, y: 15 }, backgroundColor: dark ? "#000000" : "#FFFFFF", webPreferences: prefs });
  // The words and buttons of the message box, in a see-through window of their own over the page's box.
  const over = new BrowserWindow({ parent: win, width: 768, height: 46, show: false, frame: false, transparent: true, hasShadow: false, resizable: false, movable: false, minimizable: false, fullscreenable: false, skipTaskbar: true, roundedCorners: false, type: "panel",
    webPreferences: { ...prefs, additionalArguments: ["--over"] } });
  place(over.getNativeWindowHandle());
  let at, told = "";
  const lay = () => {
    if (!at) return;
    const c = win.getContentBounds();
    const said = place(win.getNativeWindowHandle(), at.x, at.y, Math.max(1, at.w), Math.max(1, at.h), Math.min(23, at.h / 2), clear, at.away ? 0 : 1);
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
  for (const w of [win, over]) for (const e of ["focus", "blur"]) w.on(e, () => setTimeout(lay, 30));
  win.on("resize", lay);
  win.on("move", lay);
  let bot;
  ipcMain.on("page", (_e, m) => { at = m; lay(); setTimeout(lay, 50); if (m.bot && m.bot !== bot) { bot = m.bot; over.webContents.send("bot", bot); } });
  ipcMain.on("over", (_e, m) => win.webContents.send("height", m.height));
  for (const c of [win.webContents, over.webContents]) c.on("console-message", (e) => { if (e.level === "error") console.log(e.message); });
  await Promise.all([win.loadURL(page), over.loadURL(page)]);
  await win.webContents.insertCSS("[data-glass] .conversation[data-floating] .composer__box { background: none !important; backdrop-filter: none !important; box-shadow: none !important; height: var(--glass-box, 46px) } [data-glass] .composer__box > * { visibility: hidden } [data-glass] { --glass: 1 }");
  await over.webContents.insertCSS("html, body, #mock, .window, .middle { background: transparent !important; box-shadow: none !important } body * { visibility: hidden } .composer__box, .composer__box * { visibility: visible } .conversation[data-floating] .composer__box { position: fixed !important; inset: 0; background: none !important; backdrop-filter: none !important; box-shadow: none !important } textarea:placeholder-shown { height: 46px !important }");
  win.show();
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

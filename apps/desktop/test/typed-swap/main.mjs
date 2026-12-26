// Types into a page while another takes its place, in a real Electron that is never on screen (typed-swap.ts). The two pages are of another origin than the root,
// as the window's are, so they are a process of their own; the window has the focus as DevTools gives it, and every key goes to the window, never to a box.
import { app, BrowserWindow, protocol } from "electron";
import { readFileSync, writeFileSync } from "node:fs";

const input = JSON.parse(readFileSync(process.env.MOSS_TYPED_IN, "utf8"));
app.dock?.hide?.();
app.disableHardwareAcceleration();
const privileges = { standard: true, secure: true };
protocol.registerSchemesAsPrivileged([{ scheme: "typed-root", privileges }, { scheme: "typed-page", privileges }]);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// The gaps are uneven, as a person's are, and the same in every run.
let seed = 7;
const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const gap = () => wait(20 + 60 * random());

async function round(focusDuringEdit = false) {
  const win = new BrowserWindow({ show: false, width: 600, height: 400, webPreferences: { backgroundThrottling: false } });
  const dbg = win.webContents.debugger, kids = [];
  // (DevTools has nothing to speak with before a first page.)
  await win.loadURL("typed-root://root/");
  dbg.attach("1.3");
  dbg.on("message", (_e, method, p) => { if (method === "Target.attachedToTarget" && p.targetInfo.type === "iframe") kids.push(p.sessionId); });
  const send = (method, params = {}, to) => dbg.sendCommand(method, params, to);
  await send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  await send("Emulation.setFocusEmulationEnabled", { enabled: true });
  const run = (js) => win.webContents.executeJavaScript(js);
  const value = async (kid) => (await send("Runtime.evaluate", { expression: "document.querySelector('textarea').value", returnByValue: true }, kid)).result.value;
  await run("first()");
  const text = (t) => send("Input.insertText", { text: t });
  const press = async (key, code, t) => { for (const type of ["keyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type: t === undefined && type === "keyDown" ? "rawKeyDown" : type, key, code: key, windowsVirtualKeyCode: code, ...(t !== undefined && type === "keyDown" ? { text: t } : {}) }); };
  if (focusDuringEdit) {
    // The accent holds the keyboard in the old page until both pages are there and the root has asked for it.
    await run("focused");
    await text("🙂");
    await send("Input.imeSetComposition", { text: "´", selectionStart: 1, selectionEnd: 1 });
    await run("window.changed = again(); waiting");
    await text("é");
    await text("012");
    await send("Runtime.evaluate", { expression: "focusDuringNextEdit()" }, kids[0]);
    await text("3");
    await run("changed");
    await text("4");
    const state = await send("Runtime.evaluate", { expression: `(() => {
      const box = document.querySelector("textarea");
      return { before: box.dataset.before, after: box.dataset.after, got: box.value, start: box.selectionStart, end: box.selectionEnd };
    })()`, returnByValue: true }, kids.at(-1));
    win.destroy();
    return state.result.value;
  }
  // Begun only once the first letter has come to the old page.
  let typed = "";
  for (let i = 0; i < 100 && typed === ""; i++) { await text("|"); await wait(20); typed = await value(kids[0]); }
  let over = false;
  const typing = (async () => {
    for (let n = 0; !over; n++) {
      const d = String(n % 10);
      if (n % 7 === 6) await press(d, 48 + (n % 10), d); else await text(d);
      typed += d;
      await gap();
      if (n % 5 === 4) { await text("🙂"); typed += "🙂"; await gap(); }
      if (n % 10 === 3) { await send("Input.imeSetComposition", { text: "´", selectionStart: 1, selectionEnd: 1 }); await wait(60); await text("é"); typed += "é"; await gap(); }
      if (n % 10 === 8) { await press("Backspace", 8); typed = typed.slice(0, -1); await gap(); }
    }
  })();
  await wait(100);
  await run("again()");
  await wait(200);
  over = true;
  await typing;
  await wait(150);
  const got = await run("document.querySelectorAll('iframe').length") === 1 ? await value(kids.at(-1)) : "two pages";
  win.destroy();
  return { typed, got };
}

app.whenReady().then(async () => {
  const page = (html, js) => new Response(`<!doctype html><meta charset="utf-8"><body>${html}<script>${js}</script>`, { headers: { "content-type": "text/html" } });
  protocol.handle("typed-root", () => page("", input.root));
  protocol.handle("typed-page", () => page('<textarea data-moss-types-on="message" style="width:400px;height:200px"></textarea>', input.page));
  const rounds = [];
  let edit;
  try {
    if (input.focusDuringEdit) edit = await round(true);
    for (let i = 0; i < input.rounds; i++) rounds.push(await round());
  } catch (e) { rounds.push({ typed: "", got: String(e) }); }
  writeFileSync(process.env.MOSS_TYPED_OUT, JSON.stringify({ edit, rounds }));
  app.exit(0);
});
app.on("window-all-closed", () => undefined);

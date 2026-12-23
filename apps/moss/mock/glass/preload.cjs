// Runs in both views of the glass window. The page says where its message box stands and which bot is open; the view over the glass
// (process.argv: --over) says how high its box has grown and follows the page's bot.
const { ipcRenderer } = require("electron");
const over = process.argv.includes("--over");
const box = () => document.querySelector(".composer__box");
const bot = () => document.querySelector('[data-bot-row][aria-current], [data-bot-row][aria-pressed="true"], [data-bot-row][aria-selected="true"], [data-bot-row].is-on')?.getAttribute("data-bot-row");
// A dialog, a menu or another page lies over the box: the page draws its own box again until it is free.
const covered = (b, r) => { const on = r.width > 0 ? document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) : null; const away = on === null || !b.contains(on); document.documentElement.toggleAttribute("data-glass", !away); return away; };
let last = "";
const look = () => {
  const b = box();
  if (b) {
    const r = b.getBoundingClientRect();
    const said = over ? { height: Math.max(46, b.querySelector("textarea")?.offsetHeight ?? 46) } : { x: r.x, y: r.y, w: r.width, h: r.height, bot: bot(), away: covered(b, r), side: document.querySelector(".window")?.hasAttribute("data-side") === true };
    const text = JSON.stringify(said);
    if (text !== last) { last = text; ipcRenderer.send(over ? "over" : "page", said); }
  }
  requestAnimationFrame(look);
};
window.addEventListener("DOMContentLoaded", look);
// A window that opens or wakes gives the keyboard to its first button by itself, with the ring round it. Only the person's Tab or press
// may do that: otherwise the field has it, or nothing while the window sleeps.
if (over) {
  let byHand = 0;
  const hand = (e) => { if (e.type === "pointerdown" || e.key === "Tab") byHand = performance.now(); };
  window.addEventListener("pointerdown", hand, true);
  window.addEventListener("keydown", hand, true);
  window.addEventListener("focusin", (e) => {
    const field = document.querySelector(".composer__box textarea");
    if (e.target === field || performance.now() - byHand < 300) return;
    if (document.hasFocus() && field) field.focus(); else e.target.blur();
  }, true);
}
// The window's own keys pressed in the small window belong to the page under it; letters typed on that page belong to the box.
let side = false;
ipcRenderer.on("side", (_e, on) => { side = on; });
window.addEventListener("keydown", (e) => {
  const words = e.target instanceof Element && e.target.closest("input, textarea, select, [contenteditable], [role=dialog]") !== null;
  let to;
  if (over) {
    const chord = e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && /^(?:Digit[1-9]|Key[NKF]|Comma)$/.test(e.code);
    const arrow = e.altKey && !e.metaKey && (e.key === "ArrowUp" || e.key === "ArrowDown") && document.querySelector(".composer__box textarea")?.value === "";
    if (chord || arrow || (e.key === "Escape" && side)) to = "key";
  } else if (!words && !e.metaKey && !e.ctrlKey && !e.altKey && e.key.length === 1 && e.key !== " " && document.documentElement.hasAttribute("data-glass")) to = "letter";
  if (to === undefined) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  ipcRenderer.send(to, { key: e.key, code: e.code, meta: e.metaKey, alt: e.altKey });
}, true);
ipcRenderer.on("bot", (_e, id) => { const go = () => { const row = document.querySelector(`[data-bot-row="${id}"]`); if (row) row.click(); else setTimeout(go, 100); }; go(); });
ipcRenderer.on("height", (_e, h) => { document.documentElement.style.setProperty("--glass-box", `${h}px`); });

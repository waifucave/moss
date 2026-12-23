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
    const said = over ? { height: Math.max(46, b.querySelector("textarea")?.offsetHeight ?? 46) } : { x: r.x, y: r.y, w: r.width, h: r.height, bot: bot(), away: covered(b, r) };
    const text = JSON.stringify(said);
    if (text !== last) { last = text; ipcRenderer.send(over ? "over" : "page", said); }
  }
  requestAnimationFrame(look);
};
window.addEventListener("DOMContentLoaded", look);
ipcRenderer.on("bot", (_e, id) => { const go = () => { const row = document.querySelector(`[data-bot-row="${id}"]`); if (row) row.click(); else setTimeout(go, 100); }; go(); });
ipcRenderer.on("height", (_e, h) => { document.documentElement.style.setProperty("--glass-box", `${h}px`); });

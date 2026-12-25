// Runs in both views of the glass window. The page says where its message box stands and which bot is open; the view over the glass
// (process.argv: --over) says how high its box has grown and follows the page's bot.
const { ipcRenderer, webUtils } = require("electron");
const over = process.argv.includes("--over");
const box = () => document.querySelector(".composer__box");
const bot = () => document.querySelector('[data-bot-row][aria-current], [data-bot-row][aria-pressed="true"], [data-bot-row][aria-selected="true"], [data-bot-row].is-on')?.getAttribute("data-bot-row");
// A dialog, a menu or another page lies over the box: the page draws its own box again until it is free.
const covered = (b, r) => { const on = r.width > 0 ? document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) : null; const list = document.querySelector(".bell__list")?.getBoundingClientRect(), away = on === null || !b.contains(on) || (list !== undefined && list.left < r.right && list.bottom > r.top); document.documentElement.toggleAttribute("data-glass", !away); return away; };
let last = "", smallBox = false;
const look = () => {
  const b = box();
  if (b) {
    const r = b.getBoundingClientRect();
    const small = over ? smallBox : b.closest(".composer")?.hasAttribute("data-small") === true;
    // The view over the glass wears the page's size.
    if (over) b.closest(".composer")?.toggleAttribute("data-small", smallBox);
    const card = b.querySelector(".box-card"), said = over ? { height: card ? card.offsetHeight : (small && b.querySelector("textarea")?.value === "" ? 40 : Math.max(small ? 40 : 46, b.querySelector("textarea")?.offsetHeight ?? 46)) + (b.querySelector(".staged")?.offsetHeight ?? 0) } : { x: r.x, y: r.y, w: r.width, h: r.height, bot: bot(), small, answers: b.closest(".composer")?.dataset.answers, about: small ? document.querySelector(".top-tab[data-front]")?.getAttribute("data-file") ?? undefined : undefined, away: covered(b, r), side: document.querySelector(".window")?.hasAttribute("data-side") === true };
    const text = JSON.stringify(said);
    if (text !== last) { last = text; ipcRenderer.send(over ? "over" : "page", said); }
  }
  if (!over) tops();
  requestAnimationFrame(look);
};
// What stands at the page's top, each on its own piece of glass: where it is, and its icon or words as a picture when they change.
const TOPS = [[1, ".conversation:not([hidden]) .bell > .round-button"], [2, ".conversation:not([hidden]) .conversation__actions > .round-button, .place__corner > .round-button"], [3, ".conversation:not([hidden]):not(:has(.card)) .conversation__capsule"], [4, ".conversation:not([hidden]) .jump:not([data-gone])"]];
const ROOM = 10, said = {}, drawn = {};
const tops = () => {
  // In the top bar the two buttons are plain: nothing passes under them.
  for (const [id, where] of TOPS) {
    const el = id < 3 ? null : document.querySelector(where), r = el?.getBoundingClientRect();
    if (!el || r.width === 0) { if (said[id] !== "") { said[id] = ""; ipcRenderer.send("top", { id, x: 0, y: 0, w: 1, h: 1, away: true }); } continue; }
    const on = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2), // The name lets presses through, so what is found there is what lies under it, or over it.
      away = on === null || (id === 3 ? on.closest("[role=dialog], .finder-layer, .side, [role=menu], dialog, .bell__list, .setup-holder") !== null : !el.contains(on));
    el.toggleAttribute("data-on-glass", !away);
    const ink = getComputedStyle(el).color, look = [el.textContent, ink, r.width, el.querySelector("svg")?.outerHTML, el.querySelector("i") ? Math.floor(performance.now() / 80) : ""].join("|");
    const now = { id, x: r.x, y: r.y, w: r.width, h: r.height, away }, text = JSON.stringify(now);
    if (look !== drawn[id]) { drawn[id] = look; void picture(el, r, ink).then((png) => { if (drawn[id] === look) ipcRenderer.send("top", { ...now, png }); }); }
    else if (text !== said[id]) ipcRenderer.send("top", now);
    said[id] = text;
  }
};
const picture = async (el, r, ink) => {
  const c = document.createElement("canvas"), g = c.getContext("2d");
  c.width = Math.ceil((r.width + ROOM * 2) * 2); c.height = Math.ceil((r.height + ROOM * 2) * 2);
  g.scale(2, 2); g.translate(ROOM - r.x, ROOM - r.y);
  const words = (from, middle) => {
    const s = getComputedStyle(from), b = from.getBoundingClientRect();
    g.font = `${s.fontWeight} ${s.fontSize} ${s.fontFamily}`; g.fillStyle = s.color; g.textBaseline = "alphabetic"; g.textAlign = "center";
    const m = g.measureText("Hx");
    g.fillText(from.textContent, b.x + b.width / 2, middle + (m.fontBoundingBoxAscent - m.fontBoundingBoxDescent) / 2, b.width + 1);
  };
  for (const svg of el.querySelectorAll("svg")) {
    const b = svg.getBoundingClientRect(), copy = svg.cloneNode(true), image = new Image();
    copy.setAttribute("xmlns", "http://www.w3.org/2000/svg"); copy.setAttribute("width", b.width * 2); copy.setAttribute("height", b.height * 2); copy.style.color = ink;
    image.src = "data:image/svg+xml," + encodeURIComponent(new XMLSerializer().serializeToString(copy));
    await image.decode();
    g.drawImage(image, b.x, b.y, b.width, b.height);
  }
  for (const dot of el.querySelectorAll("i")) { const b = dot.getBoundingClientRect(); g.globalAlpha = Number(getComputedStyle(dot).opacity); g.fillStyle = ink; g.beginPath(); g.arc(b.x + b.width / 2, b.y + b.height / 2, b.width / 2, 0, 7); g.fill(); g.globalAlpha = 1; }
  if (el.matches(".jump") && el.querySelector("span")) words(el.querySelector("span"), r.y + r.height / 2);
  const count = el.querySelector(".bell__count"), name = el.querySelector("h1") ?? (el.matches(".conversation__capsule") ? el : null);
  if (count) { const b = count.getBoundingClientRect(); g.fillStyle = getComputedStyle(count).backgroundColor; g.beginPath(); g.arc(b.x + b.width / 2, b.y + b.height / 2, b.width / 2, 0, 7); g.fill(); words(count, b.y + b.height / 2); }
  if (name) words(name, r.y + r.height / 2);
  return c.toDataURL("image/png").split(",")[1];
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
    // Return in the empty box is for a question's card in the page.
    const answers = e.key === "Enter" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.repeat && e.target instanceof HTMLTextAreaElement && e.target.value === "";
    const picks = e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && /^Digit[1-9]$/.test(e.code);
    if (chord || arrow || answers || picks || (e.key === "Escape" && side)) to = "key";
  } else if (!words && !e.metaKey && !e.ctrlKey && !e.altKey && e.key.length === 1 && e.key !== " " && document.documentElement.hasAttribute("data-glass")) to = "letter";
  if (to === undefined) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  ipcRenderer.send(to, { key: e.key, code: e.code, meta: e.metaKey, alt: e.altKey });
}, true);
ipcRenderer.on("bot", (_e, id) => { const go = () => { const row = document.querySelector(`[data-bot-row="${id}"]`); if (row) row.click(); else setTimeout(go, 100); }; go(); });
// How high the page is: a card in the box takes a part of it at most.
ipcRenderer.on("room", (_e, high) => { document.documentElement.dataset.room = high; });
// On a file's page: the box is small, and what is written there goes with that file.
ipcRenderer.on("small", (_e, on, about) => {
  smallBox = on;
  if (about === undefined) delete document.documentElement.dataset.about; else document.documentElement.dataset.about = about;
  // The words are measured again at the new size.
  requestAnimationFrame(() => { const t = document.querySelector(".composer__box textarea"); t?.closest(".composer").toggleAttribute("data-small", on); if (t) { t.style.height = "auto"; t.style.height = `${t.scrollHeight}px`; } });
});
// A file dragged out of the window is a file for the system: main starts the drag with a copy of it. Coming back over the window it is one
// too, and the page is told which of its own it is.
const FILE = "application/x-moss-file";
window.addEventListener("DOMContentLoaded", () => { document.documentElement.dataset.mossGlass = ""; });
window.addEventListener("dragstart", (e) => {
  const said = e.isTrusted ? e.dataTransfer?.getData(FILE) : "";
  if (!said) return;
  e.preventDefault();
  ipcRenderer.send("drag", said);
});
const letGo = (el, said) => { const d = new DataTransfer(); d.setData(FILE, said); el?.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: d })); };
window.addEventListener("drop", (e) => {
  if (!e.isTrusted || !e.dataTransfer?.types.includes("Files")) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  const el = e.target, path = e.dataTransfer.files[0] ? webUtils.getPathForFile(e.dataTransfer.files[0]) : "";
  document.querySelector("[data-drop]")?.removeAttribute("data-drop");
  void ipcRenderer.invoke("dropped", path).then((said) => { if (said && !over) letGo(el, said); });
}, true);
ipcRenderer.on("dropped", (_e, said) => letGo(document.querySelector(".middle .composer") ?? document.querySelector(".middle"), said));
ipcRenderer.on("height", (_e, h) => { document.documentElement.style.setProperty("--glass-box", `${h}px`); });
// A thread is open on the page: what is written over the glass answers its message.
let hint;
ipcRenderer.on("answers", (_e, to) => {
  const root = document.documentElement, field = box()?.querySelector("textarea");
  if (to === undefined) delete root.dataset.answers; else root.dataset.answers = to;
  if (!field) return;
  if (to !== undefined && field.placeholder !== "Reply") { hint = field.placeholder; field.placeholder = "Reply"; } else if (to === undefined && hint !== undefined) { field.placeholder = hint; hint = undefined; }
});

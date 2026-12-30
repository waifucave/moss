// The browser view's viewport page (design B, the owner's decision 92): it draws a bot tab's offscreen frames, CPU
// bitmaps of the changed area, on a canvas, and sends the person's input back: mouse, wheel, keys, IME composition,
// paste and edit commands. Ported from spike S7's viewport (`spikes/s7-browser`, round twelve), where every kind of
// input worked through it on all three OSes. It runs as the viewport page's sandboxed preload; the main process side
// is `../viewport.ts`. Bundled to one CommonJS file (`BROWSER_ASSETS` in `../assets.ts`); `electron` stays a require.
//
// Main → here:  frame (meta, BGRA pixels), control (bool), cursor (type), loading (bool), take (the button's words, or null)
// Here → main:  input (an Electron input event, or {kind}), ack (seq), size ({w, h})

import { pictureFit, pictureOffset } from "../picture-offset";
import { HELD_CHANNEL, tellHeld } from "../../held-press";
import { tabChord } from "../../shortcuts";

export {};

interface Ipc {
  send(channel: string, ...args: unknown[]): void;
  on(channel: string, listener: (event: unknown, ...args: any[]) => void): void;
}
const ipc = (require("electron") as { ipcRenderer: Ipc }).ipcRenderer;
const CH = "moss-browser-viewport";

interface FrameMeta {
  seq: number; fullW: number; fullH: number; x: number; y: number; w: number; h: number;
  /** The page's own size, for a picture shown whole in the view (scaled down to fit); points go back in this size. */
  page?: { w: number; h: number };
}

let canvas: HTMLCanvasElement | null = null;
let ctx: CanvasRenderingContext2D | null = null;
let keys: HTMLTextAreaElement | null = null;
let control = false;
let composing = false;
let page: { w: number; h: number } | undefined;

function sizeCanvas(w: number, h: number, whole?: { w: number; h: number }): void {
  if (canvas === null || (canvas.width === w && canvas.height === h && page?.w === whole?.w && page?.h === whole?.h)) return;
  canvas.width = w;
  canvas.height = h;
  page = whole;
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;
  centre();
}

/** A picture smaller than the view (the tab keeps another size: another viewer's, or an agent's own) is never stretched: it sits
 *  in the middle of the view on the page's neutral ground. At the view's own size (a difference of a pixel or two is rounding) it is at 0, 0. */
function centre(): void {
  if (canvas === null) return;
  if (page !== undefined) {
    const at = pictureFit({ w: window.innerWidth, h: window.innerHeight }, page);
    Object.assign(canvas.style, { width: `${at.w}px`, height: `${at.h}px`, left: `${at.left}px`, top: `${at.top}px` });
    return;
  }
  canvas.style.left = `${pictureOffset(window.innerWidth, canvas.width)}px`;
  canvas.style.top = `${pictureOffset(window.innerHeight, canvas.height)}px`;
}

// Frames: the changed rectangle in BGRA, drawn where it goes.
ipc.on(`${CH}:frame`, (_e, meta: FrameMeta, px: Uint8Array) => {
  if (ctx === null) return;
  sizeCanvas(meta.fullW, meta.fullH, meta.page);
  const n = meta.w * meta.h;
  if (n > 0 && px.byteLength >= n * 4) {
    const out = new ImageData(meta.w, meta.h);
    const src = new Uint32Array(px.buffer, px.byteOffset, n);
    const dst = new Uint32Array(out.data.buffer);
    for (let i = 0; i < n; i++) {
      const v = src[i]!; // BGRA in memory: 0xAARRGGBB as a little-endian word
      dst[i] = (v & 0xff00ff00) | ((v & 0xff) << 16) | ((v >>> 16) & 0xff);
    }
    ctx.putImageData(out, meta.x, meta.y);
  }
  ipc.send(`${CH}:ack`, meta.seq);
});

// The loading bar: shown while the tab loads, over the picture, gone when it stops.
ipc.on(`${CH}:loading`, (_e, on: boolean) => {
  document.getElementById("loading")?.toggleAttribute("hidden", on !== true);
});

// "Take over", over the picture of a page of another environment until the person has it.
ipc.on(`${CH}:take`, (_e, words: string | null) => {
  const take = document.getElementById("take");
  if (take === null) return;
  take.textContent = words ?? "";
  if (words === null && document.activeElement === take) keys?.focus();
  take.toggleAttribute("hidden", words === null);
});

ipc.on(`${CH}:control`, (_e, on: boolean) => {
  control = on;
  if (on) keys?.focus();
  else if (ctx !== null && canvas !== null) ctx.clearRect(0, 0, canvas.width, canvas.height);
});

const CSS_CURSORS = new Set(["default", "pointer", "text", "crosshair", "wait", "help", "move", "progress", "not-allowed", "grab", "grabbing", "cell", "copy", "alias", "zoom-in", "zoom-out", "col-resize", "row-resize", "e-resize", "n-resize", "ne-resize", "nw-resize", "s-resize", "se-resize", "sw-resize", "w-resize", "ns-resize", "ew-resize", "nesw-resize", "nwse-resize", "vertical-text", "context-menu", "none"]);
ipc.on(`${CH}:cursor`, (_e, type: string) => {
  const css = type === "hand" ? "pointer" : type === "nodrop" ? "no-drop" : CSS_CURSORS.has(type) ? type : "default";
  if (canvas !== null) canvas.style.cursor = css;
});

type Mod = "shift" | "control" | "alt" | "meta" | "leftbuttondown" | "middlebuttondown" | "rightbuttondown";
function mods(e: MouseEvent | KeyboardEvent): Mod[] {
  const m: Mod[] = [];
  if (e.shiftKey) m.push("shift");
  if (e.ctrlKey) m.push("control");
  if (e.altKey) m.push("alt");
  if (e.metaKey) m.push("meta");
  if ("buttons" in e) {
    if (e.buttons & 1) m.push("leftbuttondown");
    if (e.buttons & 4) m.push("middlebuttondown");
    if (e.buttons & 2) m.push("rightbuttondown");
  }
  return m;
}
const BUTTONS = ["left", "middle", "right"] as const;
// DOM key names → Electron's accelerator key codes.
const KEYS: Record<string, string> = {
  ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right", " ": "Space", Escape: "Escape", Enter: "Enter",
  Backspace: "Backspace", Delete: "Delete", Tab: "Tab", Home: "Home", End: "End", PageUp: "PageUp", PageDown: "PageDown",
};
const EDIT: Record<string, string> = { a: "selectAll", c: "copy", x: "cut", z: "undo", y: "redo" };

function send(ev: Record<string, unknown>): void {
  ipc.send(`${CH}:input`, ev);
}

function setup(): void {
  tellHeld(window, (held) => ipc.send(HELD_CHANNEL, held));
  canvas = document.getElementById("frame") as HTMLCanvasElement;
  ctx = canvas.getContext("2d", { alpha: false });
  keys = document.getElementById("keys") as HTMLTextAreaElement;
  const at = (e: MouseEvent): { x: number; y: number } => {
    const by = page !== undefined && canvas !== null && canvas.clientWidth > 0 ? page.w / canvas.clientWidth : 1;
    return { x: Math.round(e.offsetX * by), y: Math.round(e.offsetY * by) };
  };
  const take = document.getElementById("take");
  let pressedAt: number | undefined;
  take?.addEventListener("mousedown", (e) => { pressedAt = e.isTrusted && e.timeStamp > 0 ? performance.timeOrigin + e.timeStamp : undefined; });
  // (A key's click has no count.)
  take?.addEventListener("click", (e) => send({ kind: "take", by: e.detail === 0 ? "key" : "press", ...(e.detail > 0 && pressedAt !== undefined ? { pressedAt } : {}) }));
  canvas.addEventListener("mousedown", (e) => {
    if (!control) return;
    e.preventDefault();
    keys?.focus();
    // The event's clock survives a busy renderer. Only the viewport's own trusted event supplies it.
    send({ type: "mouseDown", ...at(e), button: BUTTONS[e.button] ?? "left", clickCount: e.detail || 1, modifiers: mods(e),
      ...(e.isTrusted && e.timeStamp > 0 ? { pressedAt: performance.timeOrigin + e.timeStamp } : {}) });
  });
  canvas.addEventListener("mouseup", (e) => {
    if (!control) return;
    e.preventDefault();
    send({ type: "mouseUp", ...at(e), button: BUTTONS[e.button] ?? "left", clickCount: e.detail || 1, modifiers: mods(e) });
  });
  canvas.addEventListener("mousemove", (e) => { if (control) send({ type: "mouseMove", ...at(e), modifiers: mods(e) }); });
  canvas.addEventListener("mouseleave", (e) => { if (control) send({ type: "mouseLeave", ...at(e), modifiers: mods(e) }); });
  // The page's own menu comes from the tab (`context-menu`), drawn by the app: never the viewport page's.
  canvas.addEventListener("contextmenu", (e) => e.preventDefault());
  canvas.addEventListener("wheel", (e) => {
    if (!control) return;
    e.preventDefault();
    const k = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1;
    // The DOM's positive deltaY scrolls down; Chromium's wheel event's scrolls up.
    send({ type: "mouseWheel", ...at(e), deltaX: -e.deltaX * k, deltaY: -e.deltaY * k, canScroll: true, hasPreciseScrollingDeltas: e.deltaMode === 0, modifiers: mods(e) });
  }, { passive: false });

  keys.addEventListener("keydown", (e) => {
    if (!control || composing || e.isComposing || e.keyCode === 229) return;
    const cmd = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    if (cmd && k === "v") return; // the textarea's paste event carries it
    e.preventDefault();
    // A plain Escape also tells the shell (it puts the split back while the panel fills the window); the page still gets it.
    if (e.key === "Escape" && !e.repeat && !cmd && !e.altKey && !e.shiftKey) ipc.send(`${CH}:chord`, "escape");
    // The window's own tab chords (new, close, next and previous tab) go up to the shell; the page never sees them.
    const chord = tabChord({ type: "keyDown", key: e.key, control: e.ctrlKey, meta: e.metaKey, alt: e.altKey, shift: e.shiftKey }, process.platform);
    if (chord !== undefined) { if (!e.repeat) ipc.send(`${CH}:chord`, chord); return; }
    if (cmd && EDIT[k] !== undefined) { send({ kind: "edit", cmd: EDIT[k] }); return; }
    send({ type: "keyDown", keyCode: KEYS[e.key] ?? e.key, modifiers: mods(e) });
    if (e.key.length === 1 && !cmd) send({ type: "char", keyCode: e.key, modifiers: mods(e) });
  });
  keys.addEventListener("keyup", (e) => {
    if (!control || composing || e.isComposing) return;
    const cmd = e.ctrlKey || e.metaKey;
    if (cmd && EDIT[e.key.toLowerCase()] !== undefined) return;
    e.preventDefault();
    if (tabChord({ type: "keyDown", key: e.key, control: e.ctrlKey, meta: e.metaKey, alt: e.altKey, shift: e.shiftKey }, process.platform) !== undefined) return;
    send({ type: "keyUp", keyCode: KEYS[e.key] ?? e.key, modifiers: mods(e) });
  });
  keys.addEventListener("compositionstart", () => { composing = true; });
  keys.addEventListener("compositionupdate", (e) => { if (control) send({ kind: "ime-set", text: e.data }); });
  keys.addEventListener("compositionend", (e) => {
    composing = false;
    if (control) send({ kind: "ime-commit", text: e.data });
    if (keys !== null) keys.value = "";
  });
  keys.addEventListener("input", (e) => {
    const ie = e as InputEvent;
    // Text that came without a key the viewport sent on (an emoji picker, dictation) goes in as typed text.
    if (control && !composing && ie.inputType === "insertText" && typeof ie.data === "string" && ie.data !== "") send({ kind: "text", text: ie.data });
    if (!composing && keys !== null) keys.value = "";
  });
  keys.addEventListener("paste", (e) => {
    if (!control) return;
    e.preventDefault();
    send({ kind: "paste" });
  });
  const tellSize = (): void => ipc.send(`${CH}:size`, { w: window.innerWidth, h: window.innerHeight });
  window.addEventListener("resize", () => { tellSize(); centre(); });
  tellSize();
}
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", setup);
else setup();

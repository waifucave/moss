// The 3D panel drawn in the real app (the `canvas-app` unit's last row): MOSS Code from source over a real engine on a fresh home, a
// coding session's tab, the bundled 3D plugin's panel opened from the session's panel bar, a shape added from the panel's own Add
// list, and the pixels of the panel's canvas read from the window's real capture. It says what graphics the panel's frame has (the
// WebGL renderer string, whether the page is hidden, whether an animation frame runs, the canvas's sizes), so a blank canvas is told
// apart from a canvas that never got the chance to draw.
//
// With MOSS_ACCEPT_RENDERS set, the window is pictured with the panel open, light and dark, BEFORE the row's checks, so a blank canvas
// is still printed by pictures.yml's `pictures · canvas-app` job.
import { readPng } from "./ui-steps";
import type { Cdp } from "./cdp";
import type { MossClient } from "./client";

export const SCENE_PANEL_STEP = "the 3D panel draws in the real app: a coding session's panel bar opens the bundled 3D plugin's panel, a box added from its Add list shows in its list, and the panel's canvas in the window's own capture is not blank (its pixels vary, and its middle changed when the box came); the row says the frame's WebGL renderer";

export interface SceneRowCtx {
  c: MossClient;
  cdp: Cdp;
  until<T>(what: string, ms: number, fn: () => Promise<T | undefined>, every?: number): Promise<T>;
  fail(why: string): never;
  /** Opens the session's tab in the window (the unit knows how: the canvas's block). */
  openSessionTab(): Promise<void>;
  /** Pictures the window, light and dark, when the run keeps renders; the files it wrote. */
  picture(name: string): Promise<string[]>;
  /** Writes a capture into the unit's logs (a failed row's evidence); its name there. */
  keep(name: string, png: Buffer): string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ROOT_URL = "moss-core://app/";

interface Rect { x: number; y: number; w: number; h: number }
interface Facts { hidden: boolean; raf: boolean; canvas: boolean; client: [number, number]; backing: [number, number]; rect: Rect; inner: [number, number]; gl: string; noGpu: boolean }

/** The documents of the plugin `id`'s frames. */
async function layers(cdp: Cdp, id: string): Promise<{ session: string; url: string }[]> {
  return (await cdp.documents()).filter((d) => d.url.startsWith(`moss-plugin://${id}/`));
}

async function inLayer<T>(cdp: Cdp, id: string, selector: string, expr: string): Promise<{ session: string; url: string; value: T } | undefined> {
  for (const d of await layers(cdp, id)) {
    if ((await cdp.evaluate(d.session, `!!document.querySelector(${JSON.stringify(selector)})`).catch(() => false)) !== true) continue;
    const v = await cdp.evaluate(d.session, expr).catch(() => undefined);
    if (v !== undefined && v !== null) return { session: d.session, url: d.url, value: v as T };
  }
  return undefined;
}

const FACTS_JS = `(async () => {
  const c = document.querySelector('.moss-scene__view canvas');
  const raf = await Promise.race([new Promise((r) => requestAnimationFrame(() => r(true))), new Promise((r) => setTimeout(() => r(false), 3000))]);
  let gl = "no webgl2";
  try { const t = document.createElement("canvas"); const g = t.getContext("webgl2"); if (g) { const d = g.getExtension("WEBGL_debug_renderer_info"); gl = "webgl2 " + (d ? g.getParameter(d.UNMASKED_RENDERER_WEBGL) : g.getParameter(g.RENDERER)); const l = g.getExtension("WEBGL_lose_context"); if (l) l.loseContext(); } } catch (e) { gl = "webgl2 error " + String(e && e.message || e).slice(0, 80); }
  const b = c ? c.getBoundingClientRect() : { x: 0, y: 0, width: 0, height: 0 };
  return { hidden: document.hidden, raf, canvas: !!c, client: c ? [c.clientWidth, c.clientHeight] : [0, 0], backing: c ? [c.width, c.height] : [0, 0], rect: { x: b.x, y: b.y, w: b.width, h: b.height }, inner: [innerWidth, innerHeight], gl, noGpu: !!document.querySelector('.moss-scene__view .moss-scene__hint') };
})()`;

/** Where a frame's own box lies in the window's top page: the frame's iframe found in each document above it, by its URL's start
 *  and its size, its offsets added up to the top. */
async function frameOffset(cdp: Cdp, url: string, inner: [number, number]): Promise<{ x: number; y: number; path: string[] }> {
  let at = { url, inner };
  let x = 0, y = 0;
  const path: string[] = [];
  for (let hops = 0; hops < 6; hops++) {
    if (at.url === ROOT_URL) return { x, y, path };
    const prefix = /^[a-z-]+:\/\/[^/]*\//.exec(at.url)?.[0] ?? at.url;
    let found: { url: string; inner: [number, number]; x: number; y: number } | undefined;
    for (const d of await cdp.documents()) {
      if (d.url === at.url) continue;
      const v = await cdp.evaluate(d.session, `JSON.stringify({ inner: [innerWidth, innerHeight], frames: [...document.querySelectorAll('iframe')].map((f) => { const r = f.getBoundingClientRect(); return { src: f.src || f.getAttribute('src') || '', x: r.x + f.clientLeft, y: r.y + f.clientTop, w: f.clientWidth, h: f.clientHeight }; }) })`).catch(() => undefined);
      if (typeof v !== "string") continue;
      const info = JSON.parse(v) as { inner: [number, number]; frames: { src: string; x: number; y: number; w: number; h: number }[] };
      const f = info.frames.find((fr) => fr.src.startsWith(prefix) && Math.abs(fr.w - at.inner[0]) <= 2 && Math.abs(fr.h - at.inner[1]) <= 2);
      if (f !== undefined) { found = { url: d.url, inner: info.inner, x: f.x, y: f.y }; break; }
    }
    if (found === undefined) throw new Error(`no document holds the frame of ${prefix} (${at.inner.join("x")}) (path so far: ${path.join(" < ") || "none"})`);
    x += found.x;
    y += found.y;
    path.push(found.url.slice(0, 40));
    at = { url: found.url, inner: found.inner };
  }
  throw new Error(`the frame of ${url.slice(0, 40)} is nested deeper than six frames`);
}

/** Luminance statistics of a rectangle (CSS pixels, top page) of a capture taken at `dpr`. */
function stats(png: Buffer, r: Rect, dpr: number): { mean: number; variance: number; colours: number; lum: Float64Array; w: number; h: number } {
  const img = readPng(png);
  const x0 = Math.max(0, Math.round(r.x * dpr)), y0 = Math.max(0, Math.round(r.y * dpr));
  const x1 = Math.min(img.width, Math.round((r.x + r.w) * dpr)), y1 = Math.min(img.height, Math.round((r.y + r.h) * dpr));
  const w = Math.max(0, x1 - x0), h = Math.max(0, y1 - y0);
  const lum = new Float64Array(w * h);
  const seen = new Set<number>();
  let sum = 0;
  for (let yy = 0; yy < h; yy++) {
    const row = img.rows[y0 + yy]!;
    for (let xx = 0; xx < w; xx++) {
      const i = (x0 + xx) * img.bpp;
      const l = 0.2126 * row[i]! + 0.7152 * row[i + 1]! + 0.0722 * row[i + 2]!;
      lum[yy * w + xx] = l;
      sum += l;
      if (seen.size < 5000) seen.add((row[i]! << 16) | (row[i + 1]! << 8) | row[i + 2]!);
    }
  }
  const n = Math.max(1, w * h);
  const mean = sum / n;
  let v = 0;
  for (const l of lum) v += (l - mean) * (l - mean);
  return { mean, variance: v / n, colours: seen.size, lum, w, h };
}

/** The mean absolute change of luminance in the middle third of two same-sized regions. */
function middleChange(a: ReturnType<typeof stats>, b: ReturnType<typeof stats>): number {
  if (a.w !== b.w || a.h !== b.h || a.w === 0) return 0;
  let d = 0, n = 0;
  for (let y = Math.floor(a.h / 3); y < Math.floor((2 * a.h) / 3); y++) for (let x = Math.floor(a.w / 3); x < Math.floor((2 * a.w) / 3); x++) { d += Math.abs(a.lum[y * a.w + x]! - b.lum[y * a.w + x]!); n++; }
  return n === 0 ? 0 : d / n;
}

/** The variance a canvas showing a shape must pass (luminance, 0-255 squared) and the change its middle must show when the shape comes. */
export const MIN_VARIANCE = 20;
export const MIN_MIDDLE_CHANGE = 2;

export async function sceneRow(s: SceneRowCtx): Promise<string> {
  const { c, cdp } = s;
  const listed = (await c.request<{ plugins: { id: string; state?: string }[] }>("plugin.list", {})).plugins;
  const plugin = listed.find((p) => p.id === "scene") ?? listed.find((p) => /(^|\/)scene$/.test(p.id));
  if (plugin === undefined) s.fail(`plugin.list has no 3D plugin (ids: ${listed.map((p) => p.id).join(", ").slice(0, 400)})`);
  const id = plugin!.id;
  const panel = `${id}#scene`;
  await s.openSessionTab();
  // The panel's toggle: on the bar, or past its three added panels in the Other panels menu.
  const tree = async (js: string): Promise<unknown> => {
    for (const d of await cdp.documents()) {
      if (d.url.startsWith(`moss-plugin://${id}/`)) continue;
      const v = await cdp.evaluate(d.session, js).catch(() => undefined);
      if (v !== undefined && v !== null && v !== false && v !== "") return v;
    }
    return undefined;
  };
  const pressIn = async (what: string, selector: string): Promise<void> => {
    const at = await s.until(what, 30_000, async () => {
      for (const d of await cdp.documents()) {
        const p = await cdp.centerOf(d.session, selector).catch(() => undefined);
        if (p !== undefined) return { session: d.session, p };
      }
      return undefined;
    }, 300);
    await cdp.click(at.session, at.p.x, at.p.y);
    await sleep(700);
  };
  const onBar = `.cl-panel-toggles--own > button[data-own-panel="${panel}"]`;
  const where = await s.until("the 3D panel's button or the Other panels menu", 60_000, async () => ((await tree(`!!document.querySelector(${JSON.stringify(onBar)})`)) ? "bar" : (await tree("!!document.querySelector('[data-own-menu]')")) ? "menu" : undefined), 400);
  if (where === "bar") await pressIn("the 3D panel's button", onBar);
  else {
    if (!(await tree(`!!document.querySelector('[data-own-menu][aria-expanded="true"]')`))) await pressIn("the Other panels menu", "[data-own-menu]");
    await pressIn("3D in the Other panels menu", `[role=menuitemcheckbox][data-own-panel="${panel}"]`);
  }
  await s.until("the 3D panel open in the window", 60_000, async () => ((await tree(`!!document.querySelector('[data-view="${panel}"]')`)) ? true : undefined), 400);
  const facts0 = await s.until("the 3D panel drawn in its frame", 60_000, async () => (await inLayer<Facts>(cdp, id, ".moss-scene", FACTS_JS)), 500);
  const f0 = facts0.value;
  const graphics = `${f0.gl}; hidden ${f0.hidden}; animation frame ${f0.raf ? "ran" : "did not run"}; canvas ${f0.canvas ? `${f0.client.join("x")} css, ${f0.backing.join("x")} backing` : "none"}${f0.noGpu ? "; the panel says it has no graphics" : ""}`;
  console.error(`acceptance: scene panel graphics: ${graphics}`);
  if (!f0.canvas) s.fail(`the 3D panel has no canvas (${graphics})`);
  const root = await s.until("the window's top page", 30_000, async () => (await cdp.documents()).find((d) => d.url === ROOT_URL), 300);
  const dpr = (await cdp.evaluate(root.session, "devicePixelRatio")) as number;
  const capture = async (): Promise<Buffer> => {
    if (process.platform !== "darwin") await cdp.send("Page.bringToFront", {}, root.session).catch(() => undefined);
    return cdp.screenshot();
  };
  const off = await frameOffset(cdp, facts0.url, f0.inner);
  const region = (f: Facts): Rect => ({ x: off.x + f.rect.x, y: off.y + f.rect.y, w: f.rect.w, h: f.rect.h });
  // The empty scene's words over the view are hidden for the first capture, so its middle reads the canvas alone (they go anyway once
  // the scene has a node).
  await cdp.evaluate(facts0.session, "(() => { for (const e of document.querySelectorAll('.moss-scene__overlay')) e.style.visibility = 'hidden'; return true; })()").catch(() => undefined);
  await sleep(300);
  const before = await capture();
  // Add a box from the panel's own Add list (a native <select>: its value set and its change sent in the frame, as a choice does).
  const added = await cdp.evaluate(facts0.session, `(() => { const sel = document.querySelector('.moss-scene__bar select'); if (!sel) return 'no Add list'; const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; set.call(sel, 'box'); sel.dispatchEvent(new Event('change', { bubbles: true })); return 'ok'; })()`);
  if (added !== "ok") s.fail(`the 3D panel's Add list couldn't be used: ${String(added)}`);
  await s.until("the box in the panel's list", 30_000, async () => ((await cdp.evaluate(facts0.session, "[...document.querySelectorAll('.moss-scene__tree [role=treeitem]')].some((e) => /box/i.test(e.textContent || ''))").catch(() => false)) === true ? true : undefined), 300);
  // Framed, so the box fills the middle of the view.
  const fit = await cdp.centerOf(facts0.session, ".moss-scene__bar button", "Fit to view").catch(() => undefined);
  if (fit !== undefined) await cdp.click(facts0.session, fit.x, fit.y);
  await sleep(1_500);
  const f1 = (await cdp.evaluate(facts0.session, FACTS_JS)) as Facts;
  const after = await capture();
  // The pictures first: a blank canvas is printed too.
  const pictures = await s.picture("scene-panel");
  const shot = s.keep("scene-panel-after.png", after);
  const r = region(f1);
  const a = stats(after, r, dpr), b = stats(before, region(f0), dpr);
  const change = middleChange(b, a);
  const measured = `canvas region ${Math.round(r.w)}x${Math.round(r.h)} css at ${Math.round(r.x)},${Math.round(r.y)} (frames: ${off.path.join(" < ") || "top"}, dpr ${dpr}): luminance mean ${a.mean.toFixed(1)}, variance ${a.variance.toFixed(1)} (before the box ${b.variance.toFixed(1)}), ${a.colours} colours, middle change ${change.toFixed(1)}`;
  console.error(`acceptance: scene panel pixels: ${measured}`);
  if (a.w === 0 || a.h === 0) s.fail(`the canvas region is empty in the capture (${measured}; ${graphics}; capture ${shot})`);
  if (a.variance < MIN_VARIANCE) s.fail(`the 3D panel's canvas is blank in the window's capture (${measured}; ${graphics}; capture ${shot})`);
  if (change < MIN_MIDDLE_CHANGE) s.fail(`the 3D panel's canvas did not change when the box was added (${measured}; ${graphics}; capture ${shot})`);
  return `${id}'s 3D panel opened from the session's ${where === "bar" ? "panel bar" : "Other panels menu"}, a box added from its Add list showed in its list, and its canvas drew: ${measured}; graphics: ${graphics}${pictures.length > 0 ? `; pictures: ${pictures.length}` : ""}`;
}

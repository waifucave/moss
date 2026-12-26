// The 3D panel drawn in the real app (the `canvas-app` unit's last row): MOSS Code from source over a real engine on a fresh home, a
// coding session's tab, the bundled 3D plugin's panel opened from the session's panel bar, a shape added from the panel's own Add
// list, and the pixels of the panel's canvas read from the window's real capture. It says what graphics the panel's frame has (the
// WebGL renderer string, whether the page is hidden, whether an animation frame runs, the canvas's sizes), so a blank canvas is told
// apart from a canvas that never got the chance to draw.
//
// With MOSS_ACCEPT_RENDERS set, the window is pictured with the panel open, light and dark, BEFORE the row's checks, so a blank canvas
// is still printed by pictures.yml's `pictures · canvas-app` job.
//
// Then the posed figure: the alpha figure's VRM (a humanoid skeleton) copied into the run's home, added to the scene by the session's
// scene_add_model, posed by its scene_pose (a hand target, the feet pinned, balance on), selected in the panel and shown in Pose
// mode with the Pose bar and the target handles; pictured (`scene-pose`) and read from the capture as the box was.
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownTurnEvents } from "./turn-end";
import { closeOwnPanel, openOwnPanel } from "./example-steps";
import { pictureOf } from "./office-step";
import { readPng } from "./ui-steps";
import type { Cdp } from "./cdp";
import type { MossClient } from "./client";

export const SCENE_PANEL_STEP = "the 3D panel draws in the real app: a coding session's panel bar opens the bundled 3D plugin's panel, a box added from its Add list shows in its list, and the panel's canvas in the window's own capture is not blank (its pixels vary, and its middle changed when the box came); the row says the frame's WebGL renderer; then a humanoid figure added and posed by the session's scene_add_model and scene_pose shows in Pose mode with the Pose bar, its canvas changed again";

export interface SceneRowCtx {
  home: string;
  requests(): readonly { toolResult?: { images?: number } }[];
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
  /** The session whose tab shows the panel, its own folder (absolute) and that folder's tree path: the figure is copied there and
   *  added by its tree path. */
  session: string;
  folder: string;
  /** MOSS Code's own log so far. */
  appLog?(): string;
  /** Presses a card's Approve as every row does with her tab open (run.ts's `pressInHerTab`: her conversation's buttons, else the
   *  island's or the app's fallback card button); says which answered. */
  pressCard(cardId: string): Promise<string>;
  /** MOSS Code's window in front (its test seam: a headless window never is), so the engine places a card in the window. */
  setMainFront?(on: boolean): void;
  treeFolder: string;
}

/** The alpha figure's VRM in the repository (a humanoid skeleton of plain nodes). */
const FIGURE_VRM = resolve(import.meta.dir, "..", "..", "plugins", "moss", "plugins", "alpha-figure", "vrm", "alpha.vrm");

interface Card { id: string; kind: string; session?: string; hash?: string; options: { id: string; kind: string; remember?: string }[] }
type Ev = { type?: unknown; seq?: unknown; text?: unknown; output?: unknown; isError?: unknown; [k: string]: unknown };

/** One tool call by the session's (fake) model, its tool cards approved over RPC as the app's sealed frame does: the result. */
/** Sends `ACCEPTANCE-CALL <tool> <input>` in the row's session and waits for that turn to end; a card the turn raises in this
 *  session (a tool of a plugin that isn't contained asks first at the default level) is approved once by a press, as every row
 *  presses one with her tab open (`pressCard`).
 *  The last tool result of the turn, and the presses made. */
/** Every front-seam write this row makes, with its time (ISO, to line up with the app's own lines). */
const frontCalls: string[] = [];
function setFront(s: SceneRowCtx, on: boolean): void {
  if (s.setMainFront === undefined) return;
  frontCalls.push(`${new Date().toISOString()} ${on ? "front" : "back"}`);
  s.setMainFront(on);
}
/** Where the engine's router placed a card (`card.placement`, the app role's read-only list), in words. */
async function placeOf(s: SceneRowCtx, id: string): Promise<string> {
  const r = await s.c.request<{ placements: { card: string; place: { kind: string; program?: string; window?: string } }[] }>("card.placement", { ids: [id] }).catch((e: unknown) => ({ error: String(e) }));
  if ("error" in r) return `unknown (card.placement: ${r.error.slice(0, 120)})`;
  const p = r.placements.find((x) => x.card === id)?.place;
  return p === undefined ? "nowhere listed" : `${p.kind}${p.program !== undefined ? ` ${p.program}` : ""}${p.window !== undefined ? ` window ${p.window}` : ""}`;
}

async function callTool(s: SceneRowCtx, tool: string, input: unknown, ms = 150_000): Promise<{ output: string; isError: boolean; cards: number; pressed: string[] }> {
  const text = `ACCEPTANCE-CALL ${tool} ${JSON.stringify(input)}`;
  const before = new Set((await s.c.request<{ cards: Card[] }>("card.list")).cards.map((c) => c.id));
  const sent = await s.c.request<{ seq: number }>("session.send", { id: s.session, message: { text, clientMessageId: randomUUID() } }, 30_000);
  const pressed: string[] = [];
  const seen = new Set<string>();
  let failed: string | undefined;
  const events = await s.until(`the ${tool} turn to end`, ms, async () => {
    for (const card of (await s.c.request<{ cards: Card[] }>("card.list")).cards) {
      if (before.has(card.id) || seen.has(card.id) || (card.session !== undefined && card.session !== s.session)) continue;
      seen.add(card.id);
      if (!card.options.some((o) => o.kind === "approve" && o.remember !== "always")) s.fail(`${tool}'s turn raised a ${card.kind} card with no plain Approve`);
      // A press that failed ends the wait with its own reason (the turn would otherwise just run out of time).
      // In front again right before the press (cards-step.ts does the same), and where the engine placed the card, said in the line.
      setFront(s, true);
      await sleep(500);
      const place = await placeOf(s, card.id);
      console.error(`acceptance: scene card ${card.id} placed ${place} at ${new Date().toISOString()}`);
      try { pressed.push(`${await s.pressCard(card.id)} (placed ${place})`); } catch (err) {
        // MOSS Code's own lines on its window's front state and on this card: where the app thought it was and what it did with it.
        const said = (s.appLog?.() ?? "").split("\n").filter((l) => l.includes(card.id) || /test seam says the main window|window: .*front|focus/.test(l)).map((l) => l.trim().slice(0, 220)).slice(-10);
        failed = `${tool}'s ${card.kind} card couldn't be approved by a press: ${err instanceof Error ? err.message : String(err)}; the engine placed it: ${place} before the press, ${await placeOf(s, card.id)} after; this row's front writes: ${frontCalls.join(", ") || "none"}; the app's lines: ${said.length > 0 ? said.join(" | ") : "none"}`;
        return [];
      }
    }
    const all = (await s.c.request<{ events: Ev[] }>("session.history", { id: s.session, limit: 500 })).events;
    return ownTurnEvents(all, sent.seq, text);
  }, 500);
  if (failed !== undefined) s.fail(failed);
  const result = events.filter((e) => e.type === "tool_result").at(-1);
  if (result === undefined) s.fail(`${tool} gave no result in its turn (events: ${events.map((e) => String(e.type)).join(", ").slice(0, 300)})`);
  return { output: String(result!.output ?? ""), isError: result!.isError === true, cards: pressed.length, pressed };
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

/** The mean absolute change of luminance in the middle third of two regions, each measured from its own centre: in a small window the box's row
 *  in the list brings a scroll bar, and the view is some pixels narrower than before (379 to 369, run 51847686995). */
function middleChange(a: ReturnType<typeof stats>, b: ReturnType<typeof stats>): number {
  const w = Math.floor(Math.min(a.w, b.w) / 3), h = Math.floor(Math.min(a.h, b.h) / 3);
  if (w === 0 || h === 0) return 0;
  const at = (s: typeof a, x: number, y: number) => s.lum[(Math.floor((s.h - h) / 2) + y) * s.w + Math.floor((s.w - w) / 2) + x]!;
  let d = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d += Math.abs(at(a, x, y) - at(b, x, y));
  return d / (w * h);
}

/** The variance a canvas showing a shape must pass (luminance, 0-255 squared) and the change its middle must show when the shape comes. */
export const MIN_VARIANCE = 20;
/** The Linux runner's window capture never answers (Page.captureScreenshot: no answer, the setup pictures' lines too): there the
 *  row checks what runs without a capture and says so; macOS keeps the full picture proof. */
const NO_CAPTURE = process.platform === "linux";
const NOT_ON_LINUX = "NOT ON LINUX: the window capture does not answer on the Linux runner, so the canvas's pixels, the figure drawn and the pose's change on screen are not read there";
export const MIN_MIDDLE_CHANGE = 2;

export async function sceneRow(s: SceneRowCtx): Promise<string> {
  const { c, cdp } = s;
  const listed = (await c.request<{ plugins: { id: string; state?: string }[] }>("plugin.list", {})).plugins;
  const plugin = listed.find((p) => p.id === "scene") ?? listed.find((p) => /(^|\/)scene$/.test(p.id));
  if (plugin === undefined) s.fail(`plugin.list has no 3D plugin (ids: ${listed.map((p) => p.id).join(", ").slice(0, 400)})`);
  const id = plugin!.id;
  const panel = `${id}#scene`;
  await s.openSessionTab();
  const tree = async (js: string): Promise<unknown> => {
    for (const d of await cdp.documents()) {
      if (d.url.startsWith(`moss-plugin://${id}/`)) continue;
      const v = await cdp.evaluate(d.session, js).catch(() => undefined);
      if (v !== undefined && v !== null && v !== false && v !== "") return v;
    }
    return undefined;
  };
  const pressIn = async (what: string, selector: string, text?: string): Promise<void> => {
    const at = await s.until(what, 30_000, async () => {
      for (const d of await cdp.documents()) {
        const p = await cdp.centerOf(d.session, selector, text).catch(() => undefined);
        if (p !== undefined) return { session: d.session, p };
      }
      return undefined;
    }, 300);
    await cdp.click(at.session, at.p.x, at.p.y);
    await sleep(700);
  };
  // The side panel is one row of tabs: the 3D panel opens from the options page (the shell's own panel button, then the + button's page), by its title.
  const where = await openOwnPanel(cdp, "3D", 60_000);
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
  const before = NO_CAPTURE ? undefined : await capture();
  // Add a box from the panel's own Add list (a native <select>: its value set and its change sent in the frame, as a choice does).
  const added = await cdp.evaluate(facts0.session, `(() => { const sel = document.querySelector('.moss-scene__bar select'); if (!sel) return 'no Add list'; const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; set.call(sel, 'box'); sel.dispatchEvent(new Event('change', { bubbles: true })); return 'ok'; })()`);
  if (added !== "ok") s.fail(`the 3D panel's Add list couldn't be used: ${String(added)}`);
  await s.until("the box in the panel's list", 30_000, async () => ((await cdp.evaluate(facts0.session, "[...document.querySelectorAll('.moss-scene__tree [role=treeitem]')].some((e) => /box/i.test(e.textContent || ''))").catch(() => false)) === true ? true : undefined), 300);
  // Framed, so the box fills the middle of the view.
  const fit = await cdp.centerOf(facts0.session, ".moss-scene__bar button", "Fit to view").catch(() => undefined);
  if (fit !== undefined) await cdp.click(facts0.session, fit.x, fit.y);
  await sleep(1_500);
  const f1 = (await cdp.evaluate(facts0.session, FACTS_JS)) as Facts;
  const reopen = async (detail: string) => {
    await closeOwnPanel(cdp, "3D", 30_000, panel);
    await s.until("the 3D tab closed", 15_000, async () => (await tree(`!!document.querySelector('[data-panel-tab="${panel}"]')`)) ? undefined : true);
    await openOwnPanel(cdp, "3D", 30_000);
    await s.until("the figure loaded again after reopening 3D", 60_000, async () => {
      const shown = await inLayer<boolean>(cdp, id, ".moss-scene", `!!document.querySelector('.moss-scene__view canvas') && !document.querySelector('.moss-scene__overlay[role=status]') && [...document.querySelectorAll('.moss-scene__tree [role=treeitem]')].some(e => /Figure/.test(e.textContent))`);
      return shown?.value ? true : undefined;
    });
    // Go through Files as a person does. The earlier model came from a tool, which does not
    // exercise Files' extension table or the scene plugin's model/* entry.
    await openOwnPanel(cdp, "Files", 30_000);
    await pressIn("the exported GLB in Files", "[role=treeitem]", "figure.glb");
    const preview = await s.until("the exported GLB loaded in the model preview", 60_000, async () =>
      inLayer<boolean>(cdp, id, '.moss-scene--preview[data-state="ready"] canvas', "true"));
    // The canvas is cleared on composition. Read it in the frame OrbitControls requested,
    // after the draw and before composition. This also works without Page.captureScreenshot on Linux.
    const wheelFrame = async (delta: number, name: string) => {
      const url = await cdp.evaluate(preview.session, `(async () => {
        const c = document.querySelector('.moss-scene--preview canvas');
        c.dispatchEvent(new WheelEvent('wheel', { deltaY: ${delta}, bubbles: true, cancelable: true }));
        return new Promise(resolve => requestAnimationFrame(() => resolve(c.toDataURL('image/png'))));
      })()`);
      if (typeof url !== "string" || !url.startsWith("data:image/png;base64,")) return s.fail("no PNG from the model preview");
      const png = Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
      s.keep(name, png);
      const frame = stats(png, { x: 0, y: 0, w: png.readUInt32BE(16), h: png.readUInt32BE(20) }, 1);
      if (frame.variance < MIN_VARIANCE) s.fail(`blank model preview in ${name} (variance ${frame.variance})`);
      return frame;
    };
    await sleep(500);
    const near = await wheelFrame(-100, "model-near.png");
    const far = await wheelFrame(500, "model-far.png");
    const motion = changed(near, far);
    if (motion.share < MIN_POSE_SHARE) s.fail(`the preview camera wheel changed only ${pct(motion.share)} of the canvas`);
    if (!NO_CAPTURE) await s.picture("scene-file-preview");
    return `${detail}; 3D closed and reopened with Figure; Files drew figure.glb, zoom changed ${pct(motion.share)} of its preview`;
  };
  if (NO_CAPTURE) {
    const boxedL = `${id}'s 3D panel opened from the session's ${where === "menu" ? "options page" : "tab row"}, a box added from its Add list showed in its list; graphics: ${graphics}`;
    try {
      return await reopen(`${NOT_ON_LINUX}; checked here: ${await figureHalf(s, { cdp, session: facts0.session, capture, region, dpr, boxed: boxedL, noCapture: true })}`);
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      s.fail(`the figure half failed: ${why} (the box half passed, without pictures on Linux: ${boxedL})`);
    } finally {
      setFront(s, false);
    }
  }
  const after = await capture();
  // The pictures first: a blank canvas is printed too.
  const pictures = await s.picture("scene-panel");
  const shot = s.keep("scene-panel-after.png", after);
  const r = region(f1);
  const a = stats(after, r, dpr), b = stats(before!, region(f0), dpr);
  const change = middleChange(b, a);
  const measured = `canvas region ${Math.round(r.w)}x${Math.round(r.h)} css at ${Math.round(r.x)},${Math.round(r.y)} (frames: ${off.path.join(" < ") || "top"}, dpr ${dpr}): luminance mean ${a.mean.toFixed(1)}, variance ${a.variance.toFixed(1)} (before the box ${b.variance.toFixed(1)}), ${a.colours} colours, middle change ${change.toFixed(1)}`;
  console.error(`acceptance: scene panel pixels: ${measured}`);
  if (a.w === 0 || a.h === 0) s.fail(`the canvas region is empty in the capture (${measured}; ${graphics}; capture ${shot})`);
  if (a.variance < MIN_VARIANCE) s.fail(`the 3D panel's canvas is blank in the window's capture (${measured}; ${graphics}; capture ${shot})`);
  if (change < MIN_MIDDLE_CHANGE) s.fail(`the 3D panel's canvas did not change when the box was added (${measured}; ${graphics}; capture ${shot})`);
  const boxed = `${id}'s 3D panel opened from the session's ${where === "menu" ? "options page" : "tab row"}, a box added from its Add list showed in its list, and its canvas drew: ${measured}; graphics: ${graphics}${pictures.length > 0 ? `; pictures: ${pictures.length}` : ""}`;

  // ---- the posed figure ----------------------------------------------------------------------------------------------
  // Every failure from here says the box half passed, so the picture-path verdict reads from a failed row too.
  try {
    return await reopen(await figureHalf(s, { cdp, session: facts0.session, capture, region, dpr, boxed }));
  } catch (e) {
    // A red reads as the figure's, never the panel's: the figure half names itself, and the box half's verdict follows.
    const why = e instanceof Error ? e.message : String(e);
    s.fail(`the figure half failed: ${why} (the box half passed: ${boxed})`);
  } finally {
    // MOSS in front again, as the unit had it.
    setFront(s, false);
  }
}

interface FigureCtx { cdp: Cdp; session: string; capture(): Promise<Buffer>; region(f: Facts): Rect; dpr: number; boxed: string; /** Linux: no window capture, so no pixel clauses. */ noCapture?: boolean }

/** How much of two same-sized regions changed: the share of pixels whose luminance moved more than 16, and the changed pixels'
 *  bounding box as shares of the region's width and height. */
function changed(a: ReturnType<typeof stats>, b: ReturnType<typeof stats>): { share: number; w: number; h: number } {
  if (a.w !== b.w || a.h !== b.h || a.w === 0 || a.h === 0) return { share: 0, w: 0, h: 0 };
  let n = 0, x0 = a.w, x1 = -1, y0 = a.h, y1 = -1;
  for (let y = 0; y < a.h; y++) for (let x = 0; x < a.w; x++) {
    if (Math.abs(a.lum[y * a.w + x]! - b.lum[y * a.w + x]!) <= 16) continue;
    n++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return n === 0 ? { share: 0, w: 0, h: 0 } : { share: n / (a.w * a.h), w: (x1 - x0 + 1) / a.w, h: (y1 - y0 + 1) / a.h };
}
const pct = (v: number) => `${(v * 100).toFixed(2)}%`;

/** The figure is on screen: hiding it alone (same camera, nothing else in the scene) changes at least this share of the canvas,
 *  over a patch at least this tall; the pose moves at least this share. */
export const MIN_FIGURE_SHARE = 0.005;
export const MIN_FIGURE_HEIGHT = 0.15;
/** After Fit to view on the selected figure, the patch hiding it changes is at least this share of the view's height (the fit puts the
 *  figure's own outline at about 0.9 of it; the box fit left 0.7091 and the first fit 0.5955, in a 618x220 view). */
export const MIN_FIGURE_FRAMED = 0.82;
export const MIN_POSE_SHARE = 0.001;

async function figureHalf(s: SceneRowCtx, k: FigureCtx): Promise<string> {
  const { cdp, capture, region, dpr } = k;
  const facts0 = { session: k.session };
  const inFrame = (js: string) => cdp.evaluate(facts0.session, js).catch(() => undefined);
  // What the panel's frame reports as broken (its part boundary's console.error, an uncaught error, a rejected promise), kept in the
  // frame so a panel that stops ("This part stopped.") says why in the row.
  await inFrame(`(() => { if (window.__sceneErrs) return true; const errs = window.__sceneErrs = []; const keep = (s) => { if (errs.length < 8) errs.push(String(s).slice(0, 1200)); };
    const ce = console.error.bind(console); console.error = (...a) => { keep(a.map((x) => (x && x.stack) ? x.stack : String(x)).join(' ')); ce(...a); };
    addEventListener('error', (e) => keep((e.error && e.error.stack) || e.message)); addEventListener('unhandledrejection', (e) => keep((e.reason && e.reason.stack) || String(e.reason))); return true; })()`);
  const errs = async (): Promise<string> => {
    const v = await inFrame("JSON.stringify({ stopped: !!document.querySelector('[data-moss-stopped]'), errs: window.__sceneErrs || [] })");
    return typeof v === "string" ? v : "(the frame didn't answer)";
  };
  const press = async (what: string, selector: string, text: string) => {
    const at = await cdp.centerOf(facts0.session, selector, text).catch(() => undefined);
    if (at === undefined) s.fail(`the panel has no ${what} (the panel's frame: ${await errs()})`);
    await cdp.click(facts0.session, at!.x, at!.y);
  };
  // Selected in the list, Pose mode on: the Pose bar's pins, as text.
  const poseBar = async (): Promise<string> => {
    const item = await cdp.centerOf(facts0.session, ".moss-scene__tree [role=treeitem] .moss-scene__name", "Figure").catch(() => undefined)
      ?? await cdp.centerOf(facts0.session, ".moss-scene__tree [role=treeitem]", "Figure").catch(() => undefined);
    if (item === undefined) s.fail("the figure has no row to select in the panel's list");
    await cdp.click(facts0.session, item!.x, item!.y);
    await sleep(400);
    await press("Pose button", ".moss-scene__bar button", "=Pose");
    return s.until("the Pose bar with its pins", 20_000, async () => {
      const v = await inFrame("(() => { const b = document.querySelector('.moss-scene__pose'); if (!b) return null; return [...b.querySelectorAll('button[aria-pressed]')].map((x) => x.textContent).join(', '); })()");
      return typeof v === "string" && v !== "" ? v : undefined;
    }, 300);
  };
  // The box goes first, so the figure is the scene's only thing: whatever changes from here is the figure's.
  await press("Remove button for the box", ".moss-scene__tree [role=treeitem] .moss-scene__icon", "=Remove box");
  await s.until("the box gone from the panel's list", 10_000, async () => ((await inFrame("document.querySelectorAll('.moss-scene__tree [role=treeitem]').length")) === 0 ? true : undefined), 300);
  mkdirSync(s.folder, { recursive: true });
  copyFileSync(FIGURE_VRM, join(s.folder, "alpha.vrm"));
  // The window in front, as a person working in it has it, so scene_add_model's card is placed in the window (cards-step.ts does
  // the same; rows before this one may have left it "back").
  const frontFrom = s.appLog?.().length ?? 0;
  setFront(s, true);
  // The app reads its seam every 100 ms and logs the change; the card must not be raised before it did (run 49044018684's card came
  // first and was placed off the window). A seam already "front" logs nothing, so the wait is bounded.
  if (s.appLog !== undefined) {
    await s.until("MOSS Code saying its window is in front", 5_000, async () => (s.appLog!().slice(frontFrom).includes("the test seam says the main window is in front") ? true : undefined), 100).catch(() => undefined);
  }
  await sleep(1_000);
  const added2 = await callTool(s, "scene_add_model", { path: `${s.treeFolder}/alpha.vrm`, name: "Figure", position: [1.4, 0, 0] });
  if (added2.isError) s.fail(`scene_add_model refused the figure: ${added2.output.slice(0, 300)}`);
  await s.until("the figure in the panel's list, loaded", 90_000, async () => ((await inFrame("[...document.querySelectorAll('.moss-scene__tree [role=treeitem]')].some((e) => /Figure/.test(e.textContent || '')) && !document.querySelector('.moss-scene__overlay[role=status]')")) === true ? true : undefined), 500);
  const seen = s.requests().length;
  const look = await callTool(s, "scene_look", { focus: "Figure", width: 320, height: 240 });
  if (look.isError) s.fail(`scene_look refused: ${look.output.slice(0, 300)}`);
  const images = s.requests().slice(seen).reduce((n, q) => Math.max(n, q.toolResult?.images ?? 0), 0);
  const picture = pictureOf(s, { text: look.output, images });
  if (picture.startsWith("none:")) s.fail(`scene_look: ${picture} (${look.output.slice(0, 300)})`);
  const exported = await callTool(s, "scene_export", { path: `${s.treeFolder}/figure.glb` });
  if (exported.isError) s.fail(`scene_export refused: ${exported.output.slice(0, 300)}`);
  const glb = readFileSync(join(s.folder, "figure.glb"));
  if (glb.toString("ascii", 0, 4) !== "glTF" || glb.readUInt32LE(4) !== 2 || glb.readUInt32LE(8) !== glb.length) s.fail("scene_export did not write a complete GLB 2 file");
  const tools = `scene_look: ${picture}, scene_export: ${glb.length} GLB bytes`;
  console.error(`acceptance: ${tools}`);
  // Linux: no capture, so the figure is added and posed and the tool results and the Pose bar are what is checked.
  if (k.noCapture === true) {
    const posedL = await callTool(s, "scene_pose", { node: "Figure", targets: { rightHand: [1.2, 1.45, 0.3], leftHand: [1.75, 1.05, 0.35] }, pins: { leftFoot: true, rightFoot: true }, balance: true });
    if (posedL.isError) s.fail(`scene_pose refused: ${posedL.output.slice(0, 300)}`);
    const barL = await poseBar();
    return `${k.boxed}; ${tools}; the box removed, the figure (the alpha VRM) added by scene_add_model${added2.pressed.length > 0 ? ` (${added2.pressed.join("; ")})` : ""} and loaded in the list, posed by scene_pose ("${posedL.output.slice(0, 160)}"), and the Pose bar shown for it (${barL})`;
  }
  // The figure selected in the list and framed by the panel's own Fit to view, as a person does, so the whole figure is in view.
  const pick = await cdp.centerOf(facts0.session, ".moss-scene__tree [role=treeitem] .moss-scene__name", "Figure").catch(() => undefined);
  if (pick === undefined) s.fail(`the figure has no row to select in the panel's list (the panel's frame: ${await errs()})`);
  await cdp.click(facts0.session, pick!.x, pick!.y);
  await sleep(600);
  await press("Fit to view button after the figure was selected", ".moss-scene__bar button", "Fit to view");
  await sleep(1_500);
  const fr = (await cdp.evaluate(facts0.session, FACTS_JS)) as Facts;
  const rr = region(fr);
  const rest = await capture();
  // The figure hidden by its own eye in the list, then shown again: the same camera, so what changed is the figure alone.
  await press("Hide button for the figure", ".moss-scene__tree [role=treeitem] .moss-scene__icon", "=Hide Figure");
  await sleep(800);
  const none = await capture();
  await press("Show button for the figure", ".moss-scene__tree [role=treeitem] .moss-scene__icon", "=Show Figure");
  await sleep(800);
  const restS = stats(rest, rr, dpr);
  const drawn = changed(stats(none, rr, dpr), restS);
  // A hand raised and reached forward, the feet held, the weight kept over them: world metres, the figure standing at x 1.4.
  const posed = await callTool(s, "scene_pose", { node: "Figure", targets: { rightHand: [1.2, 1.45, 0.3], leftHand: [1.75, 1.05, 0.35] }, pins: { leftFoot: true, rightFoot: true }, balance: true });
  if (posed.isError) s.fail(`scene_pose refused: ${posed.output.slice(0, 300)}`);
  await sleep(1_500);
  const posedNow = await capture();
  const moved = changed(restS, stats(posedNow, rr, dpr));
  const figureMeasured = `canvas ${Math.round(rr.w)}x${Math.round(rr.h)} css, the box removed first: hiding the figure changed ${pct(drawn.share)} of the canvas over a patch ${pct(drawn.w)} wide and ${pct(drawn.h)} tall; scene_pose then changed ${pct(moved.share)} over ${pct(moved.w)} x ${pct(moved.h)}`;
  console.error(`acceptance: scene figure pixels: ${figureMeasured}`);
  const restShot = s.keep("scene-figure-rest.png", rest);
  s.keep("scene-figure-hidden.png", none);
  const posedFile = s.keep("scene-figure-posed.png", posedNow);
  if (drawn.share < MIN_FIGURE_SHARE || drawn.h < MIN_FIGURE_HEIGHT) s.fail(`the figure isn't drawn: hiding it hardly changed the canvas (${figureMeasured}; captures ${restShot}, logs/scene-figure-hidden.png)`);
  if (drawn.h < MIN_FIGURE_FRAMED) s.fail(`Fit to view left the selected figure small: hiding it changed a patch only ${pct(drawn.h)} of the view's height, under ${pct(MIN_FIGURE_FRAMED)} (${figureMeasured}; captures ${restShot})`);
  if (moved.share < MIN_POSE_SHARE) s.fail(`scene_pose didn't change the picture (${figureMeasured}; captures ${restShot}, ${posedFile})`);
  const bar = await poseBar();
  // The Pose bar takes room above the view; framed again on the selected figure for the picture.
  await sleep(500);
  await press("Fit to view button", ".moss-scene__bar button", "Fit to view");
  await sleep(1_500);
  const f2 = (await cdp.evaluate(facts0.session, FACTS_JS)) as Facts;
  const posedShot = await capture();
  const pictures2 = await s.picture("scene-pose");
  const shot2 = s.keep("scene-pose.png", posedShot);
  const p2 = stats(posedShot, region(f2), dpr);
  const measured2 = `${figureMeasured}; in Pose mode luminance variance ${p2.variance.toFixed(1)}, ${p2.colours} colours`;
  console.error(`acceptance: scene pose pixels: ${measured2}; pose bar: ${bar}`);
  if (p2.variance < MIN_VARIANCE) s.fail(`the posed figure's canvas is blank in Pose mode (${measured2}; capture ${shot2})`);
  // Measure on the same appearance, after the light and dark pictures have finished.
  const baseline = stats(await capture(), region(f2), dpr);
  await inFrame(`document.querySelector('.moss-scene__view canvas').dispatchEvent(new WheelEvent('wheel', { deltaY: 500, bubbles: true, cancelable: true }))`);
  await sleep(800);
  const zoomed = await capture();
  const zoom = changed(baseline, stats(zoomed, region(f2), dpr));
  s.keep("scene-zoom.png", zoomed);
  if (zoom.share < MIN_POSE_SHARE) s.fail(`the camera wheel changed only ${pct(zoom.share)} of the canvas`);
  await s.picture("scene-zoom");
  const pressedNote = added2.pressed.length > 0 ? ` (${added2.pressed.join("; ")})` : "";
  return `${k.boxed}; ${tools}; camera zoom changed ${pct(zoom.share)}; then the box was removed, the figure (the alpha VRM) added by scene_add_model${pressedNote}, drawn, and posed by scene_pose ("${posed.output.slice(0, 160)}"), shown in Pose mode with the Pose bar (${bar}): ${measured2}${pictures2.length > 0 ? `; pictures: ${pictures2.length}` : ""}`;
}

// The `setup` unit's last row (the owner, 2026-12-18, from a Linux picture: "the conversation's scroll bar doesn't match the style"):
// MOSS's own scroll bars where the OS draws classic ones (Linux and Windows), in both apps, read from the real windows.
//
// Both apps are up on the unit's home after the setup rows. MOSS Code gets a sidebar of many sessions (twelve coding sessions in two
// folders), a long conversation (eight turns in the setup row's own session, shown in the window) and a long Settings section; MOSS
// gets her long conversation and her Settings. In each state every document of the app's own (MOSS Code's core root, every layer and
// sealed card page; MOSS's window and its sealed card pages: by scheme, never a web page, an editor or a site) is read in the page:
//   * its root carries the thin bars' mark (`data-moss-bars="thin"`, packages/plugin-sdk/src/scroll-bars.ts);
//   * every element that scrolls and overflows (and the page itself when it scrolls) gives up exactly the thin bar's width for its bar
//     (offsetWidth - clientWidth - borders: what the drawn bar takes), or nothing (a bar hidden on purpose), or keeps a bar its own
//     style draws (`scrollbar-width` / `scrollbar-color` set: the island's, the pill's); a bar of any other width is the system's, and
//     fails the row with the element named;
//   * where the page reads the bar's own style (`getComputedStyle(el, "::-webkit-scrollbar")`) as the thin width on every bar it
//     measured, every element that may scroll but does not yet overflow reads the same, or the row names it (a list that grows later).
// Then the window is pictured light, and dark after a live switch (MOSS Code's own appearance; MOSS follows the scheme), with the
// transcript scrolled to its middle without a bar. A long draft keeps a real, visible scrollbar in the window. The thumb and
// the track are sampled in each picture where the bar is long enough (the thumb neutral, darker than its track
// in light and lighter in dark: a thumb that kept the light colours after the switch fails), and under the pointer. Each picture is
// printed into the job's log as a PNG (`@@BEGIN scroll-bars <name> <bytes> <sha256>`, `@@D` lines, `@@END`), so it is read through
// the API, and kept with the run's renders.
//
// On macOS keep the system's overlay bars elsewhere. Check both long transcripts and the absence of the thin mark.
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Cdp } from "./cdp";
import type { MossClient } from "./client";
import type { Doc, SetupUnitCtx } from "./setup-step";
import { readPng } from "./ui-steps";
import { THIN_BAR_PX, THIN_BARS_ATTRIBUTE, THIN_BARS_VALUE } from "../../packages/plugin-sdk/src/scroll-bars";

export const SCROLL_BARS_STEP = "MOSS's own scroll bars where the OS draws classic ones (Linux, Windows): every scrolling area of both apps' own pages (MOSS Code's core root, layers and sealed card pages, with a long conversation, a sidebar of many sessions and a long Settings section; MOSS's window with her long conversation and her Settings) draws the thin bar (no arrow buttons, a clear track, a neutral thumb from the theme's text colour that follows a live switch to dark) or none, never the system's; on macOS no page carries the bars' mark";

export interface ScrollBarsCtx {
  x: SetupUnitCtx;
  c: MossClient;
  code: Doc;
  moss: Doc;
  renders: string | undefined;
  /** MOSS Code's appearance file (its test seam: the app's own theme follows it). */
  appearance: string;
}

/** The documents of the apps' own, by scheme: MOSS Code's core root, its layers and sealed pages; MOSS's window and its sealed pages. */
export const OWN_DOCUMENT = /^moss-(core|plugin|sealed|app):/;

/** A document's address without its query or fragment (a frame's mount token, a sealed page's token: never printed). */
export function publicUrl(url: string): string {
  return url.split(/[?#]/)[0]!;
}

export interface Bar {
  what: string;
  inSettings?: boolean;
  kind: "thin" | "none" | "own" | "wrong";
  /** What the bar takes, in CSS px. */
  px: number;
  axis: "y" | "x";
  /** The scrolling box in its document (border box), and its borders. */
  x: number; y: number; w: number; h: number; bl: number; br: number; bt: number; bb: number;
  /** What it shows and what it holds along the bar's axis (the thumb's share of its track is about show / hold). */
  show: number; hold: number;
}

export interface DocRead {
  url: string;
  marked: boolean;
  frames: { src: string; x: number; y: number }[];
  bars: Bar[];
  /** Elements that may scroll but don't overflow now: how many, how many read the thin bar's style, how many keep their own, and the others. */
  idle: number;
  idleThin: number;
  idleOwn: number;
  idleOther: { what: string; read: string }[];
  /** What the page reads as the bar's own width on each bar it measured thin (whether that read can be trusted). */
  pseudoOnThin: string[];
}

/** Read in each document: see the top. */
export const MEASURE_JS = `(() => {
  const THIN = ${THIN_BAR_PX};
  const root = document.documentElement;
  const name = (e) => e === root ? "html" : e === document.body ? "body" : e.tagName.toLowerCase() + (e.id ? "#" + e.id : "") + (typeof e.className === "string" && e.className.trim() ? "." + e.className.trim().split(/\\s+/).slice(0, 2).join(".") : "") + (e.getAttribute("aria-label") ? "[" + e.getAttribute("aria-label").slice(0, 30) + "]" : "");
  const own = (cs) => (cs.scrollbarWidth !== undefined && cs.scrollbarWidth !== "auto") || (cs.scrollbarColor !== undefined && cs.scrollbarColor !== "auto");
  const pseudo = (e) => { try { return getComputedStyle(e, "::-webkit-scrollbar").width; } catch (err) { return "?"; } };
  const px = (v) => parseFloat(v) || 0;
  const out = { url: location.href, marked: root.getAttribute(${JSON.stringify(THIN_BARS_ATTRIBUTE)}) === ${JSON.stringify(THIN_BARS_VALUE)}, frames: [], bars: [], idle: 0, idleThin: 0, idleOwn: 0, idleOther: [], pseudoOnThin: [] };
  for (const f of document.querySelectorAll("iframe")) {
    const r = f.getBoundingClientRect(), cs = getComputedStyle(f);
    if (r.width > 0 && r.height > 0) out.frames.push({ src: f.src, x: r.left + px(cs.borderLeftWidth) + px(cs.paddingLeft), y: r.top + px(cs.borderTopWidth) + px(cs.paddingTop) });
  }
  const kind = (taken, cs) => Math.abs(taken) < 0.5 ? (own(cs) ? "own" : "none") : Math.abs(taken - THIN) < 0.75 ? "thin" : own(cs) ? "own" : "wrong";
  // The page itself: its bar takes its style from the root or the body, whichever scrolls it.
  const se = document.scrollingElement || root;
  const rcs = getComputedStyle(root), bcs = document.body ? getComputedStyle(document.body) : rcs;
  const vo = (axis) => { const r = axis === "y" ? rcs.overflowY : rcs.overflowX; return r !== "visible" ? r : (axis === "y" ? bcs.overflowY : bcs.overflowX); };
  for (const axis of ["y", "x"]) {
    if (!/auto|scroll/.test(vo(axis))) continue;
    const over = axis === "y" ? se.scrollHeight > innerHeight + 1 : se.scrollWidth > innerWidth + 1;
    if (!over) continue;
    const taken = axis === "y" ? innerWidth - root.clientWidth : innerHeight - root.clientHeight;
    const k = kind(taken, own(bcs) ? bcs : rcs);
    out.bars.push({ what: "the page", kind: k, px: Math.round(taken * 100) / 100, axis, x: 0, y: 0, w: innerWidth, h: innerHeight, bl: 0, br: 0, bt: 0, bb: 0, show: axis === "y" ? root.clientHeight : root.clientWidth, hold: axis === "y" ? se.scrollHeight : se.scrollWidth });
    if (k === "thin") out.pseudoOnThin.push(pseudo(document.body || root));
  }
  for (const el of document.querySelectorAll("body *")) {
    const cs = getComputedStyle(el);
    const canY = /auto|scroll/.test(cs.overflowY), canX = /auto|scroll/.test(cs.overflowX);
    if (!canY && !canX) continue;
    if (el.getClientRects().length === 0 || cs.display === "none" || cs.visibility === "hidden") continue;
    const bl = px(cs.borderLeftWidth), br = px(cs.borderRightWidth), bt = px(cs.borderTopWidth), bb = px(cs.borderBottomWidth);
    const overY = canY && (cs.overflowY === "scroll" || el.scrollHeight > el.clientHeight + 1);
    const overX = canX && (cs.overflowX === "scroll" || el.scrollWidth > el.clientWidth + 1);
    if (!overY && !overX) {
      out.idle++;
      if (own(cs)) out.idleOwn++;
      else { const w = pseudo(el); if (w === THIN + "px") out.idleThin++; else out.idleOther.push({ what: name(el), read: w }); }
      continue;
    }
    const r = el.getBoundingClientRect();
    for (const axis of overY ? (overX ? ["y", "x"] : ["y"]) : ["x"]) {
      const taken = axis === "y" ? el.offsetWidth - el.clientWidth - bl - br : el.offsetHeight - el.clientHeight - bt - bb;
      const k = kind(taken, cs);
      out.bars.push({ what: name(el), inSettings: !!el.closest("[data-app-settings], [data-code-settings]"), kind: k, px: Math.round(taken * 100) / 100, axis, x: r.left, y: r.top, w: r.width, h: r.height, bl, br, bt, bb, show: axis === "y" ? el.clientHeight : el.clientWidth, hold: axis === "y" ? el.scrollHeight : el.scrollWidth });
      if (k === "thin") out.pseudoOnThin.push(pseudo(el));
    }
  }
  return out;
})()`;

/** What the reads of one app say: counts, and every finding that fails the row. */
export interface Verdict {
  docs: number;
  marked: number;
  bars: Record<Bar["kind"], number>;
  idle: number;
  idleThin: number;
  idleOwn: number;
  /** Whether the page's read of the bar's own style matched the bar measured, on every bar measured thin. */
  pseudoTrusted: boolean;
  problems: string[];
}

export function judge(app: string, reads: readonly DocRead[], platform: NodeJS.Platform, requireThin = true): Verdict {
  const v: Verdict = { docs: reads.length, marked: reads.filter((r) => r.marked).length, bars: { thin: 0, none: 0, own: 0, wrong: 0 }, idle: 0, idleThin: 0, idleOwn: 0, pseudoTrusted: false, problems: [] };
  const pseudo = reads.flatMap((r) => r.pseudoOnThin);
  v.pseudoTrusted = pseudo.length > 0 && pseudo.every((w) => w === `${THIN_BAR_PX}px`);
  for (const r of reads) {
    const at = publicUrl(r.url);
    if (platform === "darwin") {
      if (r.marked) v.problems.push(`${app}: ${at} carries the thin bars' mark on macOS (its own overlay bars must stay)`);
      continue;
    }
    if (!r.marked) v.problems.push(`${app}: ${at} has no thin bars' mark`);
    for (const b of r.bars) {
      v.bars[b.kind]++;
      if (b.kind === "wrong") v.problems.push(`${app}: ${at} ${b.what} draws a ${b.px} px ${b.axis === "y" ? "vertical" : "horizontal"} bar (the system's; the thin one is ${THIN_BAR_PX} px)`);
    }
    v.idle += r.idle;
    v.idleThin += r.idleThin;
    v.idleOwn += r.idleOwn;
    if (v.pseudoTrusted) for (const o of r.idleOther) v.problems.push(`${app}: ${at} ${o.what} may scroll and reads a ${o.read} bar, not the thin one`);
  }
  if (requireThin && platform !== "darwin" && v.bars.thin === 0) v.problems.push(`${app}: no scrolling area that overflows was measured (nothing proved): ${reads.length} documents`);
  return v;
}

/** A document's place: by its address, else by its address without query or fragment when one frame alone has that (a frame's
 *  own address can differ from its iframe's src in its query or fragment). */
export function offsetOf(at: ReadonlyMap<string, { x: number; y: number }>, url: string): { x: number; y: number } | undefined {
  const exact = at.get(url);
  if (exact !== undefined) return exact;
  const same = [...at.entries()].filter(([u]) => publicUrl(u) === publicUrl(url));
  return same.length === 1 ? same[0]![1] : undefined;
}

/** Where each document's (0, 0) is in the window's page: the root at 0, a frame at its iframe's box in its parent, matched by address. */
export function frameOffsets(reads: readonly DocRead[], rootUrl: string): Map<string, { x: number; y: number }> {
  const at = new Map<string, { x: number; y: number }>([[rootUrl, { x: 0, y: 0 }]]);
  for (let changed = true; changed;) {
    changed = false;
    for (const r of reads) {
      const o = offsetOf(at, r.url);
      if (o === undefined) continue;
      for (const f of r.frames) {
        if (at.has(f.src)) continue;
        at.set(f.src, { x: o.x + f.x, y: o.y + f.y });
        changed = true;
      }
    }
  }
  return at;
}

const hex = (c: readonly number[]) => `#${c.slice(0, 3).map((v) => v.toString(16).padStart(2, "0")).join("").toUpperCase()}`;
const lum = (c: readonly number[]) => 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
const far = (a: readonly number[], b: readonly number[], d: number) => Math.max(Math.abs(a[0]! - b[0]!), Math.abs(a[1]! - b[1]!), Math.abs(a[2]! - b[2]!)) > d;

export interface Sample {
  track: string;
  thumb: string;
  /** The thumb's length, in CSS px, and the middle of it in the page. */
  run: number;
  mid: { x: number; y: number };
  trackRgb: number[];
  thumbRgb: number[];
}

/** The thumb and the track of a vertical bar at the right edge of `box` (in the page's CSS px) in a PNG of the page at `scale`: the bar's
 *  middle column against the clear two-pixel inset. A thumb can occupy more than half of the track. */
export function sampleBar(png: Buffer, box: { x: number; y: number; w: number; h: number; br: number; bt: number; bb: number }, scale = 1): Sample | undefined {
  const { width, height, bpp, rows } = readPng(png);
  const at = (x: number, y: number): number[] => { const o = x * bpp; const r = rows[y]!; return [r[o]!, r[o + 1]!, r[o + 2]!]; };
  const xc = Math.round((box.x + box.w - box.br - THIN_BAR_PX / 2) * scale);
  const y0 = Math.max(0, Math.ceil((box.y + box.bt) * scale)), y1 = Math.min(height, Math.floor((box.y + box.h - box.bb) * scale));
  if (xc < 0 || xc >= width || y1 - y0 < 8) return undefined;
  const col: number[][] = [];
  for (let y = y0; y < y1; y++) col.push(at(xc, y));
  const counts = new Map<string, number>();
  // Sample the guaranteed transparent inset next to the thumb, regardless
  // of its length or scroll position. Do not infer the theme from brightness.
  const inset = Math.floor((box.x + box.w - box.br - 1) * scale);
  if (inset < 0 || inset >= width) return undefined;
  for (let y = y0; y < y1; y++) {
    const key = at(inset, y).join(",");
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const track = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]![0].split(",").map(Number);
  let best = { from: 0, len: 0 };
  for (let i = 0; i < col.length;) {
    if (!far(col[i]!, track, 10)) { i++; continue; }
    let j = i;
    while (j < col.length && far(col[j]!, track, 10)) j++;
    if (j - i > best.len) best = { from: i, len: j - i };
    i = j;
  }
  if (best.len < 4 * scale) return undefined;
  // The run's own colour: its middle (the ends are the rounded caps).
  const thumb = col[best.from + Math.floor(best.len / 2)]!;
  return { track: hex(track), thumb: hex(thumb), run: Math.round(best.len / scale), mid: { x: xc / scale, y: (y0 + best.from + best.len / 2) / scale }, trackRgb: track, thumbRgb: thumb };
}

const spread = (c: readonly number[]): number => Math.max(...c) - Math.min(...c);

/** Whether a thumb over a track with a colour of its own (MOSS's message box is glass: a bubble under it tints it) is a neutral grey laid over it: one
 *  strength and one grey for all three channels explain it. */
export function neutralOver(track: readonly number[], thumb: readonly number[]): boolean {
  const most = track.indexOf(Math.max(...track)), least = track.indexOf(Math.min(...track));
  const through = (thumb[most]! - thumb[least]!) / (track[most]! - track[least]!), grey = thumb.map((v, i) => v - through * track[i]!);
  return through > 0 && through < 1 && spread(grey) <= 6 && grey.every((v) => v > -6 && v < 255 * (1 - through) + 6);
}

/** What is wrong with a light or dark sample: a thumb with a hue, or one that doesn't stand off its track the right way. */
export function sampleProblems(scheme: "light" | "dark", s: Sample): string[] {
  const out: string[] = [];
  const [r, g, b] = s.thumbRgb as [number, number, number];
  if (spread([r, g, b]) > 8 && !(spread(s.trackRgb) > 8 && neutralOver(s.trackRgb, s.thumbRgb))) out.push(`the ${scheme} thumb ${s.thumb} is not a neutral grey`);
  const d = lum(s.thumbRgb) - lum(s.trackRgb);
  if (scheme === "light" && d > -20) out.push(`the light thumb ${s.thumb} is not darker than its track ${s.track}`);
  if (scheme === "dark" && d < 20) out.push(`the dark thumb ${s.thumb} is not lighter than its track ${s.track} (a thumb that kept the light colours after the switch)`);
  return out;
}

/** A picture printed into the job's log in the pictures format, as the PNG it is. */
export function printPicture(name: string, bytes: Buffer): void {
  const lines = [`@@BEGIN scroll-bars ${name} ${bytes.length} ${createHash("sha256").update(bytes).digest("hex")}`];
  const b64 = bytes.toString("base64");
  for (let i = 0; i < b64.length; i += 3000) lines.push(`@@D ${b64.slice(i, i + 3000)}`);
  lines.push("", `@@END scroll-bars ${name}`);
  console.error(lines.join("\n"));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** MOSS's picture size (the owner's own pictures are 1440 x 900); MOSS Code's window is pictured at its own size by its own capture. */
const SIZE = { width: 1440, height: 900 } as const;

/** A picture of the window after a frame drawn: MOSS Code's by its own capture (`moss-core app screenshot --window main`, Electron's
 *  capturePage: a DevTools picture of its headless window does not answer on Linux), MOSS's by DevTools. Its scale: PNG px per CSS px. */
async function shoot(s: ScrollBarsCtx, app: "code" | "moss", rootSession: string): Promise<{ png: Buffer; scale: number } | string> {
  const doc = app === "code" ? s.code : s.moss;
  const cdp = doc.cdp;
  for (const d of await cdp.documents()) {
    if (OWN_DOCUMENT.test(d.url)) await cdp.evaluate(d.session, "(() => { const b = document.body; if (!b) return true; b.style.outline = '1px solid transparent'; return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => { b.style.outline = ''; r(true); }))); })()").catch(() => undefined);
  }
  await sleep(1_200);
  const inner = await doc.eval<number>("innerWidth").catch(() => 0);
  let png: Buffer;
  if (app === "code") {
    if (s.x.appCli === undefined) return "this run has no app CLI";
    const dir = mkdtempSync(join(s.x.root, "bars-shot-"));
    const r = await s.x.appCli(["screenshot", "--window", "main", "--out", dir]);
    const file = join(dir, "main.png");
    if (r.code !== 0 || !existsSync(file)) return `the app CLI's screenshot ended ${r.code} with no picture (${(/"note":"[^"]*"/.exec(r.stdout)?.[0] ?? (r.stdout || r.stderr)).replace(/\s+/g, " ").slice(0, 200)})`;
    png = readFileSync(file);
  } else {
    if (process.platform !== "darwin") await cdp.send("Page.bringToFront", {}, rootSession).catch(() => undefined);
    const shot = await cdp.send<{ data: string }>("Page.captureScreenshot", { format: "png" }, rootSession).catch((e: unknown) => (e instanceof Error ? e.message : String(e)));
    if (typeof shot === "string") return `Page.captureScreenshot: ${shot}`;
    png = Buffer.from(shot.data, "base64");
  }
  const width = png.readUInt32BE(16);
  return { png, scale: inner > 0 ? Math.round((width / inner) * 100) / 100 : 1 };
}

async function readApp(cdp: Cdp): Promise<{ reads: DocRead[]; skipped: Map<string, number> }> {
  const reads: DocRead[] = [];
  const skipped = new Map<string, number>();
  for (const d of await cdp.documents()) {
    if (!OWN_DOCUMENT.test(d.url)) {
      const k = d.url.split(":")[0] || "blank";
      skipped.set(k, (skipped.get(k) ?? 0) + 1);
      continue;
    }
    const r = (await cdp.evaluate(d.session, MEASURE_JS).catch(() => undefined)) as DocRead | undefined;
    if (r !== undefined && r !== null) reads.push(r);
  }
  return { reads, skipped };
}

/** One state of one app: read, pictured light then dark (a live switch), the biggest thin vertical bar sampled in each. */
interface StateResult { name: string; verdict: Verdict; samples: string[]; problems: string[] }

async function state(s: ScrollBarsCtx, app: "code" | "moss", name: string): Promise<StateResult> {
  const doc = app === "code" ? s.code : s.moss;
  const cdp = doc.cdp;
  const rootSession = await doc.session();
  // At full window height Settings can fit. Use a shorter window for the
  // provider list so its own thumb can be measured in both appearances.
  const mossSize = name === "settings" ? { ...SIZE, height: 640 } : SIZE;
  if (app === "moss") await cdp.send("Emulation.setDeviceMetricsOverride", { ...mossSize, deviceScaleFactor: 1, mobile: false }, rootSession).catch(() => undefined);
  const view = app === "moss" ? mossSize : { width: await s.code.eval<number>("innerWidth").catch(() => SIZE.width), height: await s.code.eval<number>("innerHeight").catch(() => SIZE.height) };
  const setScheme = async (scheme: "light" | "dark") => {
    if (app === "code") writeFileSync(s.appearance, scheme);
    for (const d of await cdp.documents()) await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] }, d.session).catch(() => undefined);
    await s.x.until(`${name} in the ${scheme} scheme`, 10_000, async () => ((await doc.eval<boolean>(`matchMedia('(prefers-color-scheme: dark)').matches === ${scheme === "dark"}`).catch(() => false)) ? true : undefined), 100).catch(() => undefined);
    await sleep(1_200);
  };
  const problems: string[] = [];
  const samples: string[] = [];
  try {
    await setScheme("light");
    const { reads, skipped } = await readApp(cdp);
    // The overflowing draft keeps the thin-bar requirement in both apps. The
    // transcript alongside it must be scrollable without showing any bar.
    const verdict = judge(`${app === "code" ? "MOSS Code" : "MOSS"} (${name})`, reads, process.platform, name === "conversation");
    if (skipped.size > 0) console.error(`acceptance: scroll bars: ${name}: not the apps' own, not read: ${[...skipped].map(([k, n]) => `${k} ${n}`).join(", ")}`);
    // Sample the tallest visible thin bar, e.g. the sidebar, draft or Settings.
    const rootAt = publicUrl((await cdp.documents()).find((d) => d.session === rootSession)?.url ?? "");
    const rootUrl = reads.find((r) => publicUrl(r.url) === rootAt)?.url ?? "";
    const offsets = frameOffsets(reads, rootUrl);
    const thinY = reads.flatMap((r) => r.bars.filter((b) => b.kind === "thin" && b.axis === "y").map((b) => ({ b, o: offsetOf(offsets, r.url) })));
    const placed = thinY.filter((t) => t.o !== undefined).map(({ b, o }) => ({ ...b, x: b.x + o!.x, y: b.y + o!.y }));
    // MOSS keeps the transcript mounted behind full-window Settings, and MOSS Code's window lies behind its dialog.
    // Judge all widths above, but only sample pixels belonging to the page in front.
    const target = placed
      .filter(b => name !== "settings" || b.inSettings)
      // Keep enough track exposed to judge the thumb against it.
      .filter((b) => b.x + b.w <= view.width + 1 && b.y >= -1 && b.h >= 120 && b.hold > 0 && b.show / b.hold <= (name === "settings" && app === "code" ? 0.9 : 0.7))
      .sort((a, b) => b.h - a.h)[0];
    if (app === "moss" && name === "settings" && !target) problems.push("MOSS Settings: no visible provider-list thumb to sample");
    if (app === "code" && name === "settings" && !target && placed.some((b) => b.inSettings && b.h >= 120)) problems.push("MOSS Code's Settings: a list scrolls there, and none of its thumbs could be sampled");
    for (const scheme of ["light", "dark"] as const) {
      if (scheme === "dark") await setScheme("dark");
      if (name === "conversation") {
        const transcript = await inDocs<string>(cdp, MIDDLE_JS(app === "code" ? ".cl-conv__viewport" : "main.conversation > .messages"));
        if (!transcript?.value.startsWith("scrolls")) problems.push(`${scheme} transcript: ${transcript?.value ?? "missing"}`);
        else samples.push(`${scheme} transcript ${transcript.value}, no scrollbar or gutter`);
      }
      const shot = await shoot(s, app, rootSession);
      if (typeof shot === "string") { samples.push(`${scheme}: no picture (${shot})`); continue; }
      const { png, scale } = shot;
      const file = `${app === "code" ? "moss-code" : "moss"}-bars-${name}-${scheme}.png`;
      if (s.renders !== undefined) { mkdirSync(s.renders, { recursive: true }); writeFileSync(join(s.renders, file), png); }
      printPicture(file, png);
      if (target === undefined) { samples.push(`${scheme}: no thin vertical bar in the window's page long enough to sample (${thinY.length} thin vertical, ${placed.length} placed in the window: ${placed.map((b) => `${b.what} ${Math.round(b.x)},${Math.round(b.y)} ${Math.round(b.w)}x${Math.round(b.h)} shows ${b.show} of ${b.hold}`).join("; ").slice(0, 400)})`); continue; }
      const sample = sampleBar(png, target, scale);
      if (sample === undefined) { problems.push(`${name} ${scheme}: no thumb drawn on ${target.what}'s bar at x ${Math.round(target.x + target.w - target.br - THIN_BAR_PX / 2)}`); continue; }
      problems.push(...sampleProblems(scheme, sample).map((p) => `${name}: ${p}`));
      // Under the pointer, and pressed: the same thumb, a little stronger (said, not judged: a synthetic pointer may not hover a bar).
      const mouse = (type: string, x: number, y: number, pressed = false) => cdp.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left", buttons: pressed ? 1 : 0, clickCount: type === "mouseMoved" ? 0 : 1 }, rootSession).catch(() => undefined);
      const stronger = (other: Sample | undefined) => other === undefined ? "not read" : (scheme === "light" ? lum(other.thumbRgb) < lum(sample.thumbRgb) - 4 : lum(other.thumbRgb) > lum(sample.thumbRgb) + 4) ? `${other.thumb}, stronger` : `${other.thumb}, not stronger`;
      const read = async () => { const p = await shoot(s, app, rootSession); return typeof p === "string" ? undefined : sampleBar(p.png, target, p.scale); };
      await mouse("mouseMoved", sample.mid.x - 40, sample.mid.y);
      await mouse("mouseMoved", sample.mid.x, sample.mid.y);
      await sleep(500);
      const hover = await read();
      await mouse("mousePressed", sample.mid.x, sample.mid.y, true);
      await sleep(300);
      const pressed = await read();
      await mouse("mouseReleased", sample.mid.x, sample.mid.y);
      await mouse("mouseMoved", 2, view.height - 2);
      samples.push(`${scheme}${scale === 1 ? "" : ` (x${scale})`}: ${target.what} thumb ${sample.thumb} (${sample.run} px long) on track ${sample.track}, under the pointer ${stronger(hover)}, pressed ${stronger(pressed)}`);
    }
    return { name: `${app === "code" ? "MOSS Code" : "MOSS"} ${name}`, verdict, samples, problems };
  } finally {
    await setScheme("light").catch(() => undefined);
    if (app === "code") writeFileSync(s.appearance, "system");
    for (const d of await cdp.documents().catch(() => [])) await cdp.send("Emulation.setEmulatedMedia", { features: [] }, d.session).catch(() => undefined);
    if (app === "moss") await cdp.send("Emulation.clearDeviceMetricsOverride", {}, rootSession).catch(() => undefined);
  }
}

/** A turn in a session over the run's client, waited to its end. */
async function turn(s: ScrollBarsCtx, session: string, text: string): Promise<void> {
  const sent = await s.c.request<{ seq: number }>("session.send", { id: session, message: { text, clientMessageId: randomUUID() } }, 30_000);
  await s.x.until(`the turn after "${text.slice(0, 30)}" to end`, 120_000, async () => {
    const { events } = await s.c.request<{ events: { seq?: number; type: string }[] }>("session.history", { id: session, limit: 500 });
    return events.some((e) => typeof e.seq === "number" && e.seq > sent.seq && (e.type === "turn_completed" || e.type === "agent_error" || e.type === "turn_failed")) ? true : undefined;
  }, 500);
}

/** A message of several plain lines (the fake answers ACCEPTANCE-REPLY-OK). */
const lines = (n: number) => Array.from({ length: 8 }, (_, i) => `Scroll bar check ${n}, line ${i + 1}: a few words so the conversation grows past the window.`).join("\n");

/** In the documents of a window: the first that answers `js` with a value. */
async function inDocs<T>(cdp: Cdp, js: string): Promise<{ session: string; value: T } | undefined> {
  for (const d of await cdp.documents()) {
    if (!OWN_DOCUMENT.test(d.url)) continue;
    const v = (await cdp.evaluate(d.session, js).catch(() => undefined)) as T | undefined | null;
    if (v !== undefined && v !== null && v !== false) return { session: d.session, value: v };
  }
  return undefined;
}

/** A trusted press on the first element of a window's documents that `selector` (and the text, when given) finds. */
async function press(s: ScrollBarsCtx, cdp: Cdp, what: string, selector: string, text?: string): Promise<void> {
  const at = await s.x.until(what, 20_000, async () => {
    for (const d of await cdp.documents()) {
      if (!OWN_DOCUMENT.test(d.url)) continue;
      const c = await cdp.centerOf(d.session, selector, text).catch(() => undefined);
      if (c !== undefined) return { session: d.session, c };
    }
    return undefined;
  }, 250);
  await cdp.click(at.session, at.c.x, at.c.y);
  await sleep(400);
}

/** Read the transcript itself. A scrolling ancestor can't satisfy this check. */
const MIDDLE_JS = (selector: string) => `(() => {
  const p = document.querySelector(${JSON.stringify(selector)});
  if (!p || !p.clientHeight) return null;
  const css = getComputedStyle(p);
  if (!/auto|scroll/.test(css.overflowY) || p.scrollHeight <= p.clientHeight + 1) return "does not scroll";
  if (css.scrollbarWidth !== "none" || p.offsetWidth !== p.clientWidth) return "shows a scrollbar or reserves space for one";
  const middle = Math.round((p.scrollHeight - p.clientHeight) / 2);
  p.scrollTop = 0;
  if (p.scrollTop > 1) return "cannot reach the top";
  p.scrollTop = middle;
  if (Math.abs(p.scrollTop - middle) > 1) return "cannot reach the middle";
  return "scrolls " + p.scrollHeight + " in " + p.clientHeight;
})()`;

/** Keep checking the app's thin bars next to a barless transcript. Type an
 * overflowing draft in this run's window and clear it before visiting Settings. */
async function conversationState(s: ScrollBarsCtx, app: "code" | "moss"): Promise<StateResult> {
  const cdp = s[app].cdp;
  const select = `(() => {
    const field = document.querySelector('[data-moss-material="composer"] textarea');
    if (!field?.clientHeight) return false;
    field.focus({ preventScroll: true });
    field.select();
    return document.activeElement === field;
  })()`;
  const editor = await inDocs<boolean>(cdp, select);
  if (!editor) return s.x.fail(`${app}: no draft field for the thin bar check`);
  try {
    await cdp.send("Input.insertText", { text: Array.from({ length: 36 }, (_, i) => "Line " + (i + 1)).join("\n") }, editor.session);
    await s.x.until(`${app}'s draft to overflow`, 10_000, async () => {
      const ok = await cdp.evaluate(editor.session, `(() => {
        const field = document.querySelector('[data-moss-material="composer"] textarea');
        return field.scrollHeight > field.clientHeight && field.offsetWidth - field.clientWidth === ${THIN_BAR_PX};
      })()`);
      return ok ? true : undefined;
    });
    return await state(s, app, "conversation");
  } finally {
    if (await cdp.evaluate(editor.session, select)) await cdp.send("Input.insertText", { text: "" }, editor.session);
  }
}

async function showTranscript(s: ScrollBarsCtx, app: "code" | "moss"): Promise<string> {
  const cdp = s[app].cdp;
  if (app === "code") {
    // A long conversation in the setup row's own session, shown in the window.
    const sessions = (await s.c.request<{ sessions: { id: string; kind?: string; root?: string }[] }>("session.list", { kinds: ["coding"] })).sessions;
    const long = sessions.find((v) => (v.root ?? "").endsWith("/setup-work")) ?? sessions.find((v) => v.kind === "coding");
    if (long === undefined) s.x.fail("session.list lists no coding session");
    for (let i = 1; i <= 8; i++) await turn(s, long!.id, lines(i));
    const row = await s.x.until("the long session's row in the sidebar", 30_000, async () => {
      for (const d of await cdp.documents()) {
        if (!OWN_DOCUMENT.test(d.url)) continue;
        const c = await cdp.sessionRowCenter(d.session, long!.id).catch(() => undefined);
        if (c !== undefined) return { session: d.session, c };
      }
      return undefined;
    }, 500);
    await cdp.click(row.session, row.c.x, row.c.y);
  } else {
    const own = (await s.c.request<{ bots: { id: string; mainSession: string }[] }>("bot.records", {})).bots.find((b) => b.id === "alpha")?.mainSession;
    if (own === undefined) s.x.fail("bot.records lists no default bot (alpha)");
    for (let i = 1; i <= 8; i++) await turn(s, own!, lines(i));
    await s.moss.eval("(window.__mossTest.go({ bot: 'alpha', guide: false }), true)");
    await s.moss.waitFor("MOSS's conversation shown", `document.querySelector('main.conversation')?.getAttribute('aria-label') === "MOSS's conversation"`);
  }
  const read = MIDDLE_JS(app === "code" ? ".cl-conv__viewport" : "main.conversation > .messages");
  return s.x.until(`${app}'s long transcript to scroll without a bar`, 60_000, async () => {
    const v = await inDocs<string>(cdp, read);
    return v?.value.startsWith("scrolls") ? v.value : undefined;
  }, 500).catch(async () => s.x.fail(`${app} transcript: ${(await inDocs<string>(cdp, read))?.value ?? "missing"}`));
}

async function codeRow(s: ScrollBarsCtx): Promise<StateResult[]> {
  const cdp = s.code.cdp;
  const computer = (await s.c.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]?.name;
  if (computer === undefined) s.x.fail("computer.list lists no computer");
  // A sidebar of many sessions: twelve coding sessions in two folders, started as the app starts one.
  const t0 = Date.now();
  for (const folder of ["bars-work-a", "bars-work-b"]) {
    mkdirSync(join(s.x.userHome, folder), { recursive: true });
    for (let i = 0; i < 6; i++) await s.c.request("agent.start", { backend: "moss-code", computer, root: `home/${computer}/${folder}` }, 60_000);
  }
  console.error(`acceptance: scroll bars: twelve coding sessions started in ${Math.round((Date.now() - t0) / 1000)} s`);
  const conv = await showTranscript(s, "code");
  const side = (await inDocs<string>(cdp, `(() => { const e = document.querySelector(".cl-sidebar .cl-sidebar__agent"); if (!e) return null; let p = e; while (p && !(p.scrollHeight > p.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(p).overflowY))) p = p.parentElement; return p ? "scrolls " + p.scrollHeight + " in " + p.clientHeight : "fits"; })()`))?.value ?? "no sidebar";
  console.error(`acceptance: scroll bars: MOSS Code's conversation ${conv}; its sidebar ${side}`);
  const out = [await conversationState(s, "code")];
  // A long Settings section.
  await press(s, cdp, "MOSS Code's Settings button", "button[aria-label=Settings]");
  await s.x.until("MOSS Code's Settings", 20_000, async () => (await inDocs<boolean>(cdp, "document.querySelector('button.cl-settings__section') !== null"))?.value, 300);
  let chosen = "";
  for (const section of ["Tools", "Plugins", "Account", "Devices", "Appearance"]) {
    await press(s, cdp, `Settings' ${section} section`, "button.cl-settings__section", section).catch(() => undefined);
    await sleep(800);
    const v = await inDocs<string>(cdp, `(() => { if (!document.querySelector('button.cl-settings__section')) return null; const all = [...document.querySelectorAll('*')].filter((p) => p.scrollHeight > p.clientHeight + 1 && p.clientHeight > 200 && /auto|scroll/.test(getComputedStyle(p).overflowY)); if (all.length === 0) return null; const p = all.sort((a, b) => b.clientHeight - a.clientHeight)[0]; p.scrollTop = Math.round((p.scrollHeight - p.clientHeight) / 2); return "scrolls " + p.scrollHeight + " in " + p.clientHeight; })()`);
    if (v !== undefined) { chosen = `${section} ${v.value}`; break; }
  }
  console.error(`acceptance: scroll bars: MOSS Code's Settings: ${chosen || "no section longer than the window"}`);
  out.push(await state(s, "code", "settings"));
  const settingsDoc = await inDocs<boolean>(cdp, "document.querySelector('button.cl-settings__section') !== null");
  if (settingsDoc !== undefined) for (const type of ["keyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, settingsDoc.session).catch(() => undefined);
  return out;
}

async function mossRow(s: ScrollBarsCtx): Promise<StateResult[]> {
  const conv = await showTranscript(s, "moss");
  console.error(`acceptance: scroll bars: MOSS's conversation ${conv}`);
  const out = [await conversationState(s, "moss")];
  await s.moss.eval("(window.__mossTest.go({ page: 'settings', section: 'keys' }), true)");
  await s.moss.click("[data-app-settings] [data-keys-add-open]");
  await s.moss.waitFor("MOSS's provider list", "!!document.querySelector('[data-app-settings] [data-keys-add]')");
  await s.moss.eval(`(() => {
    const page = document.querySelector('[data-app-settings] .cl-settings__page');
    page.scrollTop = Math.round((page.scrollHeight - page.clientHeight) / 2);
    return true;
  })()`);
  out.push(await state(s, "moss", "settings"));
  await s.moss.eval("(window.__mossTest.go({ bot: 'alpha' }), true)").catch(() => undefined);
  return out;
}

export async function scrollBarsRow(s: ScrollBarsCtx): Promise<string> {
  if (process.platform === "darwin") {
    // Exercise both scrollports on macOS too. Other views keep system bars.
    const code = await showTranscript(s, "code");
    const moss = await showTranscript(s, "moss");
    const found: string[] = [];
    let docs = 0;
    for (const [app, cdp] of [["MOSS Code", s.code.cdp], ["MOSS", s.moss.cdp]] as const) {
      const { reads } = await readApp(cdp);
      docs += reads.length;
      const v = judge(app, reads, "darwin");
      found.push(...v.problems);
    }
    if (docs === 0) s.x.fail("no document of either app answered");
    if (found.length > 0) s.x.fail(found.join("; "));
    return `macOS: ${docs} documents without the thin bars' mark. No transcript bar or gutter. MOSS Code ${code}, MOSS ${moss}`;
  }
  const results = [...await codeRow(s), ...await mossRow(s)];
  const problems = results.flatMap((r) => [...r.verdict.problems, ...r.problems]);
  const said = results.map((r) => {
    const v = r.verdict;
    return `${r.name}: ${v.marked} of ${v.docs} documents marked; bars measured ${v.bars.thin} thin (${THIN_BAR_PX} px), ${v.bars.none} hidden, ${v.bars.own} their own style, ${v.bars.wrong} the system's; ${v.idle} that may scroll later: ${v.idleThin} read thin, ${v.idleOwn} their own${v.pseudoTrusted ? "" : " (the page's read of a bar's own style did not match a measured bar: not judged)"}; ${r.samples.join("; ")}`;
  });
  for (const line of said) console.error(`acceptance: scroll bars: ${line}`);
  if (problems.length > 0) s.x.fail(`${problems.slice(0, 12).join("; ")}${problems.length > 12 ? ` (and ${problems.length - 12} more)` : ""} | ${said.join(" | ")}`.slice(0, 3_000));
  return said.join(" | ");
}

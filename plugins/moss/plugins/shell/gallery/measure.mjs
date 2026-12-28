// The window beside a look reference: `node measure.mjs <site> <out> [pattern]`. CI only, on a Mac, so the letters are the app's own there. Each whole-window
// story at 1512 points whose name matches is opened alone at 1512 x 949 (a 14-inch MacBook's window under its menu bar), dark and light, and gives
//   <out>/<theme>/<story>.png   at double pixels
//   <out>/<theme>/<story>.json  every drawn element: where it stands (points from the window's corner) and the styles that differ from its parent's or a plain box's
//   <out>/cut/<theme>/<story>.png  with MEASURE_CUT="x,y,width,height" (points from the window's corner; a y under 0 counts from its foot): that part of the
//                               same window, still at double pixels, to lie beside a cut of the owner's at one scale
// so a size is read from the page and not guessed from a picture. It checks nothing itself: what a size has to be is in the styles' tests.
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { actOf, perform } from "./polish-checks.mjs";
import { ownsPosition, parseShard } from "./shard.mjs";
import { holdStill } from "./still.mjs";
import { captureAt, documentBox, documentShot } from "./capture.mjs";

if (process.env.GITHUB_ACTIONS !== "true") throw new Error("measure.mjs: renders in CI only (GITHUB_ACTIONS=true), since it runs Chromium");
const [site, out, asked = "^screen/.*-1512$"] = process.argv.slice(2);
// `800x640 ^screen/search$`: the same at another size, for how a window looks when it is small.
const [, WIDTH, HEIGHT, pattern] = (/^(\d{3,4})x(\d{3,4}) (.*)$/.exec(asked) ?? ["", 1512, 949, asked]).map((x, i) => i === 1 || i === 2 ? Number(x) : x);
const wanted = new RegExp(pattern);
const cut = process.env.MEASURE_CUT ? process.env.MEASURE_CUT.split(",").map(Number) : undefined;
if (cut && (cut.length !== 4 || cut.some((n) => !Number.isFinite(n)))) throw new Error(`measure.mjs: MEASURE_CUT is x,y,width,height, not ${process.env.MEASURE_CUT}`);

/** Runs in the page: every element of the story that draws something, in the order of the document. */
function read(id) {
  const frame = [...document.querySelectorAll("[data-story]")].find((e) => e.getAttribute("data-story") === id).querySelector(".g-frame");
  const at = frame.getBoundingClientRect();
  const round = (n) => Math.round(n * 100) / 100;
  const hex = (c) => {
    const m = /^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/.exec(c);
    if (!m) return c;
    return `#${[m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, "0")).join("").toUpperCase()}${m[4] === undefined ? "" : `@${m[4]}`}`;
  };
  // Any colour the page can say (color-mix, oklch) as plain numbers.
  const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const plain = (c) => {
    if (/^rgba?\(/.test(c)) return hex(c);
    canvas.clearRect(0, 0, 1, 1); canvas.fillStyle = c; canvas.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data;
    return hex(a === 255 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${Math.round((a / 255) * 100) / 100})`);
  };
  const rows = [];
  for (const e of frame.querySelectorAll("*")) {
    const inSvg = e.ownerSVGElement;
    if (inSvg) continue;
    const r = e.getBoundingClientRect();
    if (r.width === 0 || r.height === 0 || r.right < at.left || r.left > at.right || r.bottom < at.top || r.top > at.bottom) continue;
    const s = getComputedStyle(e);
    if (s.visibility === "hidden" || Number(s.opacity) === 0) continue;
    const say = [...e.childNodes].filter((n) => n.nodeType === 3 && n.textContent.trim() !== "").map((n) => n.textContent.trim()).join(" ").slice(0, 48);
    const row = { n: `${e.tagName.toLowerCase()}${typeof e.className === "string" && e.className ? `.${e.className.trim().split(/\s+/).join(".")}` : ""}`, x: round(r.left - at.left), y: round(r.top - at.top), w: round(r.width), h: round(r.height) };
    for (const a of ["data-moss-icon", "aria-label", "data-state", "data-selected", "data-active"]) if (e.hasAttribute(a)) row[a.replace("data-", "")] = e.getAttribute(a).slice(0, 40);
    if (say) {
      row.t = say;
      const range = document.createRange();
      range.selectNodeContents(e);
      const b = range.getBoundingClientRect();
      Object.assign(row, { tx: round(b.left - at.left), tw: round(b.width), font: `${s.fontSize} ${s.fontWeight} / ${s.lineHeight}`, c: plain(s.color), ...(s.letterSpacing !== "normal" ? { ls: s.letterSpacing } : {}), ...(/mono/i.test(s.fontFamily) ? { mono: 1 } : {}) });
    }
    if (e.tagName.toLowerCase() === "svg") {
      const pen = [...e.querySelectorAll("path, line, circle, rect")].map((p) => getComputedStyle(p)).find((p) => p.stroke !== "none");
      Object.assign(row, { c: plain(s.color), ...(pen ? { pen: pen.strokeWidth, box: e.getAttribute("viewBox") } : {}) });
    }
    const ground = plain(s.backgroundColor);
    if (!ground.endsWith("@0")) row.bg = ground;
    if (s.backgroundImage !== "none") row.bgi = s.backgroundImage.slice(0, 80);
    for (const side of ["Top", "Right", "Bottom", "Left"]) if (s[`border${side}Style`] !== "none" && Number.parseFloat(s[`border${side}Width`]) > 0) row[`b${side[0]}`] = `${s[`border${side}Width`]} ${plain(s[`border${side}Color`])}`;
    if (row.bT !== undefined && row.bT === row.bR && row.bT === row.bB && row.bT === row.bL) { row.b = row.bT; delete row.bT; delete row.bR; delete row.bB; delete row.bL; }
    if (s.borderRadius !== "0px") row.r = s.borderRadius;
    if (s.boxShadow !== "none") row.sh = s.boxShadow;
    if (s.backdropFilter !== "none") row.blur = s.backdropFilter;
    if (s.padding !== "0px") row.p = s.padding;
    if (s.gap !== "normal" && s.gap !== "0px") row.gap = s.gap;
    if (Number(s.opacity) !== 1) row.o = s.opacity;
    if (s.maskImage !== "none") row.mask = 1;
    rows.push(row);
  }
  return rows;
}

const browser = await chromium.launch();
if (asked === "reply-catch") {
  const { replyPictures } = await import("./reply-pictures.mjs");
  try { await replyPictures(browser, site, out, parseShard(process.env.MEASURE_PART)); }
  finally { await browser.close(); }
  process.exit(0);
}
const problems = [];
const index = pathToFileURL(join(resolve(site), "index.html"));
const ids = await (async () => {
  const page = await browser.newPage();
  const url = new URL(index);
  url.searchParams.set("story", "none");
  await page.goto(url.href);
  const order = await page.locator("[data-gallery-order]").getAttribute("data-gallery-order");
  await page.close();
  const share = parseShard(process.env.MEASURE_PART);
  return JSON.parse(order).filter((id) => wanted.test(id)).filter((_, i) => ownsPosition(share, i));
})();
console.log(`${ids.length} stories: ${ids.join(" ")}`);
for (const theme of ["dark", "light"]) {
  mkdirSync(join(out, theme), { recursive: true });
  for (const id of ids) {
    const page = await browser.newPage({ viewport: { width: WIDTH + 120, height: HEIGHT + 260 }, deviceScaleFactor: 2, locale: "en-US", timezoneId: "UTC", colorScheme: theme, reducedMotion: "reduce" });
    try {
      page.on("pageerror", (e) => problems.push(`${theme}/${id}: ${e.message}`));
      const url = new URL(index);
      for (const [k, v] of [["shoot", "1"], ["story", id], ["theme", theme]]) url.searchParams.set(k, v);
      await page.goto(url.href);
      await page.addStyleTag({ content: `.g-frame { box-sizing: content-box; width: ${WIDTH}px !important; height: ${HEIGHT}px !important; border: 0; border-radius: 12px; } .g-page { max-width: none; }` });
      await page.waitForSelector("[data-gallery-ready]", { timeout: 30_000 });
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(900);
      const story = page.locator(`[data-story="${id}"]`), frame = story.locator(".g-frame");
      await frame.evaluate((e) => e.scrollIntoView({ block: "center" }));
      if (!/look-pins|look-new-|look-note/.test(id)) await story.locator(".cl-window__content .cl-conv__viewport").first().evaluate((e) => { e.scrollTop = e.scrollHeight; }, undefined, { timeout: 1000 }).catch(() => undefined);
      await page.waitForTimeout(250);
      const act = await actOf(page, id);
      const done = act ? await perform(page, id, act).catch((e) => void problems.push(`${theme}/${id}: could not ${act.kind} ${act.target}: ${String(e).split("\n")[0]}`)) : undefined;
      await page.waitForTimeout(350);
      const name = id.replaceAll("/", "--");
      await holdStill(page);
      const layout = async () => ({ at: await frame.evaluate(documentBox), rows: await page.evaluate(read, id) });
      const measured = await layout();
      writeFileSync(join(out, theme, `${name}.json`), JSON.stringify(measured.rows));
      const take = (path, clip) => captureAt(`${theme}/${id}: measured window`, layout, () => documentShot(page, clip, { path }), measured);
      await take(join(out, theme, `${name}.png`), measured.at);
      if (cut) {
        const [x, y, width, height] = cut, { at } = measured;
        await take(join(out, "cut", theme, `${name}.png`), { x: at.x + x, y: at.y + (y < 0 ? HEIGHT + y : y), width, height });
      }
      await done?.release?.();
    } catch (e) {
      problems.push(`${theme}/${id}: ${String(e).split("\n")[0]}`);
    }
    await page.close();
  }
}
await browser.close();
for (const p of problems) console.error(p);
if (problems.length > 0) process.exit(1);

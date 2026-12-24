// A probe, not for joining. Which change brought the title bar's rare wrong picture: the 1440 windows of one shard are shown in the order and the kind
// of page the gallery's own pass uses, each for the first time in a fresh page, over and over; a photograph that is another than that window's usual one
// is counted, measured and printed.
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";
const [site] = process.argv.slice(2);
const variant = process.env.PROBE_VARIANT ?? "plain", minutes = Number(process.env.PROBE_MINUTES ?? 12);
const until = Date.now() + minutes * 60_000;
const TARGETS = ["screen/agent-ends-1440", "screen/main-unreachable-1440", "screen/choice-refused-1440", "screen/send-refused-1440"];
const css = readFileSync(join(site, "main.css"), "utf8");
const names = [...new Set([...css.matchAll(/@keyframes\s+([\w-]+)/g)].map((m) => m[1]))];
const VARIANTS = {
  plain: "", tall: "", nofreeze: "", mac: "",
  // The names that fade at their end: their mask is not drawn.
  nofade: "@keyframes cl-fade-end { from, to { opacity: 1; } }",
  // Everything else that moves by itself.
  nospin: names.filter((n) => n !== "cl-fade-end").map((n) => `@keyframes ${n} { from, to { --probe: 0; } }`).join(" "),
  notransition: "[data-story] *, [data-story] *::before, [data-story] *::after { transition: none !important; }",
  bartransition: ".cl-window__bar { transition: none !important; }",
};
if (!(variant in VARIANTS)) throw new Error(`no variant ${variant}`);
console.log(`PROBE keyframes: ${names.join(" ")}`);
const ARGS = variant === "mac" ? ["--run-all-compositor-stages-before-draw", "--disable-checker-imaging", "--ui-disable-partial-swap", "--use-angle=metal", "--ignore-gpu-blocklist", "--enable-gpu-rasterization"]
  : ["--run-all-compositor-stages-before-draw", "--disable-checker-imaging", "--ui-disable-partial-swap", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--enable-gpu-rasterization"];
async function open(browser, theme, share) {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1100 }, deviceScaleFactor: 2, locale: "en-US", timezoneId: "UTC" });
  const url = pathToFileURL(join(site, "index.html"));
  for (const [k, v] of [["shoot", "1"], ["capture", "windows"], ["share", share]]) url.searchParams.set(k, v);
  await page.goto(url.href);
  await page.waitForSelector("[data-gallery-ready]", { timeout: 60_000 });
  await page.evaluate(async () => {
    await document.fonts.ready;
    for (const a of document.getAnimations()) { if (a.timeline !== document.timeline) continue; if (a.effect?.getTiming().iterations === Infinity) a.pause(); else a.finish(); }
  });
  await page.addStyleTag({ content: "body[data-one-window] [data-story]:not([data-shown]) { display: none !important; } .cl-window__bar * { visibility: hidden !important; }" + VARIANTS[variant] });
  await page.setViewportSize({ width: 1600, height: variant === "tall" ? 1100 : 360 });
  await page.emulateMedia({ colorScheme: theme });
  await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
  return page;
}
async function show(page, id) {
  await page.evaluate(async (id) => {
    const frames = () => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
    document.body.dataset.oneWindow = "";
    const stories = [...document.querySelectorAll("[data-story]")];
    for (const e of stories) e.removeAttribute("data-shown");
    const story = stories.find((e) => e.getAttribute("data-story") === id), main = story.querySelector(".cl-window__bar").parentElement;
    let line = main.querySelector("[data-bar-probe]");
    if (!line) { line = document.createElement("div"); line.setAttribute("data-bar-probe", ""); main.append(line); }
    line.style.cssText = "position:absolute;z-index:0;pointer-events:none;left:45%;width:25%;top:6px;height:14px;background:var(--moss-color-text)";
    await frames();
    story.setAttribute("data-shown", "");
  }, id);
  const bar = page.locator(`[data-story="${id}"] .cl-window__bar`).first();
  const centre = () => bar.evaluate((e) => e.scrollIntoView({ block: "center", behavior: "instant" }));
  await centre();
  await page.waitForTimeout(250);
  await centre();
  if (variant !== "nofreeze") await page.evaluate(() => { for (const a of document.getAnimations()) { if (a.timeline !== document.timeline) continue; if (a.effect?.getTiming().iterations === Infinity) { a.pause(); a.currentTime = 0; } else a.finish(); } });
  const clip = await bar.boundingBox();
  let last = await page.screenshot({ clip, caret: "hide" });
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(100);
    const next = await page.screenshot({ clip, caret: "hide" });
    const still = next.equals(last);
    last = next;
    if (still) break;
  }
  return last;
}
const kept = new Map(); // theme id -> hash -> { png, n, where[] }
let shown = 0, pass = 0;
/** The shares of the page that hold a target. */
const shares = [];
{
  const browser = await chromium.launch({ args: ARGS });
  for (let i = 1; i <= 6; i++) {
    const page = await open(browser, "light", `${i}/6`);
    const held = await page.evaluate((t) => t.filter((id) => document.querySelector(`[data-story="${id}"] .cl-window__bar`)), TARGETS);
    if (i === 1) console.log(`PROBE drawn by ${await page.evaluate(() => { const g = document.createElement("canvas").getContext("webgl"), e = g?.getExtension("WEBGL_debug_renderer_info"); return e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : "?"; })}`);
    if (held.length > 0) shares.push([`${i}/6`, held]);
    await page.close();
  }
  await browser.close();
  console.log(`PROBE shares ${JSON.stringify(shares)}`);
}
while (Date.now() < until) {
  const browser = await chromium.launch({ args: ARGS });
  for (const [share, ids] of shares) for (const theme of ["light", "dark"]) {
    if (Date.now() >= until) break;
    const page = await open(browser, theme, share);
    for (const id of ids) for (const time of [1, 2, 3, 4]) {
      const png = await show(page, id).catch((e) => { console.log(`PROBE could not: ${theme}/${id}: ${String(e.message).split("\n")[0]}`); return undefined; });
      if (png === undefined) continue;
      shown++;
      const key = `${theme}/${id}`, hash = createHash("sha256").update(png).digest("hex").slice(0, 12);
      const of = kept.get(key) ?? kept.set(key, new Map()).get(key), was = of.get(hash) ?? of.set(hash, { png, n: 0, where: [] }).get(hash);
      was.n++; was.where.push(`${pass}.${time}`);
    }
    await page.close();
  }
  await browser.close();
  pass++;
}
const browser = await chromium.launch(), page = await browser.newPage();
let wrong = 0, small = 0, printed = 0;
for (const [key, of] of kept) {
  const all = [...of].sort((a, b) => b[1].n - a[1].n), usual = all[0][1];
  for (const [hash, other] of all.slice(1)) {
    const diff = await page.evaluate(async ([a, b]) => {
      const load = async (s) => { const i = new Image(); await new Promise((ok, no) => { i.onload = ok; i.onerror = no; i.src = `data:image/png;base64,${s}`; }); const c = document.createElement("canvas"); c.width = i.width; c.height = i.height; const g = c.getContext("2d"); g.drawImage(i, 0, 0); return g.getImageData(0, 0, i.width, i.height); };
      const x = await load(a), y = await load(b); let max = 0, n = 0, at = "";
      if (x.width !== y.width || x.height !== y.height) return { max: 255, n: -1, at: `${x.width}x${x.height} ${y.width}x${y.height}` };
      for (let i = 0; i < x.data.length; i += 4) { const by = Math.abs(x.data[i] - y.data[i]); if (by > 0) n++; if (by > max) { max = by; at = `${(i / 4) % x.width},${Math.floor(i / 4 / x.width)}`; } }
      return { max, n, at };
    }, [usual.png.toString("base64"), other.png.toString("base64")]);
    if (diff.max >= 2) wrong += other.n; else small += other.n;
    console.log(`PROBE other ${key} ${hash} x${other.n} of ${[...of.values()].reduce((s, v) => s + v.n, 0)}: up to ${diff.max} at ${diff.at}, ${diff.n} pixels; ${other.where.slice(0, 12).join(" ")}`);
    if (diff.max >= 2 && printed++ < 3) for (const [name, png] of [["usual", usual.png], [hash, other.png]]) {
      console.log(`@@BEGIN galleries-probe ${key.replaceAll("/", "_")}--${name}.png ${png.length} ${createHash("sha256").update(png).digest("hex")}`);
      for (const part of png.toString("base64").match(/.{1,3000}/g)) console.log(`@@D ${part}`);
      console.log("@@END");
    }
  }
}
await browser.close();
console.log(`PROBE RESULT ${process.env.PROBE_AT ?? ""} ${variant}: ${wrong} wrong (2 or more of 255) and ${small} slightly other of ${shown} showings in ${pass} passes`);

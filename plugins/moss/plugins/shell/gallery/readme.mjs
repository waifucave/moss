// The README's picture of MOSS Code (the gallery's `screen/readme`) and the website's of its start page (`screen/site-canvas`), light and dark, at double pixels: `node readme.mjs <site> <out>`. CI only, on a Mac,
// so the window's letters are the ones the app has there. Fails when the page logs an error. With MOSS_README_PAGE (an address), the README as GitHub
// draws it there too, light and dark, on a wide screen and on a phone.
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { holdStill } from "./still.mjs";
import { captureAt, documentBox } from "./capture.mjs";

if (process.env.GITHUB_ACTIONS !== "true") throw new Error("readme.mjs: renders in CI only (GITHUB_ACTIONS=true), since it runs Chromium");
const [site, out] = process.argv.slice(2);
/** Each story, and how its picture is named. */
const STORIES = [["screen/readme", "code"], ["screen/site-canvas", "site-canvas"]];
mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
const problems = [];
for (const [STORY, name] of STORIES) for (const theme of ["light", "dark"]) {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1100 }, deviceScaleFactor: 2, locale: "en-US", timezoneId: "UTC", colorScheme: theme, reducedMotion: "reduce" });
  page.on("pageerror", (e) => problems.push(`${name} ${theme}: ${e.message}`));
  const url = pathToFileURL(join(resolve(site), "index.html"));
  for (const [k, v] of [["shoot", "1"], ["story", STORY], ["theme", theme]]) url.searchParams.set(k, v);
  await page.goto(url.href);
  await page.waitForSelector("[data-gallery-ready]", { timeout: 30_000 });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(1_500);
  await page.evaluate((story) => { const e = document.querySelector(`[data-story="${story}"] .cl-conv__viewport`); if (e) e.scrollTop = e.scrollHeight; }, STORY);
  await page.waitForTimeout(500);
  await holdStill(page);
  await page.locator(`[data-story="${STORY}"] .g-frame`).screenshot({ path: join(out, `${name}-${theme}.png`), caret: "hide" });
  await page.close();
}
if (process.env.MOSS_README_PAGE) {
  for (const theme of ["light", "dark"]) for (const [size, width, scale] of [["wide", 1280, 1], ["phone", 390, 2]]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: scale, locale: "en-US", colorScheme: theme });
    await page.goto(process.env.MOSS_README_PAGE, { waitUntil: "load" });
    const body = page.locator("article.markdown-body").first();
    await body.waitFor({ timeout: 30_000 });
    // Pictures are read as they come near the window: go down the page once.
    for (let y = 0; y < await page.evaluate(() => document.body.scrollHeight); y += 600) { await page.evaluate((to) => scrollTo(0, to), y); await page.waitForTimeout(200); }
    await page.waitForFunction(() => [...document.querySelectorAll("article.markdown-body img")].every((i) => i.complete && i.naturalWidth > 0), undefined, { timeout: 30_000 }).catch(() => problems.push(`${theme} ${size}: a picture of the README did not load`));
    // GitHub's bars follow the window: they would lie over the long picture.
    await page.evaluate(() => { for (const e of document.querySelectorAll("*")) if (["sticky", "fixed"].includes(getComputedStyle(e).position)) e.style.visibility = "hidden"; });
    await captureAt(`README ${size} ${theme}`, () => body.evaluate(documentBox), at => {
      const edge = Math.min(24, at.x);
      return page.screenshot({ path: join(out, `page-${size}-${theme}.png`), fullPage: true, clip: { x: at.x - edge, y: at.y - 24, width: at.width + 2 * edge, height: at.height + 48 } });
    });
    await page.close();
  }
}
await browser.close();
for (const p of problems) console.error(p);
if (problems.length > 0) process.exit(1);

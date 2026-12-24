// The README's picture of MOSS Code (the gallery's `screen/readme`), light and dark, at double pixels: `node readme.mjs <site> <out>`. CI only, on a Mac,
// so the window's letters are the ones the app has there. Fails when the page logs an error.
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

if (process.env.GITHUB_ACTIONS !== "true") throw new Error("readme.mjs: renders in CI only (GITHUB_ACTIONS=true), since it runs Chromium");
const [site, out] = process.argv.slice(2);
const STORY = "screen/readme";
mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
const problems = [];
for (const theme of ["light", "dark"]) {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1100 }, deviceScaleFactor: 2, locale: "en-US", timezoneId: "UTC", colorScheme: theme, reducedMotion: "reduce" });
  page.on("pageerror", (e) => problems.push(`${theme}: ${e.message}`));
  const url = pathToFileURL(join(resolve(site), "index.html"));
  for (const [k, v] of [["shoot", "1"], ["story", STORY], ["theme", theme]]) url.searchParams.set(k, v);
  await page.goto(url.href);
  await page.waitForSelector("[data-gallery-ready]", { timeout: 30_000 });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(1_500);
  await page.locator(`[data-story="${STORY}"] .cl-conv__viewport`).first().evaluate((e) => { e.scrollTop = e.scrollHeight; });
  await page.waitForTimeout(500);
  await page.locator(`[data-story="${STORY}"] .g-frame`).screenshot({ path: join(out, `code-${theme}.png`), caret: "hide", animations: "disabled" });
  await page.close();
}
await browser.close();
for (const p of problems) console.error(p);
if (problems.length > 0) process.exit(1);

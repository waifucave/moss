// Renders every canvas story to PNG, light and dark, with headless Chromium (CI only: `node shoot.mjs <page> <out>`).
// Each story fills a 1440×900 window (`#story=<id>&bare=1`); what moves is pinned part-way (`freeze=1`, page.css), since
// a capture doesn't advance CSS animations. Exits non-zero when the page logged an error.
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

const [pageArg, outArg] = process.argv.slice(2);
if (!pageArg || !outArg) {
  console.error("usage: node shoot.mjs <page> <out>");
  process.exit(2);
}
const STORIES = ["scene", "project", "project-new", "shard-moods", "states", "states-calm", "bots-busy", "new-agents", "wave", "still", "open", "fade-last", "bot", "plus", "plus-model", "plus-folder", "many", "empty", "focus"];
const browser = await chromium.launch();
const problems = [];
for (const theme of ["light", "dark"]) {
  mkdirSync(join(resolve(outArg), theme), { recursive: true });
  for (const story of STORIES) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "en-US", timezoneId: "UTC" });
    if (story === "states-calm") await page.emulateMedia({ reducedMotion: "reduce" });
    page.on("pageerror", (e) => problems.push(`${theme}/${story}: ${e.message}`));
    page.on("console", (m) => { if (m.type() === "error") problems.push(`${theme}/${story}: ${m.text()}`); });
    await page.goto(`${pathToFileURL(resolve(pageArg)).href}#story=${story === "states-calm" ? "states" : story}&theme=${theme}&bare=1&freeze=1`);
    await page.waitForSelector(".cv", { timeout: 20_000 });
    await page.waitForTimeout(story === "wave" ? 1_500 : 400);
    const shot = await page.screenshot({ path: join(resolve(outArg), theme, `${story}.png`) });
    // The same picture record as the shell, so both views can be reviewed if another story fails.
    if (story === "project" || story === "project-new" || story.startsWith("states")) {
      const name = `${theme}_canvas--${story}.png`;
      console.log(`@@BEGIN projects ${name} ${shot.length} ${createHash("sha256").update(shot).digest("hex")}`);
      const data = shot.toString("base64");
      for (let i = 0; i < data.length; i += 3000) console.log(`@@D ${data.slice(i, i + 3000)}`);
      console.log(`@@END projects ${name}`);
    }
    console.log(`  ${theme}/${story}`);
    await page.close();
  }
}
await browser.close();
if (problems.length > 0) {
  for (const p of problems) console.error(p);
  process.exit(1);
}

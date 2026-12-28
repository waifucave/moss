// Both standalone window previews with a single throwing reader. Keep the picture on failure too.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ownsPosition } from "./shard.mjs";

export async function replyPictures(browser, site, out, share) {
  for (const [i, name] of ["bot-light", "code-light", "bot-dark", "code-dark"].entries()) {
    if (!ownsPosition(share, i)) continue;
    const [app, theme] = name.split("-");
    const page = await browser.newPage({ viewport: { width: 1512, height: 949 }, deviceScaleFactor: 2, colorScheme: theme, reducedMotion: "reduce" });
    const errors = [], reports = [];
    page.on("pageerror", e => errors.push(e.name));
    page.on("console", m => { if (m.text().startsWith("reply: ")) reports.push(m.text()); });
    await page.goto(pathToFileURL(join(site, `chrome-${app}.html`)).href + "?reply-catch");
    await page.evaluate(() => document.fonts.ready);
    const log = page.locator(".messages, .cl-conv__viewport").first();
    try {
      await page.locator("[data-reply-plain], [data-moss-stopped]").first().waitFor({ timeout: 10000 });
      if (await log.count()) await log.evaluate(el => { el.scrollTop = el.scrollHeight; });
      const plain = page.locator("[data-reply-plain]");
      await plain.waitFor({ timeout: 2000 });
      const result = await plain.evaluate(el => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        const copied = selection.toString();
        selection.removeAllRanges();
        return copied === el.textContent && copied.startsWith("**Monday, north bed**") && copied.endsWith("Check again on Thursday.");
      });
      if (!result || !await log.getByText("What would a weekly entry look like?").count() || !await log.locator("strong").getByText("seed list").count()
        || errors.length || reports.length !== 1 || reports[0] !== "reply: Markdown failed (RangeError)") throw new Error(`${name}: check the plain reply, neighbours and log`);
    } finally {
      const status = { app, theme, errors, reports: reports.length, stopped: await page.locator("[data-moss-stopped]").count(), plain: await page.locator("[data-reply-plain]").count(), rootEmpty: await page.locator("#root:empty").count() };
      console.log("REPLY", JSON.stringify(status));
      for (const dir of [join(out, theme), join(out, "cut", theme)]) mkdirSync(dir, { recursive: true });
      const file = `reply-${app}`;
      writeFileSync(join(out, theme, file + ".json"), JSON.stringify(status));
      const png = await page.screenshot({ path: join(out, theme, file + ".png"), animations: "disabled", caret: "hide" });
      writeFileSync(join(out, "cut", theme, file + ".png"), png);
      await page.close();
    }
  }
}

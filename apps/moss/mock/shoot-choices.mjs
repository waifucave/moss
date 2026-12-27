// The two standalone design studies. Run in the existing pictures workflow (systems=mock).
import { join } from "node:path";

export async function shootChoices(browser, out, check) {
  const page = await browser.newPage({ deviceScaleFactor: 2, colorScheme: "light" });
  page.on("pageerror", e => check(e.message, false));
  const take = name => page.screenshot({ path: join(out, `choice-${name}.png`) });
  const windows = new URL("windows-linux.html", import.meta.url);
  const motion = new URL("send-motion.html", import.meta.url);
  try {
    for (const os of ["windows", "linux"]) for (const theme of ["light", "dark"]) {
      for (const [size, width, height] of [["wide", 1512, 949], ["narrow", 760, 820]]) {
        await page.setViewportSize({ width, height });
        windows.search = new URLSearchParams({ picture: "1", os, theme, size });
        await page.goto(windows.href);
        const name = `${os}-${size}-${theme}`;
        await take(name);
        const box = await page.locator("#window").boundingBox();
        check(`${name} fills the window`, box.x === 0 && box.y === 0 && box.width === width && box.height === height);
        await page.locator("#bell").click();
        await page.locator("#notifications summary").first().click();
        check(`${name} opens one request`, await page.locator("details[open]").count() === 1);
        if (size === "narrow") await take(`${name}-bell`);
        await page.keyboard.press("Escape");
        await page.locator("#sidebar").click();
        check(`${name} swaps rails`, await page.locator("#tools").isVisible() && await page.locator(".bots").isHidden());
        if (size === "wide") await take(`${name}-side`);
      }
    }

    await page.setViewportSize({ width: 1512, height: 949 });
    for (const theme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme: theme, reducedMotion: "no-preference" });
      await page.goto(motion.href);
      await take(`motion-${theme}-draft`);
      const durations = await page.evaluate(() => {
        document.querySelector("#play").click();
        return Array.from(document.querySelectorAll("article"), item =>
          item.getAnimations({ subtree: true }).map(animation => animation.effect.getTiming().duration));
      });
      check("three different sends", JSON.stringify(durations) === "[[280,280,280],[220,220],[180]]");
      await page.evaluate(() => Promise.all(document.getAnimations().map(a => a.finished)));
      await take(`motion-${theme}-sent`);
      // Stop all three halfway through the same slow replay to compare the paths.
      const progress = await page.evaluate(() => {
        document.querySelector("[value=slow]").click();
        document.querySelector("#play").click();
        return document.getAnimations().map(a => {
          a.pause();
          a.currentTime = a.effect.getTiming().duration / 2;
          return a.currentTime;
        });
      });
      check("half speed", JSON.stringify(progress) === "[280,280,280,220,220,180]");
      await take(`motion-${theme}-halfway`);
      await page.locator("#reset").click();
      await page.locator(".send").first().click();
      check("play one", await page.locator(".sent").count() === 1);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.locator("[value=reduced]:checked").waitFor({ state: "attached" });
      await page.locator("#play").click();
      check("all three send without motion", await page.locator(".sent").count() === 3 && await page.evaluate(() => document.getAnimations().length === 0));
    }
  } finally {
    await page.close();
  }
}

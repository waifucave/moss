// One app and appearance per gallery leg. Both weights use the same mounted conversation,
// scroll offset and clock. The comparison is local to these pages, never a production switch.
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ownsPosition } from "./shard.mjs";

const baseline = `
  .conversation, .cl-bot-tab {
    --cl-underlap: 0px !important; --cl-edge-display: none !important;
    --cl-jump-height: auto !important; --cl-control-blur: none !important; --cl-control-cover: 100% !important;
  }
  .conversation[data-floating] > .messages { padding-inline: 22px }
  .conversation[data-floating] > .composer { max-width: none }
  .conversation[data-floating] > .conversation__return { height:auto !important; bottom:auto !important; padding:4px 0 !important }
  .conversation .composer__box, .conversation .jump-end { background:var(--surface) !important; backdrop-filter:none !important }
  .conversation__head, .cl-window__bar { background:var(--bar-tint,var(--moss-plugin-moss-bar-tint)) !important;
    box-shadow:none !important; backdrop-filter:blur(24px) saturate(1.6) !important }
`;

// Same cumulative process CPU delta as MOSS's test-runs.ts, accessed through the browser
// session here. GPU process CPU is not physical GPU utilization on the software runner.
async function measure(page, session, name) {
  const gpu = async () => {
    const { processInfo } = await session.send("SystemInfo.getProcessInfo");
    const rows = processInfo.filter(p => p.type.toLowerCase() === "gpu");
    return rows.length ? rows.reduce((sum, p) => sum + p.cpuTime, 0) : null;
  };
  const start = await gpu();
  const elapsed = await page.evaluate(async () => {
    const log = document.querySelector(".messages, .cl-conv__viewport");
    const frames = [];
    let last = await new Promise(requestAnimationFrame);
    const first = last;
    while (last - first < 5000) {
      const now = await new Promise(requestAnimationFrame);
      log.scrollTop = 850 + (now - first) * 0.39;
      frames.push(now - last);
      last = now;
    }
    frames.sort((a, b) => a - b);
    return { ms: last - first, fps: frames.length * 1000 / (last - first), p95: frames[Math.floor(frames.length * .95)], max: frames.at(-1) };
  });
  const end = await gpu();
  const cpu = start === null || end === null ? "unavailable" : ((end - start) * 100000 / elapsed.ms).toFixed(1) + "%";
  console.log(`CHROME_SCROLL ${name} GPU-process CPU=${cpu} fps=${elapsed.fps.toFixed(1)} p95=${elapsed.p95.toFixed(1)}ms max=${elapsed.max.toFixed(1)}ms`);
}

export async function chromePictures(browser, site, out, shard) {
  const session = await browser.newBrowserCDPSession();
  for (const [i, name] of ["bot-light", "code-light", "bot-dark", "code-dark"].entries()) {
    if (!ownsPosition(shard, i)) continue;
    const [app, theme] = name.split("-");
    const page = await browser.newPage({ viewport: { width: 1360, height: 844 }, deviceScaleFactor: 2,
      colorScheme: theme, locale: "en-US", timezoneId: "UTC", reducedMotion: "reduce" });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.goto(pathToFileURL(join(site, `chrome-${app}.html`)).href);
    await page.waitForFunction(() => {
      const log = document.querySelector(".messages, .cl-conv__viewport");
      const edge = document.querySelector(".cl-conversation-edge");
      return log && log.scrollHeight > 3200 && edge && edge.offsetHeight > 36;
    });
    await page.evaluate(async () => { await document.fonts.ready; });
    const log = page.locator(".messages, .cl-conv__viewport").first();
    await log.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await page.waitForTimeout(300);
    await log.evaluate(el => { el.scrollTop = 850; });
    await page.locator(".jump-end, .cl-conv__jump").first().waitFor({ state: "visible" });
    const old = await page.addStyleTag({ content: baseline });
    await page.waitForTimeout(300);
    await measure(page, session, name + " before (previous CSS)");
    await old.evaluate(el => el.remove());
    await log.evaluate(el => { el.scrollTop = 850; });
    await page.waitForTimeout(300);
    await measure(page, session, name + " after");
    // Centre an actual message on the input lip at either font size.
    await log.evaluate(el => {
      el.scrollTop = 1620;
      const lip = document.querySelector(".composer__box, .cl-composer__box").getBoundingClientRect().top;
      const rows = [...el.querySelectorAll(".bubble--bot, .cl-conv-user__bubble")];
      const row = rows.find(node => node.getBoundingClientRect().top > lip - 240);
      if (!row) throw new Error("Missing message near the composer");
      const box = row.getBoundingClientRect();
      el.scrollTop += box.top + box.height / 2 - lip;
      row.dataset.crossing = "";
    });
    mkdirSync(join(out, theme), { recursive: true });
    for (const weight of ["thin", "ultra-thin"]) {
      await page.evaluate(value => document.dispatchEvent(new CustomEvent("bar-weight", { detail: value })), weight);
      await page.waitForTimeout(400);
      const file = `chrome--${app}-${weight}.png`;
      const png = await page.screenshot({ path: join(out, theme, file), animations: "disabled", caret: "hide" });
      console.log(`@@BEGIN chrome ${theme}_${file} ${png.length} ${createHash("sha256").update(png).digest("hex")}`);
      const data = png.toString("base64");
      for (let b = 0; b < data.length; b += 3000) console.log(`@@D ${data.slice(b, b + 3000)}`);
      console.log(`@@END chrome ${theme}_${file}`);
    }
    const geometry = await page.evaluate(() => {
      const log = document.querySelector(".messages, .cl-conv__viewport");
      const input = document.querySelector(".composer__box, .cl-composer__box");
      const jump = document.querySelector(".jump-end, .cl-conv__jump");
      const top = document.querySelector(".conversation__head, .cl-window__bar");
      const rect = el => el.getBoundingClientRect();
      const bubble = rect(document.querySelector("[data-crossing]"));
      const mark = rect(document.getElementById("moss-dev-copy-line"));
      const edge = getComputedStyle(document.querySelector(".cl-conversation-edge"));
      if (bubble.top >= rect(input).top || bubble.bottom <= rect(input).top) throw new Error("Message missed the composer");
      if (mark.top <= rect(input).bottom || mark.right >= innerWidth || mark.bottom >= innerHeight) throw new Error("Dev line out of bounds");
      if (!edge.backdropFilter.includes("blur") || edge.backgroundImage !== "none") throw new Error("Expected a blurred transcript edge");
      return { input: rect(input).width, top: rect(top).bottom - rect(log).top,
        under: rect(log).bottom - rect(input).bottom, gap: rect(input).top - rect(jump).bottom };
    });
    console.log(`CHROME_LAYOUT ${name} ${JSON.stringify(geometry)}`);
    if (geometry.input > 769 || geometry.top <= 0 || Math.abs(geometry.under) > 1 || geometry.gap < -1) throw new Error(`${name}: conversation layout`);
    await page.locator(".jump-end, .cl-conv__jump").first().click();
    await page.waitForFunction(() => {
      const log = document.querySelector(".messages, .cl-conv__viewport");
      return log.scrollHeight - log.clientHeight - log.scrollTop < 2;
    });
    await page.emulateMedia({ contrast: "more" });
    await page.waitForTimeout(350);
    const solid = await page.evaluate(() => {
      const header = document.querySelector(".conversation__head, .cl-window__bar");
      const editor = document.querySelector(".composer__box, .cl-composer__box");
      return getComputedStyle(header).backdropFilter === "none" &&
        getComputedStyle(editor, editor.matches(".cl-composer__box") ? "::before" : null).backdropFilter === "none" &&
        document.querySelector(".cl-conversation-edge").offsetHeight === 0;
    });
    if (!solid) throw new Error(`${name}: increased contrast still has a backdrop`);
    if (errors.length) throw new Error(`${name}: ${errors.join(", ")}`);
    await page.close();
  }
  await session.detach();
}

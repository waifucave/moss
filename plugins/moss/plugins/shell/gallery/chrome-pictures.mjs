// One app and appearance per gallery leg. Both weights use the same mounted conversation,
// scroll offset and clock. The comparison is local to these pages, never a production switch.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { captureCrossing, checkRest, compareMaterials, scrollFilm } from "./material-comparison.mjs";
import { captureAt, layoutOf } from "./capture.mjs";
import { checkBotGlass } from "./bot-glass.mjs";
import { ownsPosition } from "./shard.mjs";
import { inspectIconControls } from "./icon-measures.mjs";

export const art = JSON.parse(readFileSync(new URL("../../../../../packages/plugin-sdk/src/ui/icons/icons.json", import.meta.url), "utf8"));

const baseline = `
  .conversation, .cl-bot-tab {
    --cl-underlap: 0px !important; --cl-edge-display: none !important;
    --cl-control-blur: none !important; --cl-control-cover: 100% !important;
  }
  .conversation[data-floating] > .messages { padding-inline: 22px }
  .conversation[data-floating] > .composer { max-width: none }
  .conversation .composer__box { background:var(--surface) !important; backdrop-filter:none !important }
  .cl-title-tone { display: none !important }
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

// Invert text-sized stripes behind the portrait. Compare the same pixels
// across both shots: the face's own box and the name's capsule. Nothing is
// drawn around them (the owner, 2026-12-21), so the space between is not measured.
async function checkPortrait(page, theme) {
  const areas = () => page.evaluate(() => {
    const capsule = document.querySelector(".conversation__capsule");
    const name = capsule.getBoundingClientRect();
    const pane = document.querySelector(".conversation");
    // The name's capsule is glass since 2026-12-24; nothing else around the portrait is.
    for (const style of [getComputedStyle(pane, "::after"), getComputedStyle(capsule.parentElement, "::before"), getComputedStyle(pane.querySelector(".conversation__who canvas"))]) {
      if (style.backdropFilter !== "none" || style.filter !== "none") throw new Error("Unexpected portrait blur");
    }
    const face = pane.querySelector(".conversation__who canvas").getBoundingClientRect();
    // The face's middle (its round edge lets the page show at the corners) and the capsule's inside.
    return [
      // The canvas is larger than the drawn body (room for its motion): its middle third is always the body.
      // (The bar over it has no ground of its own since 2026-12-24, and the portrait stands in it.)
      { x: Math.round(face.left + face.width / 3), y: Math.round(face.top + face.height / 3), width: Math.round(face.width / 3), height: Math.round(face.height / 3) },
      { x: Math.round(name.left + 8), y: Math.round(name.top + 3), width: Math.round(name.width - 16), height: Math.round(name.height - 6) },
    ].filter((c) => c.width > 0 && c.height > 0);
  });
  const clip = await areas();
  if (clip.length !== 2) throw new Error("The portrait or its name has no area to measure");
  const style = await page.addStyleTag({ content: `
    .messages > * { visibility: hidden }
    .messages { background: repeating-linear-gradient(90deg, black 0 3px, white 3px 6px) }
  ` });
  // The stripes stand for messages that passed under the name. A runner draws without graphics, where a blur lets a share of the sharp page through:
  // MOSS says so to its page there, and the name is drawn plain (window.css). So it is measured as the app draws it on such a machine.
  await page.evaluate(() => document.documentElement.toggleAttribute("data-opaque", true));
  const shot = async () => Promise.all(clip.map(async c => {
    const png = await captureAt(theme + " portrait", areas, () => page.screenshot({ clip: c, animations: "disabled", caret: "hide" }), clip);
    return png.toString("base64");
  }));
  const firsts = await shot();
  await style.evaluate(el => { el.textContent += ".messages { background-position: 3px 0 }"; });
  const seconds = await shot();
  await style.evaluate(el => el.remove());
  await page.evaluate(() => document.documentElement.removeAttribute("data-opaque"));
  let worst = 0;
  for (let k = 0; k < clip.length; k++) {
    const first = firsts[k], second = seconds[k];
    const trace = await page.evaluate(async images => {
    const pixels = await Promise.all(images.map(async data => {
      const img = new Image();
      img.src = `data:image/png;base64,${data}`;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0);
      return ctx.getImageData(0, 0, img.width, img.height).data;
    }));
    return pixels[0].reduce((max, value, i) => Math.max(max, Math.abs(value - pixels[1][i])), 0);
    }, [first, second]);
    worst = Math.max(worst, trace);
  }
  console.log(`CHROME_PORTRAIT ${theme} maximum stripe trace ${worst}/255`);
  if (worst > 8) throw new Error(`${theme}: text shows through the portrait (${worst}/255)`);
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
      return log && log.scrollHeight > 3200 && document.querySelector(".cl-conversation-edge");
    });
    await page.evaluate(async () => { await document.fonts.ready; });
    const log = page.locator(".messages, .cl-conv__viewport").first();
    await log.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await page.waitForTimeout(300);
    await log.evaluate(el => { el.scrollTop = 850; });
    // Scroll at the former gutter with real wheel events in both directions.
    // A clipped, disabled or merely transparent scrollbar must fail here.
    const pane = await log.boundingBox();
    await page.mouse.move(pane.x + pane.width - 6, pane.y + pane.height / 2);
    const positions = [];
    for (const delta of [120, -120]) {
      const start = await log.evaluate(el => el.scrollTop);
      await page.mouse.wheel(0, delta);
      await page.waitForFunction(({ start, delta }) => {
        const el = document.querySelector(".messages, .cl-conv__viewport");
        return (el.scrollTop - start) / delta > .9;
      }, { start, delta });
      positions.push(await log.evaluate(el => {
        const style = getComputedStyle(el);
        if (style.scrollbarWidth !== "none" || el.offsetWidth !== el.clientWidth || style.overflowY !== "auto") {
          throw new Error("Expected a scrolling transcript without a scrollbar or reserved gutter");
        }
        return el.scrollTop;
      }));
    }
    await page.mouse.move(1, 1);
    console.log(`CHROME_WHEEL ${name} 850 -> ${positions.join(" -> ")} no scrollbar or gutter`);
    mkdirSync(join(out, theme), { recursive: true });
    const surfaces = layoutOf(page, ".messages, .cl-conv__viewport, .conversation__head, .cl-window__bar, .conversation__who canvas, .conversation__capsule, .composer__box, .cl-composer__box, [data-crossing]");
    const capture = async (file, source = page, clip) => {
      const take = () => source.screenshot({ path: join(out, theme, file), clip, animations: "disabled", caret: "hide" });
      const bytes = Buffer.isBuffer(source) ? source : source === page ? await captureAt(file, surfaces, take) : await take();
      console.log(`@@BEGIN chrome ${theme}_${file} ${bytes.length} ${createHash("sha256").update(bytes).digest("hex")}`);
      const data = bytes.toString("base64");
      for (let b = 0; b < data.length; b += 3000) console.log(`@@D ${data.slice(b, b + 3000)}`);
      console.log(`@@END chrome ${theme}_${file}`);
      return bytes;
    };
    // The name's own chevron leads to the bot's settings now; the button with the sliders is gone from a conversation's top.
    const required = app === "bot" ? ["search", "microphone", "chevron-right"] : ["folder", "terminal"];
    const seen = await page.evaluate(inspectIconControls, { required, art });
    console.log(`MOSS icons in ${name}: ${seen.join(", ")}`);
    await capture(`chrome--${app}-icons.png`);
    await log.evaluate(el => { el.scrollTop = 850; });
    if (app === "bot") {
      await log.evaluate(el => { el.scrollTop = 0; });
      await page.waitForFunction(() => document.querySelector(".messages").scrollTop === 0);
      await capture("chrome--bot-top.png");
      await page.evaluate(() => {
        const rect = selector => document.querySelector(selector).getBoundingClientRect();
        const bar = rect(".conversation__head");
        const face = rect(".conversation__who canvas");
        const name = rect(".conversation__capsule");
        if (!document.querySelector('.conversation__who canvas[data-mood="done"]') ||
            document.querySelector(".conversation__capsule").textContent !== "Fern") {
          throw new Error("The finished bot must show its mood on the face and only its name in the capsule");
        }
        const first = rect(".messages > :first-child");
        const centre = r => r.left + r.width / 2;
        // The portrait stands free at the top, its name over its foot (the design of 2026-12-24; it hung from a 45px bar).
        if (bar.height !== 68 || face.width !== 64 || Math.abs(centre(face) - centre(bar)) > 1 ||
            Math.abs(face.top - bar.top - 4) > 1 || Math.abs(centre(name) - centre(bar)) > 1 ||
            Math.abs(name.top - face.bottom + 10) > 1 || name.bottom >= first.top || document.querySelector(".conversation__who [data-mood-words]")) {
          throw new Error("The portrait, name and first message must clear one another at the top");
        }
      });
      await log.evaluate(el => { el.scrollTop = 850; });
    }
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
    let crossing;
    for (const weight of ["thin", "ultra-thin"]) {
      await page.evaluate(value => document.dispatchEvent(new CustomEvent("bar-weight", { detail: value })), weight);
      await page.waitForTimeout(400);
      crossing ??= await surfaces();
      await captureAt(name + " " + weight, surfaces, () => capture(`chrome--${app}-${weight}.png`), crossing);
    }
    const geometry = await page.evaluate(app => {
      const log = document.querySelector(".messages, .cl-conv__viewport");
      const input = document.querySelector(".composer__box, .cl-composer__box");
      // MOSS Code's round button to the end is back since 2026-12-22, and it shows here: the transcript is scrolled up.
      if (document.querySelector('.jump-end, #moss-dev-copy-line, .cl-agent-tab[data-place="main"] .cl-agent-tab__status')) {
        throw new Error("The main conversation has a dev strip or composer status line, or MOSS a jump control");
      }
      const top = document.querySelector(".conversation__head, .cl-window__bar");
      const rect = el => el.getBoundingClientRect();
      const bubble = rect(document.querySelector("[data-crossing]"));
      const edge = document.querySelector(app === "bot" ? ".soft-edge--foot" : ".cl-conversation-edge");
      if (bubble.top >= rect(input).top || bubble.bottom <= rect(input).top) throw new Error("Message missed the composer");
      if (rect(top).height !== (app === "bot" ? 68 : 45) || log.scrollTop <= 0) throw new Error("Expected a scrolled conversation under its bar");
      // MOSS dissolves the text before its input. In MOSS Code it runs sharp and the opaque box cuts it (the owner's reference of 2026-12-23).
      const after = getComputedStyle(edge, "::after"), before = getComputedStyle(edge, "::before");
      if (getComputedStyle(edge).backgroundImage !== "none") throw new Error("Expected no paint on the edge itself");
      if (app === "bot" ? !getComputedStyle(edge.lastElementChild).backdropFilter.includes("blur") : after.backdropFilter !== "none" || after.maskImage !== "none" || before.display !== "none") {
        throw new Error(app === "bot" ? "Expected a blurred transcript edge" : "Expected no blur and no fade at the box");
      }
      return { input: rect(input).width, top: rect(top).bottom - rect(log).top, under: rect(log).bottom - rect(edge).bottom };
    }, app);
    console.log(`CHROME_LAYOUT ${name} ${JSON.stringify(geometry)}`);
    if (geometry.input > 769 || geometry.top <= 0 || Math.abs(geometry.under) > 1) throw new Error(`${name}: conversation layout`);
    if (app === "bot") {
      // Done keeps animating even with reduced motion. Hold one live frame
      // for the pixel comparison only, so the stripes are the only change.
      const pauseFaces = paused => page.evaluate(value => {
        document.documentElement.toggleAttribute("data-moss-paused", value);
        document.dispatchEvent(new Event("moss:visibilitychange"));
      }, paused);
      await pauseFaces(true);
      try {
        await checkPortrait(page, theme);
      } finally {
        await pauseFaces(false);
      }
    }
    await log.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await page.waitForFunction(() => {
      const log = document.querySelector(".messages, .cl-conv__viewport");
      return log.scrollHeight - log.clientHeight - log.scrollTop < 2;
    });
    if (app === "bot") {
      // Several lines in MOSS's box: it grows with its text to the same bound as MOSS Code's, then empties again.
      const type = text => page.evaluate(value => {
        const el = document.querySelector(".composer__box textarea");
        Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set.call(el, value);
        el.dispatchEvent(new Event("input", { bubbles: true }));
      }, text);
      await type("Can we keep the notes and photos together?\nA photograph from the same spot every week makes it easy to compare changes,\nand the calendar can show the next watering day.");
      await page.waitForTimeout(400);
      await capture("chrome--bot-grown.png");
      await type("");
      await page.waitForTimeout(300);
    }
    await page.emulateMedia({ contrast: "more" });
    await page.waitForTimeout(350);
    const solid = await page.evaluate(() => {
      const header = document.querySelector(".conversation__head, .cl-window__bar");
      const editor = document.querySelector(".composer__box, .cl-composer__box");
      const capsule = document.querySelector(".conversation__capsule");
      return (!capsule || (getComputedStyle(capsule).backdropFilter === "none" &&
          getComputedStyle(header.parentElement, "::after").backdropFilter === "none")) &&
        getComputedStyle(header).backdropFilter === "none" &&
        getComputedStyle(header.previousElementSibling).display === "none" &&
        getComputedStyle(editor, editor.matches(".cl-composer__box") ? "::before" : null).backdropFilter === "none" &&
        document.querySelector(".cl-conversation-edge").offsetHeight === 0;
    });
    if (!solid) throw new Error(`${name}: increased contrast still has a backdrop`);
    await page.emulateMedia({ colorScheme: theme, contrast: "no-preference" });
    // The solid layout reserves less room under the log. Return to its end before measuring rest.
    await page.waitForTimeout(100);
    await log.evaluate(el => { el.scrollTop = 0; });
    await page.waitForTimeout(100);
    await log.evaluate(el => { el.scrollTop = el.scrollHeight; });
    for (const check of [
      ...(app === "bot" ? [] : [() => checkRest(page, name)]),
      () => captureCrossing(page, app, capture),
      // MOSS's own glass has its own check; the comparison of bars and weights is MOSS Code's.
      ...(app === "bot" ? [() => checkBotGlass(page, name)] : [() => compareMaterials(browser, page, app, theme, capture)]),
      () => scrollFilm(browser, site, out, app, theme, capture),
    ]) {
      // Keep every piece of evidence even if one of the comparisons fails.
      try { await check(); } catch (error) { errors.push(error.stack ?? String(error)); }
    }
    await page.close();
    if (errors.length) throw new Error(`${name}: ${errors.join(", ")}`);
  }
  await session.detach();
}

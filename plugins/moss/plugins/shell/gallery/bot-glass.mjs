// MOSS's conversation as it is since the design of 2026-12-24 (apps/moss/mock/DESIGN.md, "The soft edges"): the portrait stands free over the page, its name,
// the round buttons and the message box are glass, and what scrolls under them goes soft and pale towards the window's edge. Read off the finished pixels:
// letter-sized stripes in place of the messages are sharp in the middle of the page, fade step by step at both ends, and can't be read through any glass.
// (Until then a bar with a blur of its own lay at the top and one blurred band under the box; `compareMaterials` measured those.)

import { captureAt } from "./capture.mjs";

const settled = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

/** Red of each device pixel around the points, `radius` CSS pixels to both sides, in one finished picture. */
async function rows(page, points, take) {
  const data = (await take()).toString("base64");
  return page.evaluate(async ({ data, points }) => {
    const img = new Image();
    img.src = "data:image/png;base64," + data;
    await img.decode();
    const canvas = document.createElement("canvas"), scale = img.width / innerWidth;
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    return points.map(({ x, y, radius = 12 }) => {
      const d = ctx.getImageData(Math.round((x - radius) * scale), Math.round(y * scale), Math.round(radius * 2 * scale), 1).data;
      return Array.from({ length: d.length / 4 }, (_, i) => [d[i * 4], d[i * 4 + 2]]);
    });
  }, { data, points });
}
const range = (row) => { const red = row.map(([r]) => r); return Math.max(...red) - Math.min(...red); };

export async function checkBotGlass(page, name) {
  await page.evaluate(() => { document.querySelector(".messages").scrollTop = 850; });
  const sheet = await page.addStyleTag({ content: "/* What passes under the glass */" });
  const paint = (css) => sheet.evaluate(async (el, text) => { el.textContent = text; await new Promise((r) => setTimeout(r, 350)); }, `
    .messages > *, .jump, .composer__box > *, .conversation__capsule > *, .conversation__actions svg { visibility: hidden !important }
    .conversation[data-floating] > .messages { background: ${css} !important }`);
  try {
    const measure = () => page.evaluate(() => {
      const rect = (s) => document.querySelector(s).getBoundingClientRect();
      const pane = rect(".messages"), box = rect(".composer__box"), capsule = rect(".conversation__capsule"), round = rect(".conversation__actions .round-button");
      const edges = [".soft-edge--top", ".soft-edge--foot"].map((s) => {
        const el = document.querySelector(s), r = el.getBoundingClientRect();
        const layers = [...el.children].map((i) => getComputedStyle(i));
        if (getComputedStyle(el).pointerEvents !== "none" || layers.length !== 2 || !layers.every((l) => l.backdropFilter.includes("blur(") && l.maskImage.includes("linear-gradient"))) throw new Error("Missing soft edge " + s);
        if (Math.abs(r.left - pane.left) > 0.5 || Math.abs(r.right - pane.right) > 0.5) throw new Error("The soft edge doesn't reach both sides: " + s);
        return { top: r.top, bottom: r.bottom };
      });
      if (Math.abs(edges[0].top - pane.top) > 0.5 || Math.abs(edges[1].bottom - pane.bottom) > 1) throw new Error("A soft edge stands off the window's");
      if (box.left - pane.left < 60) throw new Error("No clear page beside the message box to read");
      const middle = (r) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
      return { edges, side: pane.left + (box.left - pane.left) / 2, middle: (edges[0].bottom + edges[1].top) / 2,
        glass: [middle(box), { ...middle(capsule), radius: Math.min(12, capsule.width / 2 - 14) }, { ...middle(round), radius: Math.min(12, round.width / 2 - 8) }] };
    });
    await paint("repeating-linear-gradient(90deg, black 0 3px, white 3px 6px)");
    await page.evaluate(settled);
    const at = await measure();
    const take = () => captureAt(name + " glass", measure, () => page.screenshot({ caret: "hide", animations: "disabled" }), at);
    const ramp = ({ top, bottom }, down) => Array.from({ length: 12 }, (_, i) => ({ x: at.side, y: down ? top + 2 + (i * (bottom - top - 4)) / 11 : bottom - 2 - (i * (bottom - top - 4)) / 11 })).reverse();
    const heads = ramp(at.edges[0], true), feet = ramp(at.edges[1], false);
    const read = (await rows(page, [{ x: at.side, y: at.middle }, ...heads, ...feet, ...at.glass], take)).map(range);
    const seen = { middle: read[0], top: read.slice(1, 13), foot: read.slice(13, 25), glass: read.slice(25) };
    console.log(`BOT_GLASS ${name} box/name/button ${JSON.stringify(seen)}`);
    if (seen.middle < 240) throw new Error("The page itself must be sharp: " + seen.middle);
    for (const [end, steps] of [["top", seen.top], ["foot", seen.foot]]) {
      if (steps[0] < 200) throw new Error(`The ${end} begins to fade too early: ${steps}`);
      if (steps.at(-1) > 20) throw new Error(`Letters reach the window's ${end}: ${steps}`);
      if (steps.some((v, i) => i > 0 && (v > steps[i - 1] + 8 || steps[i - 1] - v > 110))) throw new Error(`Expected a gradual fade at the ${end}: ${steps}`);
    }
    if (Math.max(...seen.glass) > 8) throw new Error("Letters can be read through the glass (box, name, button): " + seen.glass);
    // The glass still says what lies under it: two colours side by side stay two, their line softened.
    await paint(`linear-gradient(90deg, #ed5841 ${at.glass[0].x}px, #4466cf ${at.glass[0].x}px) fixed`);
    const [box] = await rows(page, [{ ...at.glass[0], radius: 64 }], take);
    const tone = (i) => box[i][0] - box[i][1], n = box.length;
    const colour = { far: Math.abs(tone(4) - tone(n - 5)), near: Math.abs(tone(Math.floor(n / 2 - n / 32)) - tone(Math.floor(n / 2 + n / 32))) };
    console.log(`BOT_GLASS_COLOUR ${name} ${JSON.stringify(colour)}`);
    if (colour.far < 6 || colour.near > colour.far / 2) throw new Error("Expected two colours with a soft line through the message box: " + JSON.stringify(colour));
  } finally {
    await sheet.evaluate((el) => el.remove());
  }
  // At either end of the conversation there is nothing to soften.
  for (const [end, y] of [["top", 0], ["foot", 1e6]]) {
    const gone = await page.evaluate(async ({ end, y }) => {
      const log = document.querySelector(".messages");
      log.scrollTop = y;
      await new Promise((r) => setTimeout(r, 200));
      return getComputedStyle(document.querySelector(`.soft-edge--${end}`)).display === "none";
    }, { end, y });
    if (!gone) throw new Error(`The ${end}'s soft edge stays at the ${end === "top" ? "start" : "end"} of the conversation`);
  }
}

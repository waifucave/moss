import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { captureAt, layoutOf } from "./capture.mjs";

// These comparisons intentionally change paint between samples. Keep
// their measurement points, including the swatches under the glass, fixed.
const surfacesOf = page => layoutOf(page, '.messages, .cl-conv__viewport, .cl-conv__column, .garden-palette, [data-moss-material], .cl-conversation-edge, .cl-composer__spacer, .list');

// Chromium on the gallery runner has no desktop material. Supply one simulated
// backing behind the window. The two samples in the log scroll with its rows.
const wallpaper = `
  html, body { background: transparent !important }
  body::before {
    content: ""; position: fixed; inset: -60px; z-index: -1;
    background:
      radial-gradient(ellipse at 2% 2%, #fe6e52 0 17%, transparent 32%),
      radial-gradient(ellipse at 22% 56%, #4fdab5 0 10%, transparent 30%),
      linear-gradient(137deg,#ffb93d 22%,#2778ee 37%,#9654dd 51%,#e86c9a 67%);
    filter: blur(28px);
  }
  body::after {
    content: ""; position: fixed; inset: 0; z-index: -1;
    background: light-dark(rgb(255 255 255 / 62%), rgb(14 14 14 / 53%));
  }
  .garden-palette {
    flex: none; width: min(440px, 85%); height: 108px; border-radius: 16px;
    background: linear-gradient(106deg, #ed5841 0 24%, #ffbd51 24% 48%, #20b99a 48% 74%, #4466cf 74%);
  }
`;

// Both treatments use the same material. Only this gallery changes its inputs.
const vivid = `
  :root { --cl-side-cover: 55%; --cl-bar-colour: 16; --cl-input-colour: 1.8 }
  .conversation, .cl-window { --cl-control-weight: 52% !important; }
`;

function placeSamples() {
  const box = el => el.getBoundingClientRect();
  const bar = document.querySelector('[data-moss-material="bar"]');
  const composer = document.querySelector('[data-moss-material="composer"]');
  // MOSS's strip of bots is a plain ground, not the window's material.
  const side = document.querySelector('[data-moss-material="sidebar"], .list');
  if (!side?.closest("[data-translucent]")) throw new Error("Missing window material");
  const log = document.querySelector(".messages, .cl-conv__viewport");
  log.scrollTop = 850;
  const rows = [...log.querySelectorAll(".messages .bubble-row, .cl-conv__column > .cl-conv__unit")];
  const sample = before => {
    const el = document.createElement("div");
    el.className = "garden-palette";
    before.before(el);
    return el;
  };
  const top = sample(rows[12]);
  // Show the lower part of the first swatch, and the upper part of the
  // second. Fit whole intervening messages at either app's line height.
  const span = box(composer).top - box(bar).bottom + 30;
  const last = rows.slice(13).filter(row => box(row).top - box(top).top < span).at(-1);
  const bottom = sample(last);
  bottom.style.alignSelf = "flex-end";
  bottom.style.height = "156px";
  top.style.height = (box(top).height + span - (box(bottom).top - box(top).top)) + "px";
  log.scrollTop += box(top).top - box(bar).bottom + 68;
}

function checkSamples() {
  const rect = el => el.getBoundingClientRect();
  const [first, last] = document.querySelectorAll(".garden-palette");
  const bar = document.querySelector('[data-moss-material="bar"]');
  const editor = document.querySelector('[data-moss-material="composer"]');
  const ground = getComputedStyle(editor, editor.matches(".cl-composer__box") ? "::before" : null);
  const filters = [getComputedStyle(bar).backdropFilter, ground.backdropFilter];
  if (editor.closest("[data-dock-clear]") || getComputedStyle(document.querySelector(".cl-conversation-edge")).visibility !== "visible") {
    throw new Error("Missing edge while scrolling through the transcript");
  }
  // MOSS Code's box is opaque; its bar, and both in MOSS, are glass.
  const opaque = editor.matches(".cl-composer__box");
  if (opaque && filters[1] !== "none") throw new Error("The box must not sample what is behind it: " + filters[1]);
  if (!filters.slice(0, opaque ? 1 : 2).every(f => f.includes("blur(") && f.includes("saturate("))) throw new Error("Missing material " + filters);
  if (rect(first).top >= rect(bar).top || rect(first).bottom <= rect(bar).bottom ||
      rect(last).top >= rect(editor).top || rect(last).bottom <= rect(editor).top) throw new Error("Palette missed the glass");
  const point = (swatch, y) => [rect(swatch).left + rect(swatch).width * .14, y];
  return { scroll: document.querySelector(".messages, .cl-conv__viewport").scrollTop, filters,
    points: [point(first, rect(bar).bottom - 18), point(last, rect(editor).top + 9),
      // At the sidebar's margin: MOSS Code's is glass over its whole height, MOSS's strip of bots one plain ground.
      [rect(document.querySelector('[data-moss-material="sidebar"], .list')).left + 6, 420]] };
}

// Read the finished pixels over the coral swatches and at the sidebar margin.
// Use a small median patch so an icon or a single glyph can't pass the check.
async function readPatches({ data, points, brightness, redBlue }) {
  const img = new Image();
  img.src = "data:image/png;base64," + data;
  await img.decode();
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const scale = img.width / innerWidth;
  return points.map(([x, y]) => {
    ctx.drawImage(img, Math.round(x * scale) - 5, Math.round(y * scale) - 5, 11, 11, 0, 0, 11, 11);
    const pixels = ctx.getImageData(0, 0, 11, 11).data;
    const values = [];
    for (let i = 0; i < pixels.length; i += 4) {
      const rgb = pixels.subarray(i, i + 3);
      if (redBlue) values.push(rgb[0] - rgb[2]);
      else values.push(brightness ? Math.round((rgb[0] + rgb[1] + rgb[2]) / 3) : Math.max(...rgb) - Math.min(...rgb));
    }
    return values.sort((a, b) => a - b)[60];
  });
}

// How far the words stand inside the input's edges: 16 in MOSS Code (a column of 736 under a box of 768); MOSS's bubbles share the box's edges.
const inset = name => name.startsWith("code") ? 16 : 0;
// MOSS Code's sidebar is glass with a ground of its own (#ECECEC, #262626) at 61%: over the plain page behind it here it rests at these.
// MOSS's three surfaces rest at one tone.
const SIDEBAR_GROUND = { "code-light": 244, "code-dark": 32 };
// And its input, opaque: the reference's own greys (#FFFFFF, #303030).
const INPUT_GROUND = { "code-light": 255, "code-dark": 48 };

// MOSS Code's box (the owner's reference of 2026-12-23): letter-sized stripes run sharp down to its upper edge and are cut there. Nothing of them
// shows in the box, through its rim, beside its lower half or under it. Its shadow falls in light only and is no stronger than it is meant to be.
async function checkCutEdge(page, name) {
  const pattern = await page.addStyleTag({ content: `
    .cl-conv__viewport { background: repeating-linear-gradient(90deg, black 0 3px, white 3px 6px) }
    .cl-conv__column > *, .cl-conv__jump { visibility: hidden !important }
  ` });
  const control = await page.addStyleTag({ content: "/* Cut edge */" });
  try {
    const surfaces = surfacesOf(page);
    const original = await surfaces();
    const area = await page.evaluate(inset => {
      const field = document.querySelector(".cl-composer__box"), r = field.getBoundingClientRect();
      const log = document.querySelector(".cl-conv__viewport"), pane = log.getBoundingClientRect();
      const edge = document.querySelector(".cl-conversation-edge").getBoundingClientRect();
      if (Math.abs(edge.left - pane.left) > .5 || Math.abs(edge.right - pane.right) > .5 || Math.abs(edge.bottom - innerHeight) > 1) throw new Error("The ground under the box misses the pane");
      const column = log.querySelector(".cl-conv__column"), style = getComputedStyle(column);
      const left = column.getBoundingClientRect().left + parseFloat(style.paddingLeft);
      const right = left + column.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      if (Math.abs(left - r.left - inset) > 1 || Math.abs(right - r.right + inset) > 1) throw new Error(`Transcript ${left}–${right}, input ${r.left}–${r.right}`);
      const x = Math.ceil(pane.left), y = Math.floor(r.top) - 60, s = document.querySelector(".cl-composer__under > .cl-composer__spacer")?.getBoundingClientRect();
      return { clip: { x, y, width: Math.floor(pane.right) - x, height: innerHeight - y }, left: r.left - x, top: r.top - y, width: r.width, bottom: r.bottom - y,
        clear: s !== undefined && s.width > 40 ? s.left + s.width / 2 - x : undefined };
    }, inset(name));
    const shot = async css => {
      await control.evaluate(async (el, text) => {
        el.textContent = text;
        await document.fonts.ready;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      }, css);
      const png = await captureAt(name + " input edge", surfaces, () => page.screenshot({ clip: area.clip, caret: "hide" }), original);
      return png.toString("base64");
    };
    const finished = await shot(""), flat = await shot(".cl-composer__box { box-shadow: none !important }");
    const seen = await page.evaluate(async ({ area: a, shots }) => {
      const [done, flat] = await Promise.all(shots.map(async data => {
        const img = new Image();
        img.src = "data:image/png;base64," + data;
        await img.decode();
        const canvas = document.createElement("canvas");
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0);
        return ctx.getImageData(0, 0, img.width, img.height);
      }));
      const scale = done.width / a.clip.width, centre = a.left + a.width / 2;
      const values = (image, row, column, radius) => {
        const y = Math.floor(row * scale), out = [];
        for (let x = Math.round((column - radius) * scale); x < Math.round((column + radius) * scale); x++) out.push(image.data[(y * image.width + x) * 4]);
        return out;
      };
      const range = (row, column = centre, radius = 12) => { const v = values(done, row, column, radius); return Math.max(...v) - Math.min(...v); };
      const under = [a.bottom + 3, (a.bottom + a.clip.height) / 2, a.clip.height - 2];
      const sides = [a.left - 7, a.left + a.width + 7];
      return {
        above: Array.from({ length: 15 }, (_, i) => range(a.top - 58 + i * 4)),
        inside: [a.top + 3, (a.top + a.bottom) / 2, a.bottom - 3, a.bottom - .5].map(y => range(y)),
        under: under.map(y => range(y, a.clear)),
        beside: sides.flatMap(x => [a.top + 24, a.bottom - 2, a.clip.height - 4].map(y => range(y, x, 5))),
        shadow: [a.bottom + 1, a.bottom + 26].map(y => Math.max(...values(flat, y, a.clear ?? centre, 12)) - Math.max(...values(done, y, a.clear ?? centre, 12))),
      };
    }, { area, shots: [finished, flat] });
    console.log(`MATERIAL_CUT ${name} ${JSON.stringify(seen)}`);
    if (seen.above.some(v => v < 200)) throw new Error("The text must stay sharp down to the box: " + seen.above);
    if (Math.max(...seen.inside, ...seen.under) > 1) throw new Error("The text shows in the box or under it: " + JSON.stringify(seen));
    // Beside the box its own soft shadow lies on the plain ground: a slope of a few levels over ten pixels, never a stripe.
    if (Math.max(...seen.beside) > 8) throw new Error("The text shows beside the box: " + seen.beside);
    const light = name.startsWith("code-light");
    if (light ? seen.shadow[0] < 5 || seen.shadow[0] > 14 || seen.shadow[1] > 1 : Math.max(...seen.shadow.map(Math.abs)) > 0) throw new Error("The box's shadow: " + seen.shadow);
  } finally {
    await control.evaluate(el => el.remove());
    await pattern.evaluate(el => el.remove());
  }
}

// Compare the raw log, the full-width backing, and the finished field.
// Stripes must blur in both gutters. The second coat must stop exactly
// at the rounded input, including at the four corners and lower rim.
async function checkInputEdges(page, name) {
  if (name.startsWith("code")) return checkCutEdge(page, name);
  const pattern = await page.addStyleTag({ content: `
    .messages, .cl-conv__viewport { background: repeating-linear-gradient(90deg, black 0 3px, white 3px 6px) }
    .messages > *, .cl-conv__column > * { visibility: hidden !important }
    /* The round button to the end stands on the edge, in the middle, where the fade is read. */
    .cl-conv__jump { visibility: hidden !important }
  ` });
  const control = await page.addStyleTag({ content: "/* Edge comparison */" });
  try {
    const surfaces = surfacesOf(page);
    const original = await surfaces();
    const area = await page.evaluate(inset => {
      const field = document.querySelector('[data-moss-material="composer"]');
      const r = field.getBoundingClientRect();
      const paint = document.querySelector(".cl-conversation-edge");
      const edge = paint.getBoundingClientRect();
      const glass = getComputedStyle(paint);
      for (const layer of ["::before", "::after"]) {
        const sample = getComputedStyle(paint, layer);
        if (!sample.backdropFilter.includes("blur(") || !sample.maskImage.includes("linear-gradient") ||
            sample.pointerEvents !== "none") throw new Error("Missing soft edge " + layer);
      }
      const log = document.querySelector(".messages, .cl-conv__viewport");
      const column = log.querySelector(".cl-conv__column") ?? log;
      const style = getComputedStyle(column);
      const left = column.getBoundingClientRect().left + parseFloat(style.paddingLeft);
      const right = left + column.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const pane = log.getBoundingClientRect();
      for (const k of ["left", "right"]) {
        if (Math.abs(edge[k] - pane[k]) > .5) throw new Error("Blur missed pane " + k);
      }
      if (Math.abs(edge.top - (r.top - 46)) > .5 || Math.abs(edge.bottom - innerHeight) > 1 ||
          edge.bottom <= r.bottom || glass.visibility !== "visible" || glass.pointerEvents !== "none" ||
          !getComputedStyle(paint, "::after").backgroundImage.includes("linear-gradient")) {
        throw new Error("Expected one continuous soft edge through the footer");
      }
      if (Math.abs(left - r.left - inset) > 1 || Math.abs(right - r.right + inset) > 1) {
        throw new Error(`Transcript ${left}–${right}, input ${r.left}–${r.right}`);
      }
      if (Math.abs(pane.bottom - edge.bottom) > 1) {
        throw new Error("The transcript must reach the bottom of the footer");
      }
      const x = Math.ceil(pane.left), y = Math.floor(edge.top) - 4;
      return { clip: { x, y, width: Math.floor(pane.right) - x, height: innerHeight - y },
        // A place in the row under the input with nothing written on it.
        clear: (s => s && s.width > 40 ? s.left + s.width / 2 - x : undefined)(document.querySelector(".cl-composer__under > .cl-composer__spacer")?.getBoundingClientRect()),
        left: r.left - x, start: edge.top - y, top: r.top - y, width: r.width, bottom: r.bottom - y,
        radius: parseFloat(getComputedStyle(field).borderTopLeftRadius) };
    }, inset(name));
    const shot = async css => {
      await control.evaluate(async (el, text) => {
        el.textContent = text;
        // Let the footer's ResizeObserver place its labels before capture.
        await document.fonts.ready;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      }, css);
      const png = await captureAt(name + " input edge", surfaces, () => page.screenshot({ clip: area.clip, caret: "hide" }), original);
      return png.toString("base64");
    };
    const blank = await shot(".messages, .cl-conv__viewport { background: var(--cl-glass-plane) !important }");
    const normal = await shot("");
    // Change only paint. Hiding the field can move focus and change how
    // adjacent controls are rendered between the two pictures.
    const noInput = `
      [data-moss-material="composer"], [data-moss-material="composer"]::before {
        background: none !important;
        backdrop-filter: none !important;
      }
    `;
    const backing = await shot(noInput);
    const bare = await shot(noInput + ".cl-conversation-edge { visibility: hidden !important }");
    const broad = await shot(noInput + `
      .messages, .cl-conv__viewport {
        background: repeating-linear-gradient(90deg, black 0 24px, white 24px 48px) !important;
      }
    `);
    const diff = await page.evaluate(async ({ area: a, shots }) => {
      const images = await Promise.all(shots.map(async data => {
        const img = new Image();
        img.src = "data:image/png;base64," + data;
        await img.decode();
        const canvas = document.createElement("canvas");
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0);
        return ctx.getImageData(0, 0, img.width, img.height);
      }));
      const [raw, base, finished, blank, broad] = images;
      const scale = raw.width / a.clip.width;
      const centre = a.left + a.width / 2;
      const range = (image, row, column = centre, radius = 12) => {
        const y = Math.floor(row * scale);
        const first = Math.round((column - radius) * scale);
        const last = Math.round((column + radius) * scale);
        if (first < 0 || last > image.width) throw new Error("Stripe sample outside pane");
        const values = [];
        for (let x = first; x < last; x++) values.push(image.data[(y * image.width + x) * 4]);
        return Math.max(...values) - Math.min(...values);
      };
      // A translucent wash dims both patterns equally. A soft scroll edge
      // loses the letter-sized strokes before it loses the wider shapes.
      const ramp = Array.from({ length: 23 }, (_, j) => {
        const y = a.start + j * 2;
        return [range(base, y), range(broad, y, centre, 40)];
      });
      const rim = range(finished, Math.round(a.bottom) - .5);
      const middle = (a.top + a.bottom) / 2, lower = (a.bottom + a.clip.height) / 2;
      const traces = [a.top + 3, middle, a.bottom - 3, a.bottom + 3, lower, a.clip.height - 2].map(row => ({
        before: range(raw, row, row > a.bottom ? a.clear : undefined), after: range(finished, row, row > a.bottom ? a.clear : undefined),
      }));
      const gutters = [a.left - 7, a.left + a.width + 7].flatMap(x => [middle, lower].map(y => ({
        before: range(raw, y, x, 5), after: range(finished, y, x, 5),
      })));
      const corners = [0, 0, 0, 0];
      const covered = [0, 0, 0, 0];
      const incoming = [0, 0];
      const edges = [0, 0], seams = [0, 0];
      let footer = 0, above = 0;
      for (let y = 0; y < raw.height; y++) for (let x = 0; x < raw.width; x++) {
        const dx = (x + .5) / scale - centre;
        const py = (y + .5) / scale;
        const i = (y * raw.width + x) * 4;
        const side = dx < 0 ? 0 : 1;
        const fromX = a.width / 2 - Math.abs(dx);
        const fromY = Math.min(py - a.top, a.bottom - py);
        let change = 0;
        for (let c = i; c < i + 3; c++) {
          change = Math.max(change, Math.abs(finished.data[c] - base.data[c]));
          if (py < a.start - 1) above = Math.max(above, Math.abs(finished.data[c] - raw.data[c]));
          // In an empty footer, crossing either former side of the square
          // must leave the colour unchanged. Compare 3px inside and outside.
          if (py > a.bottom + 1 && Math.abs(fromX) < .5) {
            const offset = Math.round(3 * scale) * 4;
            seams[side] = Math.max(seams[side], Math.abs(blank.data[c + offset] - blank.data[c - offset]));
          }
        }
        if (fromX < -1) edges[side] = Math.max(edges[side], change);
        if (py > a.bottom + 1) footer = Math.max(footer, change);
        if (fromX > 0 && fromY > 0 && fromX < a.radius && fromY < a.radius &&
            Math.hypot(a.radius - fromX, a.radius - fromY) > a.radius + 1) {
          const k = side + (py > middle ? 2 : 0);
          covered[k]++;
          if (k < 2 && Math.abs(raw.data[i] - base.data[i]) > 100) incoming[side]++;
          corners[k] = Math.max(corners[k], change);
        }
      }
      return { edges, seams, corners, covered, incoming, footer, rim, above, traces, gutters, ramp };
    }, { area, shots: [bare, backing, normal, blank, broad] });
    console.log(`MATERIAL_EDGES ${name} ${JSON.stringify(diff)}`);
    const fine = diff.ramp.map(([v]) => v);
    const largestStep = Math.max(...fine.slice(1).map((v, i) => Math.abs(v - fine[i])));
    console.log(`MATERIAL_RAMP ${name} fine/wide every 2px ${JSON.stringify(diff.ramp)} max step ${largestStep}`);
    if (fine[0] < 240 || fine[10] < 70 || fine[10] > 215 || diff.ramp[10][1] - fine[10] < 30 ||
        fine.at(-1) > 20 || largestStep > 50) throw new Error("Expected progressive diffusion before the input");
    if (diff.rim > 1) throw new Error("Transcript shows through the bottom border " + diff.rim);
    if (diff.traces.some(({before, after}) => before < 200 || after > 8)) {
      throw new Error("Input stripes " + JSON.stringify(diff.traces));
    }
    if (diff.incoming.some(n => !n)) throw new Error("Missing transcript behind the top curve " + JSON.stringify(diff));
    if (diff.covered.some(n => n < 20)) throw new Error("Missing corner samples " + JSON.stringify(diff));
    if (diff.gutters.some(({before, after}) => before < 200 || after > before / 4)) {
      throw new Error("Expected continuous blur on both sides of the field and footer " + JSON.stringify(diff));
    }
    if (Math.max(...diff.edges, ...diff.seams, ...diff.corners, diff.footer, diff.above) > 1) {
      throw new Error("Composer spill " + JSON.stringify(diff));
    }
  } finally {
    await control.evaluate(el => el.remove());
    await pattern.evaluate(el => el.remove());
  }
}

// Hold a normal paragraph with its last line running behind the field,
// the previous line partway through the fade, and the rest still crisp.
export async function captureCrossing(page, app, capture) {
  const reply = page.locator(".cl-conv-md").filter({ hasText: "A small list at the back would work." }).first();
  await reply.scrollIntoViewIfNeeded();
  await reply.evaluate(async node => {
    const log = node.closest(".messages, .cl-conv__viewport");
    const box = document.querySelector('[data-moss-material="composer"]').getBoundingClientRect();
    const line = document.createRange();
    line.selectNodeContents(node.querySelector("p") ?? node);
    const last = Array.from(line.getClientRects()).at(-1);
    log.scrollTop += (last.top + last.bottom) / 2 - box.top - 1;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const read = () => reply.evaluate((node, inset) => {
    const log = node.closest(".messages, .cl-conv__viewport");
    const box = document.querySelector('[data-moss-material="composer"]').getBoundingClientRect();
    const r = node.getBoundingClientRect();
    if (r.top >= box.top || r.bottom <= box.top || Math.abs(r.left - box.left - inset) > 1) {
      throw new Error("Missing left-aligned reply at the input");
    }
    const pane = log.getBoundingClientRect();
    const y = Math.floor(box.top) - 132;
    return { row: [r.left, r.top, r.bottom], top: box.top, clip: { x: Math.ceil(pane.left), y, width: Math.floor(pane.width), height: innerHeight - y } };
  }, inset(app));
  await captureAt(app + " crossing", read, ({ clip }) => capture(`material--${app}-curve.png`, page, clip));
}

// A transparent tint alone preserves the sharp step between two colours.
// Frost should retain the two fields but spread their transition over more
// than the eight pixels immediately around the step.
async function colourTransition(page, name) {
  const samples = page.locator(".garden-palette");
  await samples.evaluateAll(panels => {
    for (const panel of panels) panel.style.background = "linear-gradient(to right, #ed5841 50%, #4466cf 50%)";
  });
  const read = () => samples.evaluateAll(panels => {
    const surfaces = ["bar", "composer"];
    return panels.flatMap((panel, i) => {
      const r = panel.getBoundingClientRect();
      const f = document.querySelector(`[data-moss-material="${surfaces[i]}"]`).getBoundingClientRect();
      return [-60, -4, 4, 60].map(dx => [r.left + r.width / 2 + dx, f.top + f.height / 2]);
    });
  });
  try {
    const points = await read();
    const data = (await captureAt(name + " colour", read, () => page.screenshot({ caret: "hide" }), points)).toString("base64");
    const levels = await page.evaluate(readPatches, { data, points, redBlue: true });
    const steps = [0, 4].map(i => ({
      near: Math.abs(levels[i + 1] - levels[i + 2]), far: Math.abs(levels[i] - levels[i + 3]),
    }));
    console.log(`MATERIAL_DIFFUSION ${name} bar/input ${JSON.stringify(steps)}`);
    return steps;
  } finally {
    await samples.evaluateAll(panels => panels.forEach(panel => panel.style.removeProperty("background")));
  }
}

// Render the former 96% title over the same moving log. Keep the input
// and sidebar fixed, and compare the real pixels under the title.
async function compareTitle(page, board, app, theme, capture, current, colour, layout) {
  const surfaces = surfacesOf(page);
  const titleShot = options => captureAt(app + " title", surfaces, () => page.screenshot(options), layout);
  // MOSS Code's bar is one blur under one tint: what passes beneath is a soft patch at about a seventh of its strength. MOSS's has a
  // second layer that takes nearly all of it away.
  const frosted = app === "code";
  const box = await page.evaluate(frosted => {
    const title = document.querySelector('[data-moss-material="bar"]');
    const input = document.querySelector('[data-moss-material="composer"]');
    const style = getComputedStyle(title);
    if (!style.backdropFilter.includes(frosted ? "blur(20px)" : "blur(38px)")) throw new Error("Missing wide title blur over the moving log");
    const tone = title.previousElementSibling;
    if (frosted) {
      if (tone?.matches(".cl-title-tone") && getComputedStyle(tone).display !== "none") throw new Error("A second layer lies under the frosted bar");
    } else if (!tone?.matches('.cl-title-tone[aria-hidden="true"]') || getComputedStyle(tone).pointerEvents !== "none" ||
        getComputedStyle(tone).backdropFilter === "none") throw new Error("Missing non-interactive title backing");
    if (!frosted) for (const edge of ["left", "right", "top", "bottom"]) {
      if (Math.abs(tone.getBoundingClientRect()[edge] - title.getBoundingClientRect()[edge]) > .5) {
        throw new Error("Title backing missed its " + edge + " edge");
      }
    }
    const ctx = document.createElement("canvas").getContext("2d");
    const opacity = paint => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = paint.backgroundColor;
      ctx.fillRect(0, 0, 1, 1);
      return ctx.getImageData(0, 0, 1, 1).data[3] / 255;
    };
    const alpha = opacity(style);
    const weight = opacity(getComputedStyle(input, input.matches(".cl-composer__box") ? "::before" : null));
    const r = title.getBoundingClientRect();
    const palette = document.querySelector(".garden-palette").getBoundingClientRect();
    return { alpha, weight, left: r.left, width: r.width, bottom: r.bottom, x: palette.x + palette.width * .14 };
  }, frosted);
  const old = await page.addStyleTag({ content: `
    .conversation, .cl-window { --cl-bar-cover: 96% !important }
    .cl-title-tone { display: none !important }
    [data-moss-material="bar"] { backdrop-filter: contrast(.18) saturate(1.4) blur(26px) !important }
  ` });
  const previous = await titleShot({ animations: "disabled", caret: "hide" });
  await old.evaluate(el => el.remove());
  const [before] = await page.evaluate(readPatches, { data: previous.toString("base64"), points: [[box.x, box.bottom - 18]] });
  const width = Math.ceil(box.width);
  await board.setViewportSize({ width: width + 40, height: 370 });
  await board.setContent(`<!doctype html><meta name="color-scheme" content="light dark"><style>
    body { margin: 0 20px; font: 16px system-ui; background: light-dark(#ececee,#101011) }
    header { display: flex; justify-content: space-between; align-items: center; height: 48px }
    div { overflow: hidden; width: ${width}px; height: 126px; border-radius: 12px }
    img { display: block; width: ${page.viewportSize().width}px; margin-left: -${box.left}px }
  </style>` + [previous, current].map((png, i) => `<header><b>${i ? "Now · 85% tint" : "Before · 96% tint"}</b>
    <span>${app === "bot" ? "MOSS" : "MOSS Code"} · ${theme}</span></header>
    <div><img src="data:image/png;base64,${png.toString("base64")}"></div>`).join(""));
  await board.evaluate(() => Promise.all(Array.from(document.images, img => img.decode())));
  await capture(`material--${app}-bars.png`, board);

  // The ink and the blank part pass under the bar in exactly the same place.
  // Read the same row as MOSS's eight-level acceptance check and the centre.
  const swatch = page.locator(".garden-palette").first();
  const levels = [];
  try {
    for (const tone of ["black", "white"]) {
      await swatch.evaluate((el, value) => { el.style.background = value; }, tone);
      const data = (await titleShot({ caret: "hide" })).toString("base64");
      levels.push(await page.evaluate(readPatches, { data, brightness: true,
        points: [[box.x, box.bottom - 6], [box.x, box.bottom / 2]] }));
    }
  } finally {
    await swatch.evaluate(el => el.style.removeProperty("background"));
  }
  const trace = levels[0].map((n, i) => Math.abs(n - levels[1][i]));
  console.log(`MATERIAL_TITLE ${app} ${theme} ${JSON.stringify({ ...box, before, colour, levels, trace })}`);
  return { ...box, before, colour, trace };
}

export async function compareMaterials(browser, page, app, theme, capture) {
  const sheet = await page.addStyleTag({ content: wallpaper });
  await page.evaluate(placeSamples);
  const board = await browser.newPage({ viewport: { width: 2800, height: 960 }, colorScheme: theme });
  try {
    const pair = [];
    const surfaces = surfacesOf(page);
    // Measure the fade where it appears, before changing the title and
    // taking the comparison pictures below.
    const readFade = () => page.evaluate(() => {
      const row = document.querySelector(".cl-conversation-edge");
      const style = getComputedStyle(row);
      if (style.boxShadow !== "none" || parseFloat(style.borderTopWidth) || parseFloat(style.borderBottomWidth)) {
        throw new Error("Unexpected footer outline or shadow");
      }
      const end = row.getBoundingClientRect().bottom;
      const start = document.querySelector('[data-moss-material="composer"]').getBoundingClientRect().bottom;
      const p = document.querySelectorAll(".garden-palette")[1].getBoundingClientRect();
      return [.18, .82].map(t => [p.left + p.width * .14, start + (end - start) * t]);
    });
    let scroll, layout, fade;
    const colour = [];
    for (const look of ["colour", "neutral"]) {
      await sheet.evaluate((el, css) => { el.textContent = css; }, wallpaper + (look === "colour" ? vivid : ""));
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      layout ??= await surfaces();
      const info = await page.evaluate(checkSamples);
      console.log(`MATERIAL ${app} ${theme} ${look} ${JSON.stringify(info)}`);
      if (scroll !== undefined && scroll !== info.scroll) throw new Error("Conversation moved between samples");
      scroll = info.scroll;
      const sample = async () => ({ surfaces: await surfaces(), fade: await readFade(), info: await page.evaluate(checkSamples) });
      fade = await readFade();
      const png = await captureAt(app + " swatches " + look, sample, () => capture(`material--${app}-${look}.png`), { surfaces: layout, fade, info });
      pair.push(png);
      colour.push(await page.evaluate(readPatches, { data: png.toString("base64"), points: info.points }));
    }
    const label = app === "bot" ? "MOSS" : "MOSS Code";
    await board.setContent(`<!doctype html><meta name="color-scheme" content="light dark">
      <style>
        body { margin: 0; padding: 28px; display: flex; gap: 24px; font: 20px system-ui; background: light-dark(#ececee,#101011) }
        section { width: 1360px } header { display: flex; justify-content: space-between; align-items: baseline; margin: 0 4px 20px }
        b { font-size: 26px } span { opacity: .7 } img { display: block; width: 100%; border-radius: 17px; box-shadow: 0 6px 21px #0002 }
      </style>` + pair.map((png, i) => `<section><header><b>${i ? "B   ·   Neutral" : "A   ·   More colour"}</b>
      <span>${label}  /  ${theme}  /  simulated desktop</span></header>
      <img src="data:image/png;base64,${png.toString("base64")}"></section>`).join(""));
    await board.evaluate(() => Promise.all(Array.from(document.images, img => img.decode())));
    await capture(`material--${app}-pair.png`, board);
    const title = await compareTitle(page, board, app, theme, capture, pair[1], colour[1][0], layout);
    const field = await page.locator('[data-moss-material="composer"]').boundingBox();
    const pane = await page.locator(".cl-conversation-edge").boundingBox();
    await captureAt(app + " footer", surfaces, () => capture(`material--${app}-footer.png`, page, {
      x: pane.x, y: field.y - 76, width: pane.width, height: page.viewportSize().height - field.y + 76,
    }), layout);
    // The sample continues behind the row, but the log has dissolved by
    // the input's lower edge: no colour, border or shadow below it.
    const [start, end] = await page.evaluate(readPatches, { data: pair[1].toString("base64"), points: fade });
    console.log(`MATERIAL_FADE ${app} ${theme} ${start} to ${end}`);
    const steps = await colourTransition(page, app + "-" + theme);
    await checkInputEdges(page, app + "-" + theme + " wide");
    // Cross the input's width cap after mount. The left gutter changes
    // even while the capped input itself is still the same width.
    await page.setViewportSize({ width: 936, height: 768 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await checkInputEdges(page, app + "-" + theme + " narrow");
    if (app === "code") {
      // The level is a label in this host. Neither it nor the picker
      // should be behind the paint. Exercise the picker without a selection.
      await page.evaluate(() => {
        for (const selector of ['[data-level]', 'button[aria-label^="Model:"]']) {
          const el = document.querySelector(".cl-composer__under " + selector);
          const r = el.getBoundingClientRect();
          if (!el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))) {
            throw new Error("Covered footer control " + selector);
          }
          for (let node = el; node; node = node.parentElement) {
            if (getComputedStyle(node).filter !== "none") throw new Error("Blurred footer control " + selector);
          }
        }
      });
      const picker = page.locator('.cl-composer__under button[aria-label^="Model:"]').first();
      // Every line of the conversation in view, where it stands and what is drawn at its start; `menu`: a line under it is covered, nothing else is.
      const lines = () => page.evaluate(() => {
        const view = document.querySelector(".cl-conv__viewport"), box = view.getBoundingClientRect();
        const menu = document.querySelector(".cl-menus")?.getBoundingClientRect();
        const rows = [...view.querySelectorAll("p, li, pre, .cl-conv-tools__summary, .cl-conv-user")].map((e) => ({ e, r: e.getBoundingClientRect() })).filter(({ r }) => r.height > 0 && r.bottom > box.top && r.top < box.bottom);
        return { view: [box.top, box.bottom, view.scrollTop], rows: rows.map(({ e, r }) => {
          const x = r.left + 3, y = Math.min(Math.max(r.top + 8, box.top + 1), box.bottom - 1);
          const under = menu !== undefined && x >= menu.left && x <= menu.right && y >= menu.top && y <= menu.bottom;
          const at = document.elementFromPoint(x, y);
          return [Math.round(r.top), Math.round(r.left), Math.round(r.height), under ? "menu" : at !== null && (e.contains(at) || at.contains(e)) ? "seen" : "covered"].join("/");
        }) };
      });
      const beforeMenu = app === "code" ? await lines() : undefined;
      await picker.click();
      await page.locator(".cl-menu").first().waitFor({ state: "visible" });
      if (beforeMenu !== undefined) {
        const afterMenu = await lines();
        const moved = afterMenu.rows.filter((row, i) => row !== beforeMenu.rows[i] && row !== beforeMenu.rows[i]?.replace(/[^/]+$/, "menu"));
        if (beforeMenu.rows.length === 0 || String(beforeMenu.view) !== String(afterMenu.view) || moved.length > 0 || beforeMenu.rows.length !== afterMenu.rows.length) {
          throw new Error(`An open menu moved or hid the conversation beside it: ${beforeMenu.view} to ${afterMenu.view}; ${moved.slice(0, 4).join(", ")}`);
        }
        console.log(`MATERIAL_MENU ${app} ${theme} ${beforeMenu.rows.length} lines where they were, ${afterMenu.rows.filter((r) => r.endsWith("menu")).length} under the menu`);
      }
      await page.keyboard.press("Escape");
      await page.locator(".cl-menu").first().waitFor({ state: "hidden" });
      if (await picker.getAttribute("aria-expanded") !== "false") throw new Error("Model menu still expanded");
      console.log(`MATERIAL_CONTROLS ${app} ${theme} level on top, model opened and closed`);
    }
    console.log(`MATERIAL_COLOUR ${app} ${theme} bar/input/sidebar ${JSON.stringify(colour)}`);
    // B is the look the apps ship. A only shows what more colour would do.
    // MOSS's strip of bots is one plain ground (the iPhone's grey), so there the colour comes through the title and the input only.
    // MOSS Code's box is opaque: the title and the sidebar.
    const glass = app === "bot" ? [0, 1] : [0, 2];
    if (glass.some(i => colour[1][i] < 3 || colour[1][i] > colour[0][i])) throw new Error("Colour must come through every glass surface");
    if (app === "code" && colour.some(levels => levels[1] > 2)) throw new Error("No colour may come through the opaque box: " + JSON.stringify(colour));
    if (app === "bot" && colour.some(levels => levels[2] > 2)) throw new Error("The strip of bots must stand on its plain ground");
    // The fade under the input carries the rest of its tint (checkRest compares the finished tones).
    if (Math.abs(title.alpha - .85) > 1 / 255 || Math.abs(title.weight - (app === "bot" ? .6 : 1)) > 1 / 255) throw new Error("Expected 85% on the title, and on the input 60% in MOSS and a solid ground in MOSS Code");
    if (title.colour <= title.before) throw new Error("No increase in colour through the title");
    if (app === "code") {
      // Black against white under the bar: 15% of 255 is 38.
      if (title.trace.some(n => n < 26 || n > 46)) throw new Error("What passes under the bar should show at about a seventh: " + title.trace);
    } else if (Math.max(...title.trace) > 8) throw new Error("Title shows too much ink: " + title.trace);
    if (Math.max(start, end) > 1) throw new Error(`Colour spills out under the input: ${start}, ${end}`);
    if (app === "code" && steps[1].far > 1) throw new Error("Two colours show through the opaque box: " + JSON.stringify(steps[1]));
    if (steps.slice(0, app === "code" ? 1 : 2).some(step => step.far < 6 || step.near > step.far / 2)) {
      throw new Error("Expected distinct colours with a soft transition: " + JSON.stringify(steps));
    }
  } finally {
    await board.close();
    await sheet.evaluate(el => el.remove());
    await page.evaluate(() => document.querySelectorAll(".garden-palette").forEach(el => el.remove()));
  }
}

// With the same ground behind each surface, compare rendered neutral levels.
// The blank log is only a measuring fixture. No test paint enters the film.
export async function checkRest(page, name) {
  await page.waitForFunction(() => document.querySelector("[data-dock-clear]") &&
    getComputedStyle(document.querySelector(".cl-conversation-edge")).visibility === "hidden");
  const measure = () => page.evaluate(() => {
    const field = document.querySelector('[data-moss-material="composer"]');
    const bar = document.querySelector('[data-moss-material="bar"]');
    const sidebar = document.querySelector('[data-moss-material="sidebar"]');
    if (!field || !bar || (!sidebar && !document.querySelector(".list"))) throw new Error("Missing material surface");
    const rows = document.querySelectorAll(".messages .bubble-row, .cl-conv__column > .cl-conv__unit");
    const gap = field.getBoundingClientRect().top - rows[rows.length - 1].getBoundingClientRect().bottom;
    if (gap < 45) throw new Error("The last message rests inside the fade: " + gap);
    // MOSS Code's box has a soft shadow of its own (checkCutEdge measures it); MOSS's has none.
    const code = field.matches(".cl-composer__box");
    if ([...(code ? [] : [getComputedStyle(field)]), getComputedStyle(field, "::before")].some(style => style.boxShadow !== "none")) {
      throw new Error("Composer casts a shadow");
    }
    const points = [bar, field, sidebar].filter(el => el).map(el => {
      const r = el.getBoundingClientRect();
      return [r.left + (el === sidebar ? 6 : r.width * .72), r.top + r.height / 2];
    });
    return { points, gap, ground: getComputedStyle(document.querySelector(".middle, .cl-window__main")).backgroundColor };
  });
  const box = await measure();
  const hide = await page.addStyleTag({ content: `
    .messages > *, .cl-conv__column > * { visibility: hidden !important }
    html, body { background: ${box.ground} !important }
  ` });
  try {
    for (const mode of ["normal", "edge-off"]) {
      if (mode === "edge-off") {
        await hide.evaluate(el => { el.textContent += ".conversation, .cl-bot-tab { --cl-edge-display: none !important }"; });
        if (await page.locator(".cl-conversation-edge").evaluate(el => el.offsetHeight !== 0)) throw new Error("Edge still active");
      }
      const data = (await captureAt(name + " rest " + mode, measure, () => page.screenshot({ caret: "hide" }), box)).toString("base64");
      const levels = await page.evaluate(readPatches, { points: box.points, data, brightness: true });
      console.log(`MATERIAL_REST ${name} ${mode} bar/input/sidebar ${levels.join("/")} end gap ${box.gap}px`);
      const own = SIDEBAR_GROUND[name];
      if (own === undefined && Math.max(...levels) - Math.min(...levels) > 4) throw new Error("Resting glass brightness differs: " + levels.join("/"));
      // MOSS Code's bar rests at the page's own tone exactly, and the input at its own, a step from it.
      const tone = Number(/\d+/.exec(box.ground)[0]);
      if (own !== undefined && Math.abs(levels[0] - tone) > 1) throw new Error(`The resting bar isn't the page's tone (${tone}): ` + levels.join("/"));
      if (own !== undefined && Math.abs(levels[1] - INPUT_GROUND[name]) > 2) throw new Error("The input's ground differs: " + levels.join("/"));
      if (own !== undefined && Math.abs(levels[2] - own) > 4) throw new Error("The sidebar's ground differs: " + levels.join("/"));
    }
  } finally {
    await hide.evaluate(el => el.remove());
  }
}

// A normal transcript in two live windows. Step the real scroll containers
// together, taking one Chromium frame per position. Playback is for visual
// comparison only. The separate real-time scroll and GPU samples stay live.
export async function scrollFilm(browser, site, out, app, theme, capture) {
  const page = await browser.newPage({ viewport: { width: 1920, height: 840 },
    colorScheme: theme, locale: "en-US", timezoneId: "UTC", reducedMotion: "reduce" });
  const dir = mkdtempSync(join(tmpdir(), "material-scroll-"));
  const file = `material--${app}-scroll.mp4`;
  const target = join(out, theme, file);
  const still = `material--${app}-text.png`;
  /** What softens the text under the input. */
  const edgeOf = app === "bot" ? ".soft-edge--foot" : ".cl-conversation-edge";
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  try {
    await page.goto(pathToFileURL(join(site, `scroll-${app}.html`)).href);
    const frames = page.mainFrame().childFrames();
    if (frames.length !== 2) throw new Error("Missing scroll comparison window");
    await Promise.all(frames.map(async (frame, i) => {
      const neutral = "html, body { background: light-dark(#fafafa, #1c1c1c) !important }";
      await frame.addStyleTag({ content: i ? wallpaper : neutral });
      await frame.waitForFunction(() => document.querySelector(".messages, .cl-conv__viewport")?.scrollHeight > 3200);
      // The window can turn off the whole layer at the end of the log.
      // Move to the first filmed position before requiring a live backdrop.
      await frame.evaluate(async () => {
        await document.fonts.ready;
        document.querySelector(".messages, .cl-conv__viewport").scrollTop = 120;
      });
      await frame.waitForFunction((edgeOf) => {
        const edge = document.querySelector(edgeOf);
        return edge?.offsetHeight > 36 && getComputedStyle(edge).visibility === "visible";
      }, edgeOf);
    }));
    const fps = 30, count = 10 * fps;
    let both = 0;
    const pane = await frames[0].locator(edgeOf).boundingBox();
    const readFilm = async () => {
      const [edge, box, ...samples] = await Promise.all([
        frames[0].locator(edgeOf).boundingBox(),
        frames[0].locator('[data-moss-material="composer"]').boundingBox(),
        ...frames.map(frame => frame.evaluate(() => {
          const log = document.querySelector(".messages, .cl-conv__viewport");
          const bar = document.querySelector('[data-moss-material="bar"]').getBoundingClientRect();
          const field = document.querySelector('[data-moss-material="composer"]').getBoundingClientRect();
          const rows = [...log.querySelectorAll(".bubble, .cl-conv-user__bubble, .cl-conv-md")].map(el => el.getBoundingClientRect());
          const crosses = y => rows.filter(r => r.top < y && r.bottom > y).map(r => [r.x, r.y, r.width, r.height]);
          return { y: log.scrollTop, top: bar.bottom, bottom: field.top, upper: crosses(bar.bottom), lower: crosses(field.top) };
        })),
      ]);
      if (!edge || edge.x !== pane.x || edge.width !== pane.width || edge.y + edge.height !== pane.y + pane.height) throw new Error("Film crop moved");
      return { samples, box };
    };
    for (let n = 0; n < count; n++) {
      // Glide down, rest, then scroll back to the same point.
      const t = Math.max(0, Math.min(1, (n / fps - .5) / 9));
      const y = Math.round(120 + 470 * (1 - Math.cos(2 * Math.PI * t)));
      await Promise.all(frames.map(frame => frame.evaluate(async top => {
        document.querySelector(".messages, .cl-conv__viewport").scrollTop = top;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      }, y)));
      const view = await readFilm();
      if (view.samples.some(s => s.y !== y)) throw new Error("Unexpected scroll offset at " + n);
      const png = await captureAt(`${app} film frame ${n}`, readFilm, () => page.screenshot({ caret: "hide" }), view);
      writeFileSync(join(dir, n + ".png"), png);
      if (view.samples.every(s => s.upper.length && s.lower.length)) {
        if (!both) {
          writeFileSync(join(out, theme, still), png);
          // The close view is cut from this exact frame at native pixels.
          const detail = `material--${app}-input.png`;
          const pixels = await page.evaluate(async ({ data, pane, box }) => {
            const img = new Image();
            img.src = "data:image/png;base64," + data;
            await img.decode();
            const canvas = document.createElement("canvas");
            const top = Math.round(box.y - 102);
            canvas.width = Math.ceil(pane.width);
            canvas.height = img.height - 16 - top;
            canvas.getContext("2d").drawImage(img, -Math.round(pane.x), -top);
            return canvas.toDataURL("image/png").split(",")[1];
          }, { data: png.toString("base64"), pane, box: view.box });
          const picture = Buffer.from(pixels, "base64");
          writeFileSync(join(out, theme, detail), picture);
          await capture(detail, picture);
        }
        both++;
      }
    }
    if (!both || errors.length) throw new Error("Transcript crossing: " + JSON.stringify({ both, errors }));
    await capture(still, readFileSync(join(out, theme, still)));
    execFileSync("ffmpeg", ["-v", "error", "-y", "-framerate", String(fps), "-i", join(dir, "%d.png"),
      "-c:v", "libx264", "-crf", "15", "-preset", "fast", "-pix_fmt", "yuv420p", "-movflags", "+faststart", target]);
    const probe = path => JSON.parse(execFileSync("ffprobe", ["-v", "error", "-count_frames", "-select_streams", "v:0",
      "-show_entries", "stream=width,height,nb_read_frames,duration", "-of", "json", path], { encoding: "utf8" })).streams[0];
    const measured = probe(target);
    console.log(`MATERIAL_FILM ${app} ${theme} ${both} simultaneous crossings ${JSON.stringify(measured)}`);
    if (Number(measured.nb_read_frames) !== count || measured.width !== 1920 || measured.height !== 840) throw new Error("Incomplete comparison movie");
    await capture(file, readFileSync(target));
    // A close view of the same scroll at native pixel size. Keep the
    // whole pane, including the margins and everything below the input.
    const close = `material--${app}-edge.mp4`;
    const crop = `crop=${Math.floor(pane.width)}:292:${Math.ceil(pane.x)}:${Math.round(pane.y + pane.height) - 292}`;
    execFileSync("ffmpeg", ["-v", "error", "-y", "-framerate", String(fps), "-i", join(dir, "%d.png"),
      "-vf", crop + ",pad=ceil(iw/2)*2:ih", "-c:v", "libx264", "-crf", "12", "-preset", "fast",
      "-pix_fmt", "yuv420p", "-movflags", "+faststart", join(out, theme, close)]);
    const detail = probe(join(out, theme, close));
    if (Number(detail.nb_read_frames) !== count || detail.height !== 292 || Math.abs(detail.width - pane.width) > 1) {
      throw new Error("Incomplete close-up movie");
    }
    await capture(close, readFileSync(join(out, theme, close)));
    // Decode the finished file at three positions for visual review.
    const filmstrip = `material--${app}-frames.png`;
    const preview = join(out, theme, filmstrip);
    execFileSync("ffmpeg", ["-v", "error", "-y", "-i", target, "-vf",
      "select='eq(n,24)+eq(n,78)+eq(n,141)',scale=1120:-2,tile=1x3", "-frames:v", "1", "-update", "1", preview]);
    await capture(filmstrip, readFileSync(preview));
  } finally {
    await page.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// Sample the UI kit's running icons in the gallery browser. Keep the original PNG pixels from Chromium,
// including the small 16 px drawings. APNG needs only a frame control and a sequence number per picture.
import { writeFileSync } from "node:fs";
import { crc32 } from "node:zlib";
import { captureAt, documentBox, documentShot } from "./capture.mjs";

function word(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
}

function chunk(name, body) {
  const bytes = Buffer.concat([Buffer.from(name), body]);
  return Buffer.concat([word(body.length), bytes, word(crc32(bytes))]);
}

function chunks(png, name) {
  const out = [];
  for (let i = 8; i < png.length;) {
    const length = png.readUInt32BE(i);
    if (png.toString("ascii", i + 4, i + 8) === name) out.push(png.subarray(i + 8, i + 8 + length));
    i += 12 + length;
  }
  return Buffer.concat(out);
}

// Capture the whole sheet once. Subsequent PNGs cover only the moving controls.
// This keeps the two independent clocks without repeating forty rows of text.
function animation(frames) {
  const first = frames[0].png;
  const header = chunks(first, "IHDR");
  if (header.length !== 13 || ![2, 6].includes(header[9])) throw new Error("Expected RGB screenshots");
  const out = [first.subarray(0, 8), chunk("IHDR", header), chunk("acTL", Buffer.concat([word(frames.length), word(0)]))];
  let seq = 0;
  for (const [i, { png, x, y, delay }] of frames.entries()) {
    const current = chunks(png, "IHDR");
    if (!current.subarray(8).equals(header.subarray(8)) || x < 0 || y < 0 ||
        x + current.readUInt32BE(0) > header.readUInt32BE(0) || y + current.readUInt32BE(4) > header.readUInt32BE(4)) {
      throw new Error("The tool sheet moved during capture");
    }
    const control = Buffer.alloc(26);
    control.writeUInt32BE(seq++);
    current.copy(control, 4, 0, 8);
    control.writeUInt32BE(x, 12);
    control.writeUInt32BE(y, 16);
    control.writeUInt16BE(delay, 20);
    control.writeUInt16BE(1000, 22);
    out.push(chunk("fcTL", control));
    const data = chunks(png, "IDAT");
    if (data.length === 0) throw new Error("Missing tool pixels");
    out.push(i === 0 ? chunk("IDAT", data) : chunk("fdAT", Buffer.concat([word(seq++), data])));
  }
  return Buffer.concat([...out, chunk("IEND", Buffer.alloc(0))]);
}

// A one-cycle close-up and an unscaled sequence for viewers that display just
// the poster frame of an APNG. All the pixels come from the live component.
async function captureTerminal(page, sheet, file, problems) {
  const part = sheet.locator('svg[width="56"] [data-tool-motion="terminal"]');
  const columnLayout = () => part.evaluate(n => {
    const column = n.ownerSVGElement.parentElement;
    const sizes = [...column.querySelectorAll("svg")].map(s => s.getBoundingClientRect());
    const rect = column.getBoundingClientRect();
    const x = Math.floor(rect.left + scrollX), y = Math.floor(rect.top + scrollY) - 12;
    const clip = { x, y, width: Math.ceil(rect.right + scrollX) - x, height: Math.ceil(rect.bottom + scrollY) - y + 12 };
    const boxes = sizes.map(r => [r.x + scrollX - x, r.y + scrollY - y, r.width, r.height]);
    return { clip, boxes };
  });
  const samples = [];
  const frames = [];
  const inline = [];
  const read = async () => ({ ...await columnLayout(), example: await sheet.locator("[data-terminal-example]").evaluate(documentBox) });
  const layout = await read();
  const { clip, boxes, example } = layout;
  const take = (region, at) => captureAt(`terminal at ${at} ms`, read, () => documentShot(page, region, { scale: "device", animations: "allow" }), layout);
  if (!example || example.width !== 198 || example.height !== 39) throw new Error("Missing inline terminal");
  const region = { ...example, x: Math.round(example.x), y: Math.round(example.y) };
  // Sample a full cycle at phone display cadence. Include the approach to
  // the resting prompt at 920 ms, with the remaining ticks evenly spaced.
  const ticks = Array.from({ length: 101 }, (_, i) => i === 55 ? 920 : Math.round(i * 1667 / 100));
  let previous;
  const terminals = sheet.locator('[data-tool-motion="terminal"]');
  for (let i = 0; i < ticks.length - 1; i++) {
    const at = ticks[i], stride = ticks[i + 1] - at;
    const pose = await terminals.evaluateAll((nodes, at) => {
      for (const n of nodes) for (const track of n.getAnimations({ subtree: true })) track.currentTime = at;
      return getComputedStyle(nodes[0]).transform;
    }, at);
    // Verify that each new line is still writing, rather than entering as a
    // complete horizontal bar. The arrow and cursor leave at different times.
    if ([20, 24, 37, 43, 52].includes(i)) {
      const expected = {
        20: ["110", 0], 24: ["010", 1], 37: ["000", 2], 43: ["000", -1], 52: ["001", -1],
      }[i];
      const valid = await terminals.evaluateAll((nodes, [visible, partial]) => nodes.every(n => {
        const bits = ["[data-arrow]", "[data-cursor]", "[data-next-prompt]"].map(s => getComputedStyle(n.querySelector(s)).opacity);
        if (bits.join("") !== visible) return false;
        if (partial === -1) return true;
        const line = n.querySelector(`[data-output="${partial}"]`);
        const style = getComputedStyle(line);
        const offset = parseFloat(style.strokeDashoffset);
        return style.opacity === "1" && offset > 0 && offset < line.getTotalLength();
      }), expected);
      if (!valid) problems.push(`Wrong terminal character or output length at ${at} ms`);
    }
    // At 920 ms the new prompt has scrolled to within half a grid unit of
    // home. Check the incoming copy itself, before the wrap to the original.
    if (at === 920) {
      const positions = await terminals.evaluateAll(nodes => nodes.map(n => {
        const svg = n.ownerSVGElement;
        const screen = svg.getBoundingClientRect();
        const copy = n.querySelector("[data-next-prompt]").getBoundingClientRect();
        const home = n.querySelector("[data-first-prompt]").getBBox();
        const scale = screen.width / svg.viewBox.baseVal.width;
        const error = Math.max(Math.abs(copy.left - screen.left - home.x * scale),
          Math.abs(copy.top - screen.top - (home.y + 0.5) * scale),
          Math.abs(copy.width - home.width * scale), Math.abs(copy.height - home.height * scale));
        return { width: screen.width, error };
      }));
      for (const { width, error } of positions) if (!(error < 0.01))
        problems.push(`The incoming prompt is off by ${error} px at ${width} px`);
    }
    if (pose === previous) {
      frames.at(-1).delay += stride;
      inline.at(-1).delay += stride;
    } else {
      const png = await take(clip, at);
      frames.push({ png, x: 0, y: 0, delay: stride });
      const row = await take(region, at);
      inline.push({ png: row, x: 0, y: 0, delay: stride });
      previous = pose;
    }
    if ([0, 20, 22, 24, 28, 37, 38, 43, 51, 52, 54, 58].includes(i)) {
      samples.push({ at, image: frames.at(-1).png.toString("base64") });
    }
  }
  await terminals.evaluateAll(nodes => {
    for (const n of nodes) for (const track of n.getAnimations({ subtree: true })) track.currentTime = 1667;
  });
  const end = await take(region, 1667);
  if (!end.equals(inline[0].png)) problems.push("The inline terminal did not return to its starting pixels at 1667 ms");
  writeFileSync(file.replace("tools-live.png", "terminal-live.png"), animation(frames));
  writeFileSync(file.replace("tools-live.png", "terminal-inline.png"), animation(inline));
  const strip = await sheet.evaluate(async (el, { samples, boxes }) => {
    const d = devicePixelRatio;
    const canvas = document.createElement("canvas");
    canvas.width = (80 * samples.length + 24) * d;
    canvas.height = 170 * d;
    const ctx = canvas.getContext("2d");
    const style = getComputedStyle(el);
    ctx.fillStyle = style.backgroundColor;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = style.color;
    ctx.font = `500 ${12 * d}px ${style.fontFamily}`;
    ctx.textAlign = "center";
    for (const [i, sample] of samples.entries()) {
      const img = new Image();
      img.src = "data:image/png;base64," + sample.image;
      await img.decode();
      const cx = (52 + 80 * i) * d;
      for (const [j, box] of boxes.entries()) {
        const [x, y, w, h] = box.map(v => Math.round(v * d));
        ctx.drawImage(img, x, y, w, h, cx - w / 2, [12, 81, 113][j] * d, w, h);
      }
      ctx.fillText(sample.at + " ms", cx, 153 * d);
    }
    return canvas.toDataURL("image/png").split(",")[1];
  }, { samples, boxes });
  writeFileSync(file.replace("tools-live.png", "terminal-steps.png"), Buffer.from(strip, "base64"));
}

export async function captureToolMotion(page, sheet, file) {
  const problems = [];
  const parts = sheet.locator("[data-tool-motion]");
  const items = await parts.evaluateAll(nodes => nodes.map(n => n.dataset.toolMotion));
  if (items.length !== 7 || items.filter(id => id === "terminal").length !== 4 ||
      items.filter(id => id === "computer-use").length !== 3) throw new Error("Missing running tool icons");
  await page.waitForFunction(() => [...document.querySelectorAll("[data-tool-motion]")].every(n => n.getAnimations().length === 1));
  const durations = await parts.evaluateAll(nodes => nodes.map(n => {
    const tracks = n.getAnimations({ subtree: true });
    if (tracks.length !== (n.dataset.toolMotion === "terminal" ? 7 : 1)) throw new Error("Missing moving ink");
    const duration = n.getAnimations()[0].effect.getTiming().duration;
    for (const track of tracks) {
      if (track.effect.getTiming().duration !== duration) throw new Error("Drifting tool parts");
      track.pause();
    }
    return duration;
  }));
  if (durations.some((d, i) => d !== (items[i] === "terminal" ? 1667 : 1920))) {
    throw new Error("Unexpected terminal or pointer timing: " + durations);
  }
  // Seven pointer passes end during the terminal's rest after its eighth feed.
  // The separate inline and close-up captures above loop at exactly 1667 ms.
  const ms = 13440;
  const step = 40;
  const readSheet = () => sheet.evaluate(el => {
    function bounds(rects) {
      const x = Math.floor(Math.min(...rects.map(r => r.left)));
      const y = Math.floor(Math.min(...rects.map(r => r.top)));
      const width = Math.ceil(Math.max(...rects.map(r => r.right))) - x;
      const height = Math.ceil(Math.max(...rects.map(r => r.bottom))) - y;
      return { x: x + scrollX, y: y + scrollY, width, height };
    }
    const marks = [...el.querySelectorAll("[data-tool-motion]")];
    const housings = marks.map(n => n.ownerSVGElement.getBoundingClientRect());
    return { base: bounds([el.getBoundingClientRect()]), active: bounds(housings),
      icons: housings.map(r => [r.x + scrollX, r.y + scrollY, r.width, r.height]) };
  });
  const layout = await readSheet();
  const { base, active } = layout;
  const frames = [];
  const poses = items.map(() => new Set());
  const pixels = new Map();
  let last;
  for (let at = 0; at < ms; at += step) {
    const values = await parts.evaluateAll((nodes, at) => {
      for (const n of nodes) for (const track of n.getAnimations({ subtree: true })) track.currentTime = at;
      return nodes.map(n => {
        if (getComputedStyle(n.ownerSVGElement.querySelector("path")).transform !== "none") {
          throw new Error("The tool housing moved");
        }
        return getComputedStyle(n).transform;
      });
    }, at);
    values.forEach((v, j) => poses[j].add(v));
    const key = values.join(" ");
    if (last === key) frames.at(-1).delay += step;
    else {
      const clip = at === 0 ? base : active;
      const png = await captureAt(`tool motion at ${at} ms`, readSheet, () => documentShot(page, clip, { scale: "css", animations: "allow" }), layout);
      frames.push({ png, x: clip.x - base.x, y: clip.y - base.y, delay: step });
      last = key;
    }
    // Test the actual pixels independently at each size. The output must move,
    // the second prompt must land at the very same spot, and Attach stays put.
    if ([0, 480, 680, 1120, 1680, 1920].includes(at)) {
      for (const name of ["attach", "terminal", "computer-use"]) {
        for (const width of [56, 20, 16]) {
          const label = name + " at " + width;
          const svg = sheet.locator(`[data-tool-groups] svg[data-moss-icon="${name}"][width="${width}"]`);
          const png = await captureAt(`${label} at ${at} ms`, () => svg.evaluate(documentBox), () => svg.screenshot({ animations: "allow" }));
          if (at === 0) pixels.set(label, png);
          else {
            const same = name === "attach" || (name === "terminal" ? at >= 1120 : at === 1920);
            if (png.equals(pixels.get(label)) !== same) problems.push(`Unexpected motion in ${label} at ${at} ms`);
          }
        }
      }
    }
  }
  if (poses.some(set => set.size < 3)) throw new Error("A running tool did not move at control size");
  writeFileSync(file, animation(frames));
  await captureTerminal(page, sheet, file, problems);
  // The conversation gallery takes ordinary stills while a tool is live. Chromium cancels
  // infinite loops for that frame, then plays them again. Exercise that path before unmount.
  await sheet.screenshot({ scale: "css", animations: "disabled" });
  if (!await parts.evaluateAll(nodes => nodes.every(n => n.getAnimations().length === 1 &&
      n.getAnimations({ subtree: true }).length === (n.dataset.toolMotion === "terminal" ? 7 : 1)))) {
    throw new Error("A running tool did not recover after a still capture");
  }
  // The host pauses the layer even if its web contents remain mounted. A resume must create
  // one fresh animation per visible part, with no pending loops left on the previous timeline.
  await page.evaluate(() => {
    const root = document.documentElement;
    const parts = [...document.querySelectorAll("[data-tool-motion]")];
    root.setAttribute("data-moss-paused", "");
    document.dispatchEvent(new Event("moss:visibilitychange"));
    if (parts.some(n => n.getAnimations({ subtree: true }).length)) throw new Error("Tool motion continued in a paused window");
    root.removeAttribute("data-moss-paused");
    document.dispatchEvent(new Event("moss:visibilitychange"));
    if (parts.some(n => n.getAnimations().length !== 1 || n.getAnimations({ subtree: true }).length !== (n.dataset.toolMotion === "terminal" ? 7 : 1))) throw new Error("Tools did not resume exactly once");
  });
  // Leave the isolated page in Reduce Motion for the still pictures, then restore it for the next appearance.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.waitForFunction(() => [...document.querySelectorAll("[data-tool-motion]")].every(n => !n.getAnimations({ subtree: true }).length));
  const resting = await parts.evaluateAll(nodes => nodes.every(n => {
    const s = getComputedStyle(n);
    return s.transform === "none" && s.opacity === "1" && parseFloat(s.strokeDashoffset) === 0 &&
      [...n.querySelectorAll("line, [data-next-prompt]")].every(e => getComputedStyle(e).opacity === "0") &&
      [...n.querySelectorAll("[data-arrow], [data-cursor]")].every(e => getComputedStyle(e).opacity === "1");
  }));
  if (!resting) throw new Error("A running tool did not return to rest with Reduce Motion");
  console.log(`Tools: ${frames.length} frames, ${ms} ms, distinct poses ${poses.map(set => set.size).join(", ")}. Reduced motion is still.`);
  // Keep the frame sheet for diagnosis. Every mismatch still fails the gallery.
  return problems;
}

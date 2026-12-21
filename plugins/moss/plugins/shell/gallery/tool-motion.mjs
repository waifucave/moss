// Sample the UI kit's running icons in the gallery browser. Keep the original PNG pixels from Chromium,
// including the small 16 px drawings. APNG needs only a frame control and a sequence number per picture.
import { writeFileSync } from "node:fs";
import { crc32 } from "node:zlib";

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

function animation(frames, delay) {
  const header = chunks(frames[0], "IHDR");
  if (header.length !== 13 || ![2, 6].includes(header[9])) throw new Error("Expected RGB screenshots");
  const out = [frames[0].subarray(0, 8), chunk("IHDR", header), chunk("acTL", Buffer.concat([word(frames.length), word(0)]))];
  let seq = 0;
  for (const [i, frame] of frames.entries()) {
    if (!chunks(frame, "IHDR").equals(header)) throw new Error("The tool sheet moved during capture");
    const control = Buffer.alloc(26);
    control.writeUInt32BE(seq++);
    header.copy(control, 4, 0, 8);
    control.writeUInt16BE(delay, 20);
    control.writeUInt16BE(1000, 22);
    out.push(chunk("fcTL", control));
    const data = chunks(frame, "IDAT");
    if (data.length === 0) throw new Error("Missing tool pixels");
    out.push(i === 0 ? chunk("IDAT", data) : chunk("fdAT", Buffer.concat([word(seq++), data])));
  }
  return Buffer.concat([...out, chunk("IEND", Buffer.alloc(0))]);
}

export async function captureToolMotion(page, sheet, file) {
  const parts = sheet.locator("[data-tool-motion]");
  const items = await parts.evaluateAll(nodes => nodes.map(n => n.dataset.toolMotion));
  if (items.length !== 6 || items.filter(id => id === "terminal").length !== 3 ||
      items.filter(id => id === "computer-use").length !== 3) throw new Error("Missing running tool icons");
  await page.waitForFunction(() => [...document.querySelectorAll("[data-tool-motion]")].every(n => n.getAnimations().length === 1));
  const ms = await parts.evaluateAll(nodes => {
    const lengths = new Set(nodes.map(n => {
      const [anim] = n.getAnimations();
      anim.pause();
      return anim.effect.getTiming().duration;
    }));
    if (lengths.size !== 1) throw new Error("Tool loops have different durations");
    return [...lengths][0];
  });
  const frames = [];
  const poses = items.map(() => new Set());
  const pixels = new Map();
  for (let i = 0; i < 24; i++) {
    const values = await parts.evaluateAll((nodes, at) => nodes.map(n => {
      n.getAnimations()[0].currentTime = at;
      const style = getComputedStyle(n);
      return [style.transform, style.opacity, style.strokeDashoffset].join(" ");
    }), i * ms / 24);
    values.forEach((v, j) => poses[j].add(v));
    const frame = await sheet.screenshot({ scale: "css", animations: "allow" });
    frames.push(frame);
    // Compare the individual large drawings. A moving pointer can't cover up a stationary terminal.
    if (i === 0 || i === 6) {
      for (const name of ["attach", "terminal", "computer-use"]) {
        const png = await sheet.locator(`svg[data-moss-icon="${name}"][width="56"]`).screenshot({ animations: "allow" });
        if (i !== 0 && png.equals(pixels.get(name)) !== (name === "attach")) throw new Error("Unexpected motion in " + name);
        pixels.set(name, png);
      }
    }
  }
  if (poses.some(set => set.size < 3)) throw new Error("A running tool did not move at control size");
  writeFileSync(file, animation(frames, ms / frames.length));
  // The conversation gallery takes ordinary stills while a tool is live. Chromium cancels
  // infinite loops for that frame, then plays them again. Exercise that path before unmount.
  await sheet.screenshot({ scale: "css", animations: "disabled" });
  if (!await parts.evaluateAll(nodes => nodes.every(n => n.getAnimations().length === 1))) {
    throw new Error("A running tool did not recover after a still capture");
  }
  // The host pauses the layer even if its web contents remain mounted. A resume must create
  // one fresh animation per visible part, with no pending loops left on the previous timeline.
  await page.evaluate(() => {
    const root = document.documentElement;
    const parts = [...document.querySelectorAll("[data-tool-motion]")];
    root.setAttribute("data-moss-paused", "");
    document.dispatchEvent(new Event("moss:visibilitychange"));
    if (parts.some(n => n.getAnimations().length)) throw new Error("Tool motion continued in a paused window");
    root.removeAttribute("data-moss-paused");
    document.dispatchEvent(new Event("moss:visibilitychange"));
    if (parts.some(n => n.getAnimations().length !== 1)) throw new Error("Tools did not resume exactly once");
  });
  // Leave the isolated page in Reduce Motion for the still pictures, then restore it for the next appearance.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.waitForFunction(() => [...document.querySelectorAll("[data-tool-motion]")].every(n => !n.getAnimations().length));
  const resting = await parts.evaluateAll(nodes => nodes.every(n => {
    const s = getComputedStyle(n);
    return s.transform === "none" && s.opacity === "1" && parseFloat(s.strokeDashoffset) === 0;
  }));
  if (!resting) throw new Error("The cursor did not return to rest with Reduce Motion");
  console.log(`Tools: ${frames.length} frames, ${ms} ms, distinct poses ${poses.map(set => set.size).join(", ")}. Reduced motion is still.`);
}

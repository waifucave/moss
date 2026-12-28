import { isDeepStrictEqual } from "node:util";

/** Geometry only. A capture is never repeated or graded against a later layout. */
export async function captureAt(label, read, capture, expected) {
  const before = await read();
  const same = (a, b, when) => {
    if (!isDeepStrictEqual(a, b)) {
      // Report the actual change even when it was the last of many bands.
      const path = [];
      while (a && b && typeof a === "object" && typeof b === "object") {
        const key = [...Object.keys(a), ...Object.keys(b)].find(k => !isDeepStrictEqual(a[k], b[k]));
        if (key === undefined) break;
        path.push(key);
        a = a[key];
        b = b[key];
      }
      const describe = box => JSON.stringify(box)?.slice(0, 180);
      throw new Error(`${label} moved ${when} capture at ${path.join(".")}: ${describe(a)} -> ${describe(b)}`);
    }
  };
  if (expected !== undefined) same(expected, before, "before");
  let png;
  try {
    png = await capture(before);
  } catch (error) {
    throw new Error(`${label}: ${error.message}`, { cause: error });
  }
  same(before, await read(), "during");
  return png;
}

/** Runs in the page. A different story taking focus can scroll the long
 * gallery. Its document coordinates stay put, even outside the viewport. */
export function documentBox(element) {
  const r = element.getBoundingClientRect();
  return { x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: r.height };
}

/** Runs in the dedicated bar preview. Move the gallery frame as a whole,
 * once, without changing the app's layout or its own scroll containers.
 * The outer page is clipped to the viewport so a card's scrollIntoView
 * cannot take the bar out of the picture while its sealed frames load. */
export function placeBarFrame(bar) {
  const frame = bar.closest(".g-frame");
  frame.style.top = "0px";
  const r = bar.getBoundingClientRect();
  frame.style.top = Math.round((innerHeight - r.height) / 2 - r.top) + "px";
}

/** A press can scroll two different things: the conversation to the
 * requested reply, and the gallery to that story. Chromium updates hover
 * after the scroll, which can reveal the dismiss control beside a button.
 * Wait on layout only, before reading any pixels. */
export async function afterPress(frame, selectors) {
  const story = frame.closest("[data-story]");
  let last, same = 0;
  for (let i = 0; i < 20; i++) {
    await new Promise(requestAnimationFrame);
    const positions = selectors.map(selector => {
      const el = story.querySelector(selector);
      if (!el) throw new Error("Missing subject after press: " + selector);
      const r = el.getBoundingClientRect();
      return [r.x, r.y, r.width, r.height, el.matches(":hover")];
    });
    const here = JSON.stringify([scrollX, scrollY, ...positions]);
    same = here === last ? same + 1 : 0;
    if (same === 2) return;
    last = here;
  }
  throw new Error("The subject did not settle after the press: " + last);
}

/** Runs in the page. A folded card keeps its frames in the DOM. With no
 * layout box, (0, 0) is the browser's empty rectangle, not a viewport
 * position. Keep the entry so a fold or unfold during capture still fails. */
export function sealedBoxes(frames) {
  return frames.map(el => {
    const what = el.dataset.mossSealed;
    if (!el.getClientRects().length) return { what, hidden: true };
    const b = el.getBoundingClientRect();
    return { what, x: b.left + scrollX, y: b.top + scrollY, width: b.width, height: b.height };
  });
}

/** Fixed-size preview pages use viewport coordinates. Read every surface
 * involved together, including the scroll offsets under a glass surface. */
export function layoutOf(page, selectors) {
  return () => page.evaluate(query => [...document.querySelectorAll(query)].map(el => {
    const r = el.getBoundingClientRect();
    return [r.x, r.y, r.width, r.height, el.scrollLeft, el.scrollTop];
  }), selectors);
}

/** Runs in the page. Put an offscreen area in view before taking any
 * pixels. A post-capture read must never scroll it back into place. */
export async function viewportClip({ area, place }) {
  const { x, y, width, height } = area;
  const fits = () => x >= scrollX && y >= scrollY && x + width <= scrollX + innerWidth && y + height <= scrollY + innerHeight;
  if (place && !fits()) {
    scrollTo({ left: x - (innerWidth - width) / 2, top: y - (innerHeight - height) / 2, behavior: "instant" });
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }
  if (!fits()) throw new Error(`document area ${JSON.stringify(area)} outside viewport ${scrollX},${scrollY} ${innerWidth}x${innerHeight}`);
  return { x: x - scrollX, y: y - scrollY, width, height };
}

/** Keep the real viewport throughout. Full-page capture can resize a
 * responsive window and leave offscreen layers unpainted. */
export async function documentShot(page, clip, options = {}) {
  const { x, y, width, height } = clip;
  if (![x, y, width, height].every(Number.isFinite) || x < 0 || y < 0 || width <= 0 || height <= 0) {
    throw new Error("invalid document clip " + JSON.stringify(clip));
  }
  // Match Playwright's viewport-clip rounding, but in document space.
  const area = { x, y, width: Math.ceil(width - 0.001), height: Math.ceil(height - 0.001) };
  const read = (place = false) => page.evaluate(viewportClip, { area, place });
  const view = await read(true);
  const png = await captureAt("viewport", read, at => page.screenshot({ caret: "hide", ...options, clip: at }), view);
  // Shared story pages use two device pixels per CSS pixel unless the
  // caller requests CSS pixels. PNG IHDR gives the actual dimensions.
  const scale = options.scale === "css" ? 1 : 2;
  const w = png.readUInt32BE(16), h = png.readUInt32BE(20);
  if (w !== area.width * scale || h !== area.height * scale) {
    throw new Error(`incomplete document clip ${JSON.stringify(clip)}: got ${w} x ${h} device pixels`);
  }
  return png;
}

/** Runs in the page. Both edge images must cover exactly the same pixels. */
export async function edgeDifference([a, b], decode = async b64 => {
  const img = new Image();
  img.src = "data:image/png;base64," + b64;
  await img.decode();
  const canvas = document.createElement("canvas");
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(img, 0, 0);
  return ctx.getImageData(0, 0, img.width, img.height);
}) {
  const x = await decode(a), y = await decode(b);
  if (!x.width || !x.height || x.width !== y.width || x.height !== y.height) throw new Error("Mismatched edge strips");
  let max = 0;
  for (let i = 0; i < x.data.length; i += 4) {
    for (let c = 0; c < 3; c++) max = Math.max(max, Math.abs(x.data[i + c] - y.data[i + c]));
  }
  return max;
}

/** Maximum change per channel outside the layer. The bar supplies its own limit. */
export function edgeFailure(band, max) {
  const limit = band.limit ?? 24;
  if (max > limit) return `text meets a layer's edge hard: ${band.what} differs from its ground by ${max} of 255 (at most ${limit})`;
}

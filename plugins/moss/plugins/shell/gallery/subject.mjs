// Runs in the page, immediately around the one retained screenshot. Use the
// frame as the origin so scrolling the gallery doesn't move a subject in its PNG.
export function subjectBoxes(frame, { selectors, clip }) {
  const story = frame.closest("[data-story]");
  const rect = frame.getBoundingClientRect();
  // An element screenshot encloses its document rectangle in whole CSS
  // pixels. A page clip starts at the specified document coordinates.
  const left = (clip ? clip.x : Math.floor(rect.left + scrollX + 0.001)) - scrollX;
  const top = (clip ? clip.y : Math.floor(rect.top + scrollY + 0.001)) - scrollY;
  return selectors.map(sel => {
    const el = story.querySelector(sel);
    if (!el) return { sel, error: "is not there" };
    const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
    const hidden = cs.display === "none" || cs.visibility === "hidden";
    const size = Math.round(r.width) + " x " + Math.round(r.height);
    if (hidden || r.width < 1 || r.height < 1) return { sel, error: "has no size or is not shown (" + size + (hidden ? ", hidden" : "") + ")" };
    // Sample only pixels inside the subject. A neighbouring line must not
    // count as the ink of a blank card on a fractional boundary.
    return {
      sel, size,
      x: Math.ceil((r.left - left) * devicePixelRatio), y: Math.ceil((r.top - top) * devicePixelRatio),
      right: Math.floor((r.right - left) * devicePixelRatio), bottom: Math.floor((r.bottom - top) * devicePixelRatio),
    };
  });
}

// Runs in the page. Decode the PNG once for every selector together. The
// in-memory reader in the unit test supplies the same RGBA rectangles.
export async function measureSubjects({ png, before, after }, readImage = async png => {
  const img = new Image();
  img.src = "data:image/png;base64," + png;
  await img.decode();
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  return {
    width: img.width, height: img.height,
    read(x, y, w, h) {
      canvas.width = w;
      canvas.height = h;
      ctx.drawImage(img, -x, -y);
      return ctx.getImageData(0, 0, w, h).data;
    },
  };
}) {
  const image = await readImage(png);
  return before.map((box, i) => {
    const { sel, size } = box;
    if (box.error || after[i].error) return { sel, error: box.error ?? after[i].error };
    if (["x", "y", "right", "bottom"].some(k => box[k] !== after[i][k])) return { sel, error: "moved during the picture" };
    const x = Math.max(0, box.x), y = Math.max(0, box.y);
    const w = Math.min(image.width, box.right) - x, h = Math.min(image.height, box.bottom) - y;
    if (w <= 0 || h <= 0) return { sel, error: "is outside the picture" };
    const d = image.read(x, y, w, h);
    const counts = new Map();
    for (let j = 0; j < d.length; j += 4) {
      const k = (d[j] >> 3) * 1024 + (d[j + 1] >> 3) * 32 + (d[j + 2] >> 3);
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    let top = 0;
    for (const n of counts.values()) if (n > top) top = n;
    // At least 0.4% of the subject must differ from its dominant colour.
    // A clipped edge supplies no ink and does not shrink the denominator.
    const inked = (w * h - top) / ((box.right - box.x) * (box.bottom - box.y));
    const percent = (inked * 100).toFixed(2) + "%";
    if (inked < 0.004) return { sel, error: "draws nothing (" + percent + " of its " + size + " differs from its one colour)" };
    return { sel, size, percent };
  });
}

// Runs in the gallery browser. Measure the drawing rather than the square SVG element. Coverage is for
// comparing neighbours by eye, not a target to meet by darkening a light drawing or thinning a busy one.
export function measureIcons(sheet) {
  const masters = [...sheet.querySelectorAll("[data-icon-masters] svg")];
  if (!masters.length) throw new Error("Missing icon drawings");
  const pen = getComputedStyle(masters[0].querySelector("path")).strokeWidth;
  for (const svg of sheet.querySelectorAll("svg")) {
    const rect = svg.getBoundingClientRect();
    const strokes = [...svg.querySelectorAll("path, line")].map(p => getComputedStyle(p));
    if (rect.height !== rect.width || !rect.width || !strokes.length ||
        strokes.some(path => path.strokeWidth !== pen || path.stroke === "none" || path.fill !== "none")) {
      throw new Error(`Unexpected size or ink in ${svg.dataset.mossIcon} at ${rect.width} x ${rect.height}`);
    }
  }
  const signs = new Set(["minus", "more", "more-vertical"]);
  // Things with a shape of their own keep it: a phone is tall, a cloud is wide (the owner, 2026-12-22: "stuff like
  // microphone, cloud etc look weird forcing a squared shape"). Everything else fills the grid about equally both ways.
  const shaped = new Set([
    "bell", // the drawing the owner picked on 2026-12-23: a tilted dome, taller than wide
    "book", "bookmark", "chevron-down", "chevron-left", "chevron-right", "chevron-up", "cloud", "cloud-off",
    "code", "database", "eye", "eye-off", "file", "file-add", "file-audio", "file-check", "file-code",
    "file-config", "file-data", "file-diff", "file-font", "file-image", "file-license", "file-link",
    "file-model", "file-remove", "file-script", "file-style", "file-test", "file-text", "file-video",
    "first-frame", "flame", "folder", "folder-open", "game", "hide-keyboard", "italic", "keyboard", "landscape",
    "laptop", "last-frame", "lightbulb", "location", "lock", "message", "microphone", "microphone-off",
    "monitor", "payment-card", "pdf", "phone", "portrait", "rain", "tablet", "text-color", "ticket",
    "toggle-off", "toggle-on", "track-back", "track-forward", "unlock", "vr", "wifi", "zip",
  ]);
  return masters.map(svg => {
    const path = svg.querySelector("path");
    const { width, height, x, y } = path.getBBox();
    const line = parseFloat(pen);
    const side = svg.viewBox.baseVal.width;
    const name = svg.dataset.mossIcon;
    // A minus has a zero-height centreline. Its visible height is exactly the pen width.
    if ((!width && !height) || !line || Math.min(x, y, side - x - width, side - y - height) < line / 2) {
      throw new Error(`Empty or clipped icon: ${name}`);
    }
    // For object silhouettes, keep the difference between the two spans under one unit of the grid.
    if (sheet.dataset.iconSheet === "objects" && !shaped.has(name) && Math.abs(width - height) > 1) {
      throw new Error(`Uneven icon footprint: ${name} spans ${width} by ${height}`);
    }
    // The full drawing stays within two grid units. The minus and both rows of dots intentionally lie on
    // just one axis. A shaped drawing still has to be as large as its neighbours along its longer side.
    if (sheet.dataset.iconSheet === "all" && !signs.has(name) && (shaped.has(name)
      ? !name.startsWith("chevron-") && (Math.max(width, height) < 14 || Math.min(width, height) < 10)
      : Math.abs(width - height) > 2)) {
      throw new Error(`Uneven icon footprint: ${name} spans ${width} by ${height}`);
    }
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = side * 8;
    const ctx = canvas.getContext("2d");
    ctx.scale(8, 8);
    ctx.lineWidth = line;
    ctx.lineCap = ctx.lineJoin = "round";
    ctx.stroke(new Path2D(path.getAttribute("d")));
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let ink = 0;
    for (let i = 3; i < pixels.length; i += 4) ink += pixels[i];
    if (ink === 0) throw new Error(`No painted pixels: ${name}`);
    return `${name}  ${(width + line).toFixed(2)} x ${(height + line).toFixed(2)}  stroke ${line}  ink ${(400 * ink / (255 * pixels.length)).toFixed(1)}%`;
  });
}

// Inspect the controls in each app's own stylesheet. A selector on an ancestor SVG must not change the
// actual line width, and a flex row must not squeeze the drawing. Only count controls that are on screen.
// MOSS Code's composer alone has a pen of its own, as strong as the letters beside it (the owner's reference of 2026-12-23): 1.7 in the box and
// 1.9 in the row under it, no more and no less; its microphone, drawn larger, has 1.55, the two signs of the sidebar's switch 1.45, and in that
// window a sign of 14 or less keeps a line of 1.2 points (2 at 14, 2.2 at 13, 2.4 at 12), so that all come out as strong as the reference's.
export function inspectIconControls({ required, art }) {
  const seen = new Set();
  for (const svg of document.querySelectorAll("svg[data-moss-icon]")) {
    const r = svg.getBoundingClientRect();
    if (!r.width || !r.height || r.right <= 0 || r.left >= innerWidth || r.top >= innerHeight || r.bottom <= 0) continue;
    const name = svg.dataset.mossIcon;
    const paths = [...svg.querySelectorAll("path")];
    const small = svg.closest(".cl-menu__icon, .cl-menu__end") ? (svg.closest(".cl-menu__end") && name !== "check" ? 1.8 : 1.5) : !svg.closest(".cl-window") ? undefined : svg.closest(".cl-conv__column .cl-conv-chevron") ? 2.4 : { 12: 2.4, 13: 2.2, 14: 2 }[svg.getAttribute("width")];
    const pen = small ?? (svg.closest(".cl-composer__under") ? 1.9 : svg.closest(".cl-composer__row") ? (name === "microphone" ? 1.55 : 1.7)
      : svg.closest(".cl-sidebar__switch") ? 1.45 : svg.closest(".cl-sidebar__project-toggle") && name === "monitor" ? 1.8 : art.stroke);
    const changed = [...svg.querySelectorAll("path, line")].some(path => {
      const ink = getComputedStyle(path);
      return parseFloat(ink.strokeWidth) !== pen || ink.stroke !== ink.color || ink.fill !== "none" ||
        ink.strokeLinecap !== "round" || ink.strokeLinejoin !== "round";
    });
    if (Math.abs(r.width - r.height) > 0.01 || svg.viewBox.baseVal.width !== art.grid || svg.viewBox.baseVal.height !== art.grid ||
        !paths.length || paths.map(path => path.getAttribute("d")).join(" ") !== art.paths[name] || changed) {
      const widths = paths.map(p => getComputedStyle(p).strokeWidth);
      throw new Error(`Unexpected drawing in ${name} at ${r.width} x ${r.height}, strokes ${widths.join(", ")}`);
    }
    seen.add(name);
  }
  for (const name of required) if (!seen.has(name)) throw new Error(`Missing MOSS icon: ${name}`);
  return [...seen].sort();
}

// Review the same controls at two weights. Clone the live vectors after the
// normal sheet has been measured, without changing a single production path.
export function weightStudy(sheet, master) {
  const cases = [
    ["share", "Share"], ["list", "List"], ["panel", "Panel"], ["sidebar", "Sidebar"],
    ["browser", "Browser"], ["attach", "Attach"],
    ["terminal", "Terminal"], ["computer-use", "Computer use"], ["search", "Search"], ["folder", "Folder"],
    ["copy", "Copy"], ["paste", "Paste"], ["pen-nib", "Pen"], ["cube", "3D"], ["gear", "Settings"],
  ];
  const sizes = [32, 24, 18, 16];
  // The lighter pen is two physical pixels wide on a 32 px rendering.
  const weights = [...new Set([master, 1.5, 1.875])];
  const panel = document.createElement("section");
  const style = getComputedStyle(sheet);
  const border = "1px solid " + style.getPropertyValue("--moss-color-hairline");
  Object.assign(panel.style, {
    position: "fixed", zIndex: "9999", top: "0", left: "0", padding: "20px 24px",
    backgroundColor: style.backgroundColor, color: style.color, font: "14px " + style.fontFamily,
    display: "grid", gridTemplateColumns: "152px repeat(" + weights.length + ", 240px)",
  });
  const cell = (text, height, heading = false) => {
    const el = document.createElement("div");
    el.textContent = text;
    Object.assign(el.style, {
      height: height + "px", display: "grid", alignItems: "center",
      borderTop: heading ? "none" : border, fontSize: heading ? "17px" : "14px",
      fontWeight: heading ? "600" : "450",
    });
    panel.append(el);
    return el;
  };
  const group = height => {
    const row = cell("", height);
    row.style.gridTemplateColumns = "repeat(4, 1fr)";
    row.style.justifyItems = "center";
    return row;
  };
  cell("Line weight", 42, true);
  for (const weight of weights) {
    const head = cell(String(weight) + (weight === master ? " · Current" : ""), 42, true);
    head.style.textAlign = "center";
  }
  cell("Size in px", 32);
  for (const _ of weights) {
    const row = group(32);
    for (const size of sizes) {
      const label = document.createElement("span");
      label.textContent = String(size);
      label.style.fontSize = "12px";
      row.append(label);
    }
  }
  for (const [id, label] of cases) {
    const original = sheet.querySelector(`[data-icon-masters] svg[data-moss-icon="${id}"]`);
    if (!original) throw new Error("Missing weight reference: " + id);
    cell(label, 48);
    for (const weight of weights) {
      const row = group(48);
      for (const size of sizes) {
        const sample = original.cloneNode(true);
        sample.setAttribute("width", String(size));
        sample.setAttribute("height", String(size));
        sample.querySelector("path").setAttribute("stroke-width", String(weight));
        row.append(sample);
      }
    }
  }
  document.body.append(panel);
  const samples = [...panel.querySelectorAll("svg")];
  for (const [index, icon] of samples.entries()) {
    const box = icon.getBoundingClientRect();
    const width = Math.floor(index / sizes.length) % weights.length;
    const pen = Number.parseFloat(getComputedStyle(icon.querySelector("path")).strokeWidth);
    if (pen !== weights[width] || box.width !== sizes[index % sizes.length] || box.height !== box.width)
      throw new Error("Weight sample changed during layout");
  }
  const reference = [cell("At 32 px", 60)];
  for (const weight of weights) {
    const host = cell("", 60);
    host.style.justifyItems = "center";
    const strip = document.createElement("div");
    strip.dataset.weight = String(weight);
    Object.assign(strip.style, { display: "grid", gridTemplateColumns: "repeat(3, 68px)", placeItems: "center",
      height: "60px", backgroundColor: style.backgroundColor });
    for (const id of ["share", "list", "panel"]) {
      const sample = samples.find(svg => svg.dataset.mossIcon === id && svg.getAttribute("width") === "32" &&
        Number(svg.querySelector("path").getAttribute("stroke-width")) === weight);
      if (!sample) throw new Error("Missing control for the 32 px comparison");
      strip.append(sample.cloneNode(true));
    }
    host.append(strip);
    reference.push(host);
  }
  panel.children[weights.length].after(...reference);
  return panel;
}

// Runs in the gallery browser. Measure the drawing rather than the square SVG element. Coverage is for
// comparing neighbours by eye, not a target to meet by darkening a light drawing or thinning a busy one.
export function measureIcons(sheet) {
  const masters = [...sheet.querySelectorAll("[data-icon-masters] svg")];
  if (!masters.length) throw new Error("Missing icon drawings");
  const pen = getComputedStyle(masters[0].querySelector("path")).strokeWidth;
  for (const svg of sheet.querySelectorAll("svg")) {
    const rect = svg.getBoundingClientRect();
    const path = getComputedStyle(svg.querySelector("path"));
    if (rect.height !== rect.width || !rect.width || path.strokeWidth !== pen || path.stroke === "none" || path.fill !== "none") {
      throw new Error(`Unexpected size or ink in ${svg.dataset.mossIcon} at ${rect.width} x ${rect.height}`);
    }
  }
  return masters.map(svg => {
    const path = svg.querySelector("path");
    const { width, height, x, y } = path.getBBox();
    const line = parseFloat(pen);
    const side = svg.viewBox.baseVal.width;
    const name = svg.dataset.mossIcon;
    if (!width || !height || Math.min(x, y, side - x - width, side - y - height) < line / 2) {
      throw new Error(`Empty or clipped icon: ${name}`);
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
    return `${name}  ${(width + line).toFixed(2)} x ${(height + line).toFixed(2)}  stroke ${line}  ink ${(400 * ink / (255 * pixels.length)).toFixed(1)}%`;
  });
}

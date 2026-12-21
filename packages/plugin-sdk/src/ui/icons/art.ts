import art from "./icons.json" with { type: "json" };

export type MossIconName = keyof typeof art.paths;
export const mossIconNames = Object.keys(art.paths) as readonly MossIconName[];

/** Source for both the React layer and the app's plain DOM controls. */
export function iconArt(name: MossIconName) {
  return { grid: art.grid, viewBox: `0 0 ${art.grid} ${art.grid}`, path: art.paths[name], strokeWidth: art.stroke };
}

export function iconElement(name: MossIconName, size: number): SVGSVGElement {
  const drawing = iconArt(name);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("data-moss-icon", name);
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", drawing.viewBox);
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", drawing.path);
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", String(drawing.strokeWidth));
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.append(path);
  return svg;
}

// The core's existing four decorations. The page selects a constant, and no card input enters the artwork.
function cardMark(name: "check" | "close" | "open" | "shield-plain", size: 14 | 18): string {
  const { viewBox, path, strokeWidth } = iconArt(name);
  const css = name === "shield-plain" ? ' class="shield"' : "";
  return `<svg${css} viewBox="${viewBox}" width="${size}" height="${size}" aria-hidden="true"><path d="${path}" fill="none" stroke="currentColor" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

export const cardMarks = { check: cardMark("check", 14), cross: cardMark("close", 14), open: cardMark("open", 14) } as const;
export const cardShield = cardMark("shield-plain", 18);

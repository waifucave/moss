import art from "./icons.json" with { type: "json" };

export type MossIconName = keyof typeof art.paths;
export const mossIconNames = Object.keys(art.paths) as readonly MossIconName[];

/** Source for both the React layer and the app's plain DOM controls. */
export function iconArt(name: MossIconName) {
  return { viewBox: `0 0 ${art.grid} ${art.grid}`, path: art.paths[name], strokeWidth: art.stroke };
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

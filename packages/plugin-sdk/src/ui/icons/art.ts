import art from "./icons.json" with { type: "json" };

export type MossIconName = keyof typeof art.paths;
export const mossIconNames = Object.keys(art.paths) as readonly MossIconName[];

// Put the ink on each path. A window's default svg rule would otherwise change
// the moving cursor's weight when the static drawing becomes a running tool.
export const iconInk = {
  fill: "none", stroke: "currentColor", strokeWidth: art.stroke, strokeLinecap: "round", strokeLinejoin: "round",
} as const;

/** Source for both the React layer and the app's plain DOM controls. */
export function iconArt(name: MossIconName) {
  return { grid: art.grid, viewBox: `0 0 ${art.grid} ${art.grid}`, path: art.paths[name], strokeWidth: art.stroke };
}

// The core's existing four decorations. The page selects a constant, and no card input enters the artwork.
function cardMark(name: "check" | "close" | "open" | "shield-plain", size: 14 | 18): string {
  const { viewBox, path, strokeWidth } = iconArt(name);
  const css = name === "shield-plain" ? ' class="shield"' : "";
  return `<svg${css} viewBox="${viewBox}" width="${size}" height="${size}" aria-hidden="true"><path d="${path}" fill="none" stroke="currentColor" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

export const cardMarks = { check: cardMark("check", 14), cross: cardMark("close", 14), open: cardMark("open", 14) } as const;
export const cardShield = cardMark("shield-plain", 18);

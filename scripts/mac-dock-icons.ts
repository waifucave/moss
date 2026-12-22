// Dev runs have Electron's bundle. Older macOS releases read only one icns.
// The two fallback Dock images use the same artwork as the packaged catalogue.
import { Resvg } from "@resvg/resvg-js";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function prepareDockIcons(root: string, out: string): void {
  if (process.platform !== "darwin") return;
  for (const style of ["light", "dark"]) {
    const source = readFileSync(join(root, "build", "Icon.icon", "Assets", `icon-${style}.png`));
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="1024" height="1024">
      <defs><clipPath id="tile"><rect x="100" y="100" width="824" height="824" rx="186"/></clipPath></defs>
      <image x="100" y="100" width="824" height="824" clip-path="url(#tile)" xlink:href="data:image/png;base64,${source.toString("base64")}"/>
    </svg>`;
    writeFileSync(join(out, `dock-${style}.png`), new Resvg(svg, { fitTo: { mode: "width", value: 512 } }).render().asPng());
  }
}

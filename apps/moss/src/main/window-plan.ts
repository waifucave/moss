// Match MOSS Code's native sidebar. A colour alone is not a desktop backdrop.
import type { BrowserWindowConstructorOptions } from "electron";

export type Material = "vibrancy" | "acrylic" | "none";
export const CLEAR_BACKING = "#00000000";

export function materialOf(input: { platform: NodeJS.Platform; headless: boolean; offscreen: boolean; release?: string; glass?: boolean }): Material {
  if (input.glass === true) return "vibrancy";
  if (input.headless || input.offscreen) return "none";
  if (input.platform === "darwin") return "vibrancy";
  // Windows 11 22H2, the first build with Electron's acrylic window material.
  if (input.platform === "win32" && Number(input.release?.split(".")[2]) >= 22621) return "acrylic";
  return "none";
}

export function materialOptions(material: Material, solid: string): Pick<BrowserWindowConstructorOptions, "backgroundColor" | "vibrancy" | "visualEffectState" | "backgroundMaterial"> {
  if (material === "vibrancy") return { backgroundColor: CLEAR_BACKING, vibrancy: "sidebar", visualEffectState: "followWindow" };
  if (material === "acrylic") return { backgroundColor: CLEAR_BACKING, backgroundMaterial: "acrylic" };
  return { backgroundColor: solid };
}

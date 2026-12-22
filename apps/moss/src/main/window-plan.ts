// Match MOSS Code's native sidebar. A colour alone is not a desktop backdrop.
import type { BrowserWindowConstructorOptions } from "electron";
import { windowBackdrops } from "@waifucave/moss-plugin-sdk/ui/bridge";

export type Material = "vibrancy" | "acrylic" | "none";
export const CLEAR_BACKING = windowBackdrops.vibrancy.backgroundColor;

export function materialOf(input: { platform: NodeJS.Platform; headless: boolean; offscreen: boolean; release?: string; glass?: boolean }): Material {
  if (input.glass === true) return "vibrancy";
  if (input.headless || input.offscreen) return "none";
  if (input.platform === "darwin") return "vibrancy";
  // Windows 11 22H2, the first build with Electron's acrylic window material.
  if (input.platform === "win32" && Number(input.release?.split(".")[2]) >= 22621) return "acrylic";
  return "none";
}

export function materialOptions(material: Material, solid: string): Pick<BrowserWindowConstructorOptions, "backgroundColor" | "vibrancy" | "visualEffectState" | "backgroundMaterial"> {
  return material === "none" ? { backgroundColor: solid } : { ...windowBackdrops[material] };
}

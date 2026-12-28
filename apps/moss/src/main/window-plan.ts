// Match MOSS Code's native sidebar. A colour alone is not a desktop backdrop.
import type { BrowserWindowConstructorOptions } from "electron";
import { windowBackdrops } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { windowButtons } from "../../../desktop/src/main/window";

/** Leave moving, double-clicking and snapping to the native frame. On Wayland the compositor owns the whole caption. */
export function titleBar(input: { platform: NodeJS.Platform; wayland: boolean; material: Material; dark: boolean; contrast?: { solid: string; symbol: string } }): Pick<BrowserWindowConstructorOptions, "titleBarStyle" | "trafficLightPosition" | "titleBarOverlay" | "frame"> {
  if (input.platform === "darwin") return { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 9, y: 13 } };
  const colours = input.contrast ?? (input.dark ? { solid: "#131313", symbol: "#F2F2F2" } : { solid: "#F6F6F6", symbol: "#111111" });
  const buttons = windowButtons({ platform: input.platform, wayland: input.wayland, acrylic: input.material === "acrylic" && !input.contrast, ...colours });
  return buttons ? { titleBarStyle: "hidden", titleBarOverlay: { ...buttons, height: 44 } } : { frame: true };
}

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

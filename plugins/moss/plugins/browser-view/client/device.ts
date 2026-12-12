// The device the panel shows the page in: Fit (the page fills the panel, as ever), or a phone or a tablet at its own
// size inside a frame the panel draws around the live view.
//
// The live view is a native view drawn over the frame at exactly the frame's size, one CSS pixel to one, so a device
// is only ever a size and the bezel around it. Nothing is scaled: when the panel is smaller than the device plus its
// bezel, each side is cut to what fits and the page lays out at that size.
import type { Viewport } from "./types";

export type DeviceKind = "fit" | "phone" | "tablet";

export interface DeviceChoice {
  kind: DeviceKind;
  /** Landscape: the preset's sides swapped. Kept while the kind changes; Fit ignores it. */
  rotated: boolean;
}

export const FIT: DeviceChoice = { kind: "fit", rotated: false };

/** Portrait sizes in CSS pixels. */
export const PRESETS = {
  phone: { width: 390, height: 844 },
  tablet: { width: 820, height: 1180 },
} as const satisfies Record<Exclude<DeviceKind, "fit">, Viewport>;

/** The bezel's thickness on every side, in pixels: drawn around the frame, never over it. */
export const BEZEL = 14;

export const KINDS: readonly DeviceKind[] = ["fit", "phone", "tablet"];

/** The device's own size (portrait or rotated); none for Fit. */
export function presetSize(choice: DeviceChoice): Viewport | null {
  if (choice.kind === "fit") return null;
  const p = PRESETS[choice.kind];
  return choice.rotated ? { width: p.height, height: p.width } : { width: p.width, height: p.height };
}

/** The size the page lays out at: the device's, each side cut to what the stage leaves once the bezel is drawn. None
 *  when the stage has no room (or no size yet). */
export function deviceViewport(choice: DeviceChoice, stage: Viewport | null): Viewport | null {
  const preset = presetSize(choice);
  if (preset === null || stage === null) return null;
  const width = Math.min(preset.width, Math.floor(stage.width) - 2 * BEZEL);
  const height = Math.min(preset.height, Math.floor(stage.height) - 2 * BEZEL);
  return width > 0 && height > 0 ? { width, height } : null;
}

/** The Chrome major version the panel runs on (its own user agent), for the page's reduced user agent. */
const FALLBACK_MAJOR = "140";
export function chromeMajor(userAgent: string): string {
  return /Chrome\/(\d+)/.exec(userAgent)?.[1] ?? FALLBACK_MAJOR;
}

/** The user agent a device presents, in Chrome's reduced form: the phone carries the "Mobile" token and the tablet
 *  does not, as Android tablets do. */
export function deviceUserAgent(kind: Exclude<DeviceKind, "fit">, userAgent: string): string {
  return `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeMajor(userAgent)}.0.0.0 ${kind === "phone" ? "Mobile " : ""}Safari/537.36`;
}

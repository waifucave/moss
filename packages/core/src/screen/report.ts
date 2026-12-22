// What a viewer reported of its session, as the log says it: numbers only, nothing read from a screen.
import type { ScreenViewerNote } from "@waifucave/moss-protocol";

export type ScreenReport = Extract<ScreenViewerNote, { kind: "report" }>;

export function reportWords(r: ScreenReport): string {
  return `${Math.round(r.fps * 10) / 10} pictures a second, ${r.delayMs === undefined ? "no delay measured" : `${Math.round(r.delayMs)} ms from input to picture`}, ${r.width}x${r.height}${r.decodeMs === undefined ? "" : `, decode ${Math.round(r.decodeMs)} ms`}`;
}

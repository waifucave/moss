// How a watched screen runs, as the viewer sees it, and the few words a view says it in: pictures a second, the delay from an input to its
// picture, the size, which way the link runs and what holds it back.
import type { LinkPath, ScreenLimit } from "@waifucave/moss-protocol";
import { kitText } from "../ui/kit-text";

export interface ViewerNumbers {
  /** Pictures drawn in the last second. */
  fps: number;
  /** The pictures' bytes in the last second, in kilobits. */
  kbps: number;
  /** The size the computer sends, in pixels. */
  width: number;
  height: number;
  /** From an input to the first picture taken after it, drawn here: the middle one of the last few. Missing until one was measured. */
  delayMs?: number;
  /** Which way the link runs, when the computer says it. */
  path?: LinkPath;
  /** Why there are no more pictures than this, when there is a reason. `viewer`: this window can't keep up. */
  limit?: ScreenLimit | "viewer";
}

/** What to say when that screen doesn't show the person's desktop. */
export function sessionLine(session: "locked" | "otherUser", controlling: boolean): string {
  if (session === "otherUser") return kitText("moss.kit.screen.otherUser");
  return controlling ? kitText("moss.kit.screen.lockedControl") : kitText("moss.kit.screen.locked");
}

/** What stands beside the button that goes back to only watching. */
export const inControl = (): string => kitText("moss.kit.screen.control");

/** What a relayed session says (`SCREEN_RELAY_NOTICE`), in the window's language. */
export const relayLine = (): string => kitText("moss.kit.screen.limit.relay");

/** Nothing changes on that screen, so no pictures come: that is no fault. */
const still = (n: ViewerNumbers): boolean => n.fps < 1 && (n.limit === undefined || n.limit === "quiet");

/** The line a view shows: "31 pictures a second · 45 ms · 2880 × 1800 · Direct". */
export function numbersLine(n: ViewerNumbers): string {
  const fps = n.fps > 0 && n.fps < 10 ? Math.round(n.fps * 10) / 10 : Math.round(n.fps);
  return [
    still(n) ? kitText("moss.kit.screen.still") : kitText("moss.kit.screen.rate", { count: fps }),
    ...(n.delayMs !== undefined ? [`${Math.round(n.delayMs)} ms`] : []),
    `${n.width} × ${n.height}`,
    ...(n.path !== undefined ? [kitText(`moss.kit.screen.path.${n.path}`)] : []),
  ].join(" · ");
}

/** Why it is no better, in one short sentence, or undefined when nothing holds it back. */
export function limitLine(n: ViewerNumbers): string | undefined {
  return n.limit === undefined || still(n) ? undefined : kitText(`moss.kit.screen.limit.${n.limit}`);
}

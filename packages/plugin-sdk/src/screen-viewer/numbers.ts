// How a watched screen runs, as the viewer sees it, and the few words a view says it in: pictures a second, the delay from an input to its
// picture, the size, which way the link runs and what holds it back.
import type { LinkPath, ScreenLimit } from "@waifucave/moss-protocol";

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

const PATH_WORDS: Record<LinkPath, string> = { lan: "Same network", direct: "Direct", relay: "Through a relay" };
const LIMIT_WORDS: Record<ScreenLimit | "viewer", string> = {
  relay: "Less detail: the connection goes through a relay",
  shared: "Less detail: another device is watching through a relay",
  preview: "Still pictures until you take over",
  encoder: "Still pictures: that environment can't make video",
  link: "The connection is slow",
  busy: "That environment is busy",
  quiet: "Little is moving on the screen",
  viewer: "This window can't keep up",
};

/** What to say when that screen doesn't show the person's desktop. */
export function sessionLine(session: "locked" | "otherUser", controlling: boolean): string {
  if (session === "otherUser") return "Another user is on that screen.";
  return controlling ? "Locked. Type its password as you would there." : "Locked. Take over to type its password.";
}

/** What stands beside the button that goes back to only watching. */
export const IN_CONTROL = "You're in control";

/** Nothing changes on that screen, so no pictures come: that is no fault. */
const still = (n: ViewerNumbers): boolean => n.fps < 1 && (n.limit === undefined || n.limit === "quiet");

/** The line a view shows: "31 pictures a second · 45 ms · 2880 × 1800 · Direct". */
export function numbersLine(n: ViewerNumbers): string {
  const fps = n.fps > 0 && n.fps < 10 ? Math.round(n.fps * 10) / 10 : Math.round(n.fps);
  return [
    still(n) ? "Screen is still" : `${fps} ${fps === 1 ? "picture" : "pictures"} a second`,
    ...(n.delayMs !== undefined ? [`${Math.round(n.delayMs)} ms`] : []),
    `${n.width} × ${n.height}`,
    ...(n.path !== undefined ? [PATH_WORDS[n.path]] : []),
  ].join(" · ");
}

/** Why it is no better, in one short sentence, or undefined when nothing holds it back. */
export function limitLine(n: ViewerNumbers): string | undefined {
  return n.limit === undefined || still(n) ? undefined : LIMIT_WORDS[n.limit];
}

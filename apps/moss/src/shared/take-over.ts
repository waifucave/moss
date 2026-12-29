// Taking a bot's browser tab over from MOSS's side panel (the owner's ruling of 2026-12-10): the port the window's bridge
// serves for it, and the one rule the window and main both read. The window (`window/panel/takeover.ts`) draws and maps the
// person's input; main (`main/take-over.ts`) checks it and sends it to the engine.
import type { TabInputEvent } from "@waifucave/moss-protocol";

/** The bot's browser tab as a picture shows it. */
export interface TakeOverTab {
  /** The tab's id. */
  tab: string;
  title: string;
  /** Whether the person holds it now: the bot's commands on it wait. */
  held: boolean;
}

/** What MOSS's main process gives the panel for a picture that is a bot's browser tab. */
export interface TabTakeOver {
  /** The tab behind a picture, or undefined when the picture is not a browser tab (a screen, another tool) or not one tab
   *  (a bot with several open): those stay watch only. */
  tab(pictureId: string): Promise<TakeOverTab | undefined>;
  /** The tab's hold changed (the person's input took it, a give-back, the view letting it go, main refusing the take).
   *  Returns the way to stop listening. */
  onHeld(fn: (tab: string, held: boolean) => void): () => void;
  /** The person's input, in the tab's own pixels. Fire and forget: main refuses what isn't the person's own. */
  input(tab: string, events: readonly TabInputEvent[]): void;
  /** The person's "Take over": the bot waits from now on, before anything was pressed on the page. */
  take?(tab: string): Promise<boolean>;
  /** The person's "Give back": true when the engine let the tab go. */
  giveBack(tab: string): Promise<boolean>;
}

/** Whether one event means the person is using the tab, and so takes it: a press, a key going down or a typed character,
 *  an IME's text. A move, a release, a leave, a key up and the wheel do not (a wheel turn over a tab nobody has is the page's
 *  own scroll, and one after a give-back must not take it again). */
export function takes(ev: TabInputEvent): boolean {
  return ev.kind === "ime" || (ev.kind === "mouse" && ev.type === "down") || (ev.kind === "key" && ev.type !== "up");
}

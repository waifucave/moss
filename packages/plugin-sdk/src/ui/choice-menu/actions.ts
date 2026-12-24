import type { ReactNode } from "react";

/** One thing the person can have MOSS Code do now, or one setting: what the search window lists and the composer's slash menu names. The shell
 *  builds the window's own; a part hands the ones of its own session over (`onActions`). */
export interface WindowAction {
  id: string;
  /** What it does, as a row says it ("Open the changes"). */
  title: string;
  /** Its word after the slash ("diff"); without one it isn't in the slash menu. */
  name?: string;
  /** One sentence more. */
  about: string;
  icon?: ReactNode;
  /** Its keys, as written on this system. */
  keys?: string;
  /** Other words it is found by. */
  words?: readonly string[];
  /** What is set now ("Local"). */
  value?: string;
  /** It takes text after its name: what the empty place says. */
  takes?: string;
  /** It is listed and can't be picked: why. */
  unavailable?: string;
  /** A setting rather than something to do. */
  setting?: true;
  /** Called inside the person's own key press or click, never later: what it asks of the engine needs that press. */
  run(rest?: string): void;
}

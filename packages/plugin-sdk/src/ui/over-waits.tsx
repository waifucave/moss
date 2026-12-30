import { FadingText } from "./FadingText";
import { kitText } from "./kit-text";
// What waits for the person under a window over the window (Settings, a new project, a session's move): a request for permission or a question lies in
// its conversation, where they aren't looking. One line over the dimmed window says so, and a press leads there; the window over it steps aside
// meanwhile, kept as it is, and is back once that is answered. The shell knows both and says them here; each dimmed ground draws the line.
import { createContext, useContext, useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";

export interface OverWaits {
  /** The one that has waited longest, by name. */
  who: string;
  /** How many more wait. */
  more: number;
  go(): void;
}
export interface OverState {
  waits?: OverWaits;
  /** How many windows over the window stand aside now. One that was open before a press on its line does; one opened since doesn't. */
  aside: number;
}
export const OverStateContext = createContext<OverState>({ aside: 0 });

/** The line itself, for a window with a context of its own (MOSS's). */
export function OverWaitsLine({ who, more, go }: OverWaits): ReactNode {
  return (
    <div className="cl-over-waits" role="status">
      <button type="button" className="cl-over-waits__line" data-over-waits="" onClick={go}>
        <span className="cl-over-waits__dot" aria-hidden="true" />
        <FadingText className="cl-over-waits__who" text={who} />
        <span>{more > 0 ? kitText("moss.kit.wait.others", { count: more }) : kitText("moss.kit.wait.one")}</span>
        <span className="cl-over-waits__show">{kitText("moss.kit.wait.show")}</span>
      </button>
    </div>
  );
}

/** For a dimmed ground: the line to draw in it, and whether it stands aside (nothing of it is drawn, all of it is kept). Back again, the focus is
 *  where the person left it. */
export function useOverWaits(ground: RefObject<HTMLElement | null>): { line: ReactNode; aside: boolean } {
  const { waits, aside: now } = useContext(OverStateContext);
  const opened = useRef(now);
  const aside = now > opened.current;
  const had = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const el = ground.current;
    if (el === null) return;
    const focused = (e: FocusEvent) => { if (e.target instanceof HTMLElement && e.target.closest("[data-over-waits]") === null) had.current = e.target; };
    el.addEventListener("focusin", focused);
    return () => el.removeEventListener("focusin", focused);
  }, [ground]);
  const was = useRef(aside);
  useLayoutEffect(() => {
    if (was.current && !aside && had.current?.isConnected === true) had.current.focus();
    was.current = aside;
  }, [aside]);
  return { line: waits === undefined || aside ? null : <OverWaitsLine {...waits} />, aside };
}

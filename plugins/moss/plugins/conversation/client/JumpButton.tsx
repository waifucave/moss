// The way back down, above the box: one round button with an arrow, or the running dots while the agent works. With new answers below it widens
// into a pill that counts them, and it narrows and goes the same way.
import { useEffect, useRef, useState } from "react";
import { IconArrowDown } from "./icons";
import { RunningDots } from "./Running";
import { S } from "./strings";

/** As long as its going takes (`code-look.css`). */
const GOING_MS = 220;

export function JumpButton({ shown, count, running, onPress }: { shown: boolean; count: number; running: boolean; onPress: () => void }) {
  const [there, setThere] = useState(shown);
  if (shown && !there) setThere(true);
  useEffect(() => {
    if (shown || !there) return;
    const t = setTimeout(() => setThere(false), GOING_MS);
    return () => clearTimeout(t);
  }, [shown, there]);
  // While it narrows it still says what it said.
  const words = useRef("");
  if (count > 0) words.current = S.newReplies(count);
  if (!there) return null;
  const wide = shown && count > 0;
  const name = wide ? words.current : S.jumpToLatest;
  return (
    <button type="button" className="cl-conv__jump" data-wide={wide || undefined} data-running={running || undefined} data-going={!shown || undefined} aria-label={name} {...(wide ? {} : { title: name })} {...(shown ? {} : { "aria-hidden": true, tabIndex: -1 })} onClick={shown ? onPress : undefined}>
      <span className="cl-conv__jump-mark" aria-hidden="true">{running ? <RunningDots /> : <IconArrowDown />}</span>
      <span className="cl-conv__jump-words" aria-hidden="true"><span>{words.current}</span></span>
    </button>
  );
}

import { windowText } from "../window-text";
// The way back to the conversation's end while the person reads further up: the iPad's and the iPhone's `JumpToEnd`. An arrow; dots while the
// bot thinks; "Answer" and the arrow once one came meanwhile. It grows in and shrinks away, and its width follows what it says.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { faceMotion } from "../faces/Face";

export type JumpKind = "arrow" | "thinking" | "answer";
const SAYS: Record<JumpKind, string> = { get arrow() { return windowText("moss.bots.dynamic.jump"); }, get thinking() { return windowText("moss.bots.dynamic.thinkingJump"); }, get answer() { return windowText("moss.bots.dynamic.replyJump"); } };
export const calm = (): boolean => faceMotion.calm ?? matchMedia("(prefers-reduced-motion: reduce)").matches;

export function JumpToEnd({ shown, kind, onPress }: { shown: boolean; kind: JumpKind; onPress: () => void }) {
  const ref = useRef<HTMLButtonElement>(null), wide = useRef<number | undefined>(undefined);
  /** It stays a moment longer than it is wanted, to go as it came; and says until then what it said. */
  const [there, setThere] = useState(shown);
  const said = useRef(kind);
  if (shown) said.current = kind;
  if (shown && !there) setThere(true);
  useEffect(() => {
    if (shown || !there) return;
    const t = setTimeout(() => setThere(false), calm() ? 0 : 180);
    return () => clearTimeout(t);
  }, [shown, there]);
  const now = said.current;
  useLayoutEffect(() => {
    const el = ref.current, before = wide.current;
    wide.current = el?.offsetWidth;
    if (el === null || before === undefined || before === wide.current || calm() || typeof el.animate !== "function") return;
    el.animate([{ width: `${before}px` }, { width: `${wide.current}px` }], { duration: 200, easing: "cubic-bezier(0.2, 0.9, 0.3, 1)" });
  }, [now, there]);
  if (!there) return null;
  return (
    <button ref={ref} type="button" className="jump" data-jump={now} data-gone={!shown || undefined} aria-label={SAYS[now]} title={SAYS[now]} onMouseDown={(e) => e.preventDefault()} onClick={onPress}>
      {now === "thinking" ? <><i /><i /><i /></> : <>{now === "answer" ? <span>{windowText("moss.bots.answer")}</span> : null}<MossIcon name="arrow-down" size={21} /></>}
    </button>
  );
}

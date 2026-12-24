// What says that work goes on: three moving dots in the person's colour, and the seconds since it began. The seconds are a leaf with a
// clock of its own: a tick draws that one number again, never a row or the transcript.
import { useEffect, useState } from "react";
import { dayLabel, formatAgo, formatElapsed, formatTime } from "./format";
import type { ConversationFormat, SharedTime } from "./types";

export function RunningDots() {
  return (
    <span className="cl-conv-dots" aria-hidden="true">
      <span className="cl-conv-dots__dot" />
      <span className="cl-conv-dots__dot" />
      <span className="cl-conv-dots__dot" />
    </span>
  );
}

/** The time since `since`, a second at a time. `now` is the view's own clock when it last read it: the count goes on from there. */
export function Elapsed({ since, now }: { since: SharedTime; now: SharedTime }) {
  const [start] = useState(() => ({ at: Date.now(), shown: Math.max(0, now - since) }));
  const [ms, setMs] = useState(start.shown);
  useEffect(() => {
    const t = setInterval(() => setMs(start.shown + Date.now() - start.at), 1000);
    return () => clearInterval(t);
  }, [start]);
  // Not read aloud every second: the turn's state is said once, in the view's status line.
  return <span className="cl-conv-elapsed" aria-hidden="true">{formatElapsed(ms)}</span>;
}

/** Every "ago" on screen counts by one clock, which runs only while there is one. */
const watching = new Set<() => void>();
let clock: ReturnType<typeof setInterval> | undefined;
function onMinute(fn: () => void): () => void {
  watching.add(fn);
  clock ??= setInterval(() => { for (const f of watching) f(); }, 30_000);
  return () => {
    watching.delete(fn);
    if (watching.size === 0) { clearInterval(clock); clock = undefined; }
  };
}

/** How long ago something was, counted on from the shared clock's `now`; the exact time is its tooltip. */
export function Ago({ at, now, format, className }: { at: SharedTime; now: SharedTime; format: ConversationFormat; className: string }) {
  const [start] = useState(() => ({ at: Date.now(), shown: Math.max(0, now - at) }));
  const words = () => formatAgo(start.shown + Date.now() - start.at);
  const [said, setSaid] = useState(words);
  useEffect(() => onMinute(() => setSaid(words())), []); // eslint-disable-line react-hooks/exhaustive-deps
  const exact = `${dayLabel(at, now, format)}, ${formatTime(at, format)}`;
  return <time className={className} dateTime={new Date(at).toISOString()} title={exact}>{said}</time>;
}

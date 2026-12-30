// A talk that is open (the person speaks with a session aloud), over the box: what it does now, the newest words, and one press that ends it. The app's own
// sign: it stands as long as the engine says a talk is open, with or without word from the voice plugin (`phase` and the rest are that plugin's).
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { IconCross, IconMicOff, IconMicSmall, IconSpeakerOff } from "./icons";
import { S } from "./strings";
import type { ComposerTalkNow } from "./types";

const BARS = [[3.6, 3.7], [7.8, 11.4], [12, 17.1], [16.2, 9.8], [20.4, 5.4]] as const;

/** The wave: still while nothing is heard or said, moving while somebody speaks or may. */
export function TalkWave({ size = 18, moves }: { size?: number; moves?: string }) {
  return (
    <svg className="cl-talk__wave" data-moves={moves} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true" focusable="false">
      {BARS.map(([x, tall], i) => <path key={x} className="cl-talk__bar" style={{ animationDelay: `${i * -0.37}s` }} d={`M${x} ${12 - tall / 2} V${12 + tall / 2}`} />)}
    </svg>
  );
}

const clock = (ms: number): string => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };

function Running({ since, now }: { since: number; now?: number }) {
  const [at, setAt] = useState(now ?? Date.now());
  useEffect(() => {
    if (now !== undefined) return;
    const timer = setInterval(() => setAt(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [now]);
  return <span className="cl-talk__time" aria-hidden="true">{clock(at - since)}</span>;
}

/** One line with its end in sight; the beginning fades out where it is too long. */
function Words({ who, text }: { who: string; text: string }) {
  const at = useRef<HTMLSpanElement>(null);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const line = at.current;
    if (line === null) return;
    const look = (): void => setCut((line.firstElementChild?.getBoundingClientRect().width ?? 0) > line.clientWidth + 1);
    look();
    if (typeof ResizeObserver === "undefined") return;
    const seen = new ResizeObserver(look);
    seen.observe(line);
    return () => seen.disconnect();
  }, [text]);
  return <span ref={at} className="cl-talk__words" data-who={who} data-cut={cut || undefined} title={text}><bdi>{text}</bdi></span>;
}

export function Talk({ with: other, movedFrom, phase, since, now, words, muted, why, costUsd, unpriced, onEnd, onMicrophone, onHush, onSettings, onAway }: ComposerTalkNow) {
  if (phase === "over") {
    return (
      <div className="cl-talk" data-phase="over" role="status">
        <TalkWave />
        <span className="cl-talk__line" role={why !== undefined ? "alert" : undefined}><span className="cl-talk__state">{why ?? S.talk.over}</span>{why === undefined && costUsd !== undefined && <span className="cl-talk__more">{S.talk.cost(costUsd)}</span>}{why === undefined && unpriced === true && <span className="cl-talk__more">{S.talk.unpriced}</span>}</span>
        {why !== undefined && onSettings !== undefined && <button type="button" className="cl-talk__press" onClick={onSettings}>{S.talk.settings}</button>}
        <button type="button" className="cl-talk__icon" aria-label={S.dismiss} title={S.dismiss} onClick={onAway}><IconCross /></button>
      </div>
    );
  }
  const quiet = muted === true && phase === "listening";
  const state = other !== undefined ? (other.name === undefined ? S.talk.elsewhere : S.talk.with) : quiet ? S.talk.off : phase === undefined ? S.talk.on : S.talk.phase[phase];
  return (
    <div className="cl-talk" data-phase={phase} data-muted={muted || undefined} role="group" aria-label={S.talk.on}>
      <TalkWave {...(quiet || phase === undefined ? {} : { moves: phase })} />
      <span className="cl-talk__line">
        <span className="cl-talk__state" role="status">{state}</span>
        {other?.name !== undefined && <button type="button" className="cl-talk__with" disabled={other.onGo === undefined} onClick={other.onGo}>{other.name}</button>}
        {why !== undefined ? <span className="cl-talk__why" role="alert">{why}</span>
          : other !== undefined ? null
          : words !== undefined && words.text !== "" ? <Words {...words} />
          : movedFrom !== undefined && <span className="cl-talk__more">{S.talk.moved(movedFrom)}</span>}
      </span>
      <Running since={since} {...(now !== undefined ? { now } : {})} />
      {other === undefined && phase === "speaking" && onHush !== undefined && <button type="button" className="cl-talk__icon" aria-label={S.talk.hush} title={S.talk.hush} onClick={onHush}><IconSpeakerOff /></button>}
      {onMicrophone !== undefined && (
        <button type="button" className="cl-talk__icon" aria-pressed={muted === true} aria-label={muted ? S.talk.micOn : S.talk.micOff} title={muted ? S.talk.micOn : S.talk.micOff} onClick={() => onMicrophone(muted === true)}>
          {muted ? <IconMicOff /> : <IconMicSmall />}
        </button>
      )}
      {onEnd !== undefined && <button type="button" className="cl-talk__press" onClick={onEnd}>{S.talk.end}</button>}
    </div>
  );
}

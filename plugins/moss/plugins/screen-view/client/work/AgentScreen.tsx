// The Screen page of a bot or a coding session at a computer, in both apps: the newest picture it took, under it what it does, and "Take over", which shows that
// computer's screen itself in the picture's place, with the person's hand on it, until "Give back". The agent waits from before anything is pressed: the screen is
// taken through this window's own watch of it, and only then does the view send a click or a key.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ScreenView, type ScreenSources } from "../ScreenView";
import { windowText } from "../window-text";
import { OPENSKY_LOGO } from "./logo";
import { doingWords, type Work, type WorkPicture, type WorkPort } from "./work";

/** Under the picture: what it does there, as it said it, and the sign of what it works the screen with. */
export function ScreenFoot({ words, status }: { words: string; status?: boolean }) {
  return <p className="cl-use-screen__foot"><span data-screen-doing {...(status === true ? { role: "status" } : {})}>{words}</span><img src={OPENSKY_LOGO} alt={windowText("moss.screen-view.work.sign")} width={24} height={24} draggable={false} /></p>;
}

export function AgentScreen({ name, work, picture, port, sources, instead }: {
  name: string; work: Work; picture: WorkPicture | undefined; port: WorkPort; sources?: ScreenSources;
  /** What stands in the picture's place, with its own words and buttons: a page of the built-in browser this window can take over itself. */
  instead?: ReactNode;
}) {
  /** The computer whose screen this window has, or is about to. */
  const [taking, setTaking] = useState<{ computer: string; n: number }>();
  const [held, setHeld] = useState(false);
  const [refused, setRefused] = useState(false);
  const who = { ...(work.bot === undefined ? {} : { bot: work.bot }), ...(work.session === undefined ? {} : { session: work.session }) };
  const latest = useRef({ port, who, computer: undefined as string | undefined });
  latest.current = { ...latest.current, port, who };
  const letGo = (): void => {
    const { computer, port: p, who: w } = latest.current;
    latest.current.computer = undefined;
    if (computer !== undefined) void p.giveBack(w, computer);
  };
  const back = (): void => { letGo(); setHeld(false); setTaking(undefined); };
  // The page goes away with the screen in hand: the agent has it back at once.
  useEffect(() => letGo, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { back(); setRefused(false); }, [work.bot, work.session, work.computer]); // eslint-disable-line react-hooks/exhaustive-deps
  // (What this window has it can always give back.)
  const can = held || sources !== undefined && work.here !== true && work.on !== "browser" && (work.taken === undefined || work.taken.mine === true);
  const n = useN(taking);
  if (instead !== undefined) return <section className="cl-use-screen" data-agent-screen>{instead}</section>;
  return (
    <section className="cl-use-screen" data-agent-screen data-held={held || undefined}>
      {taking !== undefined && sources !== undefined ? (
        <ScreenView
          sources={sources} pick={{ computer: taking.computer, n }}
          hold={{
            take: async (stream) => {
              const ok = await latest.current.port.take(latest.current.who, taking.computer, stream);
              if (ok) { latest.current.computer = taking.computer; setHeld(true); }
              return ok;
            },
            gone: (why) => { setRefused(why === "refused"); back(); },
          }}
        />
      ) : (
        <div className="cl-use-screen__view" role="img" aria-label={windowText("moss.screen-view.work.screenOf", { name })} style={picture === undefined ? undefined : { aspectRatio: `${picture.width} / ${picture.height}` }}>
          {picture !== undefined ? <img src={picture.url} alt="" draggable={false} /> : null}
          {picture !== undefined && work.pointer !== undefined ? <span className="cl-use-screen__pointer" aria-hidden="true" style={{ left: `${work.pointer.x * 100}%`, top: `${work.pointer.y * 100}%` }} /> : null}
        </div>
      )}
      <ScreenFoot status={held || refused} words={refused && !held ? windowText("moss.screen-view.work.notTaken") : held ? windowText("moss.screen-view.work.waits", { name }) : doingWords(name, work)} />
      {/* The one place for a button. On the computer it works on there is none: the person is there. */}
      {can ? <button type="button" className="cl-use-screen__take" {...(held ? { "data-give-back": "" } : { "data-take": "" })} disabled={taking !== undefined && !held} onClick={() => { if (held) back(); else { setRefused(false); setTaking({ computer: work.computer, n: 1 }); } }}>{held ? windowText("moss.screen-view.work.giveBack") : windowText("moss.screen-view.ui.takeOver")}</button> : null}
    </section>
  );
}

/** Counts the times a screen was asked for, which is what `ScreenView` opens one by. */
function useN(taking: object | undefined): number {
  const n = useRef(0), was = useRef<object>(undefined);
  if (taking !== undefined && taking !== was.current) n.current++;
  was.current = taking;
  return n.current;
}

// A bot's character at the top of its chat in MOSS: that bot's own pick, moved by that bot alone, from the shoulders up (`styles.css`).
// MOSS draws it in a document of its own and hears here whether it stands; where it doesn't, the bot's face does.
import { useEffect, useRef, useState } from "react";
import { useSetting } from "./choice";
import { Figure } from "./figure";
import { PortraitOnly } from "./portrait";
import { given } from "../shared/none";

export function BotFigure({ bot, stands, still, small }: { bot: string; stands(now: boolean): void; /** Only its portrait, for a bot that has none. */ still?: boolean; /** The sidebar's: drawn at a low rate. */ small?: boolean }) {
  return still === true ? <PortraitOnly bot={bot} /> : <Head bot={bot} stands={stands} small={small === true} />;
}

/** A renderer is asked which cells it draws in (the prop `shape`), which ours read off the canvas itself. One that says none is taken at the word that its
 *  model is there, once the page has had frames for so long. */
export const NO_SHAPE_MS = 10_000;

function Head({ bot, stands, small }: { bot: string; stands(now: boolean): void; small: boolean }) {
  const figure = given(useSetting<string>("botFigure", bot));
  const [now, setNow] = useState<{ of?: string; there: boolean; drawn: boolean }>({ there: false, drawn: false });
  const there = now.of === figure && now.there, drawn = there && now.drawn;
  const told = useRef(false), tell = useRef<(now: boolean) => void>(() => {});
  tell.current = (on) => { if (told.current !== on) { told.current = on; stands(on); } };
  // It stands once something of it is really drawn, not once its model is read: the bot's face goes then, and until the first picture nothing at all would
  // stand there (a slow machine takes seconds for it). What was drawn is on the screen two frames on.
  useEffect(() => {
    if (!drawn) return tell.current(false);
    let id = requestAnimationFrame(() => { id = requestAnimationFrame(() => tell.current(true)); });
    return () => cancelAnimationFrame(id);
  }, [drawn]);
  useEffect(() => {
    if (!there || drawn) return;
    let had = 0, last = performance.now(), id = requestAnimationFrame(function frame(at) {
      had += Math.min(250, Math.max(0, at - last)); last = at;
      if (had >= NO_SHAPE_MS) return setNow((was) => ({ ...was, drawn: true }));
      id = requestAnimationFrame(frame);
    });
    return () => cancelAnimationFrame(id);
  }, [there, drawn]);
  if (figure === "") return null;
  return <Figure key={figure} place="head" screen={{ bot, figure, ...(small ? { small } : {}), ...(drawn ? {} : { shape: true }), heard: (n) => setNow((was) => {
    const on = n.id === figure && n.names !== undefined, next = { of: figure, there: on, drawn: on && ((was.of === figure && was.drawn) || n.shape?.cells.includes("1") === true) };
    return was.of === next.of && was.there === next.there && was.drawn === next.drawn ? was : next;
  }) }} />;
}

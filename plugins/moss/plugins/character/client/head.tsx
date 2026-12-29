// A bot's character at the top of its chat in MOSS: that bot's own pick, moved by that bot alone, from the shoulders up (`styles.css`).
// MOSS draws it in a document of its own and hears here whether it stands; where it doesn't, the bot's face does.
import { useEffect, useRef } from "react";
import { useSetting } from "./choice";
import { Figure } from "./figure";
import { PortraitOnly } from "./portrait";
import { given } from "../shared/none";

export function BotFigure({ bot, stands, still }: { bot: string; stands(now: boolean): void; /** Only its portrait, for a bot that has none. */ still?: boolean }) {
  return still === true ? <PortraitOnly bot={bot} /> : <Head bot={bot} stands={stands} />;
}

function Head({ bot, stands }: { bot: string; stands(now: boolean): void }) {
  const figure = given(useSetting<string>("botFigure", bot));
  const told = useRef(false);
  const tell = (now: boolean) => { if (told.current !== now) { told.current = now; stands(now); } };
  useEffect(() => { if (figure === "") tell(false); }, [figure]);
  if (figure === "") return null;
  return <Figure key={figure} place="head" screen={{ bot, figure, heard: (now) => tell(now.id === figure && now.names !== undefined) }} />;
}

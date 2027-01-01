// While a bot uses the computer its thinking bubble closes round what it sees there, one picture after the other: the line stays on top, with
// OpenSky's logo at its right. A press opens the bot's screen beside the chat, where the person takes over.
import { useEffect, useState } from "react";
import { bridge } from "../bridge";
import { inertFrame } from "../panel/SidePanel";
import { OPENSKY_LOGO } from "./openskyLogo";
import type { BotRow, PictureRow } from "../../shared/view";

/** The picture of the computer the bot works on in this turn; none: it uses no computer. */
export function useComputer(bot: BotRow, live: boolean): PictureRow | undefined {
  const [picture, setPicture] = useState<PictureRow>();
  // A picture starts and ends with the bot's tool use, so the list is read again whenever the feed says the bot moved on.
  useEffect(() => {
    if (!live) { setPicture(undefined); return; }
    let here = true;
    void bridge().pictures(bot.id).then((p) => { if (here) setPicture((was) => { const now = "waiting" in p ? undefined : p[0]; return now?.id === was?.id ? was : now; }); }, () => undefined);
    return () => { here = false; };
  }, [bot.id, live, bot.mood, bot.tool, bot.step]);
  return live ? picture : undefined;
}

/** Who uses which computer: read out with the card, and on its line while someone else has control. */
export function computerWords(name: string, { computer, browser, held }: Pick<PictureRow, "computer" | "browser" | "held">): string {
  const place = computer ?? "your computer";
  return held !== undefined ? `${held} has control of ${place}` : `${name} is using ${browser === true ? "a browser" : place}`;
}

/** The newest picture of it; none before the bot has looked. */
export function useFrame(picture: PictureRow | undefined): string | undefined {
  const [frame, setFrame] = useState<{ id: string; url: string }>(), id = picture?.id;
  useEffect(() => {
    if (id === undefined) { setFrame(undefined); return; }
    const off = bridge().onPictureFrame((f) => { const url = f.id === id ? inertFrame(f.url) : undefined; if (url !== undefined) setFrame({ id, url }); });
    void bridge().openPicture(id);
    return () => { off(); bridge().closePicture(id); };
  }, [id]);
  return frame !== undefined && frame.id === id ? frame.url : undefined;
}

/** What the thinking bubble has in it besides its line. */
export function ScreenInBubble({ name, picture, frame, onOpen }: { name: string; picture: PictureRow; frame: string; onOpen: () => void }) {
  return (
    <>
      <img className="computer-card__logo" src={OPENSKY_LOGO} alt="" width={24} height={24} draggable={false} />
      <span className="computer-card__view" style={{ aspectRatio: `${picture.width} / ${picture.height}` }}><img src={frame} alt="" draggable={false} /></span>
      <button type="button" className="computer-card__open" aria-label={`${computerWords(name, picture)}. Open its screen`} onClick={onOpen} />
    </>
  );
}

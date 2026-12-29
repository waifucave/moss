// While a bot uses the computer: what it sees there, one picture after the other, and under it who does so. A press opens the bot's screen
// beside the chat, where the person takes over.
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

/** What the card's bar says. */
export function computerWords(name: string, { computer, browser, held }: Pick<PictureRow, "computer" | "browser" | "held">): string {
  const place = computer ?? "your computer";
  return held !== undefined ? `${held} has control of ${place}` : `${name} is using ${browser === true ? "a browser" : place}`;
}

export function ComputerCard({ name, picture, onOpen }: { name: string; picture: PictureRow; onOpen: () => void }) {
  const [frame, setFrame] = useState<string>(), words = computerWords(name, picture);
  useEffect(() => {
    const off = bridge().onPictureFrame((f) => { const url = f.id === picture.id ? inertFrame(f.url) : undefined; if (url !== undefined) setFrame(url); });
    void bridge().openPicture(picture.id);
    return () => { off(); bridge().closePicture(picture.id); };
  }, [picture.id]);
  return (
    <button type="button" className="computer-card" data-bubble="card" aria-label={`${words}. Open its screen`} onClick={onOpen}>
      {/* Before it has looked there is the bar alone. */}
      {frame !== undefined ? <span className="computer-card__view" style={{ aspectRatio: `${picture.width} / ${picture.height}` }}><img src={frame} alt="" draggable={false} /></span> : null}
      <span className="computer-card__foot"><span>{words}</span><img src={OPENSKY_LOGO} alt="OpenSky" width={24} height={24} draggable={false} /></span>
    </button>
  );
}

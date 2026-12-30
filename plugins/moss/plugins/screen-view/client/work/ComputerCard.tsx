// The last thing in a chat while the bot or the coding session uses a computer: what it sees there, one picture after the other, and under it who does so and where.
// A press opens its screen, where the person takes over. No picture yet, or none to be had: the bar alone.
import { windowText } from "../window-text";
import { OPENSKY_LOGO } from "./logo";
import { workWords, type Work, type WorkPicture } from "./work";

export function ComputerCard({ name, work, picture, onOpen }: { name: string; work: Work; picture: WorkPicture | undefined; onOpen: () => void }) {
  const words = workWords(name, work);
  return (
    <button type="button" className="cl-use-card" data-computer-card data-on={work.on} data-taken={work.taken === undefined ? undefined : work.taken.mine ? "mine" : "other"} aria-label={windowText("moss.screen-view.work.open", { words })} onClick={onOpen}>
      {picture !== undefined ? <span className="cl-use-card__view" style={{ aspectRatio: `${picture.width} / ${picture.height}` }}><img src={picture.url} alt="" draggable={false} /></span> : null}
      <span className="cl-use-card__foot"><span>{words}</span><img src={OPENSKY_LOGO} alt="" width={24} height={24} draggable={false} /></span>
    </button>
  );
}

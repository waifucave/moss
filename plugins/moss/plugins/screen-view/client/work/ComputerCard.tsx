// While a bot or a coding session uses a computer its thinking bubble closes round what it sees there, one picture after the other: the line stays on top, with OpenSky's
// logo at its right. This is what the bubble has in it besides its line, in both apps; the one it stands in wears `cl-use-bubble` once there is a picture. A press
// opens its screen, where the person takes over. No picture yet, or none to be had: the bubble as it always is, which can be pressed all the same.
import { windowText } from "../window-text";
import { OPENSKY_LOGO } from "./logo";
import { workWords, type Work, type WorkPicture } from "./work";

export function ScreenInBubble({ name, work, picture, onOpen }: { name: string; work: Work; picture: WorkPicture | undefined; onOpen: () => void }) {
  return (
    <>
      {picture !== undefined ? <>
        <img className="cl-use-bubble__logo" src={OPENSKY_LOGO} alt="" width={24} height={24} draggable={false} />
        <span className="cl-use-bubble__view" style={{ aspectRatio: `${picture.width} / ${picture.height}` }}><img src={picture.url} alt="" draggable={false} /></span>
      </> : null}
      <button
        type="button" className="cl-use-bubble__open" data-computer-card data-on={work.on} data-taken={work.taken === undefined ? undefined : work.taken.mine ? "mine" : "other"}
        aria-label={windowText("moss.screen-view.work.open", { words: workWords(name, work) })} onClick={onOpen}
      />
    </>
  );
}

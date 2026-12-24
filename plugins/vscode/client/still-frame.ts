// The editor's page gets its idle moments while it starts. The workbench makes about 200 of its parts "when idle" (its Restricted Mode mark
// and its trust commands among them), each after 500 ms at the latest. Chromium gives a frame of another site no idle moment while nothing in
// it is drawn, and a folder opened with no file is such a still page: every part waited its 500 ms, and the editor said nothing of the
// folder's trust for up to a minute with a second of work to do. A change of what is seen of the frame makes Chromium draw it, and the
// idle moments come with that. So while the page starts its lowest row of pixels is left out for a moment, again and again: that row is the status
// bar's own ground, which has the colour of the panel behind it, and the page isn't laid out anew.
const EVERY_MS = 250;
const LEFT_OUT_MS = 60;
/** How long a page starts, counted from its load: the parts made last come some seconds after the first ones. */
export const STARTS_MS = 30_000;

/** Keeps `frame` drawn while its page starts; the answer ends it (closed, or another page). */
export function drawWhileStarting(frame: HTMLElement): () => void {
  let whole: ReturnType<typeof setTimeout> | undefined;
  const show = () => { frame.style.clipPath = ""; };
  const beat = setInterval(() => {
    frame.style.clipPath = "inset(0 0 1px)";
    whole = setTimeout(show, LEFT_OUT_MS);
  }, EVERY_MS);
  const stop = () => { clearInterval(beat); clearTimeout(whole); clearTimeout(end); show(); };
  const end = setTimeout(stop, STARTS_MS);
  return stop;
}

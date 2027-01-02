// A bot's character in the sidebar, alive as at the top of its chat: it breathes, blinks and shows what the bot does. The still portrait stands until it
// can be drawn, and wherever it can't be, with less motion asked for or a low battery. Which are drawn, and by whom: live.ts.
import { useEffect, useRef, useState } from "react";
import type { BotRow } from "../../shared/view";
import { BotIcon } from "./BotIcon";
import { live, useCalm, useFigure, useLive, useStands } from "./live";

export function LivePortrait({ bot, size }: { bot: BotRow; size: number }) {
  const all = useLive(), calm = useCalm(), id = bot.id;
  const box = useRef<HTMLSpanElement>(null), canvas = useRef<HTMLCanvasElement>(null);
  const [seen, setSeen] = useState(typeof IntersectionObserver === "undefined");
  const [painted, setPainted] = useState(false);
  const open = all.head === id;
  useEffect(() => {
    if (box.current === null || typeof IntersectionObserver === "undefined") return;
    const o = new IntersectionObserver((e) => setSeen(e.at(-1)!.isIntersecting));
    o.observe(box.current);
    return () => o.disconnect();
  }, []);
  useEffect(() => (open || calm || !seen ? undefined : live.want(id)), [id, open, calm, seen]);
  // The open bot's: the drawing at the top of its chat, shown here too.
  const mirrors = open && !calm && seen && !all.saving;
  useEffect(() => {
    if (!mirrors) return;
    const side = Math.round(size * Math.min(3, Math.max(1, window.devicePixelRatio || 1)));
    const off = live.mirror(id, { side, paint: (picture) => {
      const at = canvas.current;
      if (at === null) return picture.close();
      if (at.width !== picture.width) { at.width = picture.width; at.height = picture.height; }
      at.getContext("bitmaprenderer")?.transferFromImageBitmap(picture);
      setPainted(true);
    } });
    return () => { off(); setPainted(false); };
  }, [mirrors, id, size]);
  const src = useFigure(id, all.rev, { small: true, on: all.given(id) })?.url;
  const { frame, stands } = useStands(src, { bot: id });
  useEffect(() => { if (stands) live.loaded(id); }, [stands, id]);
  const alive = open ? mirrors && painted : stands;
  return (
    <span ref={box} className="live-portrait" data-alive={alive ? "" : undefined} style={{ width: size, height: size }}>
      <BotIcon bot={bot} mood={bot.mood} size={size} />
      {mirrors ? <canvas ref={canvas} aria-hidden="true" /> : null}
      {src === undefined ? null : <iframe key={src} ref={frame} src={src} aria-hidden="true" tabIndex={-1} sandbox="allow-scripts allow-same-origin" referrerPolicy="no-referrer" />}
    </span>
  );
}

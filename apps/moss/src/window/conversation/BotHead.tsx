// What stands at the top of a bot's chat: its character where the person gave it one (its look page), else its face. The character is
// drawn in a document of its own, in a circle in the very place of the face, so the chat below stays where it is unless the person made it
// larger there. The face stands until the character does, and wherever it can't be drawn.
import { useEffect, useRef, useState } from "react";
import { bridge } from "../bridge";
import { Face } from "../faces/Face";
import type { BotRow, FigureSize } from "../../shared/view";

/** The document of the bot's character, asked again when a setting changed (`rev`). */
function useFigure(bot: string, rev: number): { url: string; size: FigureSize } | undefined {
  const [src, setSrc] = useState<{ bot: string; url: string; size: FigureSize }>();
  const open = useRef<string | undefined>(undefined);
  useEffect(() => {
    let live = true;
    const host = bridge();
    void host.figureOpen?.(bot, open.current).then((got) => {
      const url = got?.src;
      if (!live) { if (url !== undefined && url !== open.current) host.figureClose?.(url); return; }
      if (open.current !== undefined && open.current !== url) host.figureClose?.(open.current);
      open.current = url;
      setSrc(got === undefined ? undefined : { bot, url: got.src, size: got.size });
    }, () => undefined);
    return () => { live = false; };
  }, [bot, rev]);
  useEffect(() => () => { if (open.current !== undefined) bridge().figureClose?.(open.current); open.current = undefined; }, []);
  // Another bot's is never drawn under this one's name, not for a moment.
  return src?.bot === bot ? src : undefined;
}

export function BotHead({ bot, rev }: { bot: BotRow; rev: number }) {
  const figure = useFigure(bot.id, rev), src = figure?.url;
  const frame = useRef<HTMLIFrameElement>(null);
  const [standing, setStanding] = useState<string>();
  useEffect(() => {
    if (src === undefined) return;
    const heard = (e: MessageEvent) => {
      if (frame.current === null || e.source !== frame.current.contentWindow || `${e.origin}/` !== src || typeof e.data?.stands !== "boolean") return;
      setStanding(e.data.stands ? src : undefined);
    };
    window.addEventListener("message", heard);
    return () => window.removeEventListener("message", heard);
  }, [src]);
  const stands = figure !== undefined && standing === src;
  return (
    <div className="bot-head" data-character={stands ? "" : undefined} data-size={stands ? figure.size : undefined}>
      {stands ? null : <Face name={bot.name} {...(bot.face !== undefined ? { face: bot.face } : {})} mood={bot.mood} size={64} surface="header" />}
      {src === undefined ? null : <iframe key={src} ref={frame} className="bot-head__character" src={src} title="" aria-hidden="true" tabIndex={-1} sandbox="allow-scripts allow-same-origin" referrerPolicy="no-referrer" />}
    </div>
  );
}

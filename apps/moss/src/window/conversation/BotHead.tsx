// What stands at the top of a bot's chat: its character where the person gave it one (its look page), else its face. The character is
// drawn in a document of its own, in a circle in the very place of the face, so the chat below stays where it is unless the person made it
// larger there. The face stands until the character does, and wherever it can't be drawn. The sidebar shows this same drawing (faces/live.ts).
import { useEffect } from "react";
import { Face } from "../faces/Face";
import { live, useFigure, useStands } from "../faces/live";
import type { BotRow } from "../../shared/view";

export function BotHead({ bot, rev }: { bot: BotRow; rev: number }) {
  const figure = useFigure(bot.id, rev), src = figure?.url;
  useEffect(() => live.open(bot.id), [bot.id]);
  const { frame, stands } = useStands(src, { bot: bot.id, mirrors: true });
  return (
    <div className="bot-head" data-character={stands ? "" : undefined} data-size={stands ? figure?.size : undefined}>
      {stands ? null : <Face name={bot.name} {...(bot.face !== undefined ? { face: bot.face } : {})} mood={bot.mood} size={64} surface="header" />}
      {src === undefined ? null : <iframe key={src} ref={frame} className="bot-head__character" src={src} aria-hidden="true" tabIndex={-1} sandbox="allow-scripts allow-same-origin" referrerPolicy="no-referrer" />}
    </div>
  );
}

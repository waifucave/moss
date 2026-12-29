// A bot wherever it is small: its portrait in a circle where it has a character, else its living face. The portrait is a still picture the
// engine keeps for the bot (`portrait` of its record), so a list with ten of them costs nothing to show.
import type { ActivityState, BotRow } from "../../shared/view";
import { Face } from "./Face";

export function BotIcon({ bot, mood = "idle", size, body, surface }: { bot: Pick<BotRow, "name" | "face" | "portrait">; mood?: ActivityState; size: number; /** A face's longest side, for faces in one column. */ body?: number; surface?: "list" | "page" | "header" }) {
  if (bot.portrait !== undefined) return <img className="bot-portrait" data-bot-portrait={mood} src={bot.portrait} alt="" draggable={false} style={{ width: body ?? size, height: body ?? size }} />;
  return <Face name={bot.name} {...(bot.face !== undefined ? { face: bot.face } : {})} mood={mood} size={size} {...(body !== undefined ? { body } : {})} {...(surface !== undefined ? { surface } : {})} />;
}

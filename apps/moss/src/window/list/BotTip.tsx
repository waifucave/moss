import { windowText } from "../window-text";
// The small card beside a face the pointer rests on or the keyboard stands on: the bot's name, when it last said something, what it
// is doing, and its last line. It takes no presses. Every word a bot wrote is drawn as text.
import { useLayoutEffect, useRef, useState } from "react";
import { shortTime } from "../bridge";
import { Doing } from "./BotItem";
import type { BotRow, BotsRunRow } from "../../shared/view";

export function BotTip(props: { id: string; bot: BotRow; waiting: boolean; botsRun?: BotsRunRow; /** The face's middle in the window. */ y: number }) {
  const b = props.bot, box = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(props.y);
  // Level with the face, whole in the window.
  useLayoutEffect(() => {
    const h = box.current?.offsetHeight ?? 0;
    setTop(Math.max(8, Math.min(window.innerHeight - h - 8, props.y - h / 2)));
  });
  const line = b.last === undefined ? undefined : `${b.last.from === "user" ? windowText("moss.bots.named.you") : ""}${b.last.text}`;
  return (
    <div className="bot-tip" role="tooltip" id={props.id} data-bot-tip={b.id} ref={box} style={{ top }}>
      <span className="row__head">
        <span className="row__name" dir="auto">{b.name}</span>
        {b.last !== undefined ? <span className="row__time">{shortTime(b.last.at)}</span> : null}
      </span>
      {props.botsRun?.state === "paused" ? <span className="mood">{pausedWords(props.botsRun)}</span> : <Doing bot={b} waiting={props.waiting} />}
      {line !== undefined ? <span className="row__last" dir="auto">{line}</span> : null}
    </div>
  );
}

export function pausedWords(run: BotsRunRow): string {
  return run.name === undefined ? windowText("moss.bots.named.paused") : windowText("moss.bots.named.pausedOn", { name: run.name });
}

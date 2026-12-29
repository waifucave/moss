import { windowText } from "../window-text";
// How a bot looks and what it is called, on a page of its own: it opens from the bot's name over its conversation (the owner, 2026-12-23)
// and first in its menu, and is no part of the bot's settings any more. Every pick is saved at once; the name with Return, or on the way out.
import { useEffect, useRef, useState } from "react";
import { bridge } from "../bridge";
import { BotIcon } from "../faces/BotIcon";
import { KeyCap } from "../ReturnSign";
import { FacePicker, pluginGroups, PluginTab } from "./BotPanel";
import type { BotEdit, BotFace, BotRecordRow, BotRow, BotSetting } from "../../shared/view";

export function BotLook({ bot, rev, aside, onClose }: { bot: BotRow; /** Moves when a setting changed anywhere. */ rev: number; aside?: boolean; onClose: () => void }) {
  const [rec, setRec] = useState<BotRecordRow | "waiting">();
  const [name, setName] = useState(bot.name);
  const [failed, setFailed] = useState(false);
  // The look as last picked, until the engine's record has it: the next pick changes that one, however soon it comes.
  const [picked, setPicked] = useState<BotFace>();
  const picks = useRef(0);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.focus(); }, []);
  const load = (): Promise<void> => bridge().botRecord(bot.id).then((r) => setRec("waiting" in r ? "waiting" : r));
  // What a plugin adds to how the bot looks (a setting it declares `about: "look"`), such as a character.
  const [looks, setLooks] = useState<BotSetting[]>([]);
  const loadLooks = (): Promise<void> => bridge().botSettings(bot.id).then((r) => { if (!("waiting" in r)) setLooks(r.filter((s) => s.about === "look")); }, () => undefined);
  useEffect(() => { void load(); void loadLooks(); }, [bot.id, rev]);
  const known = rec === undefined || rec === "waiting" ? undefined : rec;
  const now = known?.name ?? bot.name, face = picked ?? known?.face ?? bot.face;
  useEffect(() => { setName(now); }, [now]);
  const edit = async (patch: BotEdit): Promise<boolean> => {
    const ok = await bridge().editBot(bot.id, patch).catch(() => false);
    setFailed(!ok);
    if (ok) await load();
    return ok;
  };
  const wear = async (look: BotFace): Promise<void> => {
    const n = ++picks.current;
    setPicked(look);
    await edit({ face: look });
    if (n === picks.current) setPicked(undefined);
  };
  const renamed = name.trim() !== "" && name.trim() !== now;
  const done = async (): Promise<void> => { if (!renamed || await edit({ name: name.trim() })) onClose(); };
  return (
    <div className="settings-layer" hidden={aside === true} onMouseDown={(e) => { if (e.target === e.currentTarget) void done(); }}>
      <div
        ref={box} className="bot-look" role="dialog" aria-modal="true" aria-label={windowText("moss.bots.named.customizeCurrent", { now })} tabIndex={-1} data-bot-look={bot.id}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Escape") { e.stopPropagation(); onClose(); }
          // Return is Done; Space picks.
          else if (e.key === "Enter" && !e.repeat) { e.preventDefault(); void done(); }
        }}
      >
        <header className="bot-look__head">
          <h2>{windowText("moss.bots.customize")}</h2>
          <button type="button" className="finder__done" aria-label={windowText("moss.bots.done")} title={windowText("moss.bots.done")} onClick={() => void done()}>{windowText("moss.bots.done")}<KeyCap /></button>
        </header>
        <div className="bot-look__page">
          <BotIcon bot={{ name: now, ...(face !== undefined ? { face } : {}), ...(bot.portrait !== undefined ? { portrait: bot.portrait } : {}) }} mood={bot.mood} size={96} surface="page" />
          <input className="bot-look__name" value={name} maxLength={80} aria-label={windowText("moss.bots.theBotSName")} onChange={(e) => setName(e.target.value)} />
          {pluginGroups(looks).map((g) => (
            <div key={g.pluginId} className="bot-look__more" role="group" aria-label={g.name}>
              <h3>{g.name}</h3>
              <PluginTab pluginId={g.pluginId} rows={g.rows} onSet={(r, value) => void bridge().setBotSetting(bot.id, r.pluginId, r.key, value).then((ok) => { setFailed(!ok); if (ok) void loadLooks(); })} />
            </div>
          ))}
          {rec === "waiting" ? <p role="status">{windowText("moss.bots.itsLookShowsOnceYourEnvironmentAnswers")}</p>
            : <FacePicker name={now} {...(face !== undefined ? { face } : {})} onPick={(f) => void wear(f)} />}
          {failed ? <p role="alert">{windowText("moss.bots.itCouldnTBeSavedTryAgain")}</p> : null}
        </div>
      </div>
    </div>
  );
}

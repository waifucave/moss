import { windowText } from "../window-text";
// A new bot, from the strip's plus: a name, what it should do (if said), one of the models the person has set up (so its first turn has a credential) and a
// material.
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { bridge } from "../bridge";
import { Face } from "../faces/Face";
import { MaterialPicker, type Material } from "../faces/MaterialPicker";
import { Beside } from "./Beside";
import { modelRowText, type ModelRow } from "../../shared/view";

/** What was typed for a bot that isn't made yet: kept while the window is, so a press elsewhere loses none of it. */
let typed = { name: "", task: "" };

export function NewBot(props: { opener: () => HTMLElement | null; onMade: (id: string) => void; onClose: () => void; defaultModel?: string }) {
  const [material, setMaterial] = useState<Material>("flat");
  const [name, setName] = useState(typed.name);
  /** What the new bot should do, in the person's words: its instructions, changed later on the bot's Instructions tab. */
  const [task, setTask] = useState(typed.task);
  useEffect(() => { typed = { name, task }; }, [name, task]);
  /** The bot is being made: a second press is the same press. */
  const [making, setMaking] = useState(false), busy = useRef(false);
  const [why, setWhy] = useState<string | undefined>(undefined);
  /** The models the person has set up (signed in), for the new bot: its first turn then has a credential. */
  const [models, setModels] = useState<ModelRow[] | "waiting" | undefined>(undefined);
  const [model, setModel] = useState(props.defaultModel ?? "");
  useEffect(() => {
    let live = true;
    void bridge().models().then((m) => {
      if (!live) return;
      const ready = "waiting" in m ? "waiting" as const : m.filter((x) => x.ready);
      setModels(ready);
      setModel((now) => ready === "waiting" ? "" : ready.some((x) => x.id === now) ? now : ready[0]?.id ?? "");
    });
    return () => { live = false; };
  }, []);
  const noModel = Array.isArray(models) && models.length === 0;
  const make = async (): Promise<void> => {
    const n = name.trim();
    if (n === "" || noModel || models === undefined || busy.current) return;
    busy.current = true;
    setMaking(true);
    setWhy(undefined);
    try {
      const r = await bridge().createBot(n, model === "" ? undefined : model, material === "flat" ? undefined : { material }, undefined, task.trim() || undefined);
      if (r.ok) { typed = { name: "", task: "" }; props.onMade(r.id); }
      else setWhy(r.why);
    } finally {
      busy.current = false;
      setMaking(false);
    }
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === "Enter" && !e.nativeEvent.isComposing) void make();
  };
  return (
    <Beside label={windowText("moss.bots.newBot")} from="top" opener={props.opener} onClose={props.onClose}>
      <div className="new-bot">
        <Face name={name.trim() || "bot"} face={{ material }} mood="idle" size={36} surface="page" />
        <input autoFocus placeholder={windowText("moss.bots.nameYourBot")} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={onKey} aria-label={windowText("moss.bots.theNewBotSName")} maxLength={80} />
        <button type="button" className="text-button" data-make-bot onClick={() => void make()} disabled={making || name.trim() === "" || noModel || models === undefined}>{windowText("moss.bots.make")}</button>
        <textarea className="new-bot__task" rows={3} maxLength={200_000} placeholder={windowText("moss.bots.whatShouldItDo")} value={task} onChange={(e) => setTask(e.target.value)} aria-label={windowText("moss.bots.whatShouldItDo")} aria-describedby="new-bot-task-help" />
        <p className="new-bot__why" id="new-bot-task-help">{windowText("moss.bots.optionalYouCanChangeItLaterIn")}</p>
        {Array.isArray(models) && models.length > 0 ? (
          <select className="new-bot__model" value={model} onChange={(e) => setModel(e.target.value)} aria-label={windowText("moss.bots.theNewBotSModel")} data-new-bot-model>
            {models.map((m) => <option key={m.id} value={m.id}>{modelRowText(m)}</option>)}
          </select>
        ) : null}
        <MaterialPicker name={name.trim() || "bot"} face={{ material }} onPick={setMaterial} />
        {noModel ? <p className="new-bot__why" role="status" data-new-bot-no-model>{windowText("moss.bots.noModelIsSetUpYetAdd")}</p> : null}
        {why !== undefined ? <p className="new-bot__why" role="status">{why}</p> : null}
      </div>
    </Beside>
  );
}

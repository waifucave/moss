// A coding routine made or changed: its name, when it runs, what it should do, the folder it works in, and the agent. One that exists stays on
// its environment, since that one runs it; everything else can be changed. The press on Create or Save is the person's own.
import { saidWords, errorWords, HelpMark, MossIcon, specOf, timeOf, weekday, WEEKDAYS, type CodeRoutineOpened, type RoutineEvery, type RoutineTime } from "@waifucave/moss-plugin-sdk/ui";
import { Over } from "./Over";
import { WindowOver } from "@waifucave/moss-plugin-sdk/window-over";
import { useCallback, useState } from "react";
import { FolderPick } from "./FolderPick";
import { placeOf } from "./project-source";
import type { RoutineChange, RoutineSource } from "./routine-source";
import { Refused, type StartSource } from "./start";
import { StartPills, useStarting } from "./starting";
import { S } from "./strings";

export interface RoutineDialogProps {
  source: StartSource;
  routines: RoutineSource;
  /** The routine changed; none: a new one. */
  opened?: CodeRoutineOpened | undefined;
  onDone(): void;
  onClose(): void;
}

export function RoutineDialog({ source, routines, opened, onDone, onClose }: RoutineDialogProps) {
  const r = opened?.routine;
  const [name, setName] = useState(r?.name ?? "");
  const [told, setTold] = useState(opened?.instructions ?? "");
  const [time, setTime] = useState<RoutineTime>(() => timeOf(r?.schedule ?? "0 9 * * 1-5"));
  const [cloning, setCloning] = useState("");
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState(false);
  const at = useStarting(source, r === undefined ? {} : { was: { environment: r.computer, agent: r.backend, model: r.model, effort: r.effort } });
  const { environments, on, root, setRoot, agent, agentOk, pick } = at;
  const refuse = useCallback((e: unknown) => setWhy(e instanceof Refused ? saidWords(e.refusal.why) : errorWords(e)), []);

  const schedule = specOf(time);
  // Something typed and not kept: the window stays for it through Escape and a press beside it, as Settings does. Its cross and Cancel still close it.
  const typed = name !== (r?.name ?? "") || told !== (opened?.instructions ?? "") || (time.every === "own" && schedule !== specOf(timeOf(r?.schedule ?? "0 9 * * 1-5")));
  const leave = () => { if (!busy && !typed) onClose(); };
  const ready = name.trim() !== "" && told.trim() !== "" && schedule !== "" && !busy && cloning === "" && (r !== undefined || (root !== undefined && agentOk && pick !== undefined));
  const save = () => {
    if (!ready) return;
    setBusy(true);
    setWhy("");
    const said = { name: name.trim(), schedule, instructions: told.trim() };
    const going = r === undefined
      ? routines.create(root!.environment, root!.folder.token, { ...said, backend: agent!, ...(pick!.model !== undefined ? { model: pick!.model } : {}), ...(pick!.effort !== undefined ? { effort: pick!.effort } : {}) })
      : routines.edit(r, {
        ...(said.name !== r.name ? { name: said.name } : {}), ...(schedule !== r.schedule ? { schedule } : {}), ...(said.instructions !== opened!.instructions.trim() ? { instructions: said.instructions } : {}),
        ...(root !== undefined ? { root: root.folder.token } : {}), ...(agent !== undefined && agent !== r.backend ? { backend: agent } : {}),
        ...(pick !== undefined && pick.model !== r.model ? { model: pick.model ?? null } : {}), ...(pick !== undefined && pick.effort !== r.effort ? { effort: pick.effort ?? null } : {}),
      } satisfies RoutineChange);
    void going.then(onDone, (err: unknown) => {
      refuse(err);
      setBusy(false);
      // A folder's token is spent, refused or not: the same folder again, where it still is among the recent ones.
      if (root !== undefined) void source.folders(root.environment).then((l) => { const same = l.recent?.find((f) => f.name === root.folder.name); setRoot(same === undefined ? undefined : { folder: same, environment: root.environment }); }, () => setRoot(undefined));
    });
  };
  const choice = (every: RoutineEvery) => setTime((t) => ({ ...t, every, own: every === "own" && t.own === "" ? specOf(t) : t.own }));
  const place = root !== undefined ? { name: root.folder.name, environment: root.environment } : r !== undefined ? placeOf(r.root) : undefined;

  return (
    <Over onAside={leave}>
      <WindowOver title={r === undefined ? S.newRoutine : S.editRoutine} closeLabel={S.close} className="cv-project" onSubmit={save} onClose={() => { if (!busy) onClose(); }} onEscape={leave}
        foot={<>
          <StartPills at={at} busy={busy} />
          <span className="cv-start__push" />
          <button type="button" className="cv-project__button" disabled={busy} onClick={onClose}>{S.cancel}</button>
          <button type="submit" className="cv-project__button" data-main="" disabled={!ready}>{r === undefined ? (busy ? S.creating : S.createRoutine) : S.save}</button>
        </>}>
        <label className="cv-project__label" htmlFor="cv-routine-name">{S.projectNamed}</label>
        <div className="cv-project__name" data-plain="">
          <input id="cv-routine-name" autoFocus value={name} maxLength={120} placeholder={S.routineName} disabled={busy} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="cv-project__label"><label htmlFor="cv-routine-told">{S.routineTold}</label><HelpMark text={S.routineToldHelp} /></div>
        <textarea id="cv-routine-told" className="cv-project__text" rows={4} maxLength={32_000} value={told} placeholder={S.routineToldHint} disabled={busy} onChange={(e) => setTold(e.target.value)} />
        <div className="cv-project__label" role="group" aria-label={S.routineWhen}>
          <span>{S.routineWhen}</span>
          <div className="cv-routine__when">
            <span className="cv-routine__pick"><select value={time.every} aria-label={S.routineEvery} disabled={busy} onChange={(e) => choice(e.target.value as RoutineEvery)}>
              {(Object.keys(S.every) as RoutineEvery[]).map((k) => <option key={k} value={k}>{S.every[k]}</option>)}
            </select><MossIcon name="chevron-down" size={14} /></span>
            {time.every === "week" && <span className="cv-routine__pick"><select value={time.day} aria-label={S.routineDay} disabled={busy} onChange={(e) => setTime({ ...time, day: Number(e.target.value) })}>{WEEKDAYS.map((d, i) => <option key={d} value={i}>{weekday(i)}</option>)}</select><MossIcon name="chevron-down" size={14} /></span>}
            {(time.every === "day" || time.every === "weekdays" || time.every === "week") && <input type="time" value={time.time} aria-label={S.routineTime} required disabled={busy} onChange={(e) => { if (e.target.value !== "") setTime({ ...time, time: e.target.value }); }} />}
            {time.every === "own" && <><input type="text" value={time.own} aria-label={S.routineOwn} placeholder="0 9 * * 1-5" spellCheck={false} maxLength={200} disabled={busy} onChange={(e) => setTime({ ...time, own: e.target.value })} /><HelpMark text={S.routineOwnHelp} /></>}
          </div>
        </div>
        <div className="cv-project__label" role="group" aria-label={S.routineFolder}>
          <span>{S.routineFolder}</span>
          <ul className="cv-project__folders"><li>
            <FolderPick source={source} environments={r === undefined ? environments : environments.filter((e) => e.name === r.computer)} environment={on} disabled={busy} label={S.routineFolder} className="cv-start__pill" onRefused={refuse} onCloning={setCloning}
              onPick={(folder, environment) => { setWhy(""); setRoot({ folder, environment }); }}>
              <MossIcon name="folder" size={16} /><span className="cv-start__word">{place?.name ?? S.pickFolder}</span>{place !== undefined && (environments.length > 1 || r !== undefined) && <span className="cv-project__where">{place.environment}</span>}<MossIcon name="chevron-down" size={14} />
            </FolderPick>
          </li></ul>
        </div>
        {(why !== "" || cloning !== "") && <p className="cv-start__line" {...(why !== "" ? { "data-bad": "", role: "alert" } : { role: "status" })}>{why || cloning}</p>}
      </WindowOver>
    </Over>
  );
}

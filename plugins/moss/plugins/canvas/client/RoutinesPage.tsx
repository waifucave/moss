// The Routines page (`main` keyed `routines`): the person's coding routines, each with when it runs next and how its last run went. A press
// unfolds its runs, the newest first; each opens its session. One that waits for the person says so and leads there. A routine of another
// environment is changed there; with that one off it is listed as it was, and nothing can be changed.
import { ChoiceMenu, type MenuItem } from "@waifucave/moss-plugin-sdk/choice-menu";
import { MossIcon, routineStateWords, runTitle, runWord, scheduleWords, type CodeRoutineOpened, type CodeRoutineView, type RoutineRunView } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useRef, useState } from "react";
import { agoOf, placeOf } from "./project-source";
import { RoutineDialog } from "./RoutineDialog";
import type { RoutineSource } from "./routine-source";
import type { StartSource } from "./start";
import { S } from "./strings";

export interface RoutinesPageProps {
  /** Undefined until the first answer. */
  routines: readonly CodeRoutineView[] | undefined;
  source: StartSource;
  calls: RoutineSource;
  now: number;
  /** This environment's name: a row says its own only when it is another. */
  here?: string | undefined;
  onOpen(session: string): void;
  /** What stands open at first (the gallery's pictures). */
  initial?: { menu?: string; runs?: string; edit?: string; making?: boolean };
}

const RUNS = 10;

function Runs({ routine, calls, now, onOpen }: { routine: CodeRoutineView; calls: RoutineSource; now: number; onOpen(run: RoutineRunView): void }) {
  const [runs, setRuns] = useState<readonly RoutineRunView[] | string | undefined>();
  const [all, setAll] = useState(false);
  const { id, computer } = routine, stands = `${routine.running ?? ""} ${routine.nextRunAt ?? ""} ${routine.last?.startedAt ?? ""} ${routine.last?.outcome ?? ""}`;
  useEffect(() => {
    let live = true;
    void calls.get({ id, computer }).then((r) => { if (live) setRuns(r.runs); }, (e: unknown) => { if (live) setRuns(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [calls, id, computer, stands]);
  if (runs === undefined) return null;
  if (typeof runs === "string" || runs.length === 0) return <p className="cv-routine__none">{typeof runs === "string" ? runs : S.noRuns}</p>;
  return (
    <ul className="cv-routine__runs" aria-label={S.runsOf(routine.name)}>
      {(all ? runs : runs.slice(0, RUNS)).map((x) => {
        const waits = x.outcome === "running" && routine.needsYou === true;
        const words = <><span className="cv-routine__word" data-outcome={waits ? "needs-you" : x.outcome}>{waits ? S.needsYouWord : runWord(x)}</span><span className="cv-routine__said">{[x.passedOver === undefined ? "" : S.passedOver(x.passedOver), x.outcome === "running" ? "" : (x.summary ?? "").split("\n")[0]].filter((w) => w !== "").join(" · ")}</span><span className="cv-routine__at">{runTitle(x.startedAt, now)}</span></>;
        return <li key={`${x.session}-${x.startedAt}`}>{x.session === "none" ? <span className="cv-routine__run">{words}</span> : <button type="button" className="cv-routine__run" onClick={() => onOpen(x)}>{words}</button>}</li>;
      })}
      {!all && runs.length > RUNS && <li><button type="button" className="cv-routine__run" onClick={() => setAll(true)}>{S.earlierRuns}</button></li>}
    </ul>
  );
}

export function RoutinesPage(p: RoutinesPageProps) {
  const [menu, setMenu] = useState<string | undefined>(p.initial?.menu);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set(p.initial?.runs === undefined ? [] : [p.initial.runs]));
  const [said, setSaid] = useState<{ key: string; why: string } | undefined>();
  const [leaving, setLeaving] = useState<string | undefined>();
  const [dialog, setDialog] = useState<{ opened?: CodeRoutineOpened } | undefined>(p.initial?.making ? {} : undefined);
  const dots = useRef<HTMLButtonElement | null>(null);
  const all = p.routines ?? [];
  const keyOf = (r: CodeRoutineView) => `${r.computer}/${r.id}`;
  const list = [...all].sort((a, b) => Number(b.needsYou === true) - Number(a.needsYou === true) || Number(a.offline === true) - Number(b.offline === true) || (a.nextRunAt ?? Infinity) - (b.nextRunAt ?? Infinity) || a.name.localeCompare(b.name));
  const act = (r: CodeRoutineView, going: Promise<unknown>) => { setSaid(undefined); void going.catch((e: unknown) => setSaid({ key: keyOf(r), why: e instanceof Error ? e.message : String(e) })); };
  const show = (r: CodeRoutineView, session: string) => act(r, (r.computer === p.here ? Promise.resolve() : p.calls.open(r.computer, session)).then(() => p.onOpen(session)));
  const edit = (r: CodeRoutineView) => act(r, p.calls.get(r).then((opened) => setDialog({ opened })));
  const editing = p.initial?.edit;
  useEffect(() => { if (editing === undefined) return; const r = all.find((x) => x.id === editing); if (r !== undefined) edit(r); }, [editing]);

  const row = (r: CodeRoutineView) => {
    const key = keyOf(r), unfolded = open.has(key), words = routineStateWords(r, p.now), last = r.last;
    const items: MenuItem[] = [
      { id: "run", label: S.runNow, icon: <MossIcon name="play" size={16} />, action: true, onPick: () => act(r, p.calls.run(r)) },
      { id: "stop", label: S.stopRun, icon: <MossIcon name="stop" size={16} />, action: true, onPick: () => act(r, p.calls.stop(r)) },
      { id: "pause", label: r.state === "paused" ? S.resume : S.pause, icon: <MossIcon name={r.state === "paused" ? "play" : "pause"} size={16} />, action: true, onPick: () => act(r, p.calls.edit(r, { paused: r.state !== "paused" })) },
      { id: "edit", label: S.edit, icon: <MossIcon name="edit" size={16} />, action: true, onPick: () => edit(r) },
      { id: "delete", label: S.delete, icon: <MossIcon name="trash" size={16} />, action: true, onPick: () => { setSaid(undefined); setLeaving(key); } },
    ].filter((x) => (x.id === "run" ? r.state === "active" && r.running === undefined : x.id !== "stop" || r.running !== undefined));
    return (
      <li key={key} className="cv-projects__card cv-routine" data-needs-you={r.needsYou} data-off={r.offline}>
        <div className="cv-routine__head">
          <button type="button" className="cv-projects__open" aria-expanded={unfolded} aria-label={S.showRuns(r.name)} aria-describedby={`routine-${r.id}`} onClick={() => setOpen((was) => { const next = new Set(was); if (!next.delete(key)) next.add(key); return next; })}>
            <span className="cv-routine__mark"><MossIcon name="routine" size={20} /></span>
            <span className="cv-projects__words" id={`routine-${r.id}`}>
              <span className="cv-projects__name">{r.name}</span>
              <span className="cv-projects__goal">{said?.key === key ? <span role="alert" data-bad="">{said.why}</span> : [scheduleWords(r.schedule), placeOf(r.root).name, r.computer !== p.here && !r.offline ? r.computer : ""].filter((x) => x !== "").join(" · ")}</span>
              <span className="cv-projects__state">
                {words !== "" && <span className="cv-projects__standing">{words}</span>}
                {last !== undefined && <span data-bad={last.outcome === "failed" || undefined}>{S.lastRun(runWord(last), agoOf(last.endedAt ?? last.startedAt, p.now))}</span>}
              </span>
            </span>
          </button>
          {r.needsYou && r.running !== undefined && <button type="button" className="cv-project__button" data-main="" onClick={() => show(r, r.running!)}>{S.answer}</button>}
          {!r.offline && <span className="cv-start__at">
            <button ref={(el) => { if (menu === r.id && el !== null) dots.current = el; }} type="button" className="cv-start__icon" aria-label={S.projectMenu(r.name)} title={S.projectMenu(r.name)} aria-haspopup="menu" aria-expanded={menu === r.id} onClick={(e) => { dots.current = e.currentTarget; setMenu(menu === r.id ? undefined : r.id); }}><MossIcon name="more" size={16} /></button>
            {menu === r.id && <div className="cv-start__menu" data-side="end"><ChoiceMenu label={S.projectMenu(r.name)} side="end" place="below" sections={[{ items }]} opener={dots} onClose={() => setMenu(undefined)} /></div>}
          </span>}
        </div>
        {leaving === key && (
          <div className="cv-routine__leave" role="group" aria-label={S.deleteRoutine}>
            <span>{S.deleteRoutine}</span>
            <button type="button" className="cv-project__button" onClick={() => setLeaving(undefined)}>{S.cancel}</button>
            <button type="button" className="cv-project__button" data-bad="" onClick={() => { setLeaving(undefined); act(r, p.calls.remove(r)); }}>{S.delete}</button>
          </div>
        )}
        {unfolded && <Runs routine={r} calls={p.calls} now={p.now} onOpen={(x) => show(r, x.session)} />}
      </li>
    );
  };

  const make = <button type="button" className="cv-project__button" data-main="" onClick={() => setDialog({})}><MossIcon name="plus" size={16} />{S.newRoutine}</button>;
  return (
    <div className="cv-project-room">
      <section className="cv-projects" aria-label={S.routines}>
        <div className="cv-projects__page">
          <header className="cv-projects__head"><h1 className="cv-projects__title">{S.routines}</h1>{all.length > 0 && make}</header>
          {p.routines === undefined ? <p className="cv-start__line" role="status">{S.loading}</p> : all.length === 0 ? (
            <div className="cv-projects__none">
              <span className="cv-projects__none-mark"><MossIcon name="routine" size={28} /></span>
              <h2>{S.noRoutines}</h2>
              <p>{S.noRoutinesDetail}</p>
              {make}
            </div>
          ) : <ul className="cv-projects__cards" data-one="">{list.map(row)}</ul>}
        </div>
      </section>
      {dialog !== undefined && <RoutineDialog key={dialog.opened?.routine.id ?? "new"} source={p.source} routines={p.calls} opened={dialog.opened} onClose={() => setDialog(undefined)} onDone={() => setDialog(undefined)} />}
    </div>
  );
}

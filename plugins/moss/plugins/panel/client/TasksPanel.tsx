// The background tasks, in a tab of the side panel (the look reference of 2026-12-22): what runs with its count and one press that stops
// it all, then what finished, foldable. A row unfolds in its place: the way to its transcript, the steps that failed, what runs in it now,
// and the finished ones behind their count; a command shows what it printed.
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Elapsed, lasted } from "./Elapsed";
import { IconArrowRight, IconChevronDown, IconChevronRight, IconStop, IconTrash } from "./icons";
import { Server } from "./Server";
import { S } from "./strings";
import { screenOf } from "@waifucave/moss-plugin-sdk/terminal-screen";
import { isOver } from "./tasks";
import type { SessionTaskRow, TaskInside, TaskStep, TasksPanelProps } from "./types";

/** How often an unfolded row that still runs is read again. */
export const INSIDE_EVERY_MS = 3_000;
/** The same of a command, whose output is read as it comes. */
export const OUTPUT_EVERY_MS = 1_000;
/** The finished rows drawn at once; one press shows the next ones. */
const DRAWN = 50;

const Chevron = ({ open }: { open: boolean }) => (open ? <IconChevronDown /> : <IconChevronRight />);

function Stop({ title, onStop }: { title: string; onStop: () => void }) {
  return <button type="button" className="cl-tasks__stop" aria-label={S.stopTask(title)} title={S.stopTask(title)} onClick={onStop}><IconStop /></button>;
}

/** What one task holds, unfolded under its row. */
function Inside({ row, inside, onStop, onTranscript }: { row: SessionTaskRow; inside: TaskInside | undefined; onStop?: TasksPanelProps["onStop"]; onTranscript?: () => void }) {
  const [done, setDone] = useState(false);
  const end = useRef<HTMLPreElement>(null);
  // What a command printed is read from its end, where it goes on; not while the person reads further up.
  const back = useRef(false);
  useEffect(() => { if (end.current && !back.current) end.current.scrollTop = end.current.scrollHeight; }, [inside?.output?.text]);
  const step = (t: TaskStep) => (
    <li key={t.id} className="cl-tasks__step">
      <span className="cl-tasks__name" title={t.title}>{t.title}</span>
      {t.state === "failed" ? <span className="cl-tasks__failed">{S.failedStep}</span> : t.state === "running" ? <Elapsed from={t.startedAt} /> : t.endedAt !== undefined && <span className="cl-session__time">{lasted(t.endedAt - t.startedAt)}</span>}
    </li>
  );
  const started = (t: SessionTaskRow) => (
    <li key={t.id} className="cl-tasks__step">
      <span className="cl-tasks__name" title={t.title}>{t.title}</span>
      {t.status === "failed" && <span className="cl-tasks__failed">{S.failedStep}</span>}
      {t.startedAt !== undefined && t.status !== "failed" && <Elapsed from={t.startedAt} to={t.endedAt} />}
      {t.canStop && onStop && (row.session !== undefined || row.many === true) && <Stop title={t.title} onStop={() => onStop(t, row.session)} />}
    </li>
  );
  const steps = inside?.steps ?? [], tasks = inside?.tasks ?? [];
  const over = [...steps.filter((s) => s.state === "done").map((s) => step(s)), ...tasks.filter((t) => isOver(t) && t.status !== "failed").map(started)];
  const finished = over.length + (inside?.more ?? 0);
  return (
    <div className="cl-tasks__inside">
      {onTranscript && <button type="button" className="cl-tasks__step cl-tasks__link" onClick={onTranscript}><span>{S.viewTranscript}</span><IconArrowRight /></button>}
      <ul className="cl-session__list">
        {steps.filter((s) => s.state === "failed").map(step)}
        {tasks.filter((t) => t.status === "failed").map(started)}
        {tasks.filter((t) => !isOver(t)).map(started)}
        {steps.filter((s) => s.state === "running").map(step)}
      </ul>
      {finished > 0 && (
        <>
          <button type="button" className="cl-tasks__step cl-tasks__link" aria-expanded={done} onClick={() => setDone(!done)}><span>{S.finishedSteps(finished)}</span><Chevron open={done} /></button>
          {done && <ul className="cl-session__list">{over}{(inside?.more ?? 0) > 0 && <li className="cl-tasks__step">{S.earlierSteps(inside!.more)}</li>}</ul>}
        </>
      )}
      {inside?.output && (
        <>
          {inside.output.command !== undefined && <pre className="cl-tasks__command"><span aria-hidden="true">$ </span>{inside.output.command}</pre>}
          {inside.output.text === ""
            ? <p className="cl-tasks__quiet" role="status">{isOver(row) ? S.noOutput : S.noOutputYet}</p>
            : <pre ref={end} className="cl-tasks__output" onScroll={(e) => { const p = e.currentTarget; back.current = p.scrollHeight - p.scrollTop - p.clientHeight > 8; }} tabIndex={0} aria-label={S.printed(row.title)}>{inside.output.cut ? `${S.printedCut}\n` : ""}{screenOf(inside.output.text).map((c, i) => <span key={i} data-style={c.style}>{c.text}</span>)}</pre>}
        </>
      )}
    </div>
  );
}

function Row({ row, props, open, onOpen }: { row: SessionTaskRow; props: TasksPanelProps; open: boolean; onOpen: (open: boolean) => void }) {
  const card = useRef<HTMLLIElement>(null);
  const ask = props.openTask?.id === row.id ? props.openTask.n : undefined;
  useEffect(() => { if (ask !== undefined) card.current?.scrollIntoView?.({ block: "nearest" }); }, [ask]);
  const [inside, setInside] = useState<TaskInside | undefined>(undefined);
  const id = useId();
  const more = row.session !== undefined || row.steps === true || row.output === true || row.many === true;
  const over = isOver(row);
  // Those of a task of many are in the list already: they move with it.
  const own = row.agents === undefined ? inside : { steps: [], more: 0, tasks: row.agents };
  const read = useRef(props.read);
  read.current = props.read;
  const at = useRef(row);
  at.current = row;
  useEffect(() => {
    if (!open || row.many === true || props.away) return;
    let live = true;
    const go = () => void read.current(at.current).then((got) => { if (live) setInside(got); }, () => undefined);
    go();
    if (over) return () => { live = false; };
    const timer = setInterval(() => { if (document.visibilityState !== "hidden") go(); }, row.output === true ? OUTPUT_EVERY_MS : INSIDE_EVERY_MS);
    return () => { live = false; clearInterval(timer); };
  }, [open, over, props.turn, row.many, row.output, props.away]);
  const state = row.status === "running" || row.status === "completed" || (row.status === "failed" && row.failed) ? undefined : S.agentStatus[row.status];
  return (
    <li ref={card} className="cl-tasks__card" data-open={open || undefined} data-status={row.status}>
      <div className="cl-tasks__row">
        <button type="button" className="cl-tasks__toggle" {...(more ? { "aria-expanded": open, "aria-controls": open ? id : undefined } : { disabled: true })} title={[row.full ?? row.title, row.backend].filter(Boolean).join(" · ")} onClick={() => onOpen(!open)}>
          <span className="cl-tasks__name">{row.title}</span>
          {more && <Chevron open={open} />}
          <span className="cl-tasks__push" />
          {row.failed ? <span className="cl-tasks__failed">{S.failedSteps(row.failed)}</span> : null}
          {state !== undefined && <span className="cl-session__meta" data-status={row.status}>{state}</span>}
          {row.startedAt !== undefined && (!props.away || over) && <Elapsed from={row.startedAt} to={row.endedAt} />}
        </button>
        {row.canStop && props.onStop && <Stop title={row.title} onStop={() => props.onStop!(row)} />}
      </div>
      {/* Unfolded, a task of many shows its agents, and those that are back behind their count: its own line would say the same again. */}
      {row.note !== undefined && !over && !(open && row.many === true) && <p className="cl-session__meta cl-tasks__note" title={row.note}>{row.note}</p>}
      {row.server && <Server at={row.server} {...(props.onOpenAddress ? { onOpen: props.onOpenAddress } : {})} />}
      {open && more && <div id={id}><Inside row={row} inside={own} {...(props.onStop ? { onStop: props.onStop } : {})} {...(row.session !== undefined && props.onTranscript ? { onTranscript: () => props.onTranscript!(row.session!, row.title, row.canStop && props.onStop ? () => props.onStop!(row) : undefined) } : {})} /></div>}
    </li>
  );
}

export function TasksPanel(input: TasksPanelProps) {
  const props = input.away ? { ...input, onStop: undefined, onStopAll: undefined, onClear: undefined, onOpenAddress: undefined } : input;
  const [picked, setFolded] = useState<boolean | undefined>(undefined);
  const [drawn, setDrawn] = useState(DRAWN);
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(props.initiallyOpen === undefined ? [] : [props.initiallyOpen]));
  const show = (id: string, on: boolean) => setOpen((was) => { const next = new Set(was); if (on) next.add(id); else next.delete(id); return next; });
  const running = props.tasks.filter((t) => !isOver(t));
  const over = props.tasks.filter(isOver);
  // While something runs the finished ones stand behind their count, until the person says otherwise.
  const folded = picked ?? running.length > 0, failed = over.filter((t) => t.status !== "completed").length;
  const asked = props.openTask;
  useEffect(() => { if (asked !== undefined) show(asked.id, true); }, [asked?.id, asked?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  // One that is open when it ends, or that had ended when it was asked for, stays in sight: the finished ones unfold down to it.
  const ended = over.findIndex((t) => open.has(t.id));
  useEffect(() => { if (ended >= 0) { setFolded(false); setDrawn((d) => Math.max(d, ended + 1)); } }, [ended >= 0, asked?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  const row = (t: SessionTaskRow) => <Row key={t.id} row={t} props={props} open={open.has(t.id)} onOpen={(on) => show(t.id, on)} />;
  const bin = props.onClear && over.length > 0 && <button type="button" className="cl-tasks__stop" aria-label={S.clearTasks} title={S.clearTasks} onClick={props.onClear}><IconTrash /></button>;
  const heading = props.away ? S.lastRunning : S.running(Math.max(running.length, props.running ?? 0));
  if (props.tasks.length === 0) return <div className="cl-tasks"><p className="cl-tasks__none">{props.away ? S.tasksAway(props.away) : S.noTasks}</p></div>;
  return (
    <div className="cl-tasks">
      {props.away && <p className="cl-session__note" role="status">{S.tasksAway(props.away)}</p>}
      {props.problem !== undefined && <p className="cl-session__note cl-session__problem" role="alert">{props.problem}</p>}
      {props.tools && bin && createPortal(bin, props.tools)}
      {running.length > 0 && (
        <section aria-label={heading}>
          <div className="cl-tasks__head">
            <h3>{heading}</h3>
            {props.onStopAll && <button type="button" className="cl-tasks__act" onClick={props.onStopAll}>{S.stopTasks}</button>}
          </div>
          <ul className="cl-session__list cl-tasks__list">{running.map(row)}</ul>
        </section>
      )}
      {over.length > 0 && (
        <section aria-label={S.finished(over.length)}>
          <div className="cl-tasks__head">
            <h3><button type="button" className="cl-tasks__fold" aria-expanded={!folded} onClick={() => setFolded(!folded)}><span>{S.finished(Math.max(over.length, props.finished ?? 0))}{folded && failed > 0 && <> · <span className="cl-tasks__failures">{S.finishedFailed(failed)}</span></>}</span><Chevron open={!folded} /></button></h3>
            {props.tools === undefined && bin}
          </div>
          {!folded && <ul className="cl-session__list cl-tasks__list">{over.slice(0, drawn).map(row)}</ul>}
          {!folded && over.length > drawn && <button type="button" className="cl-session__more" onClick={() => setDrawn(drawn + DRAWN)}>{S.showMore}</button>}
        </section>
      )}
    </div>
  );
}

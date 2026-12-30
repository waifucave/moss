// A project in the bar and at the top of its main conversation (the look reference of 2026-12-22, 148 and 149). In the bar, beside the
// main conversation's tab: its menu, and at the end a word to all its sessions and its settings; beside another session's tab the way back.
// At the top of the main conversation: when it was made, what it is for the person, and what it could hand over first, made once by the
// engine from its goal and its folder. A press on one puts it in the composer, to be changed or sent; nothing is sent here.
import type { SessionView } from "@waifucave/moss-plugin-sdk";
import { ChoiceMenu, type MenuItem } from "@waifucave/moss-plugin-sdk/choice-menu";
import { ReturnMark } from "@waifucave/moss-plugin-sdk/answers";
import { useMoveSession } from "@waifucave/moss-plugin-sdk/move";
import { saidWords, errorWords, MossIcon, needsYouWords, ProjectMark, runTitle, useCodeRoutines, useCore, useDims, usePluginApi, useProjects, type ProjectOpened, type ProjectToldAll, type ProjectView } from "@waifucave/moss-plugin-sdk/ui";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { S } from "./strings";
import { hasUnsent, TellAll } from "./TellAll";

const useAbout = (session: SessionView): ProjectView | undefined => useProjects()?.find((p) => p.id === session.project?.id);

/** The picture of a project on its main conversation's tab. */
export function ProjectTabMark({ session }: { session: SessionView }) {
  const about = useAbout(session);
  return <ProjectMark id={session.id} icon={about?.icon} colour={about?.colour} size={16} />;
}

/** After the tab: a main conversation's menu, or another session's way back to it. */
export function ProjectLead({ session, open, onEdit, menu = false }: { session: SessionView; open(id: string): void; onEdit(): void; /** Open at first (the gallery's pictures). */ menu?: boolean }) {
  const core = useCore();
  const about = useAbout(session);
  const [shown, setShown] = useState(menu);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const dots = useRef<HTMLButtonElement>(null);
  const of = session.project!, name = about?.name ?? of.name;
  // Where it can go: the environments that can be reached, for one that runs here.
  const { computers } = usePluginApi();
  const [places, setPlaces] = useState<readonly string[]>([]);
  useEffect(() => {
    if (!shown || of.id !== session.id) return;
    let live = true;
    void computers?.list?.().then((all) => {
      if (live) setPlaces(all.find((c) => c.link === "self")?.name !== session.computer ? [] : all.filter((c) => c.link !== "self" && c.kind !== "phone" && c.state === "online").map((c) => c.name));
    }, () => undefined);
    return () => { live = false; };
  }, [shown, computers, of.id, session.id, session.computer]);
  const call = useCallback((method: string, params: unknown) => (core!.call as (m: string, p: unknown) => Promise<unknown>)(method, params), [core]);
  const move = useMoveSession({ call: core ? call : undefined, aside: (session.needsYou?.cards ?? 0) > 0, onOpen: (id) => { if (id !== session.id) open(id); } });
  const failed = (e: unknown) => { setError(e instanceof Error ? errorWords(e) : S.projectNotDone); setBusy(false); };
  if (of.id !== session.id) {
    const out = () => { setError(""); void core?.call("projects.moveSession", { session: session.id, project: null }).then((r: { refused?: { why: string } } | undefined) => { if (r?.refused !== undefined) setError(saidWords(r.refused.why)); }, failed); };
    return (
      <span className="cl-project-lead">
        <button type="button" className="cl-project-back" aria-label={S.backTo(name)} title={S.backTo(name)} onClick={() => open(of.id)}>
          <MossIcon name="arrow-left" size={14} /><ProjectMark id={of.id} icon={about?.icon} colour={about?.colour} size={16} /><span>{name}</span>
        </button>
        {core && <button ref={dots} type="button" className="cl-project__icon" aria-label={S.projectMenu(session.title ?? name)} title={S.projectMenu(session.title ?? name)} aria-haspopup="menu" aria-expanded={shown} onClick={() => setShown(!shown)}><MossIcon name="more" size={16} /></button>}
        {shown && <Under opener={dots}><ChoiceMenu label={S.projectMenu(session.title ?? name)} side="start" place="below" sections={[{ items: [{ id: "out", label: S.takeOut, icon: <MossIcon name="go-out" size={16} />, action: true, onPick: out }] }]} opener={dots} onClose={() => setShown(false)} /></Under>}
        {error !== "" && <span className="cl-project__note" role="status">{error}</span>}
      </span>
    );
  }
  const pin = () => { setError(""); void core?.call("projects.edit", { id: of.id, patch: { pinned: !about?.pinned } }).then((r: { refused?: { why: string } } | undefined) => { if (r?.refused !== undefined) setError(saidWords(r.refused.why)); }, failed); };
  const finish = () => {
    if (!core || busy) return;
    setBusy(true);
    void core.call("agent.finishProject", { session: of.id }).then(() => setAsking(false), failed);
  };
  const items: MenuItem[] = [
    ...(about === undefined ? [] : [
      { id: "edit", label: S.editProject, icon: <MossIcon name="edit" size={16} />, action: true, onPick: onEdit },
      { id: "pin", label: about.pinned ? S.unpinProject : S.pinProject, icon: <MossIcon name={about.pinned ? "unpin" : "pin"} size={16} />, action: true, onPick: pin },
    ]),
    ...(places.length === 0 ? [] : [{ id: "move", label: S.moveProject, icon: <MossIcon name="go-out" size={16} />, submenu: { label: S.moveProject, sections: [{ items: places.map((to) => ({ id: `move:${to}`, label: to, action: true, onPick: () => move.open(of.id, name, to, "project") })) }] } }]),
    { id: "finish", label: S.finishProject, icon: <MossIcon name="check-circle" size={16} />, action: true, onPick: () => { setError(""); setAsking(true); } },
  ];
  const note = error || (about?.offline ? S.projectOff(about.computer) : "");
  return (
    <span className="cl-project-lead">
      {core && <button ref={dots} type="button" className="cl-project__icon" aria-label={S.projectMenu(name)} title={S.projectMenu(name)} aria-haspopup="menu" aria-expanded={shown} onClick={() => setShown(!shown)}><MossIcon name="more" size={16} /></button>}
      {shown && <Under opener={dots}><ChoiceMenu label={S.projectMenu(name)} side="start" place="below" sections={[{ items }]} opener={dots} onClose={() => setShown(false)} /></Under>}
      {note !== "" && !asking && <span className="cl-project__note" role="status">{note}</span>}
      {asking && <FinishProject name={name} busy={busy} error={error} from={dots.current} onFinish={finish} onClose={() => { setAsking(false); setError(""); }} />}
      {move.page !== null && createPortal(move.page, dots.current?.closest(".cl-window") ?? document.body)}
    </span>
  );
}

/** A menu's place: in the window's own box, under the button in the bar that opened it. */
function Under({ opener, children }: { opener: RefObject<HTMLButtonElement | null>; children: ReactNode }) {
  const [at, setAt] = useState<{ host: Element; left: number; top: number } | undefined>();
  useLayoutEffect(() => {
    const el = opener.current;
    if (el === null) return;
    const host = el.closest(".cl-window") ?? document.body, r = el.getBoundingClientRect(), of = host.getBoundingClientRect();
    setAt({ host, left: r.left - of.left, top: r.bottom - of.top + 4 });
  }, [opener]);
  return at === undefined ? null : createPortal(<div className="cl-project-lead__menu" style={{ left: at.left, top: at.top }}>{children}</div>, at.host);
}

/** Finishing one is asked once more: over the whole window, the way out in focus. */
function FinishProject({ name, busy, error, from, onFinish, onClose }: { name: string; busy: boolean; error: string; from: HTMLElement | null; onFinish(): void; onClose(): void }) {
  const box = useRef<HTMLDivElement>(null);
  useDims();
  useEffect(() => { box.current?.querySelector<HTMLElement>("button")?.focus(); return () => { if (from?.isConnected) from.focus(); }; }, [from]);
  return createPortal(
    <div className="cl-confirm" onPointerDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}
      onKeyDown={(e) => {
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); return; }
        if (e.key !== "Tab") return;
        // The focus stays among its two buttons.
        e.preventDefault();
        const all = [...(box.current?.querySelectorAll<HTMLElement>("button:not(:disabled)") ?? [])];
        all[(all.indexOf(document.activeElement as HTMLElement) + 1) % all.length]?.focus();
      }}>
      <div ref={box} className="cl-confirm__box" role="dialog" aria-modal="true" aria-label={S.finishNamed(name)}>
        <p className="cl-confirm__text">{S.finishProjectWhat}</p>
        {error !== "" && <p className="cl-side__note" role="alert">{error}</p>}
        <div className="cl-confirm__actions">
          <button type="button" className="cl-confirm__button" disabled={busy} onClick={onClose}>{S.cancel}</button>
          <button type="button" className="cl-confirm__button" disabled={busy} onClick={onFinish}>{S.finishProject}</button>
        </div>
      </div>
    </div>, from?.closest(".cl-window") ?? document.body);
}

/** At the bar's end, for a main conversation: a word to every session of it, and its settings. */
export function ProjectTools({ session, onEdit, telling }: { session: SessionView; onEdit(): void; /** The window open at first, with what came of it (the gallery's pictures). */ telling?: ProjectToldAll | true }) {
  const about = useAbout(session);
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  // (Its button is there first: the window goes in the box that one stands in.)
  useLayoutEffect(() => { if (telling !== undefined || hasUnsent(session.id)) setOpen(true); }, [telling, session.id]);
  return (
    <span className="cl-project-tools">
      {open && <TellAll project={session.id} name={about?.name ?? session.project!.name} from={button.current} aside={(session.needsYou?.cards ?? 0) + (session.needsYou?.questions ?? 0) > 0} onClose={() => setOpen(false)} {...(typeof telling === "object" ? { said: telling } : {})} />}
      <button ref={button} type="button" className="cl-project__icon" aria-label={S.tellAll} title={S.tellAll} aria-haspopup="dialog" onClick={() => setOpen(true)}><MossIcon name="announcement" size={20} /></button>
      <button type="button" className="cl-project__icon" aria-label={S.projectSettings} title={S.projectSettings} onClick={onEdit}><MossIcon name="gear" size={20} /></button>
    </span>
  );
}

/** A project as its environment tells it now, read here so that what the conversation draws is plain data. */
export function useOpening(project: string | undefined): ProjectOpened | undefined {
  const core = useCore();
  const [got, setGot] = useState<ProjectOpened | undefined>();
  useEffect(() => {
    setGot(undefined);
    if (!core || project === undefined) return;
    let live = true;
    const read = () => void (core.call("projects.get", { id: project }) as Promise<ProjectOpened | undefined>).then((r) => { if (live) setGot(r); }, () => undefined);
    read();
    const off = core.on("projects_changed", read);
    return () => { live = false; off(); };
  }, [core, project]);
  return got?.project === undefined ? undefined : got;
}

/** The thin wave at each side of the day. */
function DayWave() {
  const id = `day${useId().replace(/\W/g, "")}`;
  return (
    <svg aria-hidden="true" height="4">
      <defs>
        <pattern id={id} width="12" height="4" patternUnits="userSpaceOnUse"><path d="M-3 2 Q0 -0.4 3 2 T9 2 T15 2" fill="none" stroke="currentColor" /></pattern>
      </defs>
      <rect width="100%" height="4" fill={`url(#${id})`} />
    </svg>
  );
}

/** The top of a project's main conversation. */
export function ProjectOpening({ opened, onTake }: { opened: ProjectOpened; onTake(text: string): void }) {
  const { project: about, suggestions, looking } = opened;
  return (
    <section className="cl-opening" aria-label={about.name}>
      <p className="cl-opening__day"><DayWave /><span>{runTitle(about.createdAt, Date.now())}</span><DayWave /></p>
      <p>{S.welcome(about.name)}</p>
      {looking ? <p role="status">{S.looking}</p> : suggestions.length > 0 && (
        <>
          <p>{S.looked}</p>
          <div className="cl-opening__card" role="group" aria-label={S.handOver}>
            <h2><MossIcon name="chat" size={16} />{S.handOver}</h2>
            <ul>{suggestions.map((s) => (
              <li key={s.title}><button type="button" onClick={() => onTake(s.text)}>
                <span><strong>{s.title}</strong><span>{s.text}</span></span><ReturnMark size={16} />
              </button></li>
            ))}</ul>
          </div>
        </>
      )}
    </section>
  );
}

/** Over a coding routine's run while it waits for the person: whose run it is, and since when. The rest of the time a run is a session as any. */
export function RunWaits({ session }: { session: SessionView }) {
  const of = session.startedBy?.kind === "routine" ? session.startedBy.routine : undefined;
  const routine = useCodeRoutines()?.find((r) => r.id === of);
  if (routine?.running !== session.id || routine.needsYouSince === undefined) return null;
  return (
    <div className="cl-project">
      <MossIcon name="routine" size={16} />
      <span className="cl-window__title-text">{routine.name}</span>
      <span className="cl-project__note" role="status">{needsYouWords(routine.needsYouSince, Date.now())}</span>
    </div>
  );
}

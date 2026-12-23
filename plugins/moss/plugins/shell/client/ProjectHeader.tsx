// The line over a project's sessions. The main one's: the project's mark and name, and buttons that change it, pin it and finish it.
// Another session's: the way back to the main one. Its sessions and what was said about it are panels beside the conversation.
import type { SessionView } from "@waifucave/moss-plugin-sdk";
import { MossIcon, needsYouWords, ProjectMark, useCodeRoutines, useCore, useProjects, type ProjectView } from "@waifucave/moss-plugin-sdk/ui";
import { useState } from "react";
import { S } from "./strings";

interface HeaderProps { session: SessionView; open(id: string): void; onEdit?: (() => void) | undefined }

function Lead({ session, about, onEdit }: HeaderProps & { about: ProjectView | undefined }) {
  const core = useCore();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const id = session.id, name = about?.name ?? session.project!.name;
  const failed = (e: unknown) => { setError(e instanceof Error ? e.message : S.projectNotDone); setBusy(false); };
  const finish = () => {
    if (!core || busy) return;
    setBusy(true);
    void core.call("agent.finishProject", { session: id }).catch(failed);
  };
  const pin = () => { setError(""); void core?.call("projects.edit", { id, patch: { pinned: !about?.pinned } }).then((r: { refused?: { why: string } } | undefined) => { if (r?.refused !== undefined) setError(r.refused.why); }, failed); };
  if (confirm) return (
    <div className="cl-project">
      <span className="cl-project-confirm" role="status">{error || S.finishProjectWhat}</span>
      <button type="button" disabled={busy} onClick={() => { setConfirm(false); setError(""); }}>{S.cancel}</button>
      <button type="button" disabled={busy} onClick={finish}>{S.finishProject}</button>
    </div>
  );
  return (
    <div className="cl-project">
      <ProjectMark id={id} icon={about?.icon} colour={about?.colour} size={22} tile />
      <strong className="cl-window__title-text">{name}</strong>
      <span className="cl-project__note" role="status">{error || (about?.offline ? S.projectOff(about.computer) : "")}</span>
      {core && about !== undefined && onEdit !== undefined && <button type="button" className="cl-project__icon" aria-label={S.editProject} title={S.editProject} onClick={onEdit}><MossIcon name="edit" size={16} /></button>}
      {core && about !== undefined && <button type="button" className="cl-project__icon" aria-label={about.pinned ? S.unpin : S.pin} title={about.pinned ? S.unpin : S.pin} aria-pressed={about.pinned === true} onClick={pin}><MossIcon name={about.pinned ? "unpin" : "pin"} size={16} /></button>}
      {core && <button type="button" className="cl-project__icon" aria-label={S.finishProject} title={S.finishProject} onClick={() => { setError(""); setConfirm(true); }}><MossIcon name="check-circle" size={16} /></button>}
    </div>
  );
}

export function ProjectHeader(p: HeaderProps) {
  const of = p.session.project;
  const about = useProjects()?.find((x) => x.id === of?.id);
  if (!of) return null;
  if (of.id === p.session.id) return <Lead key={of.id} {...p} about={about} />;
  const name = about?.name ?? of.name;
  return (
    <div className="cl-project">
      <button type="button" className="cl-window__title-text" aria-label={S.backTo(name)} onClick={() => p.open(of.id)}><MossIcon name="arrow-left" size={14} /><ProjectMark id={of.id} icon={about?.icon} colour={about?.colour} size={16} /> {name}</button>
    </div>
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

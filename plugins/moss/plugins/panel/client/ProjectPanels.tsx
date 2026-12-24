// A project's two panels, beside any of its sessions (`panel` keyed `members` and `project`): its sessions with a search and a filter, and
// what the person said about it. Both read `projects.get`, which the environment its main agent runs on answers; that one away, the
// sessions are those kept here, and a line says so. A press on a session opens it; the shell brings one kept elsewhere here first.
import type { SessionView } from "@waifucave/moss-plugin-sdk";
import { ChoiceMenu, type MenuItem } from "@waifucave/moss-plugin-sdk/choice-menu";
import { END_LABEL, endOfSession } from "@waifucave/moss-plugin-sdk/session-words";
import { MossIcon, PROJECT_COLOUR_WORDS, SessionShard, sessionShardState, useCore, type ProjectOpened } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useRef, useState } from "react";
import { S } from "./strings";

export interface ProjectPanelProps {
  /** The project's id: its main session's. */
  project?: string;
  /** The session the tab shows. */
  session?: string;
  /** Opens one of its sessions; the promise fails with why it can't be. */
  onOpenSession?: (id: string) => Promise<unknown> | void;
  onEditProject?: () => void;
}

const LOOK_MS = 15_000;

/** A project and its sessions, read again as they change; `failed` when it can't be read at all. */
function useProject(id: string | undefined): { data?: ProjectOpened; failed?: boolean } {
  const core = useCore();
  const [got, setGot] = useState<{ of?: string; data?: ProjectOpened; failed?: boolean }>({});
  useEffect(() => {
    if (!core || id === undefined) return;
    let live = true, busy = false, again = false;
    const read = () => {
      if (busy) { again = true; return; }
      busy = true;
      void (core.call("projects.get", { id }) as Promise<ProjectOpened>).then((data) => { if (live) setGot({ of: id, data }); }, () => { if (live) setGot((was) => (was.of === id && was.data !== undefined ? was : { of: id, failed: true })); })
        .finally(() => { busy = false; if (live && again) { again = false; read(); } });
    };
    read();
    const off = core.on("projects_changed", read);
    const t = setInterval(() => { if (document.visibilityState !== "hidden") read(); }, LOOK_MS);
    return () => { live = false; off(); clearInterval(t); };
  }, [core, id]);
  return got.of === id ? got : {};
}

type Standing = "needs" | "working" | "still";
const needs = (s: SessionView): boolean => (s.needsYou?.cards ?? 0) + (s.needsYou?.questions ?? 0) > 0;
const standing = (s: SessionView): Standing => (needs(s) ? "needs" : ["starting", "prompting", "cancelling"].includes(s.status) || (s.waiting !== undefined && s.waiting.tasks + s.waiting.children > 0) ? "working" : "still");
/** One word for how a session stands. */
export function memberWord(s: SessionView): string {
  if ((s.needsYou?.cards ?? 0) > 0) return S.approvalNeeded;
  if (needs(s)) return S.waitingForYou;
  const end = endOfSession(s);
  if (end !== undefined && end !== "finished") return END_LABEL[end];
  return s.status === "prompting" ? S.working : s.status === "starting" ? S.starting : s.status === "cancelling" ? S.stopping : standing(s) === "working" ? S.waitingWord : S.doneWord;
}

/** Which sessions show: how they stand, or the environment they run on. */
export type MemberFilter = "all" | Standing | `on:${string}`;
export const membersShown = (all: readonly SessionView[], find: string, by: MemberFilter): SessionView[] => {
  const word = find.trim().toLowerCase();
  return all.filter((s) => (by === "all" || standing(s) === by || by === `on:${s.computer}`) && (word === "" || [s.title ?? "", s.computer, s.branch ?? ""].some((x) => x.toLowerCase().includes(word))));
};

/** What a session can come to, as three small pictures: an answer, something it asks, a change to look at. */
function NoneYet() {
  return (
    <span className="cl-members__tiles" aria-hidden="true">
      {([["chat", "check", "green"], ["hand", "globe", "yellow"], ["pull-request", "camera", "purple"]] as const).map(([icon, mark, colour]) => (
        <span key={icon} className="cl-members__tile"><MossIcon name={icon} size={16} /><span style={{ color: PROJECT_COLOUR_WORDS[colour].paint }}><MossIcon name={mark} size={14} /></span></span>
      ))}
    </span>
  );
}

export function ProjectSessions({ props }: { props: ProjectPanelProps & { initial?: { filter?: boolean } } }) {
  const { data, failed } = useProject(props.project);
  const [find, setFind] = useState("");
  const [by, setBy] = useState<MemberFilter>("all");
  const [open, setOpen] = useState(props.initial?.filter === true);
  const [said, setSaid] = useState<{ id: string; why: string } | undefined>();
  const button = useRef<HTMLButtonElement>(null);
  if (data === undefined) return <p className="cl-members__line" role="status">{failed ? S.projectUnread : S.loading}</p>;
  const all = data.sessions.filter((s) => !s.archived);
  const shown = membersShown(all, find, by);
  const computers = [...new Set(all.map((s) => s.computer))].sort();
  const count = (f: MemberFilter) => membersShown(all, "", f).length;
  const row = (id: MemberFilter, label: string): MenuItem => ({ id, label, value: String(count(id)), checked: by === id, onPick: () => setBy(id) });
  const go = (id: string) => {
    setSaid(undefined);
    void Promise.resolve(props.onOpenSession?.(id)).catch((e: unknown) => setSaid({ id, why: e instanceof Error ? e.message : String(e) }));
  };
  return (
    <section className="cl-members" aria-label={S.projectSessions}>
      <div className="cl-members__head">
        <label className="cl-members__find"><MossIcon name="search" size={16} /><input type="text" value={find} placeholder={S.findSessions} aria-label={S.findSessions} spellCheck={false} onChange={(e) => setFind(e.target.value)} /></label>
        <span className="cl-members__at">
          <button ref={button} type="button" className="cl-members__filter" aria-label={S.filterSessions} title={S.filterSessions} aria-haspopup="menu" aria-expanded={open} data-on={by !== "all" || undefined} onClick={() => setOpen(!open)}><MossIcon name="filter-lines" size={16} /></button>
          {open && <div className="cl-members__menu"><ChoiceMenu label={S.filterSessions} side="end" place="below" opener={button} onClose={() => setOpen(false)}
            sections={[{ items: [row("all", S.allSessions), row("needs", S.needYou), row("working", S.working), row("still", S.doneWord)] }, ...(computers.length > 1 ? [{ title: S.environments, items: computers.map((c) => row(`on:${c}`, c)) }] : [])]} /></div>}
        </span>
      </div>
      {data.project.offline && <p className="cl-members__line" role="status">{S.projectAway(data.project.computer)}</p>}
      {all.length === 0 ? <div className="cl-members__none"><NoneYet /><strong>{S.noMembers}</strong></div>
        : shown.length === 0 ? <p className="cl-members__line" role="status">{S.noSuchSession}</p> : (
          <ul className="cl-members__list">
            {shown.map((s) => (
              <li key={s.id}>
                <button type="button" className="cl-members__row" aria-current={s.id === props.session ? "page" : undefined} onClick={() => go(s.id)}>
                  <span className="cl-members__mark" aria-hidden="true"><SessionShard {...sessionShardState({ ...s, environmentOff: data.project.offline === true })} size={18} /></span>
                  <span className="cl-members__title">{s.title || S.untitledSession}</span>
                  <span className="cl-members__word" data-needs={needs(s) || undefined}>{memberWord(s)}</span>
                  {said?.id === s.id ? <span className="cl-members__where" role="alert" data-bad="">{said.why}</span> : s.computer !== data.project.computer && <span className="cl-members__where">{s.computer}</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
    </section>
  );
}

/** A tree path's folder and environment. */
const placeOf = (path: string) => { const p = path.split("/"); return { name: p.at(-1) ?? path, on: p[1] ?? "" }; };

export function ProjectContext({ props }: { props: ProjectPanelProps }) {
  const { data, failed } = useProject(props.project);
  if (data === undefined) return <p className="cl-members__line" role="status">{failed ? S.projectUnread : S.loading}</p>;
  const { project } = data;
  const folders = [{ path: project.root, main: true }, ...(project.folders ?? []).map((path) => ({ path, main: false }))];
  const several = new Set(folders.map((f) => placeOf(f.path).on)).size > 1;
  return (
    <section className="cl-members cl-members--about" aria-label={S.projectAbout}>
      {project.goal !== undefined && <><h3>{S.projectGoal}</h3><p>{project.goal}</p></>}
      <h3>{S.projectFolders}</h3>
      <ul className="cl-members__folders">
        {folders.map(({ path, main }) => <li key={path}><MossIcon name="folder" size={16} /><span className="cl-members__title">{placeOf(path).name}</span><span className="cl-members__word">{[main && folders.length > 1 ? S.mainFolder : "", several ? placeOf(path).on : ""].filter(Boolean).join(" · ")}</span></li>)}
      </ul>
      {project.instructions !== undefined && <><h3>{S.projectTold}</h3><p>{project.instructions}</p></>}
      {props.onEditProject !== undefined && <button type="button" className="cl-members__edit" onClick={props.onEditProject}><MossIcon name="edit" size={16} />{S.editProject}</button>}
    </section>
  );
}

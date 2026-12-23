// A project made or changed: its name with its icon and colour, what it is for, the folder its main agent works in, further folders, and
// what that agent is told on every start. Everything but the name and the folder may be left empty. A change keeps the folder and the agent
// it was started with. The press on Create or Save is the person's own.
import { projectLeadHint } from "@waifucave/moss-plugin-sdk/session-words";
import { HelpMark, MossIcon, PROJECT_COLOUR_WORDS, ProjectMark, SESSION_ICONS, type ProjectColour, type ProjectView } from "@waifucave/moss-plugin-sdk/ui";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { FolderPick } from "./FolderPick";
import { placeOf, type ProjectSource } from "./project-source";
import { Refused, type StartFolder, type StartSource } from "./start";
import { StartPills, useStarting } from "./starting";
import { S } from "./strings";

const COLOURS = Object.keys(PROJECT_COLOUR_WORDS) as ProjectColour[];

export interface ProjectDialogProps {
  source: StartSource;
  projects: ProjectSource;
  /** The project changed; none: a new one. */
  project?: ProjectView | undefined;
  /** What the person had written already, taken as its goal. */
  goal?: string | undefined;
  onDone(project: string): void;
  onClose(): void;
  /** The icon's choices open at first (the gallery's pictures). */
  choosing?: boolean;
}

export function ProjectDialog({ source, projects, project, onDone, onClose, ...p }: ProjectDialogProps) {
  const [name, setName] = useState(project?.name ?? "");
  const [icon, setIcon] = useState<string | undefined>(project === undefined ? "rocket" : project.icon);
  const [colour, setColour] = useState<ProjectColour | undefined>(project === undefined ? "green" : project.colour);
  const [goal, setGoal] = useState(project?.goal ?? p.goal ?? "");
  const [told, setTold] = useState(project?.instructions ?? "");
  const [kept, setKept] = useState<readonly string[]>(project?.folders ?? []);
  const [choosing, setChoosing] = useState(p.choosing === true);
  const at = useStarting(source, project === undefined ? {} : { still: true }, true);
  const { environments, on, root, setRoot, more, setMore, recents, setRecents, agent, agentOk, pick, choices } = at;
  const [cloning, setCloning] = useState("");
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const refuse = useCallback((e: unknown) => setWhy(e instanceof Refused ? e.refusal.why : e instanceof Error ? e.message : String(e)), []);

  useEffect(() => { field.current?.focus(); }, []);
  const ready = name.trim() !== "" && !busy && cloning === "" && (project !== undefined || (root !== undefined && agentOk && pick !== undefined));
  const save = (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    setWhy("");
    const tokens = more.map((x) => x.folder.token);
    const going = project === undefined
      ? projects.create({ name: name.trim(), ...(icon ? { icon } : {}), ...(colour ? { colour } : {}), goal: goal.trim(), instructions: told.trim(), agent: agent!, computer: root!.environment, folder: root!.folder, folders: tokens, ...(pick!.model !== undefined ? { model: pick!.model } : {}), ...(pick!.effort !== undefined ? { effort: pick!.effort } : {}) })
      : projects.edit(project.id, {
        ...(name.trim() !== project.name ? { name: name.trim() } : {}), ...(icon !== project.icon ? { icon: icon ?? null } : {}), ...(colour !== project.colour ? { colour: colour ?? null } : {}),
        ...(goal.trim() !== (project.goal ?? "") ? { goal: goal.trim() || null } : {}), ...(told.trim() !== (project.instructions ?? "") ? { instructions: told.trim() || null } : {}),
        ...(tokens.length > 0 || kept.length !== (project.folders?.length ?? 0) ? { folders: [...kept, ...tokens] } : {}),
      }).then(() => project.id);
    void going.then(onDone, (err: unknown) => {
      refuse(err);
      setBusy(false);
      // A start spends its tokens, refused or not.
      if (project === undefined) { setMore([]); void source.folders(on).then((l) => { const same = l.recent?.find((f) => f.name === root?.folder.name); setRoot(same === undefined ? undefined : { folder: same, environment: on }); setRecents((l.recent ?? []).map((folder) => ({ folder, environment: on }))); }, () => setRoot(undefined)); }
      else setMore([]);
    });
  };
  const add = (folder: StartFolder, environment: string) => { setWhy(""); setMore((was) => (was.some((x) => x.folder.name === folder.name && x.environment === environment) ? was : [...was, { folder, environment }])); };
  const where = (environment: string) => (environments.length > 1 && environment !== "" ? <span className="cv-project__where">{environment}</span> : null);
  const taken = new Set([...more.map((x) => x.folder.name), root?.folder.name, ...kept.map((k) => placeOf(k).name), ...(project === undefined ? [] : [placeOf(project.root).name])]);
  const offered = recents.filter((r) => !taken.has(r.folder.name)).slice(0, 3);
  const picks = { source, environments, disabled: busy, onRefused: refuse, onCloning: setCloning };
  const id = project?.id ?? "new";

  return (
    <div className="cv-project-back" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <form className="cv-project" role="dialog" aria-modal="true" aria-label={project === undefined ? S.newProject : S.editProject} onSubmit={save}
        onKeyDown={(e) => { if (e.key === "Escape" && !e.defaultPrevented) { e.stopPropagation(); if (choosing) setChoosing(false); else onClose(); } }}>
        <h2 className="cv-project__title">{project === undefined ? S.newProject : S.editProject}</h2>
        <div className="cv-project__name">
          <button type="button" className="cv-start__icon" aria-label={S.iconAndColour} title={S.iconAndColour} aria-expanded={choosing} onClick={() => setChoosing(!choosing)}><ProjectMark id={id} icon={icon} colour={colour} size={18} /></button>
          <input ref={field} value={name} maxLength={120} placeholder={S.projectName} aria-label={S.projectName} disabled={busy} onChange={(e) => setName(e.target.value)} />
        </div>
        {choosing && (
          <div className="cv-project__looks">
            <div role="radiogroup" aria-label={S.colour}>
              {COLOURS.map((c) => <button key={c} type="button" role="radio" className="cv-project__colour" aria-checked={(colour ?? "grey") === c} aria-label={PROJECT_COLOUR_WORDS[c].word} title={PROJECT_COLOUR_WORDS[c].word} style={{ color: PROJECT_COLOUR_WORDS[c].paint }} onClick={() => setColour(c)} />)}
            </div>
            <div role="radiogroup" aria-label={S.icon}>
              {SESSION_ICONS.map((x) => <button key={x} type="button" role="radio" className="cv-start__icon" aria-checked={icon === x} aria-label={x} title={x} onClick={() => setIcon(x)}><ProjectMark id={id} icon={x} colour={colour} size={18} /></button>)}
            </div>
          </div>
        )}
        <label className="cv-project__label">{S.projectGoal}
          <textarea className="cv-project__text" rows={3} maxLength={2_000} value={goal} placeholder={S.projectGoalHint} disabled={busy} onChange={(e) => setGoal(e.target.value)} />
        </label>
        <div className="cv-project__label" role="group" aria-label={S.projectFolders}>
          <span>{S.projectFolders}<HelpMark text={S.projectFoldersHelp} /></span>
          <ul className="cv-project__folders">
            <li>
              {project === undefined
                ? <FolderPick {...picks} environment={on} label={S.projectRoot} className="cv-start__pill" onPick={(folder, environment) => { setWhy(""); setRoot({ folder, environment }); }}>
                    <MossIcon name="folder" size={16} /><span className="cv-start__word">{root?.folder.name ?? S.pickFolder}</span>{root !== undefined && where(root.environment)}<MossIcon name="chevron-down" size={14} />
                  </FolderPick>
                : <span className="cv-project__folder"><MossIcon name="folder" size={16} /><span className="cv-start__word">{placeOf(project.root).name}</span><span className="cv-project__where">{project.computer}</span></span>}
              <span className="cv-project__where">{S.mainFolder}</span>
            </li>
            {[...kept.map((path) => ({ key: path, ...placeOf(path), drop: () => setKept((l) => l.filter((x) => x !== path)) })), ...more.map((x) => ({ key: x.folder.token, name: x.folder.name, environment: x.environment, drop: () => setMore((l) => l.filter((y) => y !== x)) }))].map((f) => (
              <li key={f.key}>
                <span className="cv-project__folder"><MossIcon name="folder" size={16} /><span className="cv-start__word">{f.name}</span>{where(f.environment)}</span>
                <button type="button" className="cv-start__icon" disabled={busy} aria-label={S.leaveOut(f.name)} title={S.leaveOut(f.name)} onClick={f.drop}><MossIcon name="close" size={12} /></button>
              </li>
            ))}
          </ul>
          <div className="cv-project__more">
            <FolderPick {...picks} environment={on} label={S.addFolder} className="cv-start__icon" onPick={add}><MossIcon name="plus" size={16} /></FolderPick>
            {offered.map((x) => <button key={x.folder.token} type="button" className="cv-project__offer" disabled={busy} onClick={() => add(x.folder, x.environment)}><MossIcon name="folder" size={14} />{x.folder.name}</button>)}
          </div>
        </div>
        <label className="cv-project__label">{S.projectTold}
          <textarea className="cv-project__text" rows={2} maxLength={16_000} value={told} placeholder={S.projectToldHint} disabled={busy} onChange={(e) => setTold(e.target.value)} />
        </label>
        {(why !== "" || cloning !== "") && <p className="cv-start__line" {...(why !== "" ? { "data-bad": "", role: "alert" } : { role: "status" })}>{why || cloning}</p>}
        {project === undefined && choices !== undefined && !choices.some((c) => c.installed) && <p className="cv-start__line" role="status">{S.noLeads}</p>}
        <div className="cv-project__foot">
          {project === undefined && <StartPills at={at} busy={busy} hint={projectLeadHint} />}
          <span className="cv-start__push" />
          <button type="button" className="cv-project__button" disabled={busy} onClick={onClose}>{S.cancel}</button>
          <button type="submit" className="cv-project__button" data-main="" disabled={!ready}>{project === undefined ? (busy ? S.creating : S.createProject) : S.save}</button>
        </div>
      </form>
    </div>
  );
}

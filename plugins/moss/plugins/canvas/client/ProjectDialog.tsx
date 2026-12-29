// A project made or changed: its name with its icon and colour, what it is for, the folder its main agent works in and further folders;
// once it is there, also what that agent is told on every start. Everything but the name and the folder may be left empty. A change keeps the folder and the agent
// it was started with. The press on Create or Save is the person's own.
import { projectLeadHint } from "@waifucave/moss-plugin-sdk/session-words";
import { saidWords, errorWords, HelpMark, MossIcon, PROJECT_COLOUR_WORDS, ProjectMark, SESSION_ICONS, type ProjectColour, type ProjectView } from "@waifucave/moss-plugin-sdk/ui";
import { Over } from "./Over";
import { WindowOver } from "@waifucave/moss-plugin-sdk/window-over";
import { useCallback, useState } from "react";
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
  // The list keeps updating behind this dialog. Compare the draft with what the person opened,
  // so an edit elsewhere doesn't look like a local request to undo it.
  const [original] = useState(project);
  const [name, setName] = useState(project?.name ?? "");
  const [icon, setIcon] = useState<string | undefined>(project === undefined ? "rocket" : project.icon);
  const [colour, setColour] = useState<ProjectColour | undefined>(project === undefined ? "green" : project.colour);
  const [goal, setGoal] = useState(project?.goal ?? p.goal ?? "");
  const [told, setTold] = useState(project?.instructions ?? "");
  const [removed, setRemoved] = useState<readonly string[]>([]);
  const kept = (project?.folders ?? []).filter((path) => !removed.includes(path));
  const [choosing, setChoosing] = useState(p.choosing === true);
  const at = useStarting(source, project === undefined ? {} : { still: true }, true);
  const { environments, on, root, setRoot, more, setMore, recents, setRecents, agent, agentOk, pick, choices } = at;
  const [cloning, setCloning] = useState("");
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState(false);
  // Made where it can't be opened from yet: said, with nothing left to make.
  const [made, setMade] = useState("");
  const refuse = useCallback((e: unknown) => setWhy(e instanceof Refused ? saidWords(e.refusal.why) : errorWords(e)), []);

  const ready = name.trim() !== "" && made === "" && !busy && cloning === "" && (project !== undefined || (root !== undefined && agentOk && pick !== undefined));
  // Something typed and not kept: the window stays for it through Escape and a press beside it, as Settings does. Its cross and Cancel still close it.
  const typed = name !== (original?.name ?? "") || goal !== (original?.goal ?? p.goal ?? "") || told !== (original?.instructions ?? "");
  const leave = () => { if (!busy && (!typed || made !== "")) onClose(); };
  const save = () => {
    if (!ready) return;
    setBusy(true);
    setWhy("");
    const tokens = more.map((x) => x.folder.token);
    const going = project === undefined
      ? projects.create({ name: name.trim(), ...(icon ? { icon } : {}), ...(colour ? { colour } : {}), goal: goal.trim(), instructions: told.trim(), agent: agent!, computer: root!.environment, folder: root!.folder, folders: tokens, ...(pick!.model !== undefined ? { model: pick!.model } : {}), ...(pick!.effort !== undefined ? { effort: pick!.effort } : {}) })
      : projects.edit(project.id, {
        ...(name.trim() !== original!.name.trim() ? { name: name.trim() } : {}), ...(icon !== original!.icon ? { icon: icon ?? null } : {}), ...(colour !== original!.colour ? { colour: colour ?? null } : {}),
        ...(goal.trim() !== (original!.goal ?? "").trim() ? { goal: goal.trim() || null } : {}), ...(told.trim() !== (original!.instructions ?? "").trim() ? { instructions: told.trim() || null } : {}),
        ...(tokens.length > 0 || kept.length !== (project.folders?.length ?? 0) ? { folders: [...kept, ...tokens] } : {}),
      }).then(() => ({ project: project.id }));
    void going.then((r: { project: string; note?: string }) => { if (r.note === undefined) return onDone(r.project); setMade(r.note); setBusy(false); }, (err: unknown) => {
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
  const offered = recents.filter((r) => !taken.has(r.folder.name)).slice(0, 2);
  const picks = { source, environments, disabled: busy, onRefused: refuse, onCloning: setCloning };
  const id = project?.id ?? "new";

  return (
    <Over onAside={leave}>
      <WindowOver title={project === undefined ? S.newProject : S.editProject} closeLabel={S.close} className="cv-project" onSubmit={save}
        onClose={() => { if (choosing) setChoosing(false); else if (!busy) onClose(); }}
        onEscape={() => { if (choosing) setChoosing(false); else leave(); }}
        foot={<>
          {project === undefined && <StartPills at={at} busy={busy} hint={projectLeadHint} />}
          <span className="cv-start__push" />
          <button type="button" className="cv-project__button" disabled={busy} onClick={onClose}>{made === "" ? S.cancel : S.close}</button>
          {made === "" && <button type="submit" className="cv-project__button" data-main="" disabled={!ready}>{project === undefined ? (busy ? S.creating : S.createProject) : S.save}</button>}
        </>}>
        <label className="cv-project__label" htmlFor="cv-project-name">{S.projectNamed}</label>
        <div className="cv-project__name">
          <button type="button" className="cv-start__icon" aria-label={S.iconAndColour} title={S.iconAndColour} aria-expanded={choosing} onClick={() => setChoosing(!choosing)}><ProjectMark id={id} icon={icon} colour={colour} size={28} tile /></button>
          <input id="cv-project-name" autoFocus value={name} maxLength={120} placeholder={S.projectName} disabled={busy} onChange={(e) => setName(e.target.value)} />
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
        <label className="cv-project__label" htmlFor="cv-project-goal">{S.projectGoal} <small>{S.optional}</small></label>
        <textarea id="cv-project-goal" className="cv-project__text" rows={3} maxLength={2_000} value={goal} placeholder={S.projectGoalHint} disabled={busy} onChange={(e) => setGoal(e.target.value)} />
        {project !== undefined && <>
          <label className="cv-project__label" htmlFor="cv-project-told">{S.projectTold} <small>{S.optional}</small></label>
          <textarea id="cv-project-told" className="cv-project__text" rows={3} maxLength={16_000} value={told} placeholder={S.projectToldHint} disabled={busy} onChange={(e) => setTold(e.target.value)} />
        </>}
        <div className="cv-project__context" role="group" aria-label={S.projectFolders}>
          <div className="cv-project__label"><span>{S.projectFolders}<HelpMark text={S.projectFoldersHelp} /></span>
            <FolderPick {...picks} environment={on} label={S.addFolder} className="cv-start__icon" onPick={add}><MossIcon name="plus" size={16} /></FolderPick>
          </div>
          <ul className="cv-project__folders">
            <li>
              {project === undefined
                ? <FolderPick {...picks} environment={on} label={S.projectRoot} className="cv-start__pill" onPick={(folder, environment) => { setWhy(""); setRoot({ folder, environment }); }}>
                    <MossIcon name="folder" size={16} /><span className="cv-start__word">{root?.folder.name ?? S.pickFolder}</span>{root !== undefined && where(root.environment)}<MossIcon name="chevron-down" size={14} />
                  </FolderPick>
                : <span className="cv-project__folder"><MossIcon name="folder" size={16} /><span className="cv-start__word">{placeOf(project.root).name}</span><span className="cv-project__where">{project.computer}</span></span>}
              <span className="cv-project__where">{S.mainFolder}</span>
            </li>
            {[...kept.map((path) => ({ key: path, ...placeOf(path), drop: () => setRemoved((l) => [...l, path]) })), ...more.map((x) => ({ key: x.folder.token, name: x.folder.name, environment: x.environment, drop: () => setMore((l) => l.filter((y) => y !== x)) }))].map((f) => (
              <li key={f.key}>
                <span className="cv-project__folder"><MossIcon name="folder" size={16} /><span className="cv-start__word">{f.name}</span>{where(f.environment)}</span>
                <button type="button" className="cv-start__icon" disabled={busy} aria-label={S.leaveOut(f.name)} title={S.leaveOut(f.name)} onClick={f.drop}><MossIcon name="close" size={14} /></button>
              </li>
            ))}
          </ul>
          {offered.length > 0 && <>
            <p className="cv-project__suggested">{S.suggested}</p>
            <ul className="cv-project__folders">
              {offered.map((x) => <li key={x.folder.token}><button type="button" className="cv-project__offer" disabled={busy} onClick={() => add(x.folder, x.environment)}><MossIcon name="plus" size={16} /><span className="cv-start__word">{x.folder.name}</span>{where(x.environment)}</button></li>)}
            </ul>
          </>}
        </div>
        {made !== "" && <p className="cv-start__line" role="status">{made}</p>}
        {(why !== "" || cloning !== "") && <p className="cv-start__line" {...(why !== "" ? { "data-bad": "", role: "alert" } : { role: "status" })}>{why || cloning}</p>}
        {project === undefined && choices !== undefined && !choices.some((c) => c.installed) && <p className="cv-start__line" role="status">{S.noLeads}</p>}
      </WindowOver>
    </Over>
  );
}

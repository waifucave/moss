// A project made or changed: its name with its icon and colour, what it is for, the folder its main agent works in, further folders, and
// what that agent is told on every start. Everything but the name and the folder may be left empty. A change keeps the folder and the agent
// it was started with. The press on Create or Save is the person's own.
import { ChoiceMenu, effortName, modelSections, type MenuModel } from "@waifucave/moss-plugin-sdk/choice-menu";
import { projectLeadHint } from "@waifucave/moss-plugin-sdk/session-words";
import { AgentMark, HelpMark, MossIcon, PROJECT_COLOUR_WORDS, ProjectMark, SESSION_ICONS, SessionShard, type ProjectColour, type ProjectView } from "@waifucave/moss-plugin-sdk/ui";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { FolderPick } from "./FolderPick";
import { MOSS_CODE } from "./look";
import { maker } from "./NewSessionPage";
import { agentChoices, effortsFor, modelName, pickAgent, pickModel, type AgentOptions, type BackendRow, type ModelPick, type RecentStart } from "./preselect";
import { placeOf, type ProjectSource } from "./project-source";
import { Refused, RENEW_MS, type StartEnvironment, type StartFolder, type StartSource } from "./start";
import { S } from "./strings";

const COLOURS = Object.keys(PROJECT_COLOUR_WORDS) as ProjectColour[];
interface Place { folder: StartFolder; environment: string }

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
  const [more, setMore] = useState<readonly Place[]>([]);
  const [environments, setEnvironments] = useState<readonly StartEnvironment[]>([]);
  const [root, setRoot] = useState<Place | undefined>();
  const [recents, setRecents] = useState<readonly Place[]>([]);
  const [recent, setRecent] = useState<RecentStart | undefined | null>(null);
  const [rows, setRows] = useState<{ on: string; rows: readonly BackendRow[] } | undefined>();
  const [agent, setAgent] = useState<string | undefined>();
  const [options, setOptions] = useState<Record<string, AgentOptions | undefined>>({});
  const [made, setMade] = useState<{ for: string; pick: ModelPick } | undefined>();
  const [menu, setMenu] = useState<"agent" | "model" | undefined>();
  const [find, setFind] = useState("");
  const [all, setAll] = useState(false);
  const [choosing, setChoosing] = useState(p.choosing === true);
  const [cloning, setCloning] = useState("");
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const pills = { agent: useRef<HTMLButtonElement>(null), model: useRef<HTMLButtonElement>(null) };
  const here = environments.find((e) => e.here)?.name ?? "";
  const on = root?.environment ?? here;
  const refuse = useCallback((e: unknown) => setWhy(e instanceof Refused ? e.refusal.why : e instanceof Error ? e.message : String(e)), []);

  useEffect(() => { field.current?.focus(); }, []);
  useEffect(() => {
    let live = true;
    void Promise.all([source.environments().catch(() => []), project === undefined ? source.recent() : undefined]).then(async ([list, last]) => {
      if (!live) return;
      setEnvironments(list);
      setRecent(last);
      const at = list.find((e) => e.here)?.name;
      if (at === undefined) return;
      const got = await source.folders(at).catch(() => undefined);
      if (!live) return;
      const places = (got?.recent ?? []).map((folder) => ({ folder, environment: at }));
      setRecents(places);
      if (project === undefined && places[0] !== undefined) setRoot((was) => was ?? places[0]);
    });
    return () => { live = false; };
  }, [source, project]);
  // The agents of the environment the folder is on, and what the chosen one offers.
  useEffect(() => {
    if (project !== undefined || on === "") return;
    let live = true;
    void source.agents(on).then((r) => { if (live) { setRows({ on, rows: r }); setOptions({}); } }, () => { if (live) setRows({ on, rows: [] }); });
    return () => { live = false; };
  }, [source, project, on]);
  const choices = rows?.on !== on ? undefined : agentChoices(rows.rows.filter((b) => b.canOrchestrate), on);
  const agentOk = choices?.some((c) => c.id === agent && c.installed) === true;
  useEffect(() => { if (choices !== undefined && recent !== null && !agentOk) setAgent(pickAgent(choices, recent).agent); }, [choices, recent, agentOk]);
  useEffect(() => {
    if (agent === undefined || rows?.on !== on || Object.hasOwn(options, agent)) return;
    let live = true;
    void source.options(agent, on).then((o) => { if (live) setOptions((was) => ({ ...was, [agent]: o })); });
    return () => { live = false; };
  }, [agent, rows, on, options, source]);
  useEffect(() => {
    if (agent === undefined || !Object.hasOwn(options, agent) || made?.for === agent) return;
    setMade({ for: agent, pick: pickModel(agent, options[agent], recent ?? undefined) });
  }, [agent, options, recent, made]);
  // A folder's token is good for five minutes: new ones before that, for as long as this is open.
  const places = useRef({ root, more, recents });
  places.current = { root, more, recents };
  useEffect(() => {
    const t = setInterval(() => {
      const fresh = (x: Place): Promise<Place> => source.folders(x.environment, x.folder.token).then((l) => (l.folder === undefined ? x : { ...x, folder: { ...x.folder, token: l.folder.token } }), (e: unknown) => (e instanceof Refused && e.refusal.folder !== undefined ? { ...x, folder: { ...x.folder, token: e.refusal.folder.token } } : x));
      const now = places.current;
      if (now.root !== undefined) { const was = now.root.folder.token; void fresh(now.root).then((x) => setRoot((r) => (r?.folder.token === was ? x : r))); }
      for (const [list, set] of [[now.more, setMore], [now.recents, setRecents]] as const) for (const x of list) if (x.folder.token !== now.root?.folder.token) void fresh(x).then((y) => set((l) => l.map((z) => (z.folder.token === x.folder.token ? y : z))));
    }, RENEW_MS);
    return () => clearInterval(t);
  }, [source]);

  const opts = agent === undefined ? undefined : options[agent];
  const pick = made !== undefined && made.for === agent ? made.pick : undefined;
  const chosen = choices?.find((c) => c.id === agent);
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
  const models: MenuModel[] = (opts?.known ? opts.models : []).map((m) => ({ id: m.id, label: modelName(opts, m.id) ?? m.id, ...(agent === MOSS_CODE ? { detail: maker(m.id) } : {}), ...(m.endsOn !== undefined ? { endsOn: m.endsOn } : {}) }));
  const setPick = (to: { model?: string; effort?: string }) => {
    const m = opts?.models.find((x) => x.id === to.model);
    const effort = to.effort !== undefined && effortsFor(opts, to.model).includes(to.effort) ? to.effort : m?.defaultEffort;
    setMade({ for: agent!, pick: { ...(to.model !== undefined ? { model: to.model } : {}), ...(effort !== undefined ? { effort } : {}), from: "last" } });
  };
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
          {project === undefined && chosen !== undefined && (
            <span className="cv-start__at">
              <button ref={pills.agent} type="button" className="cv-start__pill" aria-haspopup="menu" aria-expanded={menu === "agent"} aria-label={S.agentPill(chosen.name)} title={S.agentPill(chosen.name)} disabled={busy} onClick={() => setMenu(menu === "agent" ? undefined : "agent")}>
                {chosen.id === MOSS_CODE ? <SessionShard size={16} /> : <AgentMark backend={chosen} size={16} />}<MossIcon name="chevron-down" size={14} />
              </button>
              {menu === "agent" && <div className="cv-start__menu"><ChoiceMenu label={S.agent} side="start" place="below" keys opener={pills.agent} onClose={() => setMenu(undefined)} sections={[{ items: choices!.map((c) => ({ id: c.id, label: c.name, icon: c.id === MOSS_CODE ? <SessionShard size={16} /> : <AgentMark backend={c} size={16} />, checked: c.id === agent, ...(c.installed ? { detail: projectLeadHint(c.id) } : { off: true, detail: S.notInstalledLabel }), onPick: () => setAgent(c.id) })) }]} /></div>}
            </span>
          )}
          {project === undefined && models.length > 0 && pick !== undefined && (
            <span className="cv-start__at">
              <button ref={pills.model} type="button" className="cv-start__pill" aria-haspopup="menu" aria-expanded={menu === "model"} aria-label={S.modelPill(modelName(opts, pick.model) ?? S.ownDefault(chosen?.name ?? ""))} disabled={busy} onClick={() => setMenu(menu === "model" ? undefined : "model")}>
                <span className="cv-start__word">{modelName(opts, pick.model)?.replace(/^Claude (?=\S)/, "") ?? S.defaultEffort}</span>{pick.effort !== undefined && <span className="cv-start__quiet">{effortName(pick.effort)}</span>}<MossIcon name="chevron-down" size={14} />
              </button>
              {menu === "model" && <div className="cv-start__menu"><ChoiceMenu label={S.modelEffort} side="start" place="below" keys opener={pills.model} onClose={() => setMenu(undefined)}
                sections={modelSections({ model: pick.model ?? "", ...(pick.effort !== undefined ? { effort: pick.effort } : {}), models, efforts: [...effortsFor(opts, pick.model)], ...(opts?.models.find((m) => m.id === pick.model)?.defaultEffort !== undefined ? { defaultEffort: opts.models.find((m) => m.id === pick.model)!.defaultEffort! } : {}), onChange: setPick, find, onFind: setFind, all, onAll: () => setAll(!all) })} /></div>}
            </span>
          )}
          <span className="cv-start__push" />
          <button type="button" className="cv-project__button" disabled={busy} onClick={onClose}>{S.cancel}</button>
          <button type="submit" className="cv-project__button" data-main="" disabled={!ready}>{project === undefined ? (busy ? S.creating : S.createProject) : S.save}</button>
        </div>
      </form>
    </div>
  );
}

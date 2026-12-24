// What a dialog that begins work asks for beside its words: the folder with its environment, further folders, and the agent there with its model
// and effort, as the new session page chooses them (preselect.ts). A folder is a one-use token, renewed for as long as the dialog is open.
import { ChoiceMenu, effortName, modelSections, type MenuModel } from "@waifucave/moss-plugin-sdk/choice-menu";
import { AgentMark, MossIcon, SessionShard } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { MOSS_CODE } from "./look";
import { maker } from "./NewSessionPage";
import { agentChoices, effortsFor, modelName, pickAgent, pickModel, type AgentChoice, type AgentOptions, type BackendRow, type ModelPick, type RecentStart } from "./preselect";
import { Refused, RENEW_MS, type StartEnvironment, type StartFolder, type StartSource } from "./start";
import { S } from "./strings";

export interface Place { folder: StartFolder; environment: string }

export interface Starting {
  environments: readonly StartEnvironment[];
  here: string;
  /** The environment the folder is on. */
  on: string;
  root: Place | undefined;
  setRoot: Dispatch<SetStateAction<Place | undefined>>;
  more: readonly Place[];
  setMore: Dispatch<SetStateAction<readonly Place[]>>;
  recents: readonly Place[];
  setRecents: Dispatch<SetStateAction<readonly Place[]>>;
  choices: readonly AgentChoice[] | undefined;
  agent: string | undefined;
  setAgent(id: string): void;
  agentOk: boolean;
  chosen: AgentChoice | undefined;
  opts: AgentOptions | undefined;
  pick: ModelPick | undefined;
  setPick(to: { model?: string; effort?: string }): void;
}

/** `still`: the folder and the agent stay as they are, so neither is asked about. `was`: what it has now, on the environment it stays on.
 *  `leads`: only agents that can lead a project. */
export function useStarting(source: StartSource, { still = false, was }: { still?: boolean; was?: { environment: string; agent: string; model?: string | undefined; effort?: string | undefined } }, leads = false): Starting {
  const [environments, setEnvironments] = useState<readonly StartEnvironment[]>([]);
  const [root, setRoot] = useState<Place | undefined>();
  const [more, setMore] = useState<readonly Place[]>([]);
  const [recents, setRecents] = useState<readonly Place[]>([]);
  const [recent, setRecent] = useState<RecentStart | undefined | null>(null);
  const [rows, setRows] = useState<{ on: string; rows: readonly BackendRow[] } | undefined>();
  const [agent, setAgent] = useState<string | undefined>(was?.agent);
  const [options, setOptions] = useState<Record<string, AgentOptions | undefined>>({});
  const [made, setMade] = useState<{ for: string; pick: ModelPick } | undefined>(was === undefined ? undefined : { for: was.agent, pick: { ...(was.model !== undefined ? { model: was.model } : {}), ...(was.effort !== undefined ? { effort: was.effort } : {}), from: "last" } });
  const here = environments.find((e) => e.here)?.name ?? "";
  const on = root?.environment ?? was?.environment ?? here;
  const kept = was !== undefined;

  useEffect(() => {
    let live = true;
    void Promise.all([source.environments().catch(() => []), still ? undefined : source.recent()]).then(async ([list, last]) => {
      if (!live) return;
      setEnvironments(list);
      setRecent(last);
      const at = list.find((e) => e.here)?.name;
      if (at === undefined) return;
      const got = await source.folders(at).catch(() => undefined);
      if (!live) return;
      const places = (got?.recent ?? []).map((folder) => ({ folder, environment: at }));
      setRecents(places);
      if (!still && !kept && places[0] !== undefined) setRoot((was) => was ?? places[0]);
    });
    return () => { live = false; };
  }, [source, still, kept]);
  // The agents of the environment the folder is on, and what the chosen one offers.
  useEffect(() => {
    if (still || on === "") return;
    let live = true;
    void source.agents(on).then((r) => { if (live) { setRows({ on, rows: r }); setOptions({}); } }, () => { if (live) setRows({ on, rows: [] }); });
    return () => { live = false; };
  }, [source, still, on]);
  const choices = rows?.on !== on ? undefined : agentChoices(leads ? rows.rows.filter((b) => b.canOrchestrate) : rows.rows, on);
  const agentOk = choices?.some((c) => c.id === agent && c.installed) === true;
  useEffect(() => { if (choices !== undefined && recent !== null && !agentOk && !kept) setAgent(pickAgent(choices, recent).agent); }, [choices, recent, agentOk, kept]);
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
  const setPick = (to: { model?: string; effort?: string }) => {
    const m = opts?.models.find((x) => x.id === to.model);
    const effort = to.effort !== undefined && effortsFor(opts, to.model).includes(to.effort) ? to.effort : m?.defaultEffort;
    setMade({ for: agent!, pick: { ...(to.model !== undefined ? { model: to.model } : {}), ...(effort !== undefined ? { effort } : {}), from: "last" } });
  };
  return { environments, here, on, root, setRoot, more, setMore, recents, setRecents, choices, agent, setAgent, agentOk, chosen, opts, pick, setPick };
}

/** The agent and its model with its effort, as two buttons with their menus. `hint`: what is said beside an agent. */
export function StartPills({ at, busy, hint }: { at: Starting; busy: boolean; hint?: (agent: string) => string }) {
  const { agent, choices, chosen, opts, pick, setAgent, setPick } = at;
  const [menu, setMenu] = useState<"agent" | "model" | undefined>();
  const [find, setFind] = useState("");
  const [all, setAll] = useState(false);
  const pills = { agent: useRef<HTMLButtonElement>(null), model: useRef<HTMLButtonElement>(null) };
  const models: MenuModel[] = (opts?.known ? opts.models : []).map((m) => ({ id: m.id, label: modelName(opts, m.id) ?? m.id, ...(agent === MOSS_CODE ? { detail: maker(m.id) } : {}), ...(m.endsOn !== undefined ? { endsOn: m.endsOn } : {}) }));
  return (
    <>
          {chosen !== undefined && (
            <span className="cv-start__at">
              <button ref={pills.agent} type="button" className="cv-start__pill" aria-haspopup="menu" aria-expanded={menu === "agent"} aria-label={S.agentPill(chosen.name)} title={S.agentPill(chosen.name)} disabled={busy} onClick={() => setMenu(menu === "agent" ? undefined : "agent")}>
                {chosen.id === MOSS_CODE ? <SessionShard size={16} /> : <AgentMark backend={chosen} size={16} />}<MossIcon name="chevron-down" size={14} />
              </button>
              {menu === "agent" && <div className="cv-start__menu"><ChoiceMenu label={S.agent} side="start" place="below" keys opener={pills.agent} onClose={() => setMenu(undefined)} sections={[{ items: choices!.map((c) => ({ id: c.id, label: c.name, icon: c.id === MOSS_CODE ? <SessionShard size={16} /> : <AgentMark backend={c} size={16} />, checked: c.id === agent, ...(c.installed ? (hint === undefined ? {} : { detail: hint(c.id) }) : { off: true, detail: S.notInstalledLabel }), onPick: () => setAgent(c.id) })) }]} /></div>}
            </span>
          )}
          {models.length > 0 && pick !== undefined && (
            <span className="cv-start__at">
              <button ref={pills.model} type="button" className="cv-start__pill" aria-haspopup="menu" aria-expanded={menu === "model"} aria-label={S.modelPill(modelName(opts, pick.model) ?? S.ownDefault(chosen?.name ?? ""))} disabled={busy} onClick={() => setMenu(menu === "model" ? undefined : "model")}>
                <span className="cv-start__word">{modelName(opts, pick.model)?.replace(/^Claude (?=\S)/, "") ?? S.defaultEffort}</span>{pick.effort !== undefined && <span className="cv-start__quiet">{effortName(pick.effort)}</span>}<MossIcon name="chevron-down" size={14} />
              </button>
              {menu === "model" && <div className="cv-start__menu"><ChoiceMenu label={S.modelEffort} side="start" place="below" keys opener={pills.model} onClose={() => setMenu(undefined)}
                sections={modelSections({ model: pick.model ?? "", ...(pick.effort !== undefined ? { effort: pick.effort } : {}), models, efforts: [...effortsFor(opts, pick.model)], ...(opts?.models.find((m) => m.id === pick.model)?.defaultEffort !== undefined ? { defaultEffort: opts.models.find((m) => m.id === pick.model)!.defaultEffort! } : {}), onChange: setPick, find, onFind: setFind, all, onAll: () => setAll(!all) })} /></div>}
            </span>
          )}
    </>
  );
}

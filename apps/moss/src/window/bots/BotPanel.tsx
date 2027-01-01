import { windowText } from "../window-text";
// One bot's own settings, in a panel for that bot (the owner, 2026-12-16: "secondary click on them should open a settings pannel for
// them"), drawn as Settings is (the owner, 2026-12-18: "organize the bots settings by tab like we do normal settings"): the same frame,
// list of tabs and page (SettingsFrame). First MOSS's own tabs (model, visual answers, routines, the local network, instructions, memory, archive and
// delete; the name and the face are a page of their own, BotLook); then, under a thin line, one tab per plugin that has settings for a bot, its rows drawn from each setting's schema. It
// opens from the bot's menu in the list (a secondary click, Shift+F10 or the menu key), from the top of its conversation, and from
// the side panel. Settings holds no bots.
//
// Every change calls the bridge straight from the person's click, change or Enter (main takes it only after a press).
import { useEffect, useRef, useState, type ReactNode } from "react";
import { bridge, shortTime } from "../bridge";
import { MaterialPicker } from "../faces/MaterialPicker";
import { Face } from "../faces/Face";
import { BotIcon } from "../faces/BotIcon";
import { EYES, faceCss, makeBot, NEUTRAL, PALETTE, SHAPES, TEMPERS, type Eyes, type Shape, type Temper } from "@waifucave/moss-plugin-sdk/ui/faces";
import { HelpMark } from "@waifucave/moss-plugin-sdk/ui/help-mark";
import { SettingsFrame, type SettingsTab } from "../../../../../plugins/moss/plugins/settings/client/SettingsFrame";
import { AttachRow } from "../../../../../plugins/moss/plugins/settings/client/SettingsModal";
import { unsaved } from "../../../../../plugins/moss/plugins/settings/client/unsaved";
import { BOT_TAB_ICONS, IconPlugin } from "../../../../../plugins/moss/plugins/settings/client/icons";
import { Card, Pending, Waiting } from "../settings/card";
import { modelRowText, type BotEdit, type BotFace, type BotRecordRow, type BotRow, type BotSetting, type MemoryFileRow, type ModelRow } from "../../shared/view";

/** MOSS's own tabs of a bot's panel, in their order; every open starts at the first. */
export const BOT_TABS = ["model", "visual-answers", "routines", "local-network", "instructions", "memory", "archive"] as const;
export type BuiltInTab = (typeof BOT_TABS)[number];
export const BOT_TAB_TITLES: Record<BuiltInTab, string> = { get model() { return windowText("moss.bots.bot_tab_titles.model"); }, get "visual-answers"() { return windowText("moss.bots.bot_tab_titles.visual-answers"); }, get routines() { return windowText("moss.bots.bot_tab_titles.routines"); }, get "local-network"() { return windowText("moss.bots.bot_tab_titles.local-network"); }, get instructions() { return windowText("moss.bots.bot_tab_titles.instructions"); }, get memory() { return windowText("moss.bots.bot_tab_titles.memory"); }, get archive() { return windowText("moss.bots.bot_tab_titles.archive"); } };
/** A plugin's tab: `plugin:` and the plugin's id. */
export const pluginTab = (pluginId: string): string => `plugin:${pluginId}`;

/** The panel: a dialog over the window, its own close and Escape; it steps aside (hidden, kept) while a card waits in the window.
 *  `tab`: the tab to open at (a link that means one subject); without it, the first. */
export function BotPanel(props: { bot: BotRow; onClose: () => void; aside?: boolean; /** The line that says a bot waits for the person under it. */ waits?: ReactNode; /** What the person started and has to confirm, over the panel. */ asks?: ReactNode; tab?: string; /** Moves when a setting changed anywhere: the panel reads the bot's again. */ rev?: number }) {
  return (
    <div className="settings-layer" hidden={props.aside === true} data-bot-panel-layer onMouseDown={(e) => { if (e.target === e.currentTarget) props.onClose(); }}>
      <BotSettings key={props.bot.id} bot={props.bot} onClose={props.onClose} rev={props.rev ?? 0} {...(props.tab !== undefined ? { tab: props.tab } : {})} />
      {props.asks}
      {props.waits}
    </div>
  );
}

/** A bot's plugin settings, one group per plugin in the engine's order. */
export function pluginGroups(rows: readonly BotSetting[]): { pluginId: string; name: string; rows: BotSetting[] }[] {
  const groups = new Map<string, { pluginId: string; name: string; rows: BotSetting[] }>();
  for (const r of rows) {
    const g = groups.get(r.pluginId) ?? { pluginId: r.pluginId, name: r.pluginName, rows: [] };
    g.rows.push(r);
    groups.set(r.pluginId, g);
  }
  return [...groups.values()];
}

function BotSettings(props: { bot: BotRow; onClose: () => void; tab?: string; rev: number }) {
  const id = props.bot.id;
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.focus(); }, []);
  const [tab, setTab] = useState<string>(props.tab ?? "model");
  // Opened again at another tab while it is open: follow it.
  useEffect(() => { if (props.tab !== undefined) setTab(props.tab); }, [props.tab]);
  const [rec, setRec] = useState<BotRecordRow | "waiting" | undefined>(undefined);
  const [models, setModels] = useState<ModelRow[] | "waiting" | undefined>(undefined);
  const [dflt, setDflt] = useState<{ model: string; effort?: string } | undefined>(undefined);
  const [note, setNote] = useState<string | undefined>(undefined);
  // The plugins' rows are read here, not in their tab: the list of tabs is made from them.
  const [rows, setRows] = useState<BotSetting[] | "waiting" | undefined>(undefined);
  const loadRows = (): void => { void bridge().botSettings(id).then((r) => setRows("waiting" in r ? "waiting" : r)); };
  // The instructions' draft is kept here, so a visit to another tab doesn't lose it.
  const instructions = useInstructions(id, props.rev ?? 0);
  const load = (): void => { void bridge().botRecord(id).then((r) => setRec("waiting" in r ? "waiting" : r)); };
  const loadModels = (): void => {
    void bridge().models().then((m) => setModels((now) => (!("waiting" in m) ? m : Array.isArray(now) ? now : "waiting")));
    void bridge().setup().then((st) => setDflt((now) => ("waiting" in st ? now : st.default)));
  };
  useEffect(() => {
    load();
    loadRows();
    loadModels();
  }, [id]);
  // Changed from the conversation or another device while the panel is open.
  const seen = useRef(props.rev);
  useEffect(() => {
    if (seen.current === props.rev) return;
    seen.current = props.rev;
    load();
    loadRows();
    loadModels();
  }, [props.rev]);
  const edit = async (patch: BotEdit, said: string): Promise<boolean> => {
    const ok = await bridge().editBot(id, patch);
    setNote(ok ? said : windowText("moss.bots.theEngineDidnTTakeTheChange"));
    if (ok) load();
    return ok;
  };
  const setSetting = async (r: BotSetting, value: unknown): Promise<void> => {
    const ok = await bridge().setBotSetting(id, r.pluginId, r.key, value);
    setNote(ok ? undefined : windowText("moss.bots.theEngineDidnTTakeTheChange"));
    if (ok) loadRows();
  };
  // (What is about its look stands on its look page, BotLook.)
  const groups = rows === undefined || rows === "waiting" ? [] : pluginGroups(rows.filter((r) => r.about !== "look"));
  // The local network's tab stands only where it can be changed.
  const own = BOT_TABS.filter((t) => t !== "local-network" || (typeof rec === "object" && rec.lan !== undefined));
  const tabs: SettingsTab[] = [
    ...own.map((t, i) => {
      const Icon = BOT_TAB_ICONS[t];
      return { id: t, title: BOT_TAB_TITLES[t], icon: <Icon />, groupEnd: i === own.length - 1 && groups.length > 0 };
    }),
    ...groups.map((g) => ({ id: pluginTab(g.pluginId), title: g.name, icon: <IconPlugin section={g.pluginId} /> })),
  ];
  // A plugin's tab asked for before the plugins' rows are read stays asked for; one no plugin has is the first.
  const current = tabs.some((t) => t.id === tab) || (rows === undefined && tab.startsWith("plugin:")) ? tab : "model";
  const group = groups.find((g) => pluginTab(g.pluginId) === current);
  const name = rec !== undefined && rec !== "waiting" ? rec.name : props.bot.name;
  const next = windowText("moss.bots.dynamic.nextTurn", { name });
  const help: Partial<Record<BuiltInTab, string>> = {
    model: next,
    "visual-answers": windowText("moss.bots.dynamic.visual", { next }),
    routines: windowText("moss.bots.dynamic.ownRoutines", { name }),
    "local-network": windowText("moss.bots.localNetworkHelp"),
    instructions: windowText("moss.bots.dynamic.instructions", { next }),
    memory: windowText("moss.bots.dynamic.memory", { name }),
  };
  const title = group !== undefined ? group.name : (BOT_TAB_TITLES as Record<string, string>)[current] ?? "";
  const tip = (help as Record<string, string | undefined>)[current];
  return (
    <SettingsFrame
      className="cl-settings ma2-bot-panel"
      root={{ "data-bot-panel": id, tabIndex: -1 }}
      rootRef={box}
      title={windowText("moss.bots.named.botSettings", { name: props.bot.name })}
      closeLabel={windowText("moss.bots.pages.backApp")}
      backLabel={windowText("moss.bots.pages.backApp")}
      navTop={<p className="ma2-bot-panel__who"><BotIcon bot={props.bot} mood={props.bot.mood} size={26} surface="page" /><span>{props.bot.name}</span></p>}
      close={{ "data-bot-panel-close": true }}
      onClose={props.onClose}
      navLabel={windowText("moss.bots.dynamic.sections")}
      tabs={tabs}
      current={current}
      onPick={(t) => { setTab(t); setNote(undefined); }}
      pageLabel={title}
      pageTitle={<>{title}{tip !== undefined ? <HelpMark text={tip} /> : null}</>}
    >
      {rec === undefined ? <Pending /> : rec === "waiting" ? <Waiting what="bots" /> : (
        <div className="ma2-bot" data-bot-page={id} data-bot-tab={current}>
          {current === "model" && rec.toolType && <AttachRow entry={rec.toolType} path={`bot:${id}.toolType`} onPick={(value) => {
            void bridge().setBotToolType?.(id, value).then((ok) => {
              if (ok) load();
              setNote(ok ? windowText("moss.bots.toolTypeSavedForTheNextTurn") : windowText("moss.bots.theToolTypeWasnTSaved"));
            });
          }} />}
          {note !== undefined ? <p className="add__note" role="status">{note}</p> : null}
          {group !== undefined ? <PluginTab pluginId={group.pluginId} rows={group.rows} onSet={(r, v) => void setSetting(r, v)} />
            : current.startsWith("plugin:") ? <Pending />
            : <BuiltIn tab={current as BuiltInTab} rec={rec} models={models} dflt={dflt} edit={edit} setNote={setNote} instructions={instructions} mood={props.bot.mood} rev={props.rev ?? 0} setLan={(on) => {
                void bridge().setBotLan?.(id, on).then((ok) => {
                  if (ok) load();
                  setNote(ok ? windowText(on ? "moss.bots.localNetworkOn" : "moss.bots.localNetworkOff", { name: rec.name }) : windowText("moss.bots.localNetworkNotSaved"));
                });
              }} />}
        </div>
      )}
    </SettingsFrame>
  );
}

// ---------------------------------------------------------------------------------------------
// MOSS's own tabs
// ---------------------------------------------------------------------------------------------

function BuiltIn(props: {
  tab: BuiltInTab; rec: BotRecordRow; models: ModelRow[] | "waiting" | undefined; dflt: { model: string; effort?: string } | undefined;
  edit: (patch: BotEdit, said: string) => Promise<boolean>; setNote: (note: string) => void; instructions: InstructionsState; mood: BotRow["mood"]; setLan: (on: boolean) => void; rev: number;
}) {
  const { rec, models, dflt, edit } = props;
  switch (props.tab) {
    case "model":
      return <ModelRows rec={rec} models={models} dflt={dflt} edit={edit} />;
    case "visual-answers":
      return (
        <section className="settings-section" data-settings="visual-answers">
          <div className="ma2-row">
            <span className="ma2-row__label">{windowText("moss.bots.repliesOf", { name: rec.name })}</span>
            <label className="ma2-switch">
              <input
                type="checkbox" role="switch" data-visual-answers checked={rec.visualAnswers !== false} aria-label={windowText("moss.bots.named.visualAnswers", { name: rec.name })}
                onChange={(e) => void edit({ visualAnswers: e.target.checked }, e.target.checked ? windowText("moss.bots.dynamic.visualsOn") : windowText("moss.bots.dynamic.visualsOff"))}
              />
              <span aria-hidden="true" />
            </label>
          </div>
        </section>
      );
    case "routines":
      return (
        <section className="settings-section" data-settings="routines">
          <div className="ma2-row">
            <span className="ma2-row__label">{windowText("moss.bots.setsRoutinesByItself")}</span>
            <label className="ma2-switch">
              <input
                type="checkbox" role="switch" data-own-routines checked={rec.ownWork !== false} aria-label={windowText("moss.bots.named.setsRoutines", { name: rec.name })}
                onChange={(e) => void edit({ ownWork: e.target.checked }, windowText(e.target.checked ? "moss.bots.dynamic.ownRoutinesOn" : "moss.bots.dynamic.ownRoutinesOff", { name: rec.name }))}
              />
              <span aria-hidden="true" />
            </label>
          </div>
        </section>
      );
    case "local-network":
      return rec.lan === undefined ? null : (
        <section className="settings-section" data-settings="local-network">
          <div className="ma2-row">
            <span className="ma2-row__label">{windowText("moss.bots.named.localNetwork", { name: rec.name })}</span>
            <label className="ma2-switch">
              <input type="checkbox" role="switch" data-bot-lan checked={rec.lan} aria-label={windowText("moss.bots.named.localNetwork", { name: rec.name })} onChange={(e) => props.setLan(e.target.checked)} />
              <span aria-hidden="true" />
            </label>
          </div>
        </section>
      );
    case "instructions":
      return (
        <section className="settings-section" data-settings="instructions">
          <Instructions name={rec.name} bytes={rec.instructionsBytes} state={props.instructions} onSave={(instructions) => edit({ instructions }, windowText("moss.bots.dynamic.savedInstructions"))} />
        </section>
      );
    case "memory":
      return <Memory bot={rec.id} name={rec.name} rev={props.rev} />;
    case "archive":
      return (
        <>
          <Card title={windowText("moss.bots.archive")} id="archive" help={windowText("moss.bots.named.aboutArchive", { name: rec.name })}>
            <button type="button" className="text-button" data-archive-bot={rec.id} onClick={() => void bridge().archiveBot(rec.id).then((ok) => { if (!ok) props.setNote(windowText("moss.bots.dynamic.archiveFailed")); })}>{windowText("moss.bots.archive")} {rec.name}</button>
          </Card>
          <Card title={windowText("moss.bots.delete")} id="delete" note={windowText("moss.bots.dynamic.deleteDetail")} help={windowText("moss.bots.yourOtherEnvironmentsKeepTheirCopiesUntil")}>
            <div className="ma2-pair__row">
            <button type="button" className="text-button" data-delete-conversation={rec.id} onClick={() => void bridge().deleteConversation(rec.id).then((ok) => { if (!ok) props.setNote(windowText("moss.bots.dynamic.deleteChatFailed")); })}>{windowText("moss.bots.deleteTheConversationWith")} {rec.name}</button>
            <button type="button" className="text-button text-button--danger" data-delete-bot={rec.id} onClick={() => void bridge().deleteBot(rec.id).then((ok) => { if (!ok) props.setNote(windowText("moss.bots.dynamic.deleteBotFailed")); })}>{windowText("moss.bots.delete")} {rec.name}</button>
            </div>
          </Card>
        </>
      );
  }
}

/** The model the bot runs on, its speed and its effort. */
function ModelRows(props: { rec: BotRecordRow; models: ModelRow[] | "waiting" | undefined; dflt: { model: string; effort?: string } | undefined; edit: (patch: BotEdit, said: string) => Promise<boolean> }) {
  const { rec, models, dflt, edit } = props;
  // The model the bot runs on: its own, or the default model; the effort choice shows only when that model lists levels.
  const runsOnId = rec.model ?? dflt?.model;
  const runsOn = models === undefined || models === "waiting" ? undefined : models.find((m) => m.id === runsOnId);
  const levels = runsOn?.efforts ?? [];
  // A faster mode is its own model (`variantOf`): the Model choice lists each base model once, and Speed offers the modes
  // of the model the bot runs on, its standard speed first.
  const listedModels = models === undefined || models === "waiting" ? [] : models;
  const baseOf = (model: string): string => listedModels.find((m) => m.id === model)?.variantOf?.model ?? model;
  const runsOnBase = runsOnId === undefined ? undefined : baseOf(runsOnId);
  const modes = runsOnBase === undefined ? [] : listedModels.filter((m) => m.variantOf?.model === runsOnBase);
  return (
    <section className="settings-section" data-settings="model">
      {models === undefined ? <Pending /> : models === "waiting" ? <Waiting what="models" /> : (
        <>
          <div className="ma2-row" data-settings="model">
          <span className="ma2-row__label">{windowText("moss.bots.runsOn")}</span>
          <Pick
            value={rec.model === undefined ? "" : baseOf(rec.model)} label={windowText("moss.bots.named.modelOf", { name: rec.name })} data="model-picker"
            onSave={(v) => {
              // The effort stays only when the new model lists it; else the same edit clears it.
              const next = v === "" ? dflt?.model : v;
              const levels = models.find((m) => m.id === next)?.efforts ?? [];
              const clear = rec.effort !== undefined && !levels.includes(rec.effort);
              void edit({ model: v === "" ? null : v, ...(clear ? { effort: null } : {}) }, windowText("moss.bots.dynamic.modelSaved"));
            }}
            options={[
              { value: "", label: windowText("moss.bots.yourDefaultModel") },
              ...(rec.model !== undefined && !models.some((m) => m.id === rec.model) ? [{ value: rec.model, label: rec.model }] : []),
              ...models.filter((m) => m.variantOf === undefined).map((m) => ({ value: m.id, label: modelRowText(m) })),
            ]}
          />
          </div>
          {modes.length > 0 && runsOnBase !== undefined && runsOnId !== undefined ? (
            <div className="ma2-row" data-settings="speed">
              <span className="ma2-row__label">{windowText("moss.bots.speed")}</span>
              <Pick
                value={runsOnId} label={windowText("moss.bots.named.speedOf", { name: rec.name })} data="speed-picker"
                onSave={(v) => {
                  if (v === runsOnId) return;
                  // A mode is a model of its own: the pick sets the bot's model to it (or back to its standard one).
                  const levels = models.find((m) => m.id === v)?.efforts ?? [];
                  const clear = rec.effort !== undefined && !levels.includes(rec.effort);
                  void edit({ model: v, ...(clear ? { effort: null } : {}) }, windowText("moss.bots.dynamic.speedSaved"));
                }}
                options={[{ value: runsOnBase, label: windowText("moss.bots.standard") }, ...modes.map((m) => ({ value: m.id, label: m.variantOf!.label }))]}
              />
            </div>
          ) : null}
          {levels.length > 0 ? (
            <div className="ma2-row" data-settings="effort">
              <span className="ma2-row__label">{windowText("moss.bots.effort")}</span>
              <Pick
                value={rec.effort ?? ""} label={windowText("moss.bots.named.effortOf", { name: rec.name })} data="effort-picker" onSave={(v) => void edit({ effort: v === "" ? null : v }, windowText("moss.bots.dynamic.effortSaved"))}
                options={[
                  // What the bot runs at with none picked: the person's default effort when it runs on the default model, else the model's own.
                  { value: "", label: ((e) => e !== undefined ? windowText("moss.bots.defaultValue", { name: e }) : windowText("moss.bots.dynamic.default"))(rec.model === undefined ? dflt?.effort ?? runsOn?.defaultEffort : runsOn?.defaultEffort) },
                  ...(rec.effort !== undefined && !levels.includes(rec.effort) ? [{ value: rec.effort, label: rec.effort }] : []),
                  ...levels.map((l) => ({ value: l, label: l })),
                ]}
              />
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

/** A bot's memory, read only (`memory.list`, `memory.read`): its files as the engine serves them, and one file's text
 *  drawn as text. The bot keeps its memory itself; editing it here comes later. */
export function Memory(props: { bot: string; name: string; rev?: number }) {
  const [files, setFiles] = useState<MemoryFileRow[] | "waiting" | undefined>(undefined);
  const [open, setOpen] = useState<{ path: string; text?: string; why?: string } | undefined>(undefined);
  useEffect(() => {
    let live = true;
    setFiles(undefined);
    setOpen(undefined);
    void bridge().memory(props.bot).then((m) => { if (live) setFiles("waiting" in m ? "waiting" : m); });
    return () => { live = false; };
  }, [props.bot]);
  // Read again under the page with the rest: what is there stays until the new list is in.
  const seen = useRef(props.rev);
  useEffect(() => {
    if (seen.current === props.rev) return;
    seen.current = props.rev;
    let live = true;
    void bridge().memory(props.bot).then((m) => { if (live && !("waiting" in m)) setFiles(m); });
    return () => { live = false; };
  }, [props.rev]);
  const show = async (path: string): Promise<void> => {
    if (open?.path === path) { setOpen(undefined); return; }
    setOpen({ path });
    const r = await bridge().memoryFile(props.bot, path);
    setOpen((now) => now?.path !== path ? now : "text" in r ? { path, text: r.text } : { path, why: r.why });
  };
  return (
    <section className="settings-section" data-settings="memory">
      {files === undefined ? <Pending /> : files === "waiting" ? <Waiting what="memory" />
        : files.length === 0 ? <p className="side__none" data-memory-empty>{windowText("moss.bots.memoryOf", { name: props.name })}</p> : (
          <ul className="ma2-memory" data-memory-files>
            {files.map((f) => (
              <li key={f.path} data-memory-file={f.path}>
                <button type="button" className="ma2-memory__file" aria-expanded={open?.path === f.path} onClick={() => void show(f.path)}>
                  <span className="ma2-memory__path">{f.path}</span>
                  <span className="muted small">{sizeWords(f.size)} · {shortTime(f.modifiedAt)}</span>
                </button>
                {open?.path === f.path ? (
                  open.text !== undefined ? <pre className="ma2-memory__text" data-memory-text>{open.text}</pre>
                    : open.why !== undefined ? <p className="muted small" role="status">{open.why}</p>
                    : <p className="muted small">{windowText("moss.bots.reading")}</p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
    </section>
  );
}


/** The instructions as the engine serves them (`bot.instructions.get`, read when the panel opens) and the person's draft. */
interface InstructionsState { now: string | "waiting" | undefined; v: string; setV: (v: string) => void; setNow: (v: string) => void; /** They were changed elsewhere under what is written here. */ moved: boolean; /** What was last saved from here: no change of someone else's. */ sent: { current: string | undefined } }

function useInstructions(bot: string, rev: number): InstructionsState {
  const [now, setNow] = useState<string | "waiting" | undefined>(undefined);
  const [v, setV] = useState("");
  useEffect(() => {
    let live = true;
    setNow(undefined);
    void bridge().botInstructions(bot).then((r) => {
      if (!live) return;
      if ("waiting" in r) setNow("waiting");
      else { setNow(r.text); setV(r.text); }
    });
    return () => { live = false; };
  }, [bot]);
  // Changed elsewhere while the panel is open (the bot may write its own): read again. What the person has written here stays.
  const [moved, setMoved] = useState(false);
  const sent = useRef<string | undefined>(undefined);
  const last = useRef({ now, v });
  last.current = { now, v };
  const seen = useRef(rev);
  useEffect(() => {
    if (seen.current === rev) return;
    seen.current = rev;
    let live = true;
    void bridge().botInstructions(bot).then((r) => {
      const { now, v } = last.current;
      if (!live || "waiting" in r || r.text === now) return;
      const written = typeof now === "string" && now !== "waiting" && v !== now && v !== r.text;
      if (!written) setV(r.text);
      setMoved(written && r.text !== sent.current);
      setNow(r.text);
    });
    return () => { live = false; };
  }, [bot, rev]);
  useEffect(() => { if (v === now) setMoved(false); }, [v, now]);
  return { now, v, setV, setNow, moved, sent };
}

/** The bot's instructions as they are now (`bot.instructions.get`), edited in place and saved whole. While the engine
 *  doesn't serve the read, the editor stays shut, so nothing ever overwrites a file the person can't see. */
function Instructions(props: { name: string; bytes: number; state: InstructionsState; onSave: (text: string) => Promise<boolean> }) {
  const { now, v, setV, setNow, moved } = props.state;
  const save = async (): Promise<void> => {
    if (typeof now !== "string" || v === now) return;
    props.state.sent.current = v;
    if (await props.onSave(v)) setNow(v);
  };
  if (now !== "waiting" && now !== undefined) {
    return (
      <>
        <textarea className="ma2-field ma2-instructions" rows={8} value={v} onChange={(e) => setV(e.target.value)} {...unsaved(v !== now)} placeholder={windowText("moss.bots.named.instructionsHint", { name: props.name })} aria-label={windowText("moss.bots.named.instructionsFor", { name: props.name })} data-instructions-text />
        {moved ? <p className="muted small" role="status">{windowText("moss.bots.instructionsMoved")}</p> : null}
        <div className="ma2-inline ma2-inline--end">
          <button type="button" className="text-button" disabled={v === now} onClick={() => setV(now)}>{windowText("moss.bots.undoChanges")}</button>
          <button type="button" className="text-button text-button--solid" disabled={v === now} onClick={() => void save()}>{windowText("moss.bots.saveInstructions")}</button>
        </div>
      </>
    );
  }
  return (
    <>
      <p className="muted small" data-instructions-size>{props.bytes === 0 ? windowText("moss.bots.named.noInstructions", { name: props.name }) : windowText("moss.bots.named.sizeOfInstructions", { name: props.name, size: sizeWords(props.bytes) })}</p>
      <textarea className="ma2-field ma2-instructions" rows={5} value="" disabled readOnly placeholder={windowText("moss.bots.named.instructionsHint", { name: props.name })} aria-label={windowText("moss.bots.named.instructionsFor", { name: props.name })} />
      {now === undefined ? <Pending /> : null}
      {now === "waiting" ? <p className="muted small" data-instructions-why>{windowText("moss.bots.editingComesOnceMOSSCanShowYou")}</p> : null}
      <div className="ma2-inline ma2-inline--end">
        <button type="button" className="text-button text-button--solid" disabled>{windowText("moss.bots.saveInstructions")}</button>
      </div>
    </>
  );
}

export function sizeWords(bytes: number): string {
  return bytes < 1024 ? windowText("moss.bots.pages.bytes", { bytes }) : `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
}

const SHAPE_WORDS: Record<Shape, string> = { get ball() { return windowText("moss.bots.shape_words.ball"); }, get drop() { return windowText("moss.bots.shape_words.drop"); }, get dome() { return windowText("moss.bots.shape_words.dome"); }, get bowl() { return windowText("moss.bots.shape_words.bowl"); }, get pill() { return windowText("moss.bots.shape_words.pill"); }, get loaf() { return windowText("moss.bots.shape_words.loaf"); }, get tile() { return windowText("moss.bots.shape_words.tile"); }, get peak() { return windowText("moss.bots.shape_words.peak"); }, get gem() { return windowText("moss.bots.shape_words.gem"); }, get cup() { return windowText("moss.bots.shape_words.cup"); } };

/** The colours a bot may wear; the last is black in light mode and white in dark. */
const COLOURS = [...PALETTE, [NEUTRAL[0], faceCss({ colorName: NEUTRAL[0], color: "" })]] as const;
const EYES_WORDS: Record<Eyes, string> = { get round() { return windowText("moss.bots.eyes_words.round"); }, get tall() { return windowText("moss.bots.eyes_words.tall"); }, get dot() { return windowText("moss.bots.eyes_words.dot"); }, get calm() { return windowText("moss.bots.eyes_words.calm"); }, get capsule() { return windowText("moss.bots.eyes_words.capsule"); } };
const TEMPER_WORDS: Record<Temper, string> = { get steady() { return windowText("moss.bots.temper_words.steady"); }, get restless() { return windowText("moss.bots.temper_words.restless"); }, get slow() { return windowText("moss.bots.temper_words.slow"); }, get bright() { return windowText("moss.bots.temper_words.bright"); } };

/** The face: its four traits (shape, colour, eyes, temper, §6.9, the controller's ruling of 2026-11-17), each row its real options with
 *  the one the bot has now selected, whether the person pinned it or the name gave it (the owner, 2026-12-18: no "from the name"
 *  choice). A press pins that trait; the other pins stay as they are. */
export function FacePicker(props: { name: string; face?: BotFace; onPick: (face: BotFace, said: string) => void }) {
  const pinned: BotFace = props.face ?? {};
  const made = makeBot(props.name, {
    ...(pinned.shape !== undefined ? { shape: pinned.shape as Shape } : {}), ...(pinned.color !== undefined ? { color: pinned.color } : {}),
    ...(pinned.eyes !== undefined ? { eyes: pinned.eyes as Eyes } : {}), ...(pinned.temper !== undefined ? { temper: pinned.temper as Temper } : {}),
    ...(pinned.seed !== undefined ? { seed: pinned.seed } : {}),
  });
  // The look the bot has now (the engine stores all four traits as its own); pressing the one already chosen does nothing.
  const now: Record<string, string> = { material: pinned.material ?? "flat", shape: made.shape, color: made.colorName, eyes: made.eye.kind, temper: made.temper };
  const set = (change: Partial<BotFace>): void => {
    if (Object.entries(change).every(([k, v]) => now[k] === v)) return;
    props.onPick({ ...pinned, ...change }, windowText("moss.bots.dynamic.faceSaved"));
  };
  return (
    <div className="ma2-face">
      <p className="ma2-face__label">{windowText("moss.bots.shape")}</p>
      <div className="ma2-swatches" role="radiogroup" aria-label={windowText("moss.bots.shape")}>
        {SHAPES.map((s) => (
          <button key={s} type="button" role="radio" aria-checked={made.shape === s} className={`ma2-swatch ma2-swatch--shape${made.shape === s ? " is-on" : ""}`} onClick={() => set({ shape: s })} title={SHAPE_WORDS[s]} aria-label={SHAPE_WORDS[s]} data-shape={s}>
            <Face name={props.name} face={{ ...pinned, shape: s }} mood="idle" size={34} surface="page" />
          </button>
        ))}
      </div>
      <p className="ma2-face__label">{windowText("moss.bots.colour")}</p>
      <div className="ma2-swatches" role="radiogroup" aria-label={windowText("moss.bots.colour")}>
        {COLOURS.map(([c, fill]) => (
          <button key={c} type="button" role="radio" aria-checked={made.colorName === c} className={`ma2-swatch ma2-swatch--color${made.colorName === c ? " is-on" : ""}`} onClick={() => set({ color: c })} title={c} aria-label={c} data-color={c}>
            <span style={{ background: fill }} />
          </button>
        ))}
      </div>
      <p className="ma2-face__label">{windowText("moss.bots.material")}</p>
      <MaterialPicker name={props.name} face={pinned} onPick={(material) => set({ material })} />
      <p className="ma2-face__label">{windowText("moss.bots.eyes")}</p>
      <div className="ma2-swatches" role="radiogroup" aria-label={windowText("moss.bots.eyes")}>
        {EYES.map((x) => (
          <button key={x} type="button" role="radio" aria-checked={made.eye.kind === x} className={`ma2-swatch ma2-swatch--shape${made.eye.kind === x ? " is-on" : ""}`} onClick={() => set({ eyes: x })} title={EYES_WORDS[x]} aria-label={EYES_WORDS[x]} data-eyes={x}>
            <Face name={props.name} face={{ ...pinned, eyes: x }} mood="idle" size={34} surface="page" />
          </button>
        ))}
      </div>
      <p className="ma2-face__label">{windowText("moss.bots.temper")}</p>
      <div className="ma2-swatches" role="radiogroup" aria-label={windowText("moss.bots.temper")}>
        {TEMPERS.map((x) => (
          <button key={x} type="button" role="radio" aria-checked={made.temper === x} className={`ma2-swatch ma2-swatch--name${made.temper === x ? " is-on" : ""}`} onClick={() => set({ temper: x })} data-temper={x}>{TEMPER_WORDS[x]}</button>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// A plugin's tab: its bot-scoped settings, drawn from each setting's declared schema
// ---------------------------------------------------------------------------------------------

/** One plugin's settings for this bot. Each field is drawn from its schema alone (its type, title, description, options,
 *  min and max), so any plugin's settings show the same way. */
export function PluginTab(props: { pluginId: string; rows: BotSetting[]; onSet: (row: BotSetting, value: unknown) => void }) {
  return (
    <section className="settings-section" data-plugin-settings={props.pluginId}>
      <ul className="kv ma2-plugin-settings">
        {props.rows.map((r) => <SettingField key={`${r.pluginId}/${r.key}`} row={r} onSet={(v) => props.onSet(r, v)} />)}
      </ul>
    </section>
  );
}

function SettingField(props: { row: BotSetting; onSet: (value: unknown) => void }) {
  const r = props.row;
  return (
    <li className="ma2-setting ma2-row" data-bot-setting={r.key} data-type={r.type}>
      <span className="ma2-setting__text">
        <span className="ma2-row__label">{r.title}{!r.set ? <span className="muted small"> {windowText("moss.bots.defaultSuffix")}</span> : null}</span>
        {r.description !== undefined ? <span className="muted small">{r.description}</span> : null}
      </span>
      <span className="ma2-setting__control"><Control row={r} onSet={props.onSet} /></span>
    </li>
  );
}

/** A choice from a list, sent with its own button: a native menu can stay open longer than main's press lasts, so the
 *  write goes from the button's click (or Enter on the list), never from the menu's change. */
function Pick(props: { value: string; label: string; options: readonly { value: string; label: string; help?: string; disabled?: boolean }[]; onSave: (value: string) => void; button?: string; data?: string }) {
  const [v, setV] = useState(props.value);
  useEffect(() => { setV(props.value); }, [props.value]);
  const changed = v !== props.value;
  const save = (): void => { if (changed) props.onSave(v); };
  const help = props.options.find((o) => o.value === v)?.help;
  return (
    <span className="ma2-inline ma2-pick">
      <select value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); save(); } }} aria-label={props.label} {...(props.data !== undefined ? { [`data-${props.data}`]: "" } : {})}>
        {props.options.map((o) => <option key={o.value} value={o.value} {...(o.disabled === true ? { disabled: true } : {})}>{o.label}</option>)}
      </select>
      {changed ? <button type="button" className="text-button text-button--solid" onClick={save}>{props.button ?? windowText("moss.bots.save")}</button> : null}
      {help !== undefined ? <span className="muted small ma2-pick__help">{help}</span> : null}
    </span>
  );
}

function Control(props: { row: BotSetting; onSet: (value: unknown) => void }) {
  const r = props.row;
  if (r.type === "enum") {
    // (A plugin's host half, which names its choices, doesn't know the language: its plain "None" is said in ours.)
    const opts = r.options ?? [];
    const value = typeof r.value === "string" ? r.value : "";
    if (r.more === true || r.reset === true) return <PickOrType row={r} value={value} onSet={props.onSet} />;
    return (
      <Pick
        value={value} label={r.title} onSave={(v) => props.onSet(v)}
        options={[...(!opts.some((o) => o.value === value) ? [{ value, label: windowText("moss.bots.choose"), disabled: true }] : []), ...opts.map((o) => ({ value: o.value, label: o.detail !== undefined ? `${o.title} · ${o.detail}` : o.value === "none" && o.title === "None" ? windowText("moss.bots.noneChosen") : o.title, ...(o.help !== undefined ? { help: o.help } : {}) }))]}
      />
    );
  }
  if (r.type === "boolean") {
    return (
      <label className="ma2-switch">
        <input type="checkbox" role="switch" checked={r.value === true} onChange={(e) => props.onSet(e.target.checked)} aria-label={r.title} />
        <span aria-hidden="true" />
      </label>
    );
  }
  return <Typed row={r} onSet={props.onSet} />;
}

/** A list that isn't all there is: a press opens a field for another, and what he has that isn't on it stands there as it is. */
function PickOrType({ row, value, onSet }: { row: BotSetting; value: string; onSet: (value: unknown) => void }) {
  const [typing, setTyping] = useState(false);
  const opts = row.options ?? [];
  if (typing) return <Typed row={{ ...row, type: "string" }} onSet={(v) => { setTyping(false); onSet(typeof v === "string" ? (row.reset && !v.trim() ? null : v.trim()) : v); }} />;
  return (
    <span className="ma2-inline">
      <Pick
        value={value} label={row.title} onSave={onSet}
        options={[...(opts.some((o) => o.value === value) ? [] : [value === "" ? { value, label: row.reset ? windowText("moss.bots.dynamic.default") : windowText("moss.bots.choose"), disabled: true } : { value, label: value }]), ...opts.map((o) => ({ value: o.value, label: o.detail !== undefined ? `${o.title} · ${o.detail}` : o.title, ...(o.help !== undefined ? { help: o.help } : {}) }))]}
      />
      {row.more && <button type="button" className="text-button" onClick={() => setTyping(true)}>{windowText("moss.bots.typeAnother")}</button>}
      {row.reset && value !== "" && <button type="button" className="text-button" onClick={() => onSet(null)}>{windowText("moss.bots.resetChoice")}</button>}
    </span>
  );
}

/** A typed value (a string, a number, a colour or a secret): set with Enter or the Set button. A secret's field starts
 *  empty and is emptied once sent; its value is never drawn. */
function Typed(props: { row: BotSetting; onSet: (value: unknown) => void }) {
  const r = props.row;
  const secret = r.type === "secret";
  const start = secret || r.value === undefined || r.value === null ? "" : String(r.value);
  const [v, setV] = useState(start);
  useEffect(() => { setV(start); }, [start]);
  const valid = r.type !== "number" || (v.trim() !== "" && Number.isFinite(Number(v)) && (r.min === undefined || Number(v) >= r.min) && (r.max === undefined || Number(v) <= r.max));
  const dirty = v !== start && valid && (!secret || v !== "");
  const commit = (): void => {
    if (!dirty) return;
    props.onSet(r.type === "number" ? Number(v) : v);
    if (secret) setV("");
  };
  return (
    <span className="ma2-inline">
      <input
        className="ma2-field" type={secret ? "password" : r.type === "number" ? "number" : r.type === "color" ? "color" : "text"} value={v}
        {...(r.type === "number" && r.min !== undefined ? { min: r.min } : {})} {...(r.type === "number" && r.max !== undefined ? { max: r.max } : {})}
        {...(secret ? { autoComplete: "off", placeholder: r.set ? windowText("moss.bots.setTypeToReplace") : windowText("moss.bots.notSet") } : {})}
        onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.preventDefault(); commit(); } }} aria-label={r.title} aria-invalid={!valid}
      />
      <button type="button" className="text-button" disabled={!dirty} onClick={commit}>{windowText("moss.bots.set")}</button>
    </span>
  );
}


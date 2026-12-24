// One bot's own settings, in a panel for that bot (the owner, 2026-12-16: "secondary click on them should open a settings pannel for
// them"), drawn as Settings is (the owner, 2026-12-18: "organize the bots settings by tab like we do normal settings"): the same frame,
// list of tabs and page (SettingsFrame). The first tab, open each time the panel opens, is the bot's face (its name, shape, colour,
// eyes and temper, the bot drawn beside them); then MOSS's own tabs (model, visual answers, instructions, memory, archive and
// delete); then, under a thin line, one tab per plugin that has settings for a bot, its rows drawn from each setting's schema. It
// opens from the bot's menu in the list (a secondary click, Shift+F10 or the menu key), from the top of its conversation, and from
// the side panel. Settings holds no bots.
//
// Every change calls the bridge straight from the person's click, change or Enter (main takes it only after a press).
import { useEffect, useRef, useState, type ReactNode } from "react";
import { bridge, shortTime } from "../bridge";
import { MaterialPicker } from "../faces/MaterialPicker";
import { Face } from "../faces/Face";
import { EYES, faceCss, makeBot, NEUTRAL, PALETTE, SHAPES, TEMPERS, type Eyes, type Shape, type Temper } from "@waifucave/moss-plugin-sdk/ui/faces";
import { HelpMark } from "@waifucave/moss-plugin-sdk/ui/help-mark";
import { SettingsFrame, type SettingsTab } from "../../../../../plugins/moss/plugins/settings/client/SettingsFrame";
import { AttachRow } from "../../../../../plugins/moss/plugins/settings/client/SettingsModal";
import { BOT_TAB_ICONS, IconPlugin } from "../../../../../plugins/moss/plugins/settings/client/icons";
import { Card, Pending, Waiting } from "../settings/card";
import { modelRowText, type BotEdit, type BotFace, type BotLookRow, type BotRecordRow, type BotRow, type BotSetting, type MemoryFileRow, type ModelRow } from "../../shared/view";

/** MOSS's own tabs of a bot's panel, in their order: the face first (where every open starts), the rest as the page had them. */
export const BOT_TABS = ["face", "model", "visual-answers", "own-work", "instructions", "memory", "archive"] as const;
export type BuiltInTab = (typeof BOT_TABS)[number];
export const BOT_TAB_TITLES: Record<BuiltInTab, string> = { face: "Face", model: "Model", "visual-answers": "Visual answers", "own-work": "On its own", instructions: "Instructions", memory: "Memory", archive: "Archive and delete" };
/** A plugin's tab: `plugin:` and the plugin's id. */
export const pluginTab = (pluginId: string): string => `plugin:${pluginId}`;

/** The panel: a dialog over the window, its own close and Escape; it steps aside (hidden, kept) while a card waits in the window.
 *  `tab`: the tab to open at (a link that means one subject); without it, the face. */
export function BotPanel(props: { bot: BotRow; onClose: () => void; aside?: boolean; /** The line that says a bot waits for the person under it. */ waits?: ReactNode; tab?: string; /** Moves when a setting changed anywhere: the panel reads the bot's again. */ rev?: number }) {
  return (
    <div className="settings-layer" hidden={props.aside === true} data-bot-panel-layer onMouseDown={(e) => { if (e.target === e.currentTarget) props.onClose(); }}>
      <BotSettings key={props.bot.id} bot={props.bot} onClose={props.onClose} rev={props.rev ?? 0} {...(props.tab !== undefined ? { tab: props.tab } : {})} />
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
  const [tab, setTab] = useState<string>(props.tab ?? "face");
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
  const instructions = useInstructions(id);
  const load = (): void => { void bridge().botRecord(id).then((r) => setRec("waiting" in r ? "waiting" : r)); };
  useEffect(() => {
    load();
    loadRows();
    void bridge().models().then((m) => setModels("waiting" in m ? "waiting" : m));
    void bridge().setup().then((st) => setDflt("waiting" in st ? undefined : st.default));
  }, [id]);
  // Changed from the conversation or another device while the panel is open.
  const seen = useRef(props.rev);
  useEffect(() => {
    if (seen.current === props.rev) return;
    seen.current = props.rev;
    load();
    loadRows();
  }, [props.rev]);
  const edit = async (patch: BotEdit, said: string): Promise<boolean> => {
    const ok = await bridge().editBot(id, patch);
    setNote(ok ? said : "The engine didn't take the change.");
    if (ok) load();
    return ok;
  };
  const setSetting = async (r: BotSetting, value: unknown): Promise<void> => {
    if (await bridge().setBotSetting(id, r.pluginId, r.key, value)) loadRows();
  };
  const groups = rows === undefined || rows === "waiting" ? [] : pluginGroups(rows);
  const tabs: SettingsTab[] = [
    ...BOT_TABS.map((t, i) => {
      const Icon = BOT_TAB_ICONS[t];
      return { id: t, title: BOT_TAB_TITLES[t], icon: <Icon />, groupEnd: i === BOT_TABS.length - 1 && groups.length > 0 };
    }),
    ...groups.map((g) => ({ id: pluginTab(g.pluginId), title: g.name, icon: <IconPlugin section={g.pluginId} /> })),
  ];
  // A plugin's tab asked for before the plugins' rows are read stays asked for; one no plugin has is the face.
  const current = tabs.some((t) => t.id === tab) || (rows === undefined && tab.startsWith("plugin:")) ? tab : "face";
  const group = groups.find((g) => pluginTab(g.pluginId) === current);
  const name = rec !== undefined && rec !== "waiting" ? rec.name : props.bot.name;
  const next = `Changes apply from ${name}'s next turn.`;
  const help: Partial<Record<BuiltInTab, string>> = {
    face: `The traits shown are the ones ${name} has now. Pick another to change it. ${next}`,
    model: next,
    "visual-answers": `Replies can include choices, links, photos, maps and sessions. ${next}`,
    "own-work": `${name} looks a few times a day for something useful to do for you. It writes only when it has something, and asks before anything that can't be undone.`,
    instructions: `Who the bot is, how it talks, what it cares about. ${next}`,
    memory: `What ${name} keeps in its memory folder, read only.`,
  };
  const title = group !== undefined ? group.name : (BOT_TAB_TITLES as Record<string, string>)[current] ?? "";
  const tip = (help as Record<string, string | undefined>)[current];
  return (
    <SettingsFrame
      className="cl-settings ma2-bot-panel"
      root={{ "data-bot-panel": id, tabIndex: -1 }}
      rootRef={box}
      title={`${props.bot.name}'s settings`}
      closeLabel="Close"
      close={{ "data-bot-panel-close": true }}
      onClose={props.onClose}
      navLabel="Sections"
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
              setNote(ok ? "Tool type saved for the next turn." : "The tool type wasn't saved.");
            });
          }} />}
          {note !== undefined ? <p className="add__note" role="status">{note}</p> : null}
          {group !== undefined ? <PluginTab pluginId={group.pluginId} rows={group.rows} onSet={(r, v) => void setSetting(r, v)} />
            : current.startsWith("plugin:") ? <Pending />
            : <BuiltIn tab={current as BuiltInTab} rec={rec} models={models} dflt={dflt} edit={edit} setNote={setNote} instructions={instructions} mood={props.bot.mood} />}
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
  edit: (patch: BotEdit, said: string) => Promise<boolean>; setNote: (note: string) => void; instructions: InstructionsState; mood: BotRow["mood"];
}) {
  const { rec, models, dflt, edit } = props;
  switch (props.tab) {
    case "face":
      return (
        <>
          <header className="ma2-bot__head" data-settings="name">
            <Face name={rec.name} {...(rec.face !== undefined ? { face: rec.face } : {})} mood={props.mood} size={64} surface="page" />
            <div className="ma2-bot__who">
              <NameField name={rec.name} onSave={(name) => edit({ name }, "Name saved.")} />
            </div>
          </header>
          <section className="settings-section" data-settings="face">
            <FacePicker name={rec.name} {...(rec.face !== undefined ? { face: rec.face } : {})} onPick={(face, said) => void edit({ face }, said)} />
          </section>
        </>
      );
    case "model":
      return <ModelRows rec={rec} models={models} dflt={dflt} edit={edit} />;
    case "visual-answers":
      return (
        <section className="settings-section" data-settings="visual-answers">
          <div className="ma2-row">
            <span className="ma2-row__label">In {rec.name}'s replies</span>
            <label className="ma2-switch">
              <input
                type="checkbox" role="switch" data-visual-answers checked={rec.visualAnswers !== false} aria-label={`${rec.name}'s visual answers`}
                onChange={(e) => void edit({ visualAnswers: e.target.checked }, e.target.checked ? "Visual answers are on." : "Visual answers are off.")}
              />
              <span aria-hidden="true" />
            </label>
          </div>
        </section>
      );
    case "own-work":
      return <OwnWork rec={rec} edit={edit} />;
    case "instructions":
      return (
        <section className="settings-section" data-settings="instructions">
          <Instructions name={rec.name} bytes={rec.instructionsBytes} state={props.instructions} onSave={(instructions) => edit({ instructions }, "Instructions saved.")} />
        </section>
      );
    case "memory":
      return <Memory bot={rec.id} name={rec.name} />;
    case "archive":
      return (
        <>
          <Card title="Archive" id="archive" help={`Archiving puts ${rec.name} away: nothing is deleted. Its conversation, memory and routines come back with it from Settings.`}>
            <button type="button" className="text-button" data-archive-bot={rec.id} onClick={() => void bridge().archiveBot(rec.id).then((ok) => { if (!ok) props.setNote("The engine didn't archive the bot."); })}>Archive {rec.name}</button>
          </Card>
          <Card title="Delete" id="delete" note="Deleting is for good, on this environment." help="Your other environments keep their copies until you delete it there too; this environment never takes them back. You confirm on a card that says what goes and what stays.">
            <div className="ma2-pair__row">
            <button type="button" className="text-button" data-delete-conversation={rec.id} onClick={() => void bridge().deleteConversation(rec.id).then((ok) => { if (!ok) props.setNote("The engine didn't take the ask to delete the conversation."); })}>Delete the conversation with {rec.name}</button>
            <button type="button" className="text-button text-button--danger" data-delete-bot={rec.id} onClick={() => void bridge().deleteBot(rec.id).then((ok) => { if (!ok) props.setNote("The engine didn't take the ask to delete the bot."); })}>Delete {rec.name}</button>
            </div>
          </Card>
        </>
      );
  }
}

const LOOK_WORDS: Record<BotLookRow["outcome"], string> = { running: "Looking now", nothing: "Nothing to do", did: "", stopped: "Stopped at its limit", failed: "Didn't finish" };

/** Whether it starts things by itself, and its last looks with what came of them. */
function OwnWork(props: { rec: BotRecordRow; edit: (patch: BotEdit, said: string) => Promise<boolean> }) {
  const { rec, edit } = props;
  const [all, setAll] = useState(false);
  const [seen, setSeen] = useState<{ looks: BotLookRow[]; next?: number } | "waiting" | undefined>(undefined);
  useEffect(() => {
    let live = true;
    const read = (): void => { void (bridge().botLooks?.(rec.id) ?? Promise.resolve({ waiting: true as const })).then((r) => { if (live) setSeen("waiting" in r ? "waiting" : r); }); };
    read();
    // (A look runs for minutes: while the page is open its list follows.)
    const again = setInterval(read, 10_000);
    return () => { live = false; clearInterval(again); };
  }, [rec]);
  return (
    <>
      <section className="settings-section" data-settings="own-work">
        <div className="ma2-row">
          <span className="ma2-row__label">Starts things by itself</span>
          <label className="ma2-switch">
            <input
              type="checkbox" role="switch" data-own-work checked={rec.ownWork !== false} aria-label={`${rec.name} starts things by itself`}
              onChange={(e) => void edit({ ownWork: e.target.checked }, e.target.checked ? `${rec.name} starts things by itself.` : `${rec.name} waits for you to write.`)}
            />
            <span aria-hidden="true" />
          </label>
        </div>
      </section>
      <section className="settings-section" data-settings="looks" aria-label="Last looks">
        {seen === undefined ? <Pending /> : seen === "waiting" ? <Waiting what="last looks" />
          : seen.looks.length === 0 ? <p className="muted small" data-looks-empty>{rec.name} hasn't looked for anything yet.</p> : (
            <ul className="ma2-memory" data-looks>
              {(all ? seen.looks : seen.looks.slice(0, 10)).map((l) => (
                <li key={l.at} className="ma2-look" data-look={l.outcome}>
                  <span className="muted small">{shortTime(l.at)}</span>
                  <span>{l.found ?? LOOK_WORDS[l.outcome]}{l.found !== undefined && LOOK_WORDS[l.outcome] !== "" ? <span className="muted"> · {LOOK_WORDS[l.outcome]}</span> : null}</span>
                  {l.outcome === "did" ? <span className="muted small ma2-look__said">{l.said === undefined ? "Wrote you nothing" : `Wrote: ${l.said}`}</span> : null}
                </li>
              ))}
            </ul>
          )}
        {seen !== undefined && seen !== "waiting" && !all && seen.looks.length > 10 ? <button type="button" className="text-button" data-all-looks onClick={() => setAll(true)}>Show all {seen.looks.length}</button> : null}
      </section>
    </>
  );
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
          <span className="ma2-row__label">Runs on</span>
          <Pick
            value={rec.model === undefined ? "" : baseOf(rec.model)} label={`${rec.name}'s model`} data="model-picker"
            onSave={(v) => {
              // The effort stays only when the new model lists it; else the same edit clears it.
              const next = v === "" ? dflt?.model : v;
              const levels = models.find((m) => m.id === next)?.efforts ?? [];
              const clear = rec.effort !== undefined && !levels.includes(rec.effort);
              void edit({ model: v === "" ? null : v, ...(clear ? { effort: null } : {}) }, "Model saved.");
            }}
            options={[
              { value: "", label: "Your default model" },
              ...(rec.model !== undefined && !models.some((m) => m.id === rec.model) ? [{ value: rec.model, label: rec.model }] : []),
              ...models.filter((m) => m.variantOf === undefined).map((m) => ({ value: m.id, label: modelRowText(m) })),
            ]}
          />
          </div>
          {modes.length > 0 && runsOnBase !== undefined && runsOnId !== undefined ? (
            <div className="ma2-row" data-settings="speed">
              <span className="ma2-row__label">Speed</span>
              <Pick
                value={runsOnId} label={`${rec.name}'s speed`} data="speed-picker"
                onSave={(v) => {
                  if (v === runsOnId) return;
                  // A mode is a model of its own: the pick sets the bot's model to it (or back to its standard one).
                  const levels = models.find((m) => m.id === v)?.efforts ?? [];
                  const clear = rec.effort !== undefined && !levels.includes(rec.effort);
                  void edit({ model: v, ...(clear ? { effort: null } : {}) }, "Speed saved.");
                }}
                options={[{ value: runsOnBase, label: "Standard" }, ...modes.map((m) => ({ value: m.id, label: m.variantOf!.label }))]}
              />
            </div>
          ) : null}
          {levels.length > 0 ? (
            <div className="ma2-row" data-settings="effort">
              <span className="ma2-row__label">Effort</span>
              <Pick
                value={rec.effort ?? ""} label={`${rec.name}'s effort`} data="effort-picker" onSave={(v) => void edit({ effort: v === "" ? null : v }, "Effort saved.")}
                options={[
                  // What the bot runs at with none picked: the person's default effort when it runs on the default model, else the model's own.
                  { value: "", label: ((e) => e !== undefined ? `Default (${e})` : "Default")(rec.model === undefined ? dflt?.effort ?? runsOn?.defaultEffort : runsOn?.defaultEffort) },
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
export function Memory(props: { bot: string; name: string }) {
  const [files, setFiles] = useState<MemoryFileRow[] | "waiting" | undefined>(undefined);
  const [open, setOpen] = useState<{ path: string; text?: string; why?: string } | undefined>(undefined);
  useEffect(() => {
    let live = true;
    setFiles(undefined);
    setOpen(undefined);
    void bridge().memory(props.bot).then((m) => { if (live) setFiles("waiting" in m ? "waiting" : m); });
    return () => { live = false; };
  }, [props.bot]);
  const show = async (path: string): Promise<void> => {
    if (open?.path === path) { setOpen(undefined); return; }
    setOpen({ path });
    const r = await bridge().memoryFile(props.bot, path);
    setOpen((now) => now?.path !== path ? now : "text" in r ? { path, text: r.text } : { path, why: r.why });
  };
  return (
    <section className="settings-section" data-settings="memory">
      {files === undefined ? <Pending /> : files === "waiting" ? <Waiting what="memory" />
        : files.length === 0 ? <p className="muted small" data-memory-empty>{props.name} hasn't written any memory yet.</p> : (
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
                    : <p className="muted small">Reading…</p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
    </section>
  );
}


function NameField(props: { name: string; onSave: (name: string) => Promise<boolean> }) {
  const [v, setV] = useState(props.name);
  useEffect(() => { setV(props.name); }, [props.name]);
  const changed = v.trim() !== "" && v.trim() !== props.name;
  const save = (): void => { if (changed) void props.onSave(v.trim()); };
  return (
    <div className="ma2-inline">
      <input className="ma2-field ma2-name" value={v} maxLength={80} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); save(); } }} aria-label="The bot's name" />
      <button type="button" className="text-button text-button--solid" disabled={!changed} onClick={save}>Save</button>
    </div>
  );
}

/** The instructions as the engine serves them (`bot.instructions.get`, read when the panel opens) and the person's draft. */
interface InstructionsState { now: string | "waiting" | undefined; v: string; setV: (v: string) => void; setNow: (v: string) => void }

function useInstructions(bot: string): InstructionsState {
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
  return { now, v, setV, setNow };
}

/** The bot's instructions as they are now (`bot.instructions.get`), edited in place and saved whole. While the engine
 *  doesn't serve the read, the editor stays shut, so nothing ever overwrites a file the person can't see. */
function Instructions(props: { name: string; bytes: number; state: InstructionsState; onSave: (text: string) => Promise<boolean> }) {
  const { now, v, setV, setNow } = props.state;
  const save = async (): Promise<void> => { if (typeof now === "string" && v !== now && await props.onSave(v)) setNow(v); };
  if (now !== "waiting" && now !== undefined) {
    return (
      <>
        <textarea className="ma2-field ma2-instructions" rows={8} value={v} onChange={(e) => setV(e.target.value)} placeholder={`Who ${props.name} is, how ${props.name} talks…`} aria-label={`${props.name}'s instructions`} data-instructions-text />
        <div className="ma2-inline ma2-inline--end">
          <button type="button" className="text-button" disabled={v === now} onClick={() => setV(now)}>Undo changes</button>
          <button type="button" className="text-button text-button--solid" disabled={v === now} onClick={() => void save()}>Save instructions</button>
        </div>
      </>
    );
  }
  return (
    <>
      <p className="muted small" data-instructions-size>{props.bytes === 0 ? `${props.name} has no instructions yet.` : `${props.name}'s instructions file holds ${sizeWords(props.bytes)}.`}</p>
      <textarea className="ma2-field ma2-instructions" rows={5} value="" disabled readOnly placeholder={`Who ${props.name} is, how ${props.name} talks…`} aria-label={`${props.name}'s instructions`} />
      {now === undefined ? <Pending /> : null}
      {now === "waiting" ? <p className="muted small" data-instructions-why>Editing comes once MOSS can show you what the file says now, so nothing is replaced unseen.</p> : null}
      <div className="ma2-inline ma2-inline--end">
        <button type="button" className="text-button text-button--solid" disabled>Save instructions</button>
      </div>
    </>
  );
}

export function sizeWords(bytes: number): string {
  return bytes < 1024 ? `${bytes} bytes` : `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
}

const SHAPE_WORDS: Record<Shape, string> = { ball: "Ball", drop: "Drop", dome: "Dome", bowl: "Bowl", pill: "Pill", loaf: "Loaf", tile: "Tile", peak: "Peak", gem: "Gem", cup: "Cup" };

/** The colours a bot may wear; the last is black in light mode and white in dark. */
const COLOURS = [...PALETTE, [NEUTRAL[0], faceCss({ colorName: NEUTRAL[0], color: "" })]] as const;
const EYES_WORDS: Record<Eyes, string> = { round: "Round", tall: "Tall", dot: "Dots", calm: "Calm", capsule: "Capsule" };
const TEMPER_WORDS: Record<Temper, string> = { steady: "Steady", restless: "Restless", slow: "Slow", bright: "Bright" };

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
    props.onPick({ ...pinned, ...change }, "Face saved.");
  };
  return (
    <div className="ma2-face">
      <p className="ma2-face__label">Shape</p>
      <div className="ma2-swatches" role="radiogroup" aria-label="Shape">
        {SHAPES.map((s) => (
          <button key={s} type="button" role="radio" aria-checked={made.shape === s} className={`ma2-swatch ma2-swatch--shape${made.shape === s ? " is-on" : ""}`} onClick={() => set({ shape: s })} title={SHAPE_WORDS[s]} aria-label={SHAPE_WORDS[s]} data-shape={s}>
            <Face name={props.name} face={{ ...pinned, shape: s }} mood="idle" size={34} surface="page" />
          </button>
        ))}
      </div>
      <p className="ma2-face__label">Colour</p>
      <div className="ma2-swatches" role="radiogroup" aria-label="Colour">
        {COLOURS.map(([c, fill]) => (
          <button key={c} type="button" role="radio" aria-checked={made.colorName === c} className={`ma2-swatch ma2-swatch--color${made.colorName === c ? " is-on" : ""}`} onClick={() => set({ color: c })} title={c} aria-label={c} data-color={c}>
            <span style={{ background: fill }} />
          </button>
        ))}
      </div>
      <p className="ma2-face__label">Material</p>
      <MaterialPicker name={props.name} face={pinned} onPick={(material) => set({ material })} />
      <p className="ma2-face__label">Eyes</p>
      <div className="ma2-swatches" role="radiogroup" aria-label="Eyes">
        {EYES.map((x) => (
          <button key={x} type="button" role="radio" aria-checked={made.eye.kind === x} className={`ma2-swatch ma2-swatch--shape${made.eye.kind === x ? " is-on" : ""}`} onClick={() => set({ eyes: x })} title={EYES_WORDS[x]} aria-label={EYES_WORDS[x]} data-eyes={x}>
            <Face name={props.name} face={{ ...pinned, eyes: x }} mood="idle" size={34} surface="page" />
          </button>
        ))}
      </div>
      <p className="ma2-face__label">Temper</p>
      <div className="ma2-swatches" role="radiogroup" aria-label="Temper">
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
function PluginTab(props: { pluginId: string; rows: BotSetting[]; onSet: (row: BotSetting, value: unknown) => void }) {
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
        <span className="ma2-row__label">{r.title}{!r.set ? <span className="muted small"> · default</span> : null}</span>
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
      {changed ? <button type="button" className="text-button text-button--solid" onClick={save}>{props.button ?? "Save"}</button> : null}
      {help !== undefined ? <span className="muted small ma2-pick__help">{help}</span> : null}
    </span>
  );
}

function Control(props: { row: BotSetting; onSet: (value: unknown) => void }) {
  const r = props.row;
  if (r.type === "enum") {
    const opts = r.options ?? [];
    const value = typeof r.value === "string" ? r.value : "";
    return (
      <Pick
        value={value} label={r.title} onSave={(v) => props.onSet(v)}
        options={[...(value === "" || !opts.some((o) => o.value === value) ? [{ value, label: "Choose…", disabled: true }] : []), ...opts.map((o) => ({ value: o.value, label: o.detail !== undefined ? `${o.title} · ${o.detail}` : o.title, ...(o.help !== undefined ? { help: o.help } : {}) }))]}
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
        {...(secret ? { autoComplete: "off", placeholder: r.set ? "Set; type to replace" : "Not set" } : {})}
        onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commit(); } }} aria-label={r.title} aria-invalid={!valid}
      />
      <button type="button" className="text-button" disabled={!dirty} onClick={commit}>Set</button>
    </span>
  );
}


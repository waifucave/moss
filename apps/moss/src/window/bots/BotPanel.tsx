// One bot's own settings, in a panel for that bot (the owner, 2026-12-16: "secondary click on them should open a settings pannel for
// them"): its name, model, face, instructions, memory, its plugins' settings, archive and delete. It opens from the bot's menu in the
// list (a secondary click, Shift+F10 or the menu key), from the top of its conversation, and from the side panel. Settings holds no bots.
//
// Every change calls the bridge straight from the person's click, change or Enter (main takes it only after a press).
import { useEffect, useRef, useState } from "react";
import { bridge, shortTime } from "../bridge";
import { Face } from "../faces/Face";
import { EYES, makeBot, PALETTE, SHAPES, TEMPERS, type Eyes, type Shape, type Temper } from "@waifucave/moss-plugin-sdk/ui/faces";
import { Card, Pending, Waiting } from "../settings/card";
import type { BotEdit, BotFace, BotRecordRow, BotRow, BotSetting, MemoryFileRow, ModelRow } from "../../shared/view";

/** The panel: a dialog over the window, its own close and Escape; it steps aside (hidden, kept) while a card waits in the window. */
export function BotPanel(props: { bot: BotRow; onClose: () => void; aside?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.focus(); }, [props.bot.id]);
  return (
    <div className="settings-layer" hidden={props.aside === true} data-bot-panel-layer onMouseDown={(e) => { if (e.target === e.currentTarget) props.onClose(); }}>
      <div
        className="cl-settings ma2-bot-panel" role="dialog" aria-modal="true" aria-label={`${props.bot.name}'s settings`} tabIndex={-1} ref={box} data-bot-panel={props.bot.id}
        onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); props.onClose(); } }}
      >
        <header className="cl-settings__head">
          <h2 className="cl-settings__title">{`${props.bot.name}'s settings`}</h2>
          <button type="button" className="cl-settings__close" aria-label="Close" onClick={props.onClose} data-bot-panel-close>
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
          </button>
        </header>
        <div className="ma2-bot-panel__body page__body ma2-body">
          <BotPage key={props.bot.id} bot={props.bot} />
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// One bot's own page
// ---------------------------------------------------------------------------------------------

export function BotPage(props: { bot: BotRow }) {
  const id = props.bot.id;
  const [rec, setRec] = useState<BotRecordRow | "waiting" | undefined>(undefined);
  const [models, setModels] = useState<ModelRow[] | "waiting" | undefined>(undefined);
  const [dflt, setDflt] = useState<{ model: string; effort?: string } | undefined>(undefined);
  const [note, setNote] = useState<string | undefined>(undefined);
  const load = (): void => { void bridge().botRecord(id).then((r) => setRec("waiting" in r ? "waiting" : r)); };
  useEffect(() => {
    load();
    void bridge().models().then((m) => setModels("waiting" in m ? "waiting" : m));
    void bridge().setup().then((st) => setDflt("waiting" in st ? undefined : st.default));
  }, [id]);
  const edit = async (patch: BotEdit, said: string): Promise<boolean> => {
    const ok = await bridge().editBot(id, patch);
    setNote(ok ? said : "The engine didn't take the change.");
    if (ok) load();
    return ok;
  };
  if (rec === undefined) return <Pending />;
  if (rec === "waiting") return <Card title={props.bot.name}><Waiting what="bots" /></Card>;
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
    <div className="ma2-bot" data-bot-page={id}>
      <header className="ma2-bot__head" data-settings="name">
        <Face name={rec.name} {...(rec.face !== undefined ? { face: rec.face } : {})} mood={props.bot.mood} size={56} surface="page" />
        <div className="ma2-bot__who">
          <NameField name={rec.name} onSave={(name) => edit({ name }, "Name saved.")} />
          <p className="muted small">Changes apply from {rec.name}'s next turn.</p>
        </div>
      </header>
      {note !== undefined ? <p className="add__note" role="status">{note}</p> : null}
      <Card title="Model" id="model">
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
                ...models.filter((m) => m.variantOf === undefined).map((m) => ({ value: m.id, label: `${m.title} · ${m.provider}${m.ready ? "" : " (not signed in)"}` })),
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
      </Card>
      <PluginSettings bot={id} />
      <Card title="Visual answers" id="visual-answers" help="Replies can include buttons, charts and forms.">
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
      </Card>
      <Card title="Face" id="face" help="A face is made from the name. Pin any of its four traits to keep it.">
        <FacePicker name={rec.name} {...(rec.face !== undefined ? { face: rec.face } : {})} onPick={(face, said) => void edit({ face }, said)} />
      </Card>
      <Card title="Instructions" id="instructions" help="Who the bot is, how it talks, what it cares about.">
        <Instructions bot={rec.id} name={rec.name} bytes={rec.instructionsBytes} onSave={(instructions) => edit({ instructions }, "Instructions saved.")} />
      </Card>
      <Memory bot={rec.id} name={rec.name} />
      <Card title="Archive" id="archive" help={`Archiving puts ${rec.name} away: nothing is deleted. Its conversation, memory and routines come back with it from Settings.`}>
        <button type="button" className="text-button" data-archive-bot={rec.id} onClick={() => void bridge().archiveBot(rec.id).then((ok) => { if (!ok) setNote("The engine didn't archive the bot."); })}>Archive {rec.name}</button>
      </Card>
      <Card title="Delete" id="delete" note="Deleting is for good, on this computer." help="Your other computers keep their copies until you delete it there too; this computer never takes them back. You confirm on a card that says what goes and what stays.">
        <div className="ma2-pair__row">
        <button type="button" className="text-button" data-delete-conversation={rec.id} onClick={() => void bridge().deleteConversation(rec.id).then((ok) => { if (!ok) setNote("The engine didn't take the ask to delete the conversation."); })}>Delete the conversation with {rec.name}</button>
        <button type="button" className="text-button text-button--danger" data-delete-bot={rec.id} onClick={() => void bridge().deleteBot(rec.id).then((ok) => { if (!ok) setNote("The engine didn't take the ask to delete the bot."); })}>Delete {rec.name}</button>
        </div>
      </Card>
    </div>
  );
}

/** A bot's memory, read only (`memory.list`, `memory.read`): its files as the engine serves them, and one file's text
 *  drawn as text. The bot keeps its memory itself; editing it here comes later. */
function Memory(props: { bot: string; name: string }) {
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
    <Card title="Memory" id="memory" help={`What ${props.name} keeps in its memory folder, read only.`}>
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
    </Card>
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

/** The bot's instructions as they are now (`bot.instructions.get`), edited in place and saved whole. While the engine
 *  doesn't serve the read, the editor stays shut, so nothing ever overwrites a file the person can't see. */
function Instructions(props: { bot: string; name: string; bytes: number; onSave: (text: string) => Promise<boolean> }) {
  const [now, setNow] = useState<string | "waiting" | undefined>(undefined);
  const [v, setV] = useState("");
  useEffect(() => {
    let live = true;
    setNow(undefined);
    void bridge().botInstructions(props.bot).then((r) => {
      if (!live) return;
      if ("waiting" in r) setNow("waiting");
      else { setNow(r.text); setV(r.text); }
    });
    return () => { live = false; };
  }, [props.bot]);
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

const EYES_WORDS: Record<Eyes, string> = { round: "Round", tall: "Tall", dot: "Dots", calm: "Calm" };
const TEMPER_WORDS: Record<Temper, string> = { steady: "Steady", restless: "Restless", slow: "Slow", bright: "Bright" };

/** The face: its four traits to pin (shape, colour, eyes, temper, §6.9, the controller's ruling of 2026-11-17), each with
 *  "from the name" to clear its pin. */
function FacePicker(props: { name: string; face?: BotFace; onPick: (face: BotFace | null, said: string) => void }) {
  const pinned: BotFace = props.face ?? {};
  const made = makeBot(props.name, {
    ...(pinned.shape !== undefined ? { shape: pinned.shape as Shape } : {}), ...(pinned.color !== undefined ? { color: pinned.color } : {}),
    ...(pinned.eyes !== undefined ? { eyes: pinned.eyes as Eyes } : {}), ...(pinned.temper !== undefined ? { temper: pinned.temper as Temper } : {}),
  });
  const set = (change: Partial<Record<keyof BotFace, string | undefined>>): void => {
    const all = { ...pinned, ...change };
    const next = Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined)) as BotFace;
    props.onPick(Object.keys(next).length === 0 ? null : next, "Face saved.");
  };
  const pick = (shape: string | undefined, color: string | undefined): void => set({ shape, color });
  return (
    <div className="ma2-face">
      <p className="ma2-face__label">Shape</p>
      <div className="ma2-swatches" role="radiogroup" aria-label="Shape">
        <button type="button" role="radio" aria-checked={pinned.shape === undefined} className={`ma2-swatch ma2-swatch--name${pinned.shape === undefined ? " is-on" : ""}`} onClick={() => pick(undefined, pinned.color)} title="Made from the name">From the name</button>
        {SHAPES.map((s) => (
          <button key={s} type="button" role="radio" aria-checked={pinned.shape === s} className={`ma2-swatch ma2-swatch--shape${pinned.shape === s ? " is-on" : ""}`} onClick={() => pick(s, pinned.color)} title={SHAPE_WORDS[s]} aria-label={SHAPE_WORDS[s]} data-shape={s}>
            <Face name={props.name} face={{ ...pinned, shape: s }} mood="idle" size={34} surface="page" />
          </button>
        ))}
      </div>
      <p className="ma2-face__label">Colour</p>
      <div className="ma2-swatches" role="radiogroup" aria-label="Colour">
        <button type="button" role="radio" aria-checked={pinned.color === undefined} className={`ma2-swatch ma2-swatch--name${pinned.color === undefined ? " is-on" : ""}`} onClick={() => pick(pinned.shape, undefined)} title="Made from the name">From the name</button>
        {PALETTE.map(([c, hex]) => (
          <button key={c} type="button" role="radio" aria-checked={pinned.color === c} className={`ma2-swatch ma2-swatch--color${pinned.color === c ? " is-on" : ""}`} onClick={() => pick(pinned.shape, c)} title={c} aria-label={c} data-color={c}>
            <span style={{ background: hex }} />
          </button>
        ))}
      </div>
      <p className="ma2-face__label">Eyes</p>
      <div className="ma2-swatches" role="radiogroup" aria-label="Eyes">
        <button type="button" role="radio" aria-checked={pinned.eyes === undefined} className={`ma2-swatch ma2-swatch--name${pinned.eyes === undefined ? " is-on" : ""}`} onClick={() => set({ eyes: undefined })} title="Made from the name">From the name</button>
        {EYES.map((x) => (
          <button key={x} type="button" role="radio" aria-checked={pinned.eyes === x} className={`ma2-swatch ma2-swatch--shape${pinned.eyes === x ? " is-on" : ""}`} onClick={() => set({ eyes: x })} title={EYES_WORDS[x]} aria-label={EYES_WORDS[x]} data-eyes={x}>
            <Face name={props.name} face={{ ...pinned, eyes: x }} mood="idle" size={34} surface="page" />
          </button>
        ))}
      </div>
      <p className="ma2-face__label">Temper</p>
      <div className="ma2-swatches" role="radiogroup" aria-label="Temper">
        <button type="button" role="radio" aria-checked={pinned.temper === undefined} className={`ma2-swatch ma2-swatch--name${pinned.temper === undefined ? " is-on" : ""}`} onClick={() => set({ temper: undefined })} title="Made from the name">From the name</button>
        {TEMPERS.map((x) => (
          <button key={x} type="button" role="radio" aria-checked={pinned.temper === x} className={`ma2-swatch ma2-swatch--name${pinned.temper === x ? " is-on" : ""}`} onClick={() => set({ temper: x })} data-temper={x}>{TEMPER_WORDS[x]}</button>
        ))}
      </div>
      <p className="muted small" data-face-traits>Now: {made.shape}, {made.colorName}, {EYES_WORDS[made.eye.kind]} eyes, {TEMPER_WORDS[made.temper].toLowerCase()}.</p>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// A bot's settings from plugins, drawn from each setting's declared schema
// ---------------------------------------------------------------------------------------------

/** Every plugin's bot-scoped settings for this bot, grouped by plugin. Each field is drawn from its schema alone (its
 *  type, title, description, options, min and max), so any plugin's settings show the same way. */
export function PluginSettings(props: { bot: string }) {
  const [rows, setRows] = useState<BotSetting[] | "waiting" | undefined>(undefined);
  const load = (): void => { void bridge().botSettings(props.bot).then((r) => setRows("waiting" in r ? "waiting" : r)); };
  useEffect(load, [props.bot]);
  const set = async (r: BotSetting, value: unknown): Promise<void> => {
    if (await bridge().setBotSetting(props.bot, r.pluginId, r.key, value)) load();
  };
  if (rows === undefined) return <Pending />;
  if (rows === "waiting") return <Card title="From plugins"><Waiting what="plugins" /></Card>;
  if (rows.length === 0) return <Card title="From plugins"><p className="muted">No plugin has a setting for this bot.</p></Card>;
  const groups = new Map<string, { name: string; rows: BotSetting[] }>();
  for (const r of rows) {
    const g = groups.get(r.pluginId) ?? { name: r.pluginName, rows: [] };
    g.rows.push(r);
    groups.set(r.pluginId, g);
  }
  return (
    <>
      {[...groups.entries()].map(([pluginId, g]) => (
        <section key={pluginId} className="settings-section" data-plugin-settings={pluginId}>
          <h2>{g.name}<span className="muted small ma2-from">&nbsp;· plugin</span></h2>
          <ul className="kv ma2-plugin-settings">
            {g.rows.map((r) => <SettingField key={`${r.pluginId}/${r.key}`} row={r} onSet={(v) => void set(r, v)} />)}
          </ul>
        </section>
      ))}
    </>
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
function Pick(props: { value: string; label: string; options: readonly { value: string; label: string; disabled?: boolean }[]; onSave: (value: string) => void; button?: string; data?: string }) {
  const [v, setV] = useState(props.value);
  useEffect(() => { setV(props.value); }, [props.value]);
  const changed = v !== props.value;
  const save = (): void => { if (changed) props.onSave(v); };
  return (
    <span className="ma2-inline ma2-pick">
      <select value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); save(); } }} aria-label={props.label} {...(props.data !== undefined ? { [`data-${props.data}`]: "" } : {})}>
        {props.options.map((o) => <option key={o.value} value={o.value} {...(o.disabled === true ? { disabled: true } : {})}>{o.label}</option>)}
      </select>
      {changed ? <button type="button" className="text-button text-button--solid" onClick={save}>{props.button ?? "Save"}</button> : null}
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
        options={[...(value === "" || !opts.some((o) => o.value === value) ? [{ value, label: "Choose…", disabled: true }] : []), ...opts.map((o) => ({ value: o.value, label: o.title }))]}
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


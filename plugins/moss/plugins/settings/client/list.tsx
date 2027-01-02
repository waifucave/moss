import { windowLanguage } from "@waifucave/moss-plugin-sdk/ui";
// What Settings draws from the engine's settings list and its neighbours, for both apps: one row per entry with the control its
// kind takes, the searchable pick for a long list, a plugin's own page, another environment's page, the private files and the
// saved secrets. The entry gives the words, the choices and the value; places.ts says which page an entry is on.
import { hasToolGroups, toolGroupsHelp, PluginTools, TOOL_WORDS } from "@waifucave/moss-plugin-sdk/tool-groups";
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { APP_ENTRY, AppMark } from "./AppMark";
import type { ListedChoice, ListedEnvironment, ListedSetting, SavedSecretRow, SettingInput, SettingsDoor } from "./door";
import { IconCheck, IconSearch } from "./icons";
import { choiceWords, label, leftAsItWas, modelWords, refusal } from "./listed-words";
import { placeKey, placeOf, type SettingsAppName } from "./places";
import { Choice, marks, Row, RowToCome, Saves, Subhead, TextBox, Toggle, useDraft } from "./rows";
import { SetUp, useSetUp } from "./SetUp";
import { S } from "./strings";
import type { SettingsModalProps, SettingsPlugin } from "./types";
import { unsaved, usePressBeside } from "./unsaved";

/** This environment's entry with this id, when the list has it. */
export const ownEnvironment = (door: SettingsDoor | undefined): ListedEnvironment | undefined => door?.environments.find((e) => e.self);
export const ownEntry = (door: SettingsDoor | undefined, id: string): ListedSetting | undefined => ownEnvironment(door)?.entries.find((e) => e.id === id);

/** One change at a time per row: what is being saved, the line it left, and whether it wasn't kept. */
function useChange(id: string) {
  const [state, setState] = useState<{ value?: SettingInput; busy?: true; failed?: true; why?: string; note?: string }>({});
  const run = (work: () => Promise<string | undefined | void>, value?: SettingInput): void => {
    if (state.busy) return;
    setState({ busy: true, ...(value !== undefined ? { value } : {}) });
    void work().then((note) => setState(typeof note === "string" ? { note } : {}), (err: unknown) => { const why = refusal(err); setState(leftAsItWas(err) ? {} : { failed: true, ...(why === undefined ? {} : { why }) }); });
  };
  const saves = { busy: new Set(state.busy ? [id] : []), failed: new Set(state.failed ? [id] : []) };
  return { state, run, saves };
}

/** A press that can't be taken back: the first turns the button into its two answers. */
export function Sure({ label, name, yes = S.removeForGood, onYes }: { label: string; name: string; yes?: string; onYes: () => void }) {
  const [asked, setAsked] = useState(false);
  if (!asked) return <button type="button" className="cl-settings__button" aria-label={name} onClick={() => setAsked(true)}>{label}</button>;
  return (
    <>
      <button type="button" className="cl-settings__button cl-settings__button--danger" onClick={() => { setAsked(false); onYes(); }}>{yes}</button>
      <button type="button" className="cl-settings__button" autoFocus onClick={() => setAsked(false)}>{S.cancel}</button>
    </>
  );
}

/** How many of a long list's choices show before a search narrows them. */
export const PICK_SHOWN = 12;

/** A long list of choices: the one in force, and "Change", which opens a search with the choices under it. */
function Pick({ entry, computer, door, busy, onPick, children }: { entry: ListedSetting; computer: string; door: SettingsDoor; busy: boolean; onPick: (value: string | null) => void; children: (now: string, change: ReactNode) => ReactNode }) {
  const [read, setAll] = useState<ListedChoice[] | undefined>(undefined);
  /** Why the list couldn't be read: it is read again at the next press on Change. */
  const [unread, setUnread] = useState<string>();
  /** The list isn't all there is: what is typed may be taken as it stands. */
  const [more, setMore] = useState(false);
  const [reset, setReset] = useState(false);
  const [tries, setTries] = useState(0);
  // The entry's own choices, or the list it names.
  const all: ListedChoice[] | undefined = entry.choicesFrom === undefined ? (entry.choices ?? []).map((c) => ({ value: String(c.value), title: c.title })) : read;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const shut = useCallback(() => setOpen(false), []);
  usePressBeside(open, list, shut);
  // Read again with the list: a provider added a moment ago brings its models.
  useEffect(() => {
    setReset(false);
    setMore(false);
    if (entry.choicesFrom === undefined) return;
    let live = true;
    void door.choiceList(computer, entry.choicesFrom).then((c) => { if (live) { setAll(c.choices.map(row => row.value === "auto" && (entry.choicesFrom === "timeZones" || entry.choicesFrom?.startsWith("model.")) ? { ...row, title: label(row.title) } : choiceWords(entry.id, row))); setMore(c.more === true); setReset(c.reset === true); setUnread(undefined); } }, (err: unknown) => {
      if (live) { setAll([]); setUnread(refusal(err) ?? S.choicesUnread); }
    });
    return () => { live = false; };
  }, [door, computer, entry.choicesFrom, tries]);
  const value = typeof entry.value === "string" ? entry.value : "";
  const now = value === "" ? all?.find((c) => c.now === true)?.title ?? (reset ? S.pickDefault : S.notSet) : all === undefined ? "" : all.find((c) => c.value === value)?.title ?? (entry.choicesFrom === "models" ? value.slice(value.indexOf("/") + 1) : value);
  const own = query.trim(), typed = more && own !== "" && !(all ?? []).some((c) => c.value === own || c.title === own) ? own : undefined;
  // Two models may share a name (a dated one and its newest): then each says its id too.
  const titles = new Map<string, number>();
  for (const c of all ?? []) titles.set(c.title, (titles.get(c.title) ?? 0) + 1);
  const words = query.trim().toLowerCase().split(/\s+/);
  const found = (all ?? []).filter((c) => {
    const text = (entry.choicesFrom === "models" ? c.title + " " + c.value : c.title).toLowerCase();
    return words.every((w) => text.includes(w));
  });
  const shown = [...found.filter((c) => c.value === value), ...found.filter((c) => c.value !== value)].slice(0, PICK_SHOWN);
  return (
    <>
      {children(now, (
        <button type="button" className="cl-settings__button" data-pick-open aria-expanded={open} aria-busy={busy || undefined} disabled={all === undefined} onClick={() => { setQuery(""); setOpen(!open); if (!open && unread !== undefined) setTries((n) => n + 1); }}>{open ? S.cancel : S.change}</button>
      ))}
      {open ? (
        <div className="cl-settings__pick" ref={list} data-pick={entry.id} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); } }}>
          {reset && value !== "" && <button type="button" className="cl-settings__pick-option" data-pick-reset disabled={busy} onClick={() => { setOpen(false); onPick(null); }}>{S.pickReset}</button>}
          {unread ? <p className="cl-settings__note" role="alert">{unread}</p> : (all ?? []).length === 0 && !more && !reset ? <p className="cl-settings__note">{entry.choicesFrom === "models" ? S.modelsNone : S.pickNone}</p> : (
            <>
              <label className="cl-settings__search">
                <IconSearch />
                <input className="cl-settings__search-input" type="search" autoFocus placeholder={entry.choicesFrom === "models" ? S.modelsFind : undefined} aria-label={S.pickFind(entry.title)} value={query} onChange={(e) => setQuery(e.target.value)} />
              </label>
              <div role="radiogroup" aria-label={entry.title} className="cl-settings__pick-list">
                {(entry.choicesFrom === "models" ? shown.map(modelWords) : shown).map((c) => (
                  <button key={c.value} type="button" role="radio" aria-checked={c.value === value} data-value={c.value} disabled={c.off !== undefined || busy} className="cl-settings__pick-option" onClick={() => { setOpen(false); if (c.value !== value) onPick(c.value); }}>
                    <span>{c.title}{(titles.get(c.title) ?? 0) > 1 ? <span className="cl-settings__pick-id">{c.value.slice(c.value.indexOf("/") + 1)}</span> : null}{c.off !== undefined || c.detail !== undefined ? <span className="cl-settings__pick-said">{c.off ?? c.detail}</span> : null}</span>
                    {c.value === value ? <IconCheck /> : null}
                  </button>
                ))}
                {typed !== undefined ? <button type="button" className="cl-settings__pick-option" data-pick-typed onClick={() => { setOpen(false); if (typed !== value) onPick(typed); }}><span>{S.pickTyped(typed)}</span></button> : null}
              </div>
              {found.length === 0 && typed === undefined ? <p className="cl-settings__note">{S.pickNone}</p> : found.length > shown.length ? <p className="cl-settings__note">{S.pickMore(found.length - shown.length)}</p> : null}
            </>
          )}
        </div>
      ) : null}
    </>
  );
}

/** A field for text, a number or a key: Enter or Save keeps it; Save shows only while there is something to keep. */
function Field({ label, value, type, min, max, busy, onSave }: { label: string; value: string; type: "text" | "number" | "password"; min?: number | undefined; max?: number | undefined; busy: boolean; onSave: (value: string) => void }) {
  const [draft, setDraft] = useDraft(value);
  const n = Number(draft);
  const bad = type === "number" && draft !== "" && (!Number.isFinite(n) || (min !== undefined && n < min) || (max !== undefined && n > max));
  const ready = !busy && !bad && draft !== value && (type === "text" || draft.trim() !== "");
  const send = (e: FormEvent): void => {
    e.preventDefault();
    if (!ready) return;
    onSave(draft);
    if (type === "password") setDraft("");
  };
  return (
    <form className="cl-settings__control" onSubmit={send}>
      {ready ? <button type="submit" className="cl-settings__button">{S.save}</button> : null}
      <input
        className={type === "number" ? "cl-settings__input cl-settings__input--number" : "cl-settings__input"} aria-label={label} aria-invalid={bad || undefined} type={type} value={draft} {...unsaved(draft !== value)}
        {...(min !== undefined ? { min } : {})} {...(max !== undefined ? { max } : {})} autoComplete="off" spellCheck={false}
        onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape" && !e.nativeEvent.isComposing && e.keyCode !== 229 && draft !== value) { e.stopPropagation(); setDraft(value); } }}
      />
    </form>
  );
}

/** A plugin's field title as words: a manifest that names it by its key (`accountId`) reads "Account id". */
export function fieldWords(title: string): string {
  if (/\s/.test(title) || !/^[a-z]/.test(title)) return title;
  const words = title.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** This environment's entry with this id, where a page of its own words draws one; nothing where the list has none, its place while the list is `waiting`. */
export function OwnRow({ door, id, item, waiting }: { door: SettingsDoor | undefined; id: string; item?: string | undefined; waiting?: boolean | undefined }) {
  const here = ownEnvironment(door);
  const entry = here?.entries.find((e) => e.id === id);
  if (entry === undefined && waiting === true) return <RowToCome />;
  return here === undefined || door === undefined || entry === undefined ? null : <EntryRow entry={entry} computer={here.computer} door={door} item={item} />;
}

/** One entry of the list, with the control its kind takes. `label`: shorter words where the page already says the rest. */
function TelemetryPreview({ title, computer, door, detail }: { title: string; computer: string; door: SettingsDoor; detail: string }) {
  const [json, show] = useState("");
  const read = async () => {
    try { show((await door.choices(computer, "telemetry.preview")).map(c => c.title).join("") || "[]"); }
    catch { show(S.choiceFailed(title)); }
  };
  return <>
    <p className="cl-settings__note">{detail}</p>
    <button type="button" className="cl-settings__button" data-item="telemetry.preview" onClick={() => void read()}>{title}</button>
    {json && <pre role="status" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", userSelect: "text" }}>{json}</pre>}
  </>;
}

export function EntryRow({ entry, computer, door, item, label }: { entry: ListedSetting; computer: string; door: SettingsDoor; item?: string | undefined; label?: string }) {
  const change = useChange(entry.id);
  const title = label ?? fieldWords(entry.title);
  const field = /^plugin:(.+?)\.(.+)$/.exec(entry.id);
  // A field that asks on a card first is the engine's `no` in the list; the plugin's own call raises that card.
  const asks = entry.change === "no" && field !== null && entry.kind !== "state";
  const open = entry.change === "yes" || entry.change === "confirm" || asks;
  const set = (value: SettingInput, confirmed?: true): void => change.run(() => (asks ? door.setField(field![1]!, field![2]!, value) : door.set(computer, entry.id, value, confirmed)), value);
  const value = change.state.value !== undefined ? change.state.value : entry.value;
  const busy = change.state.busy === true;
  // Under the row's name, not beside its control: the sentence is long, and there it would press the name together.
  const failed = change.state.failed ? <span className="cl-settings__save-failed" role="alert">{change.state.why ?? S.choiceFailed(title)}</span> : undefined;
  const under = change.state.note ?? (!open ? entry.hereLine : undefined);
  const row = (control: ReactNode, stacked = false, wraps = false, failure?: ReactNode, stands?: string) => (
    <Saves.Provider value={change.saves}>
      <Row label={title} {...(entry.help ? { help: entry.help } : {})} {...(under !== undefined ? { detail: under } : stands !== undefined ? { detail: stands, detailMark: { role: "status" as const } } : {})} mark={marks(item, entry.id)} stacked={stacked} wraps={wraps} failed={failure} {...(entry.id.startsWith(APP_ENTRY) ? { icon: <AppMark door={door} computer={computer} id={entry.id} name={title} /> } : {})}>{control}</Row>
    </Saves.Provider>
  );
  if (entry.id === "telemetry.preview") {
    const choices = door.environments.find(e => e.computer === computer)?.entries.filter(e => e.section === "telemetry").map(e => e.value);
    return <TelemetryPreview key={JSON.stringify([computer, choices])} title={title} computer={computer} door={door} detail={String(value)} />;
  }
  if (entry.section === "telemetry" && entry.kind === "toggle") return (
    <Saves.Provider value={change.saves}>
      <Row label={title} detail={entry.help ?? ""} mark={marks(item, entry.id)}>
        <Toggle label={title} on={value === true} path={entry.id} disabled={!open} onChange={set} />
      </Row>
    </Saves.Provider>
  );
  if (!open || entry.kind === "state") {
    const shown = entry.kind === "toggle" ? (value === true ? S.on : S.off) : entry.choices?.find((c) => c.value === value)?.title ?? (value === null || value === undefined || value === "" ? S.notSet : String(value));
    return row(<span className="cl-settings__value">{shown}</span>);
  }
  switch (entry.kind) {
    case "toggle":
      return row(<Toggle label={title} on={value === true} path={entry.id} onChange={set} />);
    case "choice": {
      // Where it stands isn't something to pick: it is said, and what can be done about it are buttons.
      if (entry.id === "model.localFiles" || entry.id === "opensky:unlock" || entry.id === "opensky:unlock.who" || entry.id === "opensky:question.who") {
        const all = entry.choices ?? [], stands = all.find((c) => c.value === entry.value)?.title ?? "";
        // Under the row's name where it and the buttons together would leave the name no room. (A Japanese letter is as wide as two others.)
        const long = all.map((c) => c.title).join("").replace(/[^\x00-\xff]/g, "xx").length > 60;
        return row(
          <>
            {long ? null : <span className="cl-settings__value" role="status">{stands}</span>}
            {all.filter((c) => c.value !== entry.value).map((c) => c.value === "removed" || c.confirm === true
              ? <Sure key={String(c.value)} label={c.title} name={`${c.title}: ${title}`} yes={S.removeIt} onYes={() => set(c.value, c.confirm)} />
              : <button key={String(c.value)} type="button" className="cl-settings__button" aria-label={`${c.title}: ${title}`} disabled={busy} onClick={() => set(c.value)}>{c.title}</button>)}
          </>, false, true, failed, long ? stands : undefined);
      }
      if (entry.choicesFrom !== undefined || (entry.choices ?? []).length > PICK_SHOWN) {
        return (
          <Pick entry={change.state.value !== undefined ? { ...entry, value } : entry} computer={computer} door={door} busy={busy} onPick={set}>
            {(now, button) => row(<><span className="cl-settings__value">{now}</span>{button}</>, false, false, failed)}
          </Pick>
        );
      }
      const choices = entry.choices ?? [];
      const long = choices.length > 4 || choices.reduce((n, c) => n + c.title.length, 0) > 44;
      return row(
        <Choice
          label={title} value={String(value ?? "")} options={choices.map((c) => String(c.value))} labels={Object.fromEntries(choices.map((c) => [String(c.value), c.title]))} path={entry.id} wrap={long}
          onChange={(v) => set(choices.find((c) => String(c.value) === v)!.value)}
        />, long);
    }
    case "number":
      return row(<Field label={title} type="number" value={typeof entry.value === "number" ? String(entry.value) : ""} min={entry.min} max={entry.max} busy={busy} onSave={(v) => set(Number(v))} />, false, false, failed);
    case "text":
      // The one setting of more than a line.
      if (entry.id === "coding.instructions") return row(<TextBox label={title} value={typeof entry.value === "string" ? entry.value : ""} placeholder={S.codingOwnEmpty} onSave={(text) => door.set(computer, entry.id, text)} />, true);
      return row(<Field label={title} type="text" value={typeof entry.value === "string" ? entry.value : ""} busy={busy} onSave={set} />, false, false, failed);
    case "secret":
      return row(
        <>
          {field !== null && door.openKey !== undefined
            ? <button type="button" className="cl-settings__button" onClick={() => change.run(() => door.openKey!(field[1]!, field[2]!).then(() => undefined))}>{entry.set ? S.keysReplace : S.keysAddKey}</button>
            : <Field label={title} type="password" value="" busy={busy} onSave={set} />}
          {entry.set && door.openKey === undefined ? <Sure label={S.keysRemove} name={`${S.keysRemove}: ${title}`} onYes={() => set(null)} /> : null}
        </>, false, false, failed);
    default:
      return null;
  }
}

/** This environment's entries this app shows on one page, in the list's order. */
export function EntryRows({ door, app, page, item }: { door: SettingsDoor | undefined; app: SettingsAppName; page: string; item?: string | undefined }) {
  const here = ownEnvironment(door);
  if (door === undefined || here === undefined) return null;
  const entries = here.entries.filter((e) => { const p = placeOf(e.id, app, e.section); return p !== undefined && "page" in p && p.page === page; });
  if (!entries.length && page !== "opensky") return <p className="cl-settings__note" role="status">{S.later}</p>;
  return <>{entries.map((e) => <EntryRow key={e.id} entry={e} computer={here.computer} door={door} item={item} />)}</>;
}

/** The plugins' settings that stand on this page by their manifest's word (`page`), below the page's own rows. */
export function PluginRows({ door, app, page, item }: { door: SettingsDoor | undefined; app: SettingsAppName; page: string; item?: string | undefined }) {
  const here = ownEnvironment(door);
  if (door === undefined || here === undefined) return null;
  const entries = here.entries.filter((e) => { const p = placeKey(e.id) === "plugin:*" ? placeOf(e.id, app, e.section) : undefined; return p !== undefined && "page" in p && p.page === page; });
  return <>{entries.map((e) => <EntryRow key={e.id} entry={e} computer={here.computer} door={door} item={item} />)}</>;
}

/** The apps bots and agents asked to use on this environment (OpenSky's list), empty until the first answer. */
export function AppsPage({ door, app, item }: { door: SettingsDoor | undefined; app: SettingsAppName; item?: string | undefined }) {
  const any = (ownEnvironment(door)?.entries ?? []).some((e) => e.id.startsWith(APP_ENTRY));
  return <><EntryRows door={door} app={app} page="opensky" item={item} />{any ? null : <p className="cl-settings__note">{S.appsNone}</p>}</>;
}

/** A page inside a page: its name with the way back above its rows. */
export function SubPage({ title, onBack, children }: { title: string; onBack: () => void; children: ReactNode }) {
  const head = useRef<HTMLButtonElement>(null);
  useEffect(() => { head.current?.focus(); }, []);
  return (
    <>
      <div className="cl-settings__logs-head">
        <button type="button" className="cl-settings__button" ref={head} onClick={onBack}>{S.back}</button>
        <h3 className="cl-settings__subhead">{title}</h3>
      </div>
      {children}
    </>
  );
}

/** The entries of a plugin's own Settings page. */
export const pluginEntries = (door: SettingsDoor | undefined, app: SettingsAppName, id: string): ListedSetting[] =>
  (ownEnvironment(door)?.entries ?? []).filter((e) => e.id.startsWith(`plugin:${id}.`) && (() => { const p = placeOf(e.id, app, e.section); return p !== undefined && "page" in p && p.page === "plugins"; })());

/** MOSS's own parts: their notices can't be muted (the engine's rule), and they are turned off, never removed. */
const mossOwn = (id: string): boolean => id === "moss" || id.startsWith("moss/");
export const hasPluginPage = (door: SettingsDoor | undefined, app: SettingsAppName, p: SettingsPlugin): boolean => door !== undefined && p.notYet !== true && (pluginEntries(door, app, p.id).length > 0 || (!mossOwn(p.id) && !p.id.includes("/")));

/** One plugin's settings: its own fields, its notifications, what its tools may do, and removing it (the engine asks on its card). */
export function PluginPage({ plugin, door, app, item, tools, onSetTool, onTakeBackRule, onBack }: { plugin: SettingsPlugin; door: SettingsDoor; app: SettingsAppName; item?: string | undefined; tools?: SettingsModalProps["tools"] | undefined; onSetTool?: SettingsModalProps["onSetTool"] | undefined; onTakeBackRule?: SettingsModalProps["onTakeBackRule"] | undefined; onBack: () => void }) {
  const here = ownEnvironment(door)!;
  const mutable = !mossOwn(plugin.id) && !plugin.id.includes("/");
  const [mutes, setMutes] = useState<string[] | undefined>(undefined);
  const mute = useChange("muted");
  const remove = useChange("remove");
  useEffect(() => {
    if (!mutable) return;
    let live = true;
    void door.mutes().then((m) => { if (live) setMutes(m); }, () => undefined);
    return () => { live = false; };
  }, [door, mutable]);
  const setUp = useSetUp(door.setUp, plugin.id, plugin.enabled);
  const fields = pluginEntries(door, app, plugin.id).map((e) => <EntryRow key={e.id} entry={e} computer={here.computer} door={door} item={item} />);
  return (
    <SubPage title={plugin.name} onBack={onBack}>
      {door.setUp !== undefined && setUp.of ? <SetUp plugin={plugin} door={door.setUp} of={setUp.of} read={setUp.read}>{fields}</SetUp> : fields}
      {mutable && mutes !== undefined ? (
        <Saves.Provider value={mute.saves}>
          <Row label={S.pluginMuted} mark={marks(item, "muted")}>
            <Toggle label={S.pluginMuted} path="muted" on={!mutes.includes(plugin.id)} onChange={(on) => mute.run(async () => { await door.setMuted(plugin.id, !on); setMutes(await door.mutes()); })} />
          </Row>
        </Saves.Provider>
      ) : null}
      {tools !== undefined && hasToolGroups(tools, plugin.id) ? (
        <section className="cl-settings__plugin-tools" aria-label={TOOL_WORDS.title}>
          <Subhead title={TOOL_WORDS.title} help={toolGroupsHelp(tools, plugin.id)} />
          <PluginTools view={tools} pluginId={plugin.id} onSet={onSetTool} onTakeBack={onTakeBackRule} />
        </section>
      ) : null}
      {mutable && plugin.bundled !== true ? (
        <Row label={S.pluginRemove} {...(remove.state.note !== undefined ? { detail: remove.state.note } : remove.state.failed ? { detail: S.choiceFailed(plugin.name) } : {})}>
          <button type="button" className="cl-settings__button" aria-busy={remove.state.busy} onClick={() => remove.run(() => door.removePlugin(plugin.id))}>{S.removeLabel}</button>
        </Row>
      ) : null}
    </SubPage>
  );
}

/** What another environment lets you change from here: its own settings alone (yours are the same everywhere), its level aside (it has its page). */
export function environmentEntries(env: ListedEnvironment, app: SettingsAppName): ListedSetting[] {
  if (env.online === false || env.older === true) return [];
  return env.entries.filter((e) => {
    const p = placeOf(e.id, app, e.section);
    return e.belongs === "computer" && e.change === "yes" && p !== undefined && "page" in p && p.page !== "levels" && p.page !== "bot";
  });
}

export function EnvironmentPage({ env, door, app, onBack }: { env: ListedEnvironment; door: SettingsDoor; app: SettingsAppName; onBack: () => void }) {
  const groups = new Map<string, ListedSetting[]>();
  for (const e of environmentEntries(env, app)) {
    const p = placeOf(e.id, app, e.section) as { page: string };
    const title = (S.section as Record<string, string>)[p.page] ?? S.section.plugins;
    groups.set(title, [...(groups.get(title) ?? []), e]);
  }
  return (
    <SubPage title={env.computer} onBack={onBack}>
      {env.entries.some(e => e.id === "settings.partial") && <p role="status" className="cl-settings__note">{S.copyLimited}</p>}
      {groups.size === 0 ? <p className="cl-settings__note">{S.environmentNone}</p> : null}
      {[...groups].map(([title, entries]) => (
        <section key={title} aria-label={title}>
          <Subhead title={title} />
          {entries.map((e) => <EntryRow key={e.id} entry={e} computer={env.computer} door={door} />)}
        </section>
      ))}
    </SubPage>
  );
}

/** A read rule as the place it names. */
export function rulePlace(rule: string): string {
  const inner = /^Read\((.*)\)$/s.exec(rule)?.[1];
  if (inner === undefined) return S.privacyEvery;
  return inner.replace(/^\/\/(?=[A-Za-z]:)/, "").replace(/^\/\//, "/").replace(/(?<=.)\/\*\*$/, "").replace(/\\+(.)/g, "$1");
}

/** The files bots and coding sessions may not read. */
export function PrivateFilesPage({ door }: { door: SettingsDoor | undefined }) {
  const [rules, setRules] = useState<string[] | undefined>(undefined);
  const [draft, setDraft] = useState("");
  /** Why the last one typed wasn't added: it is no place, or the engine couldn't keep it. */
  const [bad, setBad] = useState<string | undefined>(undefined);
  const change = useChange("reads");
  // The list as it stood at a press on Remove, until the pointer has left it: the one taken away keeps its place, greyed, so the next one isn't
  // under a second press.
  const [stood, setStood] = useState<readonly string[] | undefined>(undefined);
  const [lost, setLost] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (stood === undefined) return;
    const moved = (e: PointerEvent) => { if (!(e.target instanceof Node) || list.current?.contains(e.target) !== true) setStood(undefined); };
    document.addEventListener("pointermove", moved);
    return () => document.removeEventListener("pointermove", moved);
  }, [stood === undefined]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    let live = true;
    setLost(false);
    void door?.reads().then((r) => { if (live) setRules(r); }, () => { if (live) setLost(true); });
    return () => { live = false; };
  }, [door]);
  if (door !== undefined && rules === undefined && lost) return <p className="cl-settings__note" role="status">{S.notRead(S.section.privacy)}</p>;
  if (door === undefined || rules === undefined) return null;
  const add = (e: FormEvent): void => {
    e.preventDefault();
    if (draft.trim() === "") return;
    setBad(undefined);
    void door.denyRead(draft.trim()).then((r) => { setStood(undefined); setRules(r); setDraft(""); },
      (err: unknown) => setBad(/Type a folder or file/.test(String(err)) ? S.privacyBad : S.choiceFailed(S.section.privacy)));
  };
  return (
    <>
      {rules.length === 0 && stood === undefined ? <p className="cl-settings__note">{S.privacyNone}</p> : null}
      <div ref={list}>
        {(stood ?? rules).map((rule) => {
          const place = rulePlace(rule);
          return (
            <Row key={rule} label={place} mark={marks(undefined, rule)}>
              <button type="button" className="cl-settings__button" aria-label={`${S.removeLabel} ${place}`} disabled={!rules.includes(rule)}
                onClick={(e) => { const pointed = e.detail > 0; change.run(async () => { const left = await door.allowRead(rule); if (pointed) setStood((was) => was ?? rules); setRules(left); }); }}>{S.removeLabel}</button>
            </Row>
          );
        })}
      </div>
      {change.state.failed ? <p className="cl-settings__failure" role="alert">{S.choiceFailed(S.section.privacy)}</p> : null}
      <form className="cl-settings__add" onSubmit={add} data-item="reads.add">
        <input className="cl-settings__input" aria-label={S.privacyPlace} placeholder="~/Private" value={draft} {...unsaved(draft.trim() !== "")} spellCheck={false} autoComplete="off" onChange={(e) => { setBad(undefined); setDraft(e.target.value); }} />
        <button type="submit" className="cl-settings__button" disabled={draft.trim() === ""}>{S.privacyAdd}</button>
        {bad !== undefined ? <span className="cl-settings__save-failed" role="alert">{bad}</span> : null}
      </form>
    </>
  );
}

/** The secrets saved for the bots, on Keys and sign-ins: named, never shown. */
export function SavedSecrets({ door }: { door: SettingsDoor | undefined }) {
  const store = door?.secrets;
  const [rows, setRows] = useState<SavedSecretRow[] | undefined>(undefined);
  /** The secret being replaced, or "" for a new one. */
  const [editing, setEditing] = useState<string | undefined>(undefined);
  const change = useChange("secrets");
  useEffect(() => {
    let live = true;
    void store?.list().then((r) => { if (live) setRows(r); }, () => undefined);
    return () => { live = false; };
  }, [door]);
  if (store === undefined || rows === undefined) return null;
  const keep = (name: string, purpose: string, value: string): void => change.run(async () => { setRows(await store.save(name, purpose, value)); setEditing(undefined); });
  return (
    <section aria-label={S.secrets} data-item="secrets">
      <Subhead title={S.secrets} help={S.secretsHelp} />
      {rows.map((r) => editing === r.name ? <SecretForm key={r.name} row={r} busy={change.state.busy === true} onKeep={keep} onCancel={() => setEditing(undefined)} /> : (
        <Row key={r.name} label={r.name} detail={[r.purpose, r.lastUsedHere !== null ? S.secretUsed(new Date(r.lastUsedHere).toLocaleDateString(windowLanguage(), { dateStyle: "medium" })) : ""].filter(Boolean).join(" · ")}>
          <button type="button" className="cl-settings__button" aria-label={`${S.secretReplace} ${r.name}`} onClick={() => setEditing(r.name)}>{S.secretReplace}</button>
          <Sure label={S.removeLabel} name={`${S.removeLabel} ${r.name}`} onYes={() => change.run(async () => { setRows(await store.remove(r.name)); })} />
        </Row>
      ))}
      {change.state.failed ? <p className="cl-settings__failure" role="alert">{S.choiceFailed(S.secrets)}</p> : null}
      {editing === "" ? <SecretForm busy={change.state.busy === true} onKeep={keep} onCancel={() => setEditing(undefined)} /> : <button type="button" className="cl-settings__button cl-settings__button--wide" onClick={() => setEditing("")}>{S.secretAdd}</button>}
    </section>
  );
}

function SecretForm({ row, busy, onKeep, onCancel }: { row?: SavedSecretRow; busy: boolean; onKeep: (name: string, purpose: string, value: string) => void; onCancel: () => void }) {
  const [name, setName] = useState(row?.name ?? "");
  const [purpose, setPurpose] = useState(row?.purpose ?? "");
  const [value, setValue] = useState("");
  const named = /^[A-Za-z0-9._-]{1,96}$/.test(name.trim());
  const ready = !busy && named && purpose.trim() !== "" && value !== "";
  return (
    <form
      className="cl-settings__add" data-secret-form
      onSubmit={(e) => { e.preventDefault(); if (!ready) return; setValue(""); onKeep(name.trim(), purpose.trim(), value); }}
      onKeyDown={(e) => { if (e.key === "Escape" && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.stopPropagation(); onCancel(); } }}
    >
      {row === undefined ? <input className="cl-settings__input" autoFocus aria-label={S.secretName} placeholder={S.secretName} value={name} spellCheck={false} autoComplete="off" onChange={(e) => setName(e.target.value)} /> : <span className="cl-settings__label">{row.name}</span>}
      <input className="cl-settings__input" aria-label={S.secretPurpose} placeholder={S.secretPurpose} value={purpose} maxLength={500} autoComplete="off" onChange={(e) => setPurpose(e.target.value)} />
      <input className="cl-settings__input" type="password" {...unsaved(value !== "" || name !== (row?.name ?? "") || purpose !== (row?.purpose ?? ""))} autoFocus={row !== undefined} aria-label={S.secretValue} placeholder={S.secretValue} value={value} autoComplete="off" spellCheck={false} onChange={(e) => setValue(e.target.value)} />
      <span className="cl-settings__control">
        <button type="submit" className="cl-settings__button" disabled={!ready}>{S.save}</button>
        <button type="button" className="cl-settings__button" onClick={onCancel}>{S.cancel}</button>
      </span>
      {name.trim() !== "" && !named ? <span className="cl-settings__save-failed" role="alert">{S.secretBadName}</span> : null}
    </form>
  );
}

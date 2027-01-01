import { windowText } from "../window-text";
import en from "../locales/en.json" with { type: "json" };
// The screen is a tool's live picture (§3.6): inert pixels, an <img> fed with the frames main checked (a data URL of a
// png, jpeg or webp), with what the bot does under it. Nothing in it takes a pointer, a key or the focus: no button,
// link, field or tabindex, and the image itself ignores the pointer; a click or a scroll on it is only told to main, which
// says it reached nothing (watch only) and sends nothing on. Where the screen is a bot's browser tab and main serves the
// take-over port, the person can take it over (`TakeOverScreen.tsx`, the owner's ruling of 2026-12-10): their input goes to the
// tab, which holds it, and "Give back" returns it. Every other picture stays watch only (a tool's screen, item 106). While the bot uses an app or a
// screen, on this environment or another one, the Screen page is the one both apps have (`AgentScreen`), with the pictures the bot took itself.
import { clockOf, dayName, onceAt, scheduleSent, scheduleShown, scheduleWords, specOf, tomorrow, WEEK, whenOf, zoneName, type When } from "./when";
import { BotIcon } from "../faces/BotIcon";
import { UltraThinMaterial, windowLanguage } from "@waifucave/moss-plugin-sdk/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { copyText, MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { PanelTabRow } from "../../../../../plugins/moss/plugins/shell/client/PanelTabRow";
import { PanelOptions } from "../../../../../plugins/moss/plugins/shell/client/PanelOptions";
import { PanelHost } from "../../../../../plugins/moss/plugins/shell/client/PanelHost";
import { unsaved } from "../../../../../plugins/moss/plugins/settings/client/unsaved";
import * as T from "../../../../../plugins/moss/plugins/shell/client/panel-tabs";
import { IconGlobe, IconScreen, IconClock, IconMemory } from "../../../../../plugins/moss/plugins/shell/client/icons";
import { fileSign } from "../fileSign";
import { Memory } from "../bots/BotPanel";
import type { Attachment } from "../../shared/view";
import { bridge, workPort } from "../bridge";
import { type BotRow, type PictureRow, type RoutineEdit, type RoutineRow, type RoutineStart, type RoutineThread, type RoutineTrigger } from "../../shared/view";
import { TakeOverScreen } from "./TakeOverScreen";
import { HostSlot, screenSources } from "./EnvironmentScreen";
import { remoteScreenPort } from "@waifucave/moss-plugin-sdk/screen-viewer";
import { AgentScreen, ScreenFoot } from "../../../../../plugins/moss/plugins/screen-view/client/work/AgentScreen";
import { useWork, useWorkPicture } from "../../../../../plugins/moss/plugins/screen-view/client/work/work";
import { takeOverPort, type TakeOverTab } from "./takeover";

/** Only an image's pixels are drawn: a data URL of one of the three image types a picture may carry, nothing else. */
export function inertFrame(url: string): string | undefined {
  return /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(url) ? url : undefined;
}

/** The tab of another environment's screen. The window has one, for all bots (`EnvironmentScreen`): open for one bot, it is there for the next. */
export const ENVIRONMENT_SCREEN = "environment-screen";
export interface EnvironmentTab {
  /** Whether the tab is open, and whether it is the one in front. */
  open: boolean;
  front: boolean;
  /** Changes when the person asks for it elsewhere (Settings' Watch): it comes to the front. */
  asked: number;
  host: HTMLElement;
  onChange(to: { open: boolean; front: boolean }): void;
}
function withEnvironment(m: T.PanelTabs, e: EnvironmentTab | undefined): T.PanelTabs {
  if (e?.open !== true) return T.keepKinds(m, (k) => k !== ENVIRONMENT_SCREEN);
  const has = m.tabs.some((t) => t.id === ENVIRONMENT_SCREEN) ? m : { ...m, tabs: [...m.tabs, { id: ENVIRONMENT_SCREEN, kind: ENVIRONMENT_SCREEN }] };
  return e.front ? T.front(has, ENVIRONMENT_SCREEN) : has;
}

export function SidePanel(props: { environment?: EnvironmentTab; bot: BotRow; kept?: Map<string, T.PanelTabs>; files?: readonly Attachment[]; blocked?: boolean; /** Opens a plugin's page in Settings. */ onPlugin?: (id: string) => void; onClose: () => void; onSettings?: () => void; /** Changes when the window's cards do: an OK pressed changes a routine's state. */ cardsKey?: string; /** Changes when the routines are to be read again (the bot panel over it closed, or a routine changed elsewhere). */ readAgain?: number; }) {
  const [model, setModel] = useState(() => withEnvironment(props.kept?.get(props.bot.id) ?? T.front(T.fromKinds(["screen", "routines"]), "screen"), props.environment));
  const asked = useRef(props.environment?.asked);
  useEffect(() => {
    if (asked.current === props.environment?.asked) return;
    asked.current = props.environment?.asked;
    setModel(m => T.openTab(m, ENVIRONMENT_SCREEN));
  }, [props.environment?.asked]);
  useEffect(() => {
    props.environment?.onChange({ open: model.tabs.some(t => t.id === ENVIRONMENT_SCREEN), front: model.front === ENVIRONMENT_SCREEN });
  }, [model]);
  useEffect(() => { props.kept?.set(props.bot.id, T.setFull(model, false)); }, [props.kept, props.bot.id, model]);
  const files = props.files ?? [];
  const fileKey = (f: Attachment) => `reply-${f.seq}-${f.n}`;
  // Keep the front tab while newly published files and pages join the row.
  const seen = useRef(new Set<string>());
  function adopt(keys: string[]) {
    const fresh = keys.filter(k => !seen.current.has(k));
    for (const k of fresh) seen.current.add(k);
    if (!fresh.length) return;
    setModel(m => ({ ...m, tabs: [...m.tabs, ...fresh.filter(k => !m.tabs.some(t => t.id === k)).map(k => ({ id: k, kind: k }))] }));
  }
  useEffect(() => {
    if (props.files === undefined) return;
    const keys = new Set(props.files.map(fileKey));
    setModel(m => T.keepKinds(m, k => !k.startsWith("reply-") || keys.has(k)));
    adopt([...keys].slice(-8));
  }, [props.files]);
  const choose = (kind: string) => setModel(m => T.openTab(m, kind));
  const closePicker = () => {
    const next = T.closeOptions(model);
    if (!next.shown) props.onClose();
    else setModel(next);
  };
  const full = model.full === true && !props.blocked;
  useEffect(() => { if (props.blocked) setModel(m => T.setFull(m, false)); }, [props.blocked]);
  const [pictures, setPictures] = useState<PictureRow[] | "waiting" | undefined>(undefined);
  const [frame, setFrame] = useState<string | undefined>(undefined);
  const id = props.bot.id;
  useEffect(() => { setPictures(undefined); }, [id]);
  // A picture starts and ends with the bot's tool use, so the list is read again whenever the feed says the bot moved on
  // (its mood or its tool), not only when another bot is opened.
  useEffect(() => {
    let live = true;
    void bridge().pictures(id).then((p) => { if (live) setPictures("waiting" in p ? "waiting" : p); });
    return () => { live = false; };
  }, [id, props.bot.mood, props.bot.tool]);
  const available = Array.isArray(pictures) ? pictures : [];
  const pageKey = (p: PictureRow) => "picture-" + p.id;
  /** The page the person has in hand: it stays in front whatever the bot opens meanwhile. */
  const inHand = useRef<string>(undefined);
  const picture = model.front === "screen" ? available.find(p => p.id === inHand.current) ?? available[0] : available.find(p => pageKey(p) === model.front);
  useEffect(() => {
    if (!Array.isArray(pictures)) return;
    adopt(pictures.filter(p => !p.screen).map(pageKey));
    setModel(m => T.keepKinds(m, k => !k.startsWith("picture-") || pictures.some(p => pageKey(p) === k)));
  }, [pictures]);
  useEffect(() => {
    setFrame(undefined);
    if (picture === undefined) return;
    const off = bridge().onPictureFrame((f) => {
      if (f.id !== picture.id) return;
      const url = inertFrame(f.url);
      if (url !== undefined) setFrame(url);
    });
    void bridge().openPicture(picture.id);
    return () => { off(); bridge().closePicture(picture.id); };
  }, [picture?.id]);
  // A picture that is a bot's browser tab, when main lets the person take it over (otherwise the screen stays watch only).
  const port = takeOverPort(bridge());
  const pictureId = picture?.id;
  const [current, setCurrent] = useState<{ id: string; tab: TakeOverTab }>();
  const tab = current && current.id === pictureId ? current.tab : undefined;
  const [titles, setTitles] = useState<Record<string, string>>({});
  useEffect(() => {
    setCurrent(undefined);
    if (port === undefined || pictureId === undefined) return;
    let live = true;
    void port.tab(pictureId).then((t) => { if (live && t) {
      setCurrent({ id: pictureId, tab: t });
      if (t.title) setTitles(old => ({ ...old, [pictureId]: t.title }));
    } }, () => undefined);
    return () => { live = false; };
  }, [port, pictureId]);
  const name = props.bot.name;
  // The bot at a computer, by its own pictures; a page of the built-in browser it uses here can be taken over in this window itself.
  const screenShown = model.front === "screen", worker = useMemo(() => (screenShown ? { bot: id } : undefined), [screenShown, id]);
  const workDoor = screenShown ? workPort() : undefined, work = useWork(workDoor, worker), still = useWorkPicture(workDoor, work);
  const sources = useMemo(() => screenSources(remoteScreenPort(bridge())), []);
  const doing = props.bot.step ?? picture?.publisherName ?? "";
  const live = picture === undefined ? null : port !== undefined && tab !== undefined ? <TakeOverScreen port={port} picture={picture} tab={tab} frame={frame} name={name} doing={work?.doing ?? doing} /> : (
    <>
      <div
        className="screen__view" role="img" aria-label={windowText("moss.bots.named.screenPublisher", { name, publisher: picture.publisherName ?? picture.publisher })} style={{ aspectRatio: `${picture.width} / ${picture.height}` }}
        data-watch-only onPointerDown={() => bridge().pictureInput("pointer")} onWheel={() => bridge().pictureInput("wheel")}
      >
        {frame !== undefined ? <img src={frame} alt="" draggable={false} /> : <span className="screen__wait">{windowText("moss.bots.connecting")}</span>}
      </div>
      <ScreenFoot words={doing} />
    </>
  );
  const own = work?.on === "browser" && work.here === true && tab !== undefined;
  inHand.current = own && work.taken?.mine === true ? pictureId : undefined;
  const screen = (
      <section className="screen ma2-screen" data-picture={picture?.id ?? "none"} aria-label={windowText("moss.bots.named.screenOf", { name })}>
        {work !== undefined && workDoor !== undefined ? <AgentScreen name={name} work={work} picture={still} port={workDoor} {...(sources === undefined ? {} : { sources })} {...(own ? { instead: live } : {})} />
          : live ?? (
          <div className="screen__view screen__view--empty ma2-screen__none" data-screen-state={pictures === "waiting" ? "waiting" : pictures === undefined ? "loading" : "none"}>
            {pictures === "waiting" ? <span>{windowText("moss.bots.waitingForTheEngineSLivePictures")}</span>
              : pictures === undefined ? <span>…</span>
              : (
                <span className="ma2-none">
                  <span>{windowText("moss.bots.screenPreview", { name })}</span>
                </span>
              )}
          </div>
        )}
      </section>
  );
  const types = [
    { id: "screen", title: windowText("moss.bots.named.screenOf", { name }), icon: <IconGlobe /> },
    { id: "routines", title: windowText("moss.bots.routines"), icon: <IconClock /> },
    { id: "memory", title: windowText("moss.bots.memory"), icon: <IconMemory /> },
    ...(props.environment !== undefined ? [{ id: ENVIRONMENT_SCREEN, title: windowText("moss.bots.screen"), icon: <IconScreen /> }] : []),
    ...available.map(p => ({ id: pageKey(p), title: titles[p.id] ?? p.publisherName ?? p.publisher, icon: <IconGlobe /> })),
    ...files.map(f => ({ id: fileKey(f), title: f.name, icon: fileSign(f.name) })),
  ];
  const look = (t: T.PanelTab) => {
    const type = types.find(o => o.id === t.kind);
    return { title: type?.title ?? windowText("moss.bots.file"), icon: type?.icon };
  };
  const views = model.tabs.map(t => {
    const file = files.find(f => fileKey(f) === t.kind);
    const content = t.kind === "screen" || t.kind.startsWith("picture-") ? (t.id === model.front ? screen : null)
      : t.kind === ENVIRONMENT_SCREEN ? (props.environment !== undefined && <HostSlot host={props.environment.host} />)
      : t.kind === "routines" ? <Routines front={model.front === t.id} bot={props.bot} {...(props.onPlugin !== undefined ? { onPlugin: props.onPlugin } : {})} {...(props.cardsKey !== undefined ? { cardsKey: props.cardsKey } : {})} {...(props.readAgain !== undefined ? { readAgain: props.readAgain } : {})} />
      : t.kind === "memory" ? <Memory bot={id} name={name} />
      : file ? <ReplyDocument bot={id} file={file} /> : <p className="muted">{windowText("moss.bots.fileUnavailable")}</p>;
    return { id: t.id, title: look(t).title, content };
  });
  return (
    <aside className="panel bot-tabs" data-col="panel" data-full={full || undefined} aria-label={windowText("moss.bots.named.screenRoutines", { name })}
      onKeyDown={e => {
        if (e.defaultPrevented || e.altKey) return;
        const key = e.key.toLowerCase();
        if (e.ctrlKey && key === "tab") setModel(m => T.cycle(m, e.shiftKey ? -1 : 1));
        else if ((e.metaKey || e.ctrlKey) && key === "t") setModel(T.showOptions);
        else if ((e.metaKey || e.ctrlKey) && key === "w") {
          if (model.front === null) closePicker();
          else setModel(T.closeTab(model, model.front));
        } else return;
        e.preventDefault();
      }}>
      <UltraThinMaterial as="header" surface="bar" className="panel__head">
        <PanelTabRow model={model} look={look} types={types} onPick={choose}
          onFront={key => setModel(m => T.front(m, key))} onClose={key => setModel(m => T.closeTab(m, key))}
          onReorder={(key, at) => setModel(m => T.reorder(m, key, at))}
          onNew={() => setModel(T.showOptions)} onClosePicker={closePicker}
          full={full} fullBlocked={props.blocked} onFull={() => setModel(m => T.setFull(m))} />
        {props.onSettings !== undefined ? (
          <button type="button" className="icon-button" aria-label={windowText("moss.bots.named.settingsFor", { name })} title={windowText("moss.bots.named.settingsFor", { name })} onClick={props.onSettings}>
            <MossIcon name="controls" size={17} />
          </button>
        ) : null}
        <button type="button" className="icon-button" aria-label={windowText("moss.bots.closeTheSidePanel")} title={windowText("moss.bots.close")} onClick={props.onClose}>
          <MossIcon name="close" size={17} />
        </button>
      </UltraThinMaterial>
      <PanelHost kind="bot" views={views} front={model.front} row={null}
        options={<PanelOptions options={types} onOpen={choose} />} />
    </aside>
  );
}

function ReplyDocument({ bot, file }: { bot: string; file: Attachment }) {
  const [failed, setFailed] = useState(false);
  const open = (action: "open" | "reveal") => {
    if (file.seq === undefined || file.n === undefined) return;
    void bridge().openReplyFile?.(bot, file.seq, file.n, action).then(r => setFailed(!r.ok), () => setFailed(true));
  };
  return <section className="panel-files">
    <h3><bdi>{file.name}</bdi></h3>
    {file.preview && <img src={file.preview} alt={file.name} />}
    <button type="button" onClick={() => open("open")}>{windowText("moss.bots.openFile")}</button>
    <button type="button" onClick={() => open("reveal")}>{windowText("moss.bots.showInFolder")}</button>
    {failed && <p role="status">{windowText("moss.bots.fileUnavailable")}</p>}
  </section>;
}

const STATE_WORDS: Record<RoutineRow["state"], string> = {
  get active() { return windowText("moss.bots.state_words.active"); },
  get paused() { return windowText("moss.bots.state_words.paused"); },
  get "waiting-for-ok"() { return windowText("moss.bots.state_words.waiting-for-ok"); },
  get duplicate() { return windowText("moss.bots.state_words.duplicate"); },
  get "bot-removed"() { return windowText("moss.bots.state_words.bot-removed"); },
};

/** Who made it, and when: what its bot made on its own time, and what it made while the person talked with it. */
const madeWords = (r: RoutineRow): string | undefined => {
  if (r.made === undefined) return undefined;
  const date = r.made.at === undefined ? undefined : new Date(r.made.at).toLocaleDateString(windowLanguage(), { month: "short", day: "numeric" });
  return date === undefined ? r.made.by === "itself" ? windowText("moss.bots.madeItself") : undefined : windowText(r.made.by === "itself" ? "moss.bots.named.madeItself" : "moss.bots.named.madeTalking", { date });
};
/** One that runs once and whose time passed without a run: nobody paused it, and it has nothing to resume. */
const didntRun = (r: RoutineRow): boolean => r.once === true && r.pausedWhy !== undefined;
/** Its schedule in words, and where it runs when that is another environment. */
const whenWords = (r: RoutineRow): string => [
  r.once === true ? (r.nextRunAt === undefined ? windowText("moss.bots.named.once") : windowText("moss.bots.named.onceAt", { time: onceAt(r.nextRunAt, r.zone) })) : r.schedule === r.scheduleSpec ? scheduleWords(r.schedule) : r.schedule,
  // (Every so often is the same everywhere.)
  r.zone === undefined || r.zone === Intl.DateTimeFormat().resolvedOptions().timeZone || r.schedule.startsWith("every ") ? "" : windowText("moss.bots.pages.zoneTime", { zone: zoneName(r.zone) }),
  r.on === undefined ? "" : windowText("moss.bots.pages.onEnvironment", { on: r.on }), r.state === "active" || didntRun(r) ? "" : STATE_WORDS[r.state], r.pausedWhy ?? "",
].filter(Boolean).join(" · ");

/** All there is to say of it beside its name, for who has the row read out. */
const saidOf = (r: RoutineRow): string => [whenWords(r), madeWords(r) ?? "", r.lately === undefined ? "" : windowText("moss.bots.named.runsBrought", { brought: r.lately.brought, runs: r.lately.runs })].filter(Boolean).join(", ");

/** One bot's routines as a card: its face and name, a plus for a new one, and each routine with an edit sign that opens it under its row. A change
 *  is the person's own press (main checks it); the engine's why shows beside the routine when it refuses. */
export function Routines(props: { front: boolean; bot: BotRow; cardsKey?: string; readAgain?: number; onPlugin?: (id: string) => void; /** Only the routines these words are in, and no card without one. */ query?: string }) {
  const [routines, setRoutines] = useState<RoutineRow[] | "waiting" | undefined>(undefined);
  const [said, setSaid] = useState<{ id: string; words: string } | undefined>(undefined);
  const [editing, setEditing] = useState<string | undefined>(undefined);
  /** The new routine's form that is open, by its number: one that was closed while it was checked shuts no other. */
  const [making, setMaking] = useState(0), last = useRef(0);
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [reload, setReload] = useState(0);
  /** Counts the looks whether a service was connected. */
  const [looks, setLooks] = useState(0), look = useCallback(() => setLooks((n) => n + 1), []);
  const id = props.bot.id;
  useEffect(() => { setRoutines(undefined); setEditing(undefined); setMaking(0); setSaid(undefined); }, [id]);
  useEffect(() => {
    let live = true;
    void bridge().routines(id).then((r) => {
      if (!live) return;
      // A list that can't be read again leaves what is shown, and a form open in it, as they were.
      if ("waiting" in r) { setRoutines((now) => Array.isArray(now) ? now : "waiting"); return; }
      setRoutines(r.rows);
    });
    return () => { live = false; };
  }, [id, reload, props.cardsKey, props.readAgain, props.front]);
  // Back in the window (a routine file edited elsewhere meanwhile): read again.
  useEffect(() => {
    const again = (): void => setReload((n) => n + 1);
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, []);
  const starts = useStarts(id, making !== 0 || editing !== undefined, `${reload} ${props.readAgain ?? ""} ${props.cardsKey ?? ""} ${looks}`);
  const name = props.bot.name;
  const run = async (r: RoutineRow): Promise<void> => {
    setBusy(r.id);
    const out = await bridge().runRoutine(r.id);
    setBusy(undefined);
    setSaid({ id: r.id, words: out.ok ? windowText("moss.bots.dynamic.started") : out.why });
    setReload((n) => n + 1);
  };
  const pause = async (r: RoutineRow, paused: boolean): Promise<void> => {
    setBusy(r.id);
    const out = await bridge().editRoutine(id, r.id, { paused });
    setBusy(undefined);
    setSaid(out.ok ? undefined : { id: r.id, words: out.why });
    setReload((n) => n + 1);
  };
  if (routines === undefined) return <i hidden data-loading />;
  if (routines === "waiting") return <p className="routines__note" data-waiting>{windowText("moss.bots.waitingForTheEngineSRoutines")}</p>;
  const q = props.query ?? "", rows = routines.filter((r) => q === "" || editing === r.id || r.name.toLowerCase().includes(q) || whenWords(r).toLowerCase().includes(q));
  if (q !== "" && rows.length === 0 && making === 0) return null;
  return <section className="agents" aria-label={windowText("moss.bots.named.routinesFor", { name })}>
    <h3><BotIcon bot={props.bot} mood={props.bot.mood} size={26} surface="page" /><span>{name}</span>
      <button type="button" className="agents__dots" data-routine-new aria-label={windowText("moss.bots.pages.newFor", { name })} title={windowText("moss.bots.pages.newRoutine")} aria-expanded={making !== 0} onClick={() => { setEditing(undefined); setSaid(undefined); setMaking(making === 0 ? ++last.current : 0); }}><MossIcon name="plus" size={20} /></button></h3>
    {making !== 0 ? <RoutineForm key={making} bot={id} name={name} starts={starts} onLook={look} onPlugin={props.onPlugin} onDone={(saved) => {
      if (saved) setRoutines((all) => Array.isArray(all) ? [...all.filter((row) => row.id !== saved.id), saved] : all);
      setMaking((m) => m === making ? 0 : m); setReload((n) => n + 1);
    }} onRefusedLater={(called, why) => setSaid({ id: "", words: windowText("moss.bots.routine.notMade", { name: called, why }) })} /> : null}
    {said?.id === "" ? <p className="agents__note" role="status" data-routine-said>{said.words}</p> : null}
    <ul>{rows.map((r) => {
      const gone = r.state === "duplicate" || r.state === "bot-removed", open = editing === r.id;
      const edit = (): void => { setSaid(undefined); setMaking(0); setEditing((now) => now === r.id ? undefined : r.id); };
      const shut = (): void => setEditing((was) => was === r.id ? undefined : was);
      return <li key={r.id} data-routine={r.id} data-paused={r.paused ? "true" : "false"} data-state={r.state}>
        <div className="agents__row">
          <button type="button" className="agents__open" disabled={gone} aria-description={saidOf(r)} aria-expanded={open} {...(r.once !== true && r.state === "active" && r.nextRunAt !== undefined ? { title: windowText("moss.bots.pages.next", { time: onceAt(r.nextRunAt, r.zone) }) } : {})} onClick={edit}>
            <span className="agents__mark"><MossIcon name={r.state === "paused" && !didntRun(r) ? "pause" : "clock"} size={20} /></span>
            <span className="side__words"><span className="routine__name">{r.name}</span>{/* Its name alone (the owner, 2027-01-01): when it runs and how it stands are in its form, and read out. A line comes only as the answer to a press. */}
              {said?.id === r.id ? <small role="status" data-routine-said>{said.words}</small> : null}</span>
          </button>
          {gone ? null : <button type="button" className="agents__dots" data-routine-edit aria-label={windowText("moss.bots.pages.editName", { name: r.name })} title={windowText("moss.bots.edit")} aria-expanded={open} onClick={edit}><MossIcon name="edit" size={20} /></button>}
        </div>
        {open ? <RoutineForm bot={id} name={name} routine={r} busy={busy === r.id} starts={starts} onLook={look} onPlugin={props.onPlugin}
          {...(r.state === "active" ? { onRun: () => { shut(); void run(r); } } : {})}
          /* (One whose only time passed without a run has nothing to resume: another time starts it.) */
          {...(didntRun(r) ? {} : { onPause: (paused: boolean) => { shut(); void pause(r, paused); } })}
          onGone={() => { setRoutines((all) => Array.isArray(all) ? all.filter((x) => x.id !== r.id) : all); shut(); setReload((n) => n + 1); }}
          onDone={(saved) => {
            // It can be opened again before the list is there: what the engine answered stands in it meanwhile.
            if (saved) setRoutines((all) => Array.isArray(all) ? all.map((row) => row.id === saved.id ? { ...saved, ...(row.on === undefined ? {} : { on: row.on }) } : row) : all);
            shut(); setSaid(saved ? { id: r.id, words: windowText("moss.bots.dynamic.saved") } : undefined); setReload((n) => n + 1);
          }} onRefusedLater={(_, why) => setSaid({ id: r.id, words: why })} /> : null}
      </li>;
    })}</ul>
  </section>;
}

/** When it runs: at a time on some days, every so often, once, or, for what these can't say, as the engine's own line. */
function WhenField({ spec, onSpec }: { spec: string; onSpec: (spec: string) => void }) {
  const [when, setWhen] = useState<When>(() => whenOf(spec));
  /** "Every N" as it is being typed: the field may be empty on the way to another number, and nothing is saved meanwhile. */
  const [count, setCount] = useState<string>();
  const set = (w: When): void => { setCount(undefined); setWhen(w); onSpec(specOf(w)); };
  const pick = (form: string): void => set(form === when.form ? when
    : form === "at" ? { form, hour: 9, minute: 0, days: [0, 1, 2, 3, 4, 5, 6] } : form === "every" ? { form, count: 1, unit: "h" } : form === "once" ? { form, day: tomorrow(), hour: 9, minute: 0 } : { form: "written", line: specOf(when) });
  return <div className="routine__when-field" role="group" aria-label={windowText("moss.bots.pages.whenRuns")}>
    <span>{windowText("moss.bots.pages.when")}</span>
    <div className="routine__when-row">
      <select data-routine-often aria-label={windowText("moss.bots.pages.frequency")} value={when.form} onChange={(e) => pick(e.target.value)}>
        <option value="at">{windowText("moss.bots.pages.atTime")}</option><option value="every">{windowText("moss.bots.pages.every")}</option><option value="once">{windowText("moss.bots.named.once")}</option><option value="written">{windowText("moss.bots.pages.written")}</option>
      </select>
      {when.form === "at" || when.form === "once" ? <input type="time" data-routine-time aria-label={windowText("moss.bots.pages.time")} value={clockOf(when)} onChange={(e) => { const [h, m] = e.target.value.split(":").map(Number); if (h !== undefined && m !== undefined && !Number.isNaN(h + m)) set({ ...when, hour: h, minute: m }); }} />
        : when.form === "every" ? <><input type="number" data-routine-count aria-label={windowText("moss.bots.pages.amount")} min={1} max={999} value={count ?? when.count} onChange={(e) => { const n = Math.floor(Number(e.target.value)); if (n >= 1 && n <= 999) set({ ...when, count: n }); else { setCount(e.target.value); onSpec(""); } }} />
          <select data-routine-unit aria-label={windowText("moss.bots.pages.unit")} value={when.unit} onChange={(e) => set({ ...when, unit: e.target.value as "m" | "h" | "d" })}><option value="m">{windowText("moss.bots.pages.minutes")}</option><option value="h">{windowText("moss.bots.pages.hours")}</option><option value="d">{windowText("moss.bots.pages.days")}</option></select></>
        : <input data-routine-schedule aria-label={windowText("moss.bots.schedule")} value={when.line} maxLength={200} placeholder={windowText("moss.bots.every6h0815Or")} onChange={(e) => set({ form: "written", line: e.target.value })} />}
    </div>
    {when.form === "once" ? <input type="date" data-routine-day aria-label={windowText("moss.bots.pages.day")} value={when.day} onChange={(e) => set({ ...when, day: e.target.value })} /> : null}
    {when.form === "at" ? <div className="routine__days">{WEEK.map((d) => <button key={d} type="button" aria-pressed={when.days.includes(d)} aria-label={dayName(d, "long")} title={dayName(d, "long")}
      onClick={() => set({ ...when, days: when.days.includes(d) ? when.days.filter((x) => x !== d) : [...when.days, d].sort() })}>{dayName(d, "narrow")}</button>)}</div> : null}
  </div>;
}

/** What stands in a trigger's fields: a person's or a channel's name where the value is an id. */
const triggerShown = (t: RoutineTrigger | undefined): Record<string, string> => ({ ...t?.fields, ...t?.names });

// The phone forms translate the labels the manifest gives them. Unknown plugins keep their own words.
const triggerKeys = new Map<string, keyof typeof en.strings>();
for (const key of Object.keys(en.strings) as (keyof typeof en.strings)[]) {
  const value = en.strings[key];
  if (key.startsWith("moss.bots.trigger.") && typeof value === "string") triggerKeys.set(value, key);
}
function triggerWords(words: string): string {
  const key = triggerKeys.get(words);
  return key === undefined ? words : windowText(key);
}
const triggerTitle = (trigger: Pick<RoutineTrigger, "type" | "title">) => trigger.type === "webhook" ? windowText("moss.bots.pages.webAddress") : triggerWords(trigger.title);

/** What can start the bot's routines beside a time, read while a form is open, and again with `again`: a service may have been connected meanwhile. What can't be
 *  read leaves what was read before; with nothing read, a time is all there is. */
function useStarts(bot: string, open: boolean, again: string): readonly RoutineStart[] {
  const [read, setRead] = useState<{ bot: string; starts: readonly RoutineStart[] }>();
  useEffect(() => {
    if (!open) return;
    let live = true;
    void bridge().routineStarts(bot).then((starts) => { if (live && starts !== undefined) setRead({ bot, starts }); });
    return () => { live = false; };
  }, [bot, open, again]);
  return read?.bot === bot ? read.starts : NO_STARTS;
}
const NO_STARTS: readonly RoutineStart[] = [];
const CONNECT_LOOK_MS = 3_000;

/** What starts it where a plugin's trigger does: its fields, as the plugin describes them. */
function TriggerField({ trigger, values, onChange, fresh, checking }: { trigger: RoutineTrigger; values: Record<string, string>; onChange: (values: Record<string, string>) => void; fresh: boolean; checking: boolean }) {
  return <fieldset className="routine__trigger" data-routine-trigger={trigger.type} disabled={checking}>
    <legend hidden={fresh}>{triggerTitle(trigger)}</legend>
    {trigger.form.map((f) => f.only !== undefined ? <div key={f.key} className="routine__switch"><span>{triggerWords(f.title)}</span>
      <label className="ma2-switch"><input type="checkbox" role="switch" data-routine-field={f.key} aria-label={triggerWords(f.title)} checked={values[f.key] === f.only} onChange={(e) => onChange({ ...values, [f.key]: e.target.checked ? f.only! : "" })} /><span aria-hidden="true" /></label></div>
      : <label key={f.key}>{triggerWords(f.title)}<input data-routine-field={f.key} value={values[f.key] ?? ""} required={f.required === true} maxLength={f.max ?? 4096} autoCapitalize="none" spellCheck={false} {...(f.example === undefined ? {} : { placeholder: windowText("moss.bots.pages.example", { example: f.example }) })}
      onChange={(e) => onChange({ ...values, [f.key]: e.target.value })} /></label>)}
    {checking ? <small role="status" className="routine__note">{windowText("moss.bots.routine.checking")}</small>
      : trigger.note === undefined ? null : <small className="routine__note" data-routine-note>{triggerWords(trigger.note)}</small>}
  </fieldset>;
}

/** Where a service calls to start it: to be copied, not changed. With its key it goes from the engine to the clipboard, and never through here. Without an address: why. */
function AddressField({ bot, id, webhook }: { bot: string; id: string; webhook: { url?: string; keyGiven?: true } }) {
  const { url } = webhook, copyWithKey = bridge().copyRoutineAddress;
  const [copied, setCopied] = useState<"address" | "key" | undefined>(undefined);
  /** Its key was given already: another one ends it, so that is asked first. */
  const [given, setGiven] = useState(webhook.keyGiven === true), [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false), [why, setWhy] = useState<string | undefined>(undefined);
  const withKey = async (again: boolean): Promise<void> => {
    setBusy(true); setAsking(false); setCopied(undefined); setWhy(undefined);
    const out = await copyWithKey!(bot, id, again);
    setBusy(false);
    if (out.ok) { setGiven(true); setCopied("key"); } else setWhy(out.why);
  };
  return <fieldset className="routine__trigger" data-routine-webhook>
    <legend>{windowText("moss.bots.pages.webAddress")}</legend>
    {url === undefined ? <small>{windowText("moss.bots.pages.webAddressNone")}</small> : <>
      <code className="routine__address" data-routine-address>{url}</code>
      {asking ? <span className="routine__address-keys" role="group" aria-label={windowText("moss.bots.pages.keyEnds")}>
        <span className="routine__ask">{windowText("moss.bots.pages.keyEnds")}</span>
        <button type="button" className="text-button" data-routine-key-yes onClick={() => void withKey(true)}>{windowText("moss.bots.copy")}</button>
        <button type="button" className="text-button" data-routine-key-no autoFocus onClick={() => setAsking(false)}>{windowText("moss.bots.cancel")}</button>
      </span> : <span className="routine__address-keys">
        <button type="button" className="text-button" data-routine-address-copy onClick={() => void copyText(url).then((ok) => { setCopied(ok ? "address" : undefined); setWhy(ok ? undefined : windowText("moss.bots.notCopied")); })}>{windowText(copied === "address" ? "moss.bots.pages.copied" : "moss.bots.copy")}</button>
        {copyWithKey === undefined ? null : <button type="button" className="text-button" data-routine-key-copy disabled={busy} onClick={() => { if (given) setAsking(true); else void withKey(false); }}>{windowText(copied === "key" ? "moss.bots.pages.copied" : "moss.bots.pages.copyWithKey")}</button>}
      </span>}
      <small>{windowText("moss.bots.pages.webAddressSays")}</small>
      {why === undefined ? null : <small role="status" data-routine-key-said>{why}</small>}</>}
  </fieldset>;
}

const NEW_ROUTINE: RoutineRow = { id: "", name: "", schedule: "", scheduleSpec: "0 9 * * *", paused: false, state: "active", thread: "fork" };

/** Where a run goes, each with what it means in a line. */
const THREADS: { id: RoutineThread; title: string; says(name: string): string }[] = [
  { id: "main", get title() { return windowText("moss.bots.pages.threadMain"); }, says: (name) => windowText("moss.bots.pages.threadMainSays", { name }) },
  { id: "fork", get title() { return windowText("moss.bots.pages.threadFork"); }, says: (name) => windowText("moss.bots.pages.threadForkSays", { name }) },
  { id: "new", get title() { return windowText("moss.bots.pages.threadNew"); }, says: (name) => windowText("moss.bots.pages.threadNewSays", { name }) },
];

/** Edits a routine, or makes one where none is given: its name, when it runs, what it does and where, as its file has them now (`routine.get`), so a
 *  save never writes over words the person couldn't see. Only what changed is sent. */
function RoutineForm(props: { bot: string; /** The bot's name. */ name: string; routine?: RoutineRow; /** What can start one beside a time. */ starts: readonly RoutineStart[]; /** Reads them again. */ onLook: () => void; onPlugin?: (id: string) => void; busy?: boolean; /** Runs it now; none where it can't run. */ onRun?: () => void; onPause?: (paused: boolean) => void; onDone: (saved?: RoutineRow) => void; /** The engine refused it after the form was closed. */ onRefusedLater: (name: string, why: string) => void; onGone?: () => void }) {
  const r = props.routine ?? NEW_ROUTINE, fresh = props.routine === undefined;
  const [name, setName] = useState(r.name);
  const [schedule, setSchedule] = useState(scheduleShown(r.scheduleSpec ?? "", r.zone));
  const [instructions, setInstructions] = useState<string | undefined>(fresh ? "" : undefined);
  const [loaded, setLoaded] = useState<string | undefined>(undefined);
  const [stored, setTrigger] = useState<RoutineTrigger>();
  const [kind, setKind] = useState("schedule");
  const [drafts, setDrafts] = useState(new Map<string, Record<string, string>>());
  const start = fresh ? props.starts.find((t) => t.type === kind) : undefined;
  const trigger: RoutineTrigger | undefined = fresh ? start && { ...start, fields: {} } : stored;
  const values = trigger ? drafts.get(trigger.type) ?? triggerShown(trigger) : {};
  // (A routine that is there already can have its name and its words changed while its service isn't connected.)
  const unconnected = fresh ? start?.connect : props.starts.find((t) => t.type === r.trigger)?.connect;
  // (They are those where the bot runs: another environment's routine is no matter of theirs.)
  const connect = fresh || unconnected?.on === r.on ? unconnected : undefined;
  // Connecting ends outside the form: in Settings, on a card, in macOS's own question or in a browser.
  const waits = connect !== undefined, { onLook } = props;
  useEffect(() => { if (!waits) return; const t = setInterval(onLook, CONNECT_LOOK_MS); return () => clearInterval(t); }, [waits, onLook]);
  const connectIt = async (to: { plugin: string; card?: true }): Promise<void> => {
    if (to.card !== true) return props.onPlugin!(`plugin:${to.plugin}.`);
    setWhy(undefined);
    const out = await bridge().connectPart(to.plugin);
    if (!out.ok && open.current) setWhy(out.why);
  };
  const missing = fresh && kind !== "schedule" && trigger === undefined;
  const [webhook, setWebhook] = useState<{ url?: string; keyGiven?: true } | undefined>(undefined);
  const [why, setWhy] = useState<string | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  /** The plugin looks whether what starts it can work. */
  const [checking, setChecking] = useState(false);
  const open = useRef(true);
  useEffect(() => { open.current = true; return () => { open.current = false; }; }, []);
  const refused = (words: string): void => { if (open.current) setWhy(words); else props.onRefusedLater(name.trim(), words); };
  /** Asked once more before it goes. */
  const [going, setGoing] = useState(false);
  const remove = async (): Promise<void> => {
    setSaving(true);
    const out = await bridge().removeRoutine!(props.bot, r.id);
    setSaving(false);
    setGoing(false);
    if (out.ok) props.onGone!(); else setWhy(out.why);
  };
  const [thread, setThread] = useState<RoutineThread>(r.thread);
  useEffect(() => {
    if (fresh) return;
    let live = true;
    void bridge().routineInstructions(props.bot, r.id).then((got) => {
      if (!live) return;
      if ("text" in got) { setInstructions(got.text.trimEnd()); setLoaded(got.text.trimEnd()); setTrigger(got.trigger); setWebhook(got.webhook); } else setWhy(got.why);
    });
    return () => { live = false; };
  }, [props.bot, r.id, fresh]);
  const whole = !missing && !(fresh && connect) && name.trim() !== "" && instructions !== undefined && instructions.trim() !== "" && (trigger !== undefined || schedule.trim() !== "" || (!fresh && r.scheduleSpec === undefined))
    && (trigger?.form.every((f) => f.required !== true || (values[f.key] ?? "").trim() !== "") ?? true);
  /** What the person changed. */
  const patchOf = (): RoutineEdit => {
    const patch: RoutineEdit = {};
    if (name.trim() !== "" && name.trim() !== r.name) patch.name = name.trim();
    if (schedule.trim() !== "" && schedule.trim() !== scheduleShown(r.scheduleSpec ?? "", r.zone)) patch.schedule = scheduleSent(schedule, r.once ? r.zone : undefined);
    if (instructions !== undefined && instructions.trim() !== "" && instructions.trim() !== (loaded ?? "").trim()) patch.instructions = instructions.trim();
    if (thread !== r.thread) patch.thread = thread;
    const shown = triggerShown(trigger), changed = trigger?.form.filter((f) => (values[f.key] ?? "").trim() !== (shown[f.key] ?? "").trim()).map((f) => [f.key, (values[f.key] ?? "").trim()]) ?? [];
    if (changed.length > 0) patch.trigger = { type: trigger!.type, fields: Object.fromEntries(changed) as Record<string, string> };
    return patch;
  };
  // Run now and Pause wait while something changed isn't saved: they would lose it.
  const held = props.busy === true || saving || (loaded !== undefined && Object.keys(patchOf()).length > 0);
  const save = async (): Promise<void> => {
    if (!whole || saving) return;
    setWhy(undefined);
    if (fresh) {
      setSaving(true); setChecking(trigger !== undefined);
      const starts = trigger === undefined ? { schedule: schedule.trim() } : {
        trigger: { type: trigger.type, fields: Object.fromEntries(trigger.form.flatMap(({ key }) => {
          const value = values[key]?.trim();
          return value ? [[key, value]] : [];
        })) },
      };
      const out = await bridge().createRoutine(props.bot, { name: name.trim(), instructions: instructions!.trim(), thread, ...starts });
      setSaving(false); setChecking(false);
      if (out.ok) props.onDone(out.routine); else refused(out.why);
      return;
    }
    const patch = patchOf();
    if (Object.keys(patch).length === 0) { props.onDone(); return; }
    setSaving(true); setChecking(patch.trigger !== undefined);
    const out = await bridge().editRoutine(props.bot, r.id, patch);
    setSaving(false); setChecking(false);
    if (out.ok) props.onDone(out.routine);
    else refused(out.why);
  };
  return (
    <form className="routine__form" data-routine-form onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <label>{windowText("moss.bots.name")}<input data-routine-name {...unsaved(name !== r.name)} autoFocus={fresh} value={name} maxLength={200} onChange={(e) => setName(e.target.value)} /></label>
      {/* Where it runs when that is another environment, and why it is paused or didn't run. */}
      {r.on !== undefined || r.pausedWhy !== undefined ? <small className="routine__note" data-routine-why>{[r.on === undefined ? "" : windowText("moss.bots.pages.onEnvironment", { on: r.on }), r.pausedWhy ?? ""].filter(Boolean).join(" · ")}</small> : null}
      {fresh && (props.starts.length > 0 || missing) ? <label>{windowText("moss.bots.routine.starts")}
        <select data-routine-start disabled={saving} value={kind} onChange={e => { setKind(e.target.value); setWhy(undefined); }}>
          <option value="schedule">{windowText("moss.bots.schedule")}</option>
          {props.starts.map(t => <option key={t.type} value={t.type}>{triggerTitle(t)}</option>)}
          {missing && <option value={kind} disabled>{windowText("moss.bots.routine.unavailable")}</option>}
        </select>
      </label> : null}
      {(fresh ? kind === "schedule" : r.scheduleSpec !== undefined) && <WhenField spec={schedule} onSpec={setSchedule} />}
      {connect ? <div className="routine__note routine__connect" data-routine-connect><span>{connect.on === undefined ? windowText("moss.bots.routine.needs", { name: connect.name }) : windowText("moss.bots.routine.needsOn", { name: connect.name, on: connect.on })}</span>
        {/* (Settings here connects what is here.) */}
        {(connect.card === true || props.onPlugin) && connect.on === undefined && <button className="text-button" type="button" onClick={() => void connectIt(connect)}>{windowText("moss.bots.routine.connect")}</button>}
      </div> : null}
      {trigger === undefined || (fresh && connect) ? null : trigger.type === "webhook" ? <small className="routine__note">{windowText("moss.bots.routine.addressAfter")}</small>
        : <TriggerField trigger={trigger} values={values} fresh={fresh} checking={checking} onChange={fields => {
          setDrafts(previous => new Map(previous).set(trigger.type, fields));
          setWhy(undefined);
        }} />}
      {webhook !== undefined ? <AddressField bot={props.bot} id={r.id} webhook={webhook} /> : null}
      {/* Another time is one in the person's own zone. */}
      {r.zone !== undefined && r.zone !== Intl.DateTimeFormat().resolvedOptions().timeZone && !schedule.startsWith("every ") && ((r.once && schedule.startsWith("at ")) || schedule === scheduleShown(r.scheduleSpec ?? "", r.zone)) ? <small className="routine__zone" data-routine-zone>{windowText("moss.bots.pages.zoneTime", { zone: zoneName(r.zone) })}</small> : null}
      <label>{windowText("moss.bots.whatItDoes")}
        {instructions === undefined ? <span className="muted">{why === undefined ? windowText("moss.bots.reading") : ""}</span>
          : <textarea data-routine-instructions {...unsaved(instructions !== (loaded ?? ""))} rows={4} value={instructions} onChange={(e) => setInstructions(e.target.value)} />}
      </label>
      <fieldset className="routine__thread" data-routine-thread>
        <legend>{windowText("moss.bots.pages.thread")}</legend>
        {THREADS.map((t) => <label key={t.id}><input type="radio" name={`thread-${r.id}`} value={t.id} checked={thread === t.id} onChange={() => setThread(t.id)} />
          <span><b>{t.title}</b><small>{t.says(props.name)}</small></span></label>)}
      </fieldset>
      {why !== undefined ? <span className="routine__said" role="status" data-routine-said>{why}</span> : null}
      {props.onPause !== undefined ? <span className="routine__now">
        {props.onRun !== undefined ? <button type="button" data-routine-run disabled={held} onClick={props.onRun}><MossIcon name="play" size={16} />{windowText("moss.bots.runNow")}</button> : null}
        {r.state === "paused" ? <button type="button" data-routine-resume disabled={held} onClick={() => props.onPause!(false)}><MossIcon name="play" size={16} />{windowText("moss.bots.resume")}</button>
          : <button type="button" data-routine-pause disabled={held} onClick={() => props.onPause!(true)}><MossIcon name="pause" size={16} />{windowText("moss.bots.pause")}</button>}
      </span> : null}
      {going ? (
        <span className="routine__actions" role="group" aria-label={windowText("moss.bots.named.removeAsk", { name: r.name })}>
          <span className="routine__ask">{windowText("moss.bots.removeItForGood")}</span>
          <button type="button" className="text-button" data-routine-remove-yes disabled={saving} onClick={() => void remove()}>{windowText("moss.bots.remove")}</button>
          <button type="button" className="text-button" data-routine-keep autoFocus onClick={() => setGoing(false)}>{windowText("moss.bots.keep")}</button>
        </span>
      ) : <span className="routine__actions">
        <button type="submit" className="text-button" data-routine-save disabled={saving || !whole}>{fresh ? windowText("moss.bots.pages.create") : windowText("moss.bots.save")}</button>
        <button type="button" className="text-button" data-routine-cancel onClick={() => props.onDone()}>{windowText("moss.bots.cancel")}</button>
        {props.onGone !== undefined && bridge().removeRoutine !== undefined ? <button type="button" className="text-button routine__remove" data-routine-remove disabled={saving} onClick={() => setGoing(true)}>{windowText("moss.bots.remove")}</button> : null}
      </span>}
    </form>
  );
}

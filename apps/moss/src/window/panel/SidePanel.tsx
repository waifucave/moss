import { scheduleWords as routineInterval } from "@waifucave/moss-plugin-sdk/ui";
import { windowLanguage } from "@waifucave/moss-plugin-sdk/ui";
import { windowText } from "../window-text";
// The screen is a tool's live picture (§3.6): inert pixels, an <img> fed with the frames main checked (a data URL of a
// png, jpeg or webp), with the publisher's name beside it. Nothing in it takes a pointer, a key or the focus: no button,
// link, field or tabindex, and the image itself ignores the pointer; a click or a scroll on it is only told to main, which
// says it reached nothing (watch only) and sends nothing on. Where the screen is a bot's browser tab and main serves the
// take-over port, the person can take it over (`TakeOverScreen.tsx`, the owner's ruling of 2026-12-10): their input goes to the
// tab, which holds it, and "Give back" returns it. Every other picture stays watch only (a tool's screen, item 106).
import { dragOf } from "../drags";
import { UltraThinMaterial } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useRef, useState } from "react";
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { PanelTabRow } from "../../../../../plugins/moss/plugins/shell/client/PanelTabRow";
import { PanelOptions } from "../../../../../plugins/moss/plugins/shell/client/PanelOptions";
import { PanelHost } from "../../../../../plugins/moss/plugins/shell/client/PanelHost";
import * as T from "../../../../../plugins/moss/plugins/shell/client/panel-tabs";
import { IconFolder, IconGlobe, IconScreen, IconClock, IconMemory, documentIcon } from "../../../../../plugins/moss/plugins/shell/client/icons";
import { Memory } from "../bots/BotPanel";
import type { Attachment, BotHomeView } from "../../shared/view";
import { bridge, shortTime } from "../bridge";
import { modelRowText, type BotRow, type ModelRow, type PictureRow, type RoutineEdit, type RoutineRow } from "../../shared/view";
import { TakeOverScreen } from "./TakeOverScreen";
import { HostSlot } from "./EnvironmentScreen";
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

export function SidePanel(props: { environment?: EnvironmentTab; bot: BotRow; kept?: Map<string, T.PanelTabs>; files?: readonly Attachment[]; blocked?: boolean; onClose: () => void; onSettings?: () => void; /** Changes when the window's cards do: an OK pressed changes a routine's state. */ cardsKey?: string; /** Changes when the routines are to be read again (the bot panel over it closed, or a routine changed elsewhere). */ readAgain?: number; }) {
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
  const picture = model.front === "screen" ? available[0] : available.find(p => pageKey(p) === model.front);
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
  const screen = (
      <section className="screen ma2-screen" data-picture={picture?.id ?? "none"} aria-label={(port !== undefined && tab !== undefined ? windowText("moss.bots.named.screenOf", { name }) : windowText("moss.bots.named.viewScreen", { name }))}>
        {picture !== undefined ? (
          <>
            {port !== undefined && tab !== undefined ? (
              <TakeOverScreen port={port} picture={picture} tab={tab} frame={frame} name={name} />
            ) : (
              <div
                className="screen__view" role="img" aria-label={windowText("moss.bots.named.screenPublisher", { name, publisher: picture.publisherName ?? picture.publisher })} style={{ aspectRatio: `${picture.width} / ${picture.height}` }}
                data-watch-only onPointerDown={() => bridge().pictureInput("pointer")} onWheel={() => bridge().pictureInput("wheel")}
              >
                {frame !== undefined ? <img src={frame} alt="" draggable={false} /> : <span className="screen__wait">{windowText("moss.bots.connecting")}</span>}
                <span className="screen__live" aria-hidden="true">{windowText("moss.bots.live")}</span>
              </div>
            )}
            <p className="screen__from" data-publisher={picture.publisher}>
              <span>{windowText("moss.bots.fromNbsp")}</span>
              <span className="ma2-publisher">{picture.publisherName ?? picture.publisher}</span>
              {picture.screen ? <span> {windowText("moss.bots.yourScreenMOSSSOwnWindowsBlacked")}</span> : null}
              {port !== undefined && tab !== undefined ? <span className="ma2-watch"> {windowText("moss.bots.youCanTakeItOver")}</span> : <span className="ma2-watch"> {windowText("moss.bots.watchOnly")}</span>}
            </p>
          </>
        ) : (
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
    { id: "bot-files", title: windowText("moss.bots.files"), icon: <IconFolder /> },
    { id: "memory", title: windowText("moss.bots.memory"), icon: <IconMemory /> },
    ...(props.environment !== undefined ? [{ id: ENVIRONMENT_SCREEN, title: windowText("moss.bots.screen"), icon: <IconScreen /> }] : []),
    ...available.map(p => ({ id: pageKey(p), title: titles[p.id] ?? p.publisherName ?? p.publisher, icon: <IconGlobe /> })),
    ...files.map(f => ({ id: fileKey(f), title: f.name, icon: documentIcon(f.name) })),
  ];
  const look = (t: T.PanelTab) => {
    const type = types.find(o => o.id === t.kind);
    return { title: type?.title ?? windowText("moss.bots.file"), icon: type?.icon };
  };
  const views = model.tabs.map(t => {
    const file = files.find(f => fileKey(f) === t.kind);
    const content = t.kind === "screen" || t.kind.startsWith("picture-") ? (t.id === model.front ? screen : null)
      : t.kind === ENVIRONMENT_SCREEN ? (props.environment !== undefined && <HostSlot host={props.environment.host} />)
      : t.kind === "routines" ? <Routines front={model.front === t.id} bot={props.bot} {...(props.cardsKey !== undefined ? { cardsKey: props.cardsKey } : {})} {...(props.readAgain !== undefined ? { readAgain: props.readAgain } : {})} />
      : t.kind === "memory" ? <Memory bot={id} name={name} />
      : t.kind === "bot-files" ? <section className="panel-files">
          <BotHome bot={id} />
          {files.length > 0 && <><h3>{windowText("moss.bots.filesFromReplies")}</h3>{files.map(f => <button key={fileKey(f)} type="button" onClick={() => choose(fileKey(f))}>{documentIcon(f.name)}<bdi>{f.name}</bdi></button>)}</>}
        </section>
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

export function BotHome({ bot, title = "Home", onFile }: { bot: string; /** Its name while the folder itself is shown. */ title?: string; /** Takes a file that is pressed; without it the file shows here. */ onFile?: (path: string) => void }) {
  const [path, setPath] = useState("");
  const [revision, setRevision] = useState(0);
  const [view, setView] = useState<BotHomeView>();
  useEffect(() => {
    let live = true;
    setView(undefined);
    void bridge().botHome(bot, path).then(
      result => { if (live) setView(result); },
      () => { if (live) setView({ why: windowText("moss.bots.dynamic.filesMissing") }); },
    );
    return () => { live = false; };
  }, [bot, path, revision]);
  return <section data-bot-home="">
    <header>
      {path && <button type="button" onClick={() => setPath(path.split("/").slice(0, -1).join("/"))}>{windowText("moss.bots.back")}</button>}
      <h3><bdi>{path || title}</bdi></h3>
      <button type="button" onClick={() => setRevision(n => n + 1)}>{windowText("moss.bots.refresh")}</button>
    </header>
    {!view ? <p role="status">{windowText("moss.bots.loading")}</p>
      : "why" in view ? <p role="status">{view.why}</p>
      : "text" in view ? <pre className="ma2-memory__text">{view.text}</pre>
      : !view.entries.length ? <p className="muted">{windowText("moss.bots.thisFolderIsEmpty")}</p>
      : view.entries.map(({ name, folder }) =>
        <button key={name} type="button" data-home-entry={name} {...(folder ? {} : dragOf({ bot, name, kind: "file", path: path ? path + "/" + name : name }))} onClick={() => { const to = path ? path + "/" + name : name; if (folder || onFile === undefined) setPath(to); else onFile(to); }}>
          {folder ? <IconFolder /> : documentIcon(name)}<bdi>{name}</bdi>
        </button>)}
  </section>;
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

/** When a routine that runs once does: the day of the week for the days ahead, else the date. */
const onceAt = (at: number): string => (at - Date.now() < 6 * 86_400_000 ? shortTime(at) : new Date(at).toLocaleString(windowLanguage(), { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }));
const two = (n: number): string => String(n).padStart(2, "0");
/** Its moment as a person writes it, by this computer's clock, and back to the moment itself; any other schedule stays as it is. */
export const scheduleShown = (spec: string): string => {
  const at = /^at (\S+Z)$/.exec(spec), d = at === null ? undefined : new Date(at[1]!);
  return d === undefined || Number.isNaN(d.getTime()) ? spec : `at ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
};
export const scheduleSent = (shown: string): string => {
  const at = /^at (\d{4}-\d\d-\d\d) (\d\d:\d\d)$/.exec(shown.trim()), d = at === null ? undefined : new Date(`${at[1]}T${at[2]}`);
  return d === undefined || Number.isNaN(d.getTime()) ? shown.trim() : `at ${d.toISOString()}`;
};


/** A schedule in words ("Every 12 hours", "Weekdays at 7:00 AM"), as the phones say it; a line of any other form stays as it is written. */
export const scheduleWords = (spec: string): string => {
  const every = /^every\s+([1-9]\d{0,4})([mhd])$/.exec(spec.trim());
  if (every !== null) return routineInterval("every " + every[1] + every[2]);
  const cron = /^(\d{1,2}) (\d{1,2}) \* \* (\*|1-5|[0-7](?:,[0-7])*)$/.exec(spec.trim());
  if (cron === null || Number(cron[1]) > 59 || Number(cron[2]) > 23) return spec;
  const days = [...new Set(cron[3]!.split(",").map((d) => Number(d) % 7))].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
  const which = cron[3] === "*" ? windowText("moss.bots.dynamic.daily") : cron[3] === "1-5" ? windowText("moss.bots.dynamic.weekdays") : days.join() === "6,0" ? windowText("moss.bots.dynamic.weekends")
    : days.map((d) => new Date(2001, 0, 7 + d).toLocaleDateString(windowLanguage(), { weekday: "short" })).join(", ");
  return windowText("moss.bots.weeklyTime", { days: which, time: new Date(2001, 0, 1, Number(cron[2]), Number(cron[1])).toLocaleTimeString(windowLanguage(), { hour: "numeric", minute: "2-digit" }) });
};

/** The bot's routines, each usable: run now, pause or resume, edit, remove. A change is the person's own press (main checks it);
 *  the engine's why shows beside the routine when it refuses. */
export function Routines(props: { front: boolean; bot: BotRow; cardsKey?: string; readAgain?: number }) {
  const [routines, setRoutines] = useState<RoutineRow[] | "waiting" | undefined>(undefined);
  const [away, setAway] = useState<string[]>([]);
  const [said, setSaid] = useState<{ id: string; words: string } | undefined>(undefined);
  const [editing, setEditing] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [reload, setReload] = useState(0);
  const id = props.bot.id;
  useEffect(() => { setRoutines(undefined); setEditing(undefined); setSaid(undefined); }, [id]);
  useEffect(() => {
    let live = true;
    void bridge().routines(id).then((r) => { if (!live) return; setRoutines("waiting" in r ? "waiting" : r.rows); setAway("waiting" in r ? [] : r.away); });
    return () => { live = false; };
  }, [id, reload, props.cardsKey, props.readAgain, props.front]);
  // Back in the window (a routine file edited elsewhere meanwhile): read again.
  useEffect(() => {
    const again = (): void => setReload((n) => n + 1);
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, []);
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
  return (
    <section className="routines" aria-label={windowText("moss.bots.named.routinesFor", { name })}>
      <h3>{windowText("moss.bots.routines")}</h3>
      {routines === "waiting" ? <p className="routines__note">{windowText("moss.bots.waitingForTheEngineSRoutines")}</p> : null}
      {Array.isArray(routines) && routines.length === 0 ? <p className="side__none">{windowText("moss.bots.ask")} {name} {windowText("moss.bots.toMakeOne")}</p> : null}
      <ul>
        {Array.isArray(routines) ? routines.map((r) => (
          <li key={r.id} className={`routine${r.paused ? " is-paused" : ""}`} data-routine={r.id} data-paused={r.paused ? "true" : "false"} data-state={r.state}>
            <span className="routine__name">{r.name}</span>
            <span className="routine__when">{r.once === true ? (r.nextRunAt === undefined ? windowText("moss.bots.named.once") : windowText("moss.bots.named.onceAt", { time: onceAt(r.nextRunAt) })) : r.schedule === r.scheduleSpec ? scheduleWords(r.schedule) : r.schedule}{r.waitsForInternet === true ? windowText("moss.bots.waitingForTheInternet") : r.once !== true && r.state === "active" && r.nextRunAt !== undefined ? windowText("moss.bots.named.nextTime", { time: shortTime(r.nextRunAt) }) : ""}{r.on === undefined ? "" : windowText("moss.bots.named.runsOn", { on: r.on })}</span>
            <span className={`chip${r.paused ? " chip--paused" : " chip--on"}`}>{STATE_WORDS[r.state]}</span>
            {r.own !== undefined ? <span className="routine__why" data-routine-own>{name}{windowText("moss.bots.sIdea")} {r.own}{r.lately === undefined ? "" : windowText("moss.bots.named.runsBrought", { brought: r.lately.brought, runs: r.lately.runs })}</span> : null}
            {r.pausedWhy !== undefined ? <span className="routine__why">{r.pausedWhy}</span> : null}
            {editing === r.id ? (
              <RoutineForm bot={id} routine={r} onGone={() => {
                setRoutines((rows) => (Array.isArray(rows) ? rows.filter((x) => x.id !== r.id) : rows));
                setEditing((was) => (was === r.id ? undefined : was));
                setReload((n) => n + 1);
              }} onDone={(saved) => {
                // Edit can reopen before the follow-up list arrives. Seed it from
                // the engine's save response so the old model cannot come back.
                if (saved) setRoutines((rows) => Array.isArray(rows) ? rows.map((row) => row.id === saved.id ? { ...saved, ...(row.on === undefined ? {} : { on: row.on }) } : row) : rows);
                setEditing((was) => (was === r.id ? undefined : was));
                setSaid(saved ? { id: r.id, words: windowText("moss.bots.dynamic.saved") } : undefined);
                setReload((n) => n + 1);
              }} />
            ) : (
              <span className="routine__actions">
                <button type="button" className="text-button" data-routine-run disabled={r.state !== "active" || busy === r.id} onClick={() => void run(r)}>{windowText("moss.bots.runNow")}</button>
                {r.state === "paused" ? <button type="button" className="text-button" data-routine-resume disabled={busy === r.id} onClick={() => void pause(r, false)}>{windowText("moss.bots.resume")}</button>
                  : r.state === "active" || r.state === "waiting-for-ok" ? <button type="button" className="text-button" data-routine-pause disabled={busy === r.id} onClick={() => void pause(r, true)}>{windowText("moss.bots.pause")}</button> : null}
                <button type="button" className="text-button" data-routine-edit disabled={r.state === "duplicate" || r.state === "bot-removed"} onClick={() => { setSaid(undefined); setEditing(r.id); }}>{windowText("moss.bots.edit")}</button>
              </span>
            )}
            {said?.id === r.id ? <span className="routine__said" role="status" data-routine-said>{said.words}</span> : null}
          </li>
        )) : null}
      </ul>
      {away.map((name) => <p key={name} className="routines__note" role="status" data-routines-away>{name} {windowText("moss.bots.canTBeReachedNowSoIts")}</p>)}
    </section>
  );
}

/** A routine's edit form: its name, its schedule, what it does and the model its runs go on, as its file has them
 *  now (`routine.get`), so a save never writes over words the person couldn't see. Only what changed is sent. The
 *  model rows are the bot settings' own (`BotPanel`'s ModelRows): a base model once, its faster modes as Speed,
 *  and its effort levels when it lists them; no model picked runs on the bot's own model. */
function RoutineForm(props: { bot: string; routine: RoutineRow; onDone: (saved?: RoutineRow) => void; onGone: () => void }) {
  const r = props.routine;
  const [name, setName] = useState(r.name);
  const [schedule, setSchedule] = useState(scheduleShown(r.scheduleSpec ?? ""));
  const [instructions, setInstructions] = useState<string | undefined>(undefined);
  const [loaded, setLoaded] = useState<string | undefined>(undefined);
  const [why, setWhy] = useState<string | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  /** Asked once more before it goes. */
  const [going, setGoing] = useState(false);
  const remove = async (): Promise<void> => {
    setSaving(true);
    const out = await bridge().removeRoutine!(props.bot, r.id);
    setSaving(false);
    setGoing(false);
    if (out.ok) props.onGone(); else setWhy(out.why);
  };
  const [models, setModels] = useState<ModelRow[] | "waiting" | undefined>(undefined);
  const [model, setModel] = useState(r.model ?? "");
  const [effort, setEffort] = useState(r.effort ?? "");
  const [offline, setOffline] = useState<NonNullable<RoutineRow["offline"]> | "">(r.offline ?? "");
  useEffect(() => {
    let live = true;
    void bridge().models().then((m) => { if (live) setModels("waiting" in m ? "waiting" : m); });
    return () => { live = false; };
  }, []);
  const listed = models === undefined || models === "waiting" ? [] : models;
  const baseOf = (id: string): string => listed.find((m) => m.id === id)?.variantOf?.model ?? id;
  const picked = model === "" ? undefined : listed.find((m) => m.id === model);
  const levels = picked?.efforts ?? [];
  const modes = model === "" ? [] : listed.filter((m) => m.variantOf?.model === baseOf(model));
  useEffect(() => {
    let live = true;
    void bridge().routineInstructions(props.bot, r.id).then((got) => {
      if (!live) return;
      if ("text" in got) { setInstructions(got.text.trimEnd()); setLoaded(got.text.trimEnd()); } else setWhy(got.why);
    });
    return () => { live = false; };
  }, [props.bot, r.id]);
  const save = async (): Promise<void> => {
    const patch: RoutineEdit = {};
    if (name.trim() !== "" && name.trim() !== r.name) patch.name = name.trim();
    if (schedule.trim() !== "" && schedule.trim() !== scheduleShown(r.scheduleSpec ?? "")) patch.schedule = scheduleSent(schedule);
    if (instructions !== undefined && instructions.trim() !== "" && instructions.trim() !== (loaded ?? "").trim()) patch.instructions = instructions.trim();
    if (model !== (r.model ?? "")) patch.model = model === "" ? null : model;
    // An effort the picked model doesn't list goes with it, as in the bot's own model rows.
    const finalEffort = effort !== "" && !levels.includes(effort) && models !== undefined && models !== "waiting" ? "" : effort;
    if (finalEffort !== (r.effort ?? "")) patch.effort = finalEffort === "" ? null : finalEffort;
    if (offline !== (r.offline ?? "")) patch.offline = offline === "" ? null : offline;
    if (Object.keys(patch).length === 0) { props.onDone(); return; }
    setSaving(true);
    const out = await bridge().editRoutine(props.bot, r.id, patch);
    setSaving(false);
    if (out.ok) props.onDone(out.routine);
    else setWhy(out.why);
  };
  return (
    <form className="routine__form" data-routine-form onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <label>{windowText("moss.bots.name")}<input data-routine-name value={name} maxLength={200} onChange={(e) => setName(e.target.value)} /></label>
      <label>{windowText("moss.bots.schedule")}<input data-routine-schedule value={schedule} maxLength={200} placeholder={windowText("moss.bots.every6h0815Or")} onChange={(e) => setSchedule(e.target.value)} /></label>
      <label>{windowText("moss.bots.model")}
        <select data-routine-model value={model === "" ? "" : baseOf(model)} onChange={(e) => setModel(e.target.value)}>
          <option value="">{windowText("moss.bots.theBotSOwnModel")}</option>
          {model !== "" && !listed.some((m) => m.id === model) ? <option value={model}>{model}</option> : null}
          {listed.filter((m) => m.variantOf === undefined).map((m) => (
            <option key={m.id} value={m.id}>{modelRowText(m)}</option>
          ))}
        </select>
      </label>
      {modes.length > 0 ? (
        <label>{windowText("moss.bots.speed")}
          <select data-routine-speed value={model} onChange={(e) => setModel(e.target.value)}>
            <option value={baseOf(model)}>{windowText("moss.bots.standard")}</option>
            {modes.map((m) => <option key={m.id} value={m.id}>{m.variantOf!.label}</option>)}
          </select>
        </label>
      ) : null}
      {levels.length > 0 ? (
        <label>{windowText("moss.bots.effort")}
          <select data-routine-effort value={effort} onChange={(e) => setEffort(e.target.value)}>
            <option value="">{picked?.defaultEffort === undefined ? windowText("moss.bots.defaultChoice") : windowText("moss.bots.named.defaultEffort", { defaultEffort: picked.defaultEffort })}</option>
            {effort !== "" && !levels.includes(effort) ? <option value={effort}>{effort}</option> : null}
            {levels.map((l) => <option key={l} value={l}>{l}</option>)}
          </select>
        </label>
      ) : null}
      <label>{windowText("moss.bots.noInternet")}
        <select data-routine-offline value={offline} onChange={(e) => setOffline(e.target.value as typeof offline)}>
          <option value="">{windowText("moss.bots.asInSettings")}</option>
          <option value="wait">{windowText("moss.bots.waitUntilItIsBack")}</option>
          <option value="local">{windowText("moss.bots.runOnTheLocalModel")}</option>
          <option value="skip">{windowText("moss.bots.skipTheRun")}</option>
        </select>
      </label>
      <label>{windowText("moss.bots.whatItDoes")}
        {instructions === undefined ? <span className="muted">{why === undefined ? windowText("moss.bots.reading") : ""}</span>
          : <textarea data-routine-instructions rows={4} value={instructions} onChange={(e) => setInstructions(e.target.value)} />}
      </label>
      {why !== undefined ? <span className="routine__said" role="status" data-routine-said>{why}</span> : null}
      {going ? (
        <span className="routine__actions" role="group" aria-label={windowText("moss.bots.named.removeAsk", { name: r.name })}>
          <span className="routine__ask">{windowText("moss.bots.removeItForGood")}</span>
          <button type="button" className="text-button" data-routine-remove-yes disabled={saving} onClick={() => void remove()}>{windowText("moss.bots.remove")}</button>
          <button type="button" className="text-button" data-routine-keep autoFocus onClick={() => setGoing(false)}>{windowText("moss.bots.keep")}</button>
        </span>
      ) : <span className="routine__actions">
        <button type="submit" className="text-button" data-routine-save disabled={saving || instructions === undefined}>{windowText("moss.bots.save")}</button>
        <button type="button" className="text-button" data-routine-cancel onClick={() => props.onDone()}>{windowText("moss.bots.cancel")}</button>
        {bridge().removeRoutine !== undefined ? <button type="button" className="text-button routine__remove" data-routine-remove disabled={saving} onClick={() => setGoing(true)}>{windowText("moss.bots.remove")}</button> : null}
      </span>}
    </form>
  );
}

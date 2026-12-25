// The screen is a tool's live picture (§3.6): inert pixels, an <img> fed with the frames main checked (a data URL of a
// png, jpeg or webp), with the publisher's name beside it. Nothing in it takes a pointer, a key or the focus: no button,
// link, field or tabindex, and the image itself ignores the pointer; a click or a scroll on it is only told to main, which
// says it reached nothing (watch only) and sends nothing on. Where the screen is a bot's browser tab and main serves the
// take-over port, the person can take it over (`TakeOverScreen.tsx`, the owner's ruling of 2026-12-10): their input goes to the
// tab, which holds it, and "Give back" returns it. Every other picture stays watch only (a tool's screen, item 106).
import { clockOf, dayName, specOf, WEEK, whenOf, type When } from "./when";
import { dragOf } from "../drags";
import { Face } from "../faces/Face";
import { UltraThinMaterial } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { PanelTabRow } from "../../../../../plugins/moss/plugins/shell/client/PanelTabRow";
import { PanelOptions } from "../../../../../plugins/moss/plugins/shell/client/PanelOptions";
import { PanelHost } from "../../../../../plugins/moss/plugins/shell/client/PanelHost";
import * as T from "../../../../../plugins/moss/plugins/shell/client/panel-tabs";
import { IconFolder, IconGlobe, IconScreen, IconClock, IconMemory } from "../../../../../plugins/moss/plugins/shell/client/icons";
import { fileSign } from "../fileSign";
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
      <section className="screen ma2-screen" data-picture={picture?.id ?? "none"} aria-label={`${name}'s screen${port !== undefined && tab !== undefined ? "" : ", watch only"}`}>
        {picture !== undefined ? (
          <>
            {port !== undefined && tab !== undefined ? (
              <TakeOverScreen port={port} picture={picture} tab={tab} frame={frame} name={name} />
            ) : (
              <div
                className="screen__view" role="img" aria-label={`${name}'s screen, from ${picture.publisherName ?? picture.publisher}`} style={{ aspectRatio: `${picture.width} / ${picture.height}` }}
                data-watch-only onPointerDown={() => bridge().pictureInput("pointer")} onWheel={() => bridge().pictureInput("wheel")}
              >
                {frame !== undefined ? <img src={frame} alt="" draggable={false} /> : <span className="screen__wait">Connecting…</span>}
                <span className="screen__live" aria-hidden="true">Live</span>
              </div>
            )}
            <p className="screen__from" data-publisher={picture.publisher}>
              <span>From&nbsp;</span>
              <span className="ma2-publisher">{picture.publisherName ?? picture.publisher}</span>
              {picture.screen ? <span> · your screen, MOSS's own windows blacked out</span> : null}
              {port !== undefined && tab !== undefined ? <span className="ma2-watch"> · you can take it over</span> : <span className="ma2-watch"> · watch only</span>}
            </p>
          </>
        ) : (
          <div className="screen__view screen__view--empty ma2-screen__none" data-screen-state={pictures === "waiting" ? "waiting" : pictures === undefined ? "loading" : "none"}>
            {pictures === "waiting" ? <span>Waiting for the engine's live pictures.</span>
              : pictures === undefined ? <span>…</span>
              : (
                <span className="ma2-none">
                  <span>When {name} uses a tool that shows its work, like the browser, you can watch it here.</span>
                </span>
              )}
          </div>
        )}
      </section>
  );
  const types = [
    { id: "screen", title: `${name}'s screen`, icon: <IconGlobe /> },
    { id: "routines", title: "Routines", icon: <IconClock /> },
    { id: "bot-files", title: "Files", icon: <IconFolder /> },
    { id: "memory", title: "Memory", icon: <IconMemory /> },
    ...(props.environment !== undefined ? [{ id: ENVIRONMENT_SCREEN, title: "Screen", icon: <IconScreen /> }] : []),
    ...available.map(p => ({ id: pageKey(p), title: titles[p.id] ?? p.publisherName ?? p.publisher, icon: <IconGlobe /> })),
    ...files.map(f => ({ id: fileKey(f), title: f.name, icon: fileSign(f.name) })),
  ];
  const look = (t: T.PanelTab) => {
    const type = types.find(o => o.id === t.kind);
    return { title: type?.title ?? "File", icon: type?.icon };
  };
  const views = model.tabs.map(t => {
    const file = files.find(f => fileKey(f) === t.kind);
    const content = t.kind === "screen" || t.kind.startsWith("picture-") ? (t.id === model.front ? screen : null)
      : t.kind === ENVIRONMENT_SCREEN ? (props.environment !== undefined && <HostSlot host={props.environment.host} />)
      : t.kind === "routines" ? <Routines front={model.front === t.id} bot={props.bot} {...(props.cardsKey !== undefined ? { cardsKey: props.cardsKey } : {})} {...(props.readAgain !== undefined ? { readAgain: props.readAgain } : {})} />
      : t.kind === "memory" ? <Memory bot={id} name={name} />
      : t.kind === "bot-files" ? <section className="panel-files">
          <BotHome bot={id} />
          {files.length > 0 && <><h3>Files from replies</h3>{files.map(f => <button key={fileKey(f)} type="button" onClick={() => choose(fileKey(f))}>{fileSign(f.name)}<bdi>{f.name}</bdi></button>)}</>}
        </section>
      : file ? <ReplyDocument bot={id} file={file} /> : <p className="muted">File unavailable</p>;
    return { id: t.id, title: look(t).title, content };
  });
  return (
    <aside className="panel bot-tabs" data-col="panel" data-full={full || undefined} aria-label={`${name}'s screen and routines`}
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
          <button type="button" className="icon-button" aria-label={`${name}'s settings`} title={`${name}'s settings`} onClick={props.onSettings}>
            <MossIcon name="controls" size={17} />
          </button>
        ) : null}
        <button type="button" className="icon-button" aria-label="Close the side panel" title="Close" onClick={props.onClose}>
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
      () => { if (live) setView({ why: "Files are unavailable." }); },
    );
    return () => { live = false; };
  }, [bot, path, revision]);
  return <section data-bot-home="">
    <header>
      {path && <button type="button" onClick={() => setPath(path.split("/").slice(0, -1).join("/"))}>Back</button>}
      <h3><bdi>{path || title}</bdi></h3>
      <button type="button" onClick={() => setRevision(n => n + 1)}>Refresh</button>
    </header>
    {!view ? <p role="status">Loading</p>
      : "why" in view ? <p role="status">{view.why}</p>
      : "text" in view ? <pre className="ma2-memory__text">{view.text}</pre>
      : !view.entries.length ? <p className="muted">This folder is empty.</p>
      : view.entries.map(({ name, folder }) =>
        <button key={name} type="button" data-home-entry={name} {...(folder ? {} : dragOf({ bot, name, kind: "file", path: path ? path + "/" + name : name }))} onClick={() => { const to = path ? path + "/" + name : name; if (folder || onFile === undefined) setPath(to); else onFile(to); }}>
          {folder ? <IconFolder /> : fileSign(name)}<bdi>{name}</bdi>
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
    <button type="button" onClick={() => open("open")}>Open file</button>
    <button type="button" onClick={() => open("reveal")}>Show in folder</button>
    {failed && <p role="status">File unavailable</p>}
  </section>;
}

const STATE_WORDS: Record<RoutineRow["state"], string> = {
  active: "On",
  paused: "Paused",
  "waiting-for-ok": "Waiting for your OK",
  duplicate: "A copy: paused",
  "bot-removed": "Its bot is gone",
};

/** The bot's routines, each usable: run now, pause or resume, edit. A change is the person's own press (main checks it);
 *  the engine's why shows beside the routine when it refuses. */
export function Routines(props: { front: boolean; bot: BotRow; cardsKey?: string; readAgain?: number; /** One card among every bot's, with a plus for a new one. */ card?: true; /** In a card: only the routines these words are in, and no card without one. */ query?: string }) {
  const [routines, setRoutines] = useState<RoutineRow[] | "waiting" | undefined>(undefined);
  const [said, setSaid] = useState<{ id: string; words: string } | undefined>(undefined);
  const [editing, setEditing] = useState<string | undefined>(undefined);
  const [making, setMaking] = useState(false);
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [reload, setReload] = useState(0);
  const id = props.bot.id;
  useEffect(() => { setRoutines(undefined); setEditing(undefined); setMaking(false); setSaid(undefined); }, [id]);
  useEffect(() => {
    let live = true;
    void bridge().routines(id).then((r) => { if (live) setRoutines("waiting" in r ? "waiting" : r); });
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
    setSaid({ id: r.id, words: out.ok ? "Started. The bot will tell you about it." : out.why });
    setReload((n) => n + 1);
  };
  const pause = async (r: RoutineRow, paused: boolean): Promise<void> => {
    setBusy(r.id);
    const out = await bridge().editRoutine(id, r.id, { paused });
    setBusy(undefined);
    setSaid(out.ok ? undefined : { id: r.id, words: out.why });
    setReload((n) => n + 1);
  };
  if (props.card === true) {
    if (routines === undefined) return <i hidden data-loading />;
    if (routines === "waiting") return <i hidden data-waiting />;
    const q = props.query ?? "", rows = routines.filter((r) => q === "" || editing === r.id || r.name.toLowerCase().includes(q) || r.schedule.toLowerCase().includes(q));
    if (q !== "" && rows.length === 0 && !making) return null;
    return <section className="agents" aria-label={`${name}'s routines`}>
      <h3><Face name={name} {...(props.bot.face !== undefined ? { face: props.bot.face } : {})} mood={props.bot.mood} size={26} surface="page" /><span>{name}</span>
        <button type="button" className="agents__dots" data-routine-new aria-label={`New routine for ${name}`} title="New routine" aria-expanded={making} onClick={() => { setEditing(undefined); setMaking((m) => !m); }}><MossIcon name="plus" size={20} /></button></h3>
      {making ? <RoutineForm bot={id} onDone={(saved) => {
        if (saved) setRoutines((rows) => Array.isArray(rows) ? [...rows.filter((row) => row.id !== saved.id), saved] : rows);
        setMaking(false); setReload((n) => n + 1);
      }} /> : null}
      <ul>{rows.map((r) => {
        const gone = r.state === "duplicate" || r.state === "bot-removed";
        const edit = (): void => { setSaid(undefined); setMaking(false); setEditing((now) => now === r.id ? undefined : r.id); };
        return <li key={r.id} data-routine={r.id} data-state={r.state}>
          <div className="agents__row">
            <button type="button" className="agents__open" disabled={gone} aria-expanded={editing === r.id} onClick={edit}>
              <span className="agents__mark"><MossIcon name={r.state === "paused" ? "pause" : "clock"} size={20} /></span>
              <span className="side__words"><span>{r.name}</span><small>{[r.schedule, r.waitsForInternet === true ? "waiting for the internet" : "", r.state === "active" ? "" : STATE_WORDS[r.state], r.pausedWhy ?? ""].filter(Boolean).join(" · ")}</small>
                {said?.id === r.id ? <small role="status" data-routine-said>{said.words}</small> : null}</span>
            </button>
            {gone ? null : <button type="button" className="agents__dots" data-routine-edit aria-label={`Edit ${r.name}`} title="Edit" aria-expanded={editing === r.id} onClick={edit}><MossIcon name="edit" size={20} /></button>}
          </div>
          {editing === r.id ? <RoutineForm bot={id} routine={r} busy={busy === r.id}
            {...(r.state === "active" ? { onRun: () => { setEditing(undefined); void run(r); } } : {})} onPause={(paused) => { setEditing(undefined); void pause(r, paused); }} onDone={(saved) => {
            if (saved) setRoutines((rows) => Array.isArray(rows) ? rows.map((row) => row.id === saved.id ? saved : row) : rows);
            setEditing(undefined); setSaid(saved ? { id: r.id, words: "Saved." } : undefined); setReload((n) => n + 1);
          }} /> : null}
        </li>;
      })}</ul>
    </section>;
  }
  return (
    <section className="routines" aria-label={`${name}'s routines`}>
      <h3>Routines</h3>
      {routines === "waiting" ? <p className="routines__note">Waiting for the engine's routines.</p> : null}
      {Array.isArray(routines) && routines.length === 0 ? <p className="side__none">Ask {name} to make one.</p> : null}
      <ul>
        {Array.isArray(routines) ? routines.map((r) => (
          <li key={r.id} className={`routine${r.paused ? " is-paused" : ""}`} data-routine={r.id} data-paused={r.paused ? "true" : "false"} data-state={r.state}>
            <span className="routine__name">{r.name}</span>
            <span className="routine__when">{r.schedule}{r.waitsForInternet === true ? " · waiting for the internet" : r.state === "active" && r.nextRunAt !== undefined ? ` · next ${shortTime(r.nextRunAt)}` : ""}</span>
            <span className={`chip${r.paused ? " chip--paused" : " chip--on"}`}>{STATE_WORDS[r.state]}</span>
            {r.pausedWhy !== undefined ? <span className="routine__why">{r.pausedWhy}</span> : null}
            {editing === r.id ? (
              <RoutineForm bot={id} routine={r} onDone={(saved) => {
                // Edit can reopen before the follow-up list arrives. Seed it from
                // the engine's save response so the old model cannot come back.
                if (saved) setRoutines((rows) => Array.isArray(rows) ? rows.map((row) => row.id === saved.id ? saved : row) : rows);
                setEditing(undefined);
                setSaid(saved ? { id: r.id, words: "Saved." } : undefined);
                setReload((n) => n + 1);
              }} />
            ) : (
              <span className="routine__actions">
                <button type="button" className="text-button" data-routine-run disabled={r.state !== "active" || busy === r.id} onClick={() => void run(r)}>Run now</button>
                {r.state === "paused" ? <button type="button" className="text-button" data-routine-resume disabled={busy === r.id} onClick={() => void pause(r, false)}>Resume</button>
                  : r.state === "active" || r.state === "waiting-for-ok" ? <button type="button" className="text-button" data-routine-pause disabled={busy === r.id} onClick={() => void pause(r, true)}>Pause</button> : null}
                <button type="button" className="text-button" data-routine-edit disabled={r.state === "duplicate" || r.state === "bot-removed"} onClick={() => { setSaid(undefined); setEditing(r.id); }}>Edit</button>
              </span>
            )}
            {said?.id === r.id ? <span className="routine__said" role="status" data-routine-said>{said.words}</span> : null}
          </li>
        )) : null}
      </ul>
    </section>
  );
}

/** A routine's edit form: its name, its schedule, what it does and the model its runs go on, as its file has them
 *  now (`routine.get`), so a save never writes over words the person couldn't see. Only what changed is sent. The
 *  model rows are the bot settings' own (`BotPanel`'s ModelRows): a base model once, its faster modes as Speed,
 *  and its effort levels when it lists them; no model picked runs on the bot's own model. */
/** When it runs: at a time on some days, every so often, or as the engine's own line. */
function WhenField({ spec, onSpec }: { spec: string; onSpec: (spec: string) => void }) {
  const [when, setWhen] = useState<When>(() => whenOf(spec));
  const set = (w: When): void => { setWhen(w); onSpec(specOf(w)); };
  const pick = (form: string): void => set(form === when.form ? when
    : form === "at" ? { form, hour: 9, minute: 0, days: [0, 1, 2, 3, 4, 5, 6] } : form === "every" ? { form, count: 1, unit: "h" } : { form: "written", line: specOf(when) });
  return <div className="routine__when-field" role="group" aria-label="When it runs">
    <span>When</span>
    <div className="routine__when-row">
      <select data-routine-often aria-label="How often" value={when.form} onChange={(e) => pick(e.target.value)}>
        <option value="at">At a time</option><option value="every">Every</option><option value="written">Written</option>
      </select>
      {when.form === "at" ? <input type="time" data-routine-time aria-label="Time" value={clockOf(when)} onChange={(e) => { const [h, m] = e.target.value.split(":").map(Number); if (h !== undefined && m !== undefined && !Number.isNaN(h + m)) set({ ...when, hour: h, minute: m }); }} />
        : when.form === "every" ? <><input type="number" data-routine-count aria-label="How many" min={1} max={999} value={when.count} onChange={(e) => { const n = Math.floor(Number(e.target.value)); if (n >= 1 && n <= 999) set({ ...when, count: n }); }} />
          <select data-routine-unit aria-label="Unit" value={when.unit} onChange={(e) => set({ ...when, unit: e.target.value as "m" | "h" | "d" })}><option value="m">Minutes</option><option value="h">Hours</option><option value="d">Days</option></select></>
        : <input data-routine-schedule aria-label="Schedule" value={when.line} maxLength={200} placeholder="every 6h, or 0 8 * * 1-5" onChange={(e) => set({ form: "written", line: e.target.value })} />}
    </div>
    {when.form === "at" ? <div className="routine__days">{WEEK.map((d) => <button key={d} type="button" aria-pressed={when.days.includes(d)} aria-label={dayName(d, "long")} title={dayName(d, "long")}
      onClick={() => set({ ...when, days: when.days.includes(d) ? when.days.filter((x) => x !== d) : [...when.days, d].sort() })}>{dayName(d, "narrow")}</button>)}</div> : null}
  </div>;
}

const NEW_ROUTINE: RoutineRow = { id: "", name: "", schedule: "", scheduleSpec: "0 9 * * *", paused: false, state: "active" };

/** Edits a routine, or makes one where none is given. */
function RoutineForm(props: { bot: string; routine?: RoutineRow; busy?: boolean; /** Runs it now; none where it can't run. */ onRun?: () => void; onPause?: (paused: boolean) => void; onDone: (saved?: RoutineRow) => void }) {
  const r = props.routine ?? NEW_ROUTINE, fresh = props.routine === undefined;
  const [name, setName] = useState(r.name);
  const [schedule, setSchedule] = useState(r.scheduleSpec ?? "");
  const [instructions, setInstructions] = useState<string | undefined>(fresh ? "" : undefined);
  const [loaded, setLoaded] = useState<string | undefined>(undefined);
  const [why, setWhy] = useState<string | undefined>(undefined);
  const [saving, setSaving] = useState(false);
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
    if (fresh) return;
    let live = true;
    void bridge().routineInstructions(props.bot, r.id).then((got) => {
      if (!live) return;
      if ("text" in got) { setInstructions(got.text.trimEnd()); setLoaded(got.text.trimEnd()); } else setWhy(got.why);
    });
    return () => { live = false; };
  }, [props.bot, r.id, fresh]);
  const whole = name.trim() !== "" && instructions !== undefined && instructions.trim() !== "" && (schedule.trim() !== "" || (!fresh && r.scheduleSpec === undefined));
  /** What the person changed. */
  const patchOf = (): RoutineEdit => {
    const patch: RoutineEdit = {};
    if (name.trim() !== "" && name.trim() !== r.name) patch.name = name.trim();
    if (schedule.trim() !== "" && schedule.trim() !== (r.scheduleSpec ?? "")) patch.schedule = schedule.trim();
    if (instructions !== undefined && instructions.trim() !== "" && instructions.trim() !== (loaded ?? "").trim()) patch.instructions = instructions.trim();
    if (model !== (r.model ?? "")) patch.model = model === "" ? null : model;
    // An effort the picked model doesn't list goes with it, as in the bot's own model rows.
    const finalEffort = effort !== "" && !levels.includes(effort) && models !== undefined && models !== "waiting" ? "" : effort;
    if (finalEffort !== (r.effort ?? "")) patch.effort = finalEffort === "" ? null : finalEffort;
    if (offline !== (r.offline ?? "")) patch.offline = offline === "" ? null : offline;
    return patch;
  };
  // Run now and Pause wait while something changed isn't saved: they would lose it.
  const held = props.busy === true || saving || (loaded !== undefined && Object.keys(patchOf()).length > 0);
  const save = async (): Promise<void> => {
    if (fresh) {
      if (!whole || saving) return;
      setSaving(true);
      const out = await bridge().createRoutine(props.bot, { name: name.trim(), schedule: schedule.trim(), instructions: instructions!.trim(), ...(model !== "" ? { model } : {}), ...(effort !== "" && levels.includes(effort) ? { effort } : {}), ...(offline !== "" ? { offline } : {}) });
      setSaving(false);
      if (out.ok) props.onDone(out.routine); else setWhy(out.why);
      return;
    }
    const patch = patchOf();
    if (Object.keys(patch).length === 0) { props.onDone(); return; }
    setSaving(true);
    const out = await bridge().editRoutine(props.bot, r.id, patch);
    setSaving(false);
    if (out.ok) props.onDone(out.routine);
    else setWhy(out.why);
  };
  return (
    <form className="routine__form" data-routine-form onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <label>Name<input data-routine-name autoFocus={fresh} value={name} maxLength={200} onChange={(e) => setName(e.target.value)} /></label>
      {fresh || r.scheduleSpec !== undefined ? <WhenField spec={schedule} onSpec={setSchedule} /> : null}
      <label>What it does
        {instructions === undefined ? <span className="muted">{why === undefined ? "Reading…" : ""}</span>
          : <textarea data-routine-instructions rows={4} value={instructions} onChange={(e) => setInstructions(e.target.value)} />}
      </label>
      <label>Model
        <select data-routine-model value={model === "" ? "" : baseOf(model)} onChange={(e) => setModel(e.target.value)}>
          <option value="">The bot's own model</option>
          {model !== "" && !listed.some((m) => m.id === model) ? <option value={model}>{model}</option> : null}
          {listed.filter((m) => m.variantOf === undefined).map((m) => (
            <option key={m.id} value={m.id}>{modelRowText(m)}</option>
          ))}
        </select>
      </label>
      {modes.length > 0 ? (
        <label>Speed
          <select data-routine-speed value={model} onChange={(e) => setModel(e.target.value)}>
            <option value={baseOf(model)}>Standard</option>
            {modes.map((m) => <option key={m.id} value={m.id}>{m.variantOf!.label}</option>)}
          </select>
        </label>
      ) : null}
      {levels.length > 0 ? (
        <label>Effort
          <select data-routine-effort value={effort} onChange={(e) => setEffort(e.target.value)}>
            <option value="">{picked?.defaultEffort === undefined ? "Default" : `Default (${picked.defaultEffort})`}</option>
            {effort !== "" && !levels.includes(effort) ? <option value={effort}>{effort}</option> : null}
            {levels.map((l) => <option key={l} value={l}>{l}</option>)}
          </select>
        </label>
      ) : null}
      <label>No internet
        <select data-routine-offline value={offline} onChange={(e) => setOffline(e.target.value as typeof offline)}>
          <option value="">As in Settings</option>
          <option value="wait">Wait until it is back</option>
          <option value="local">Run on the local model</option>
          <option value="skip">Skip the run</option>
        </select>
      </label>
      {why !== undefined ? <span className="routine__said" role="status" data-routine-said>{why}</span> : null}
      {props.onPause !== undefined ? <span className="routine__now">
        {props.onRun !== undefined ? <button type="button" data-routine-run disabled={held} onClick={props.onRun}><MossIcon name="play" size={16} />Run now</button> : null}
        {r.state === "paused" ? <button type="button" data-routine-resume disabled={held} onClick={() => props.onPause!(false)}><MossIcon name="play" size={16} />Resume</button>
          : <button type="button" data-routine-pause disabled={held} onClick={() => props.onPause!(true)}><MossIcon name="pause" size={16} />Pause</button>}
      </span> : null}
      <span className="routine__actions">
        <button type="submit" className="text-button" data-routine-save disabled={saving || !whole}>{fresh ? "Create" : "Save"}</button>
        <button type="button" className="text-button" data-routine-cancel onClick={() => props.onDone()}>Cancel</button>
      </span>
    </form>
  );
}

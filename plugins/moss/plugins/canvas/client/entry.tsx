import { windowText } from "./window-text";
// MOSS Code's start page. The fixed canvas tab passes the session to bring into view.
// Everything the page asks of MOSS goes through the part's own door:
// * the sessions and their links (`session.list`, `session_changed`, `session_link`: source.ts);
// * a block's composer sends the person's own words (`useUserSend`, inside their press);
// * "Open tab" returns to the session through the shell (navigate);
// * "Open in MOSS" asks the engine to open the bot's conversation in MOSS (`app.openIn`, on the person's press);
// * + asks for the last start and the recent folders (`agent.recent`, `ui.pick` with `recent`), the agent's models and
//   efforts (`agent.options`), the folder dialog (`ui.pick`) and starts the session (`agent.start`), then opens its tab.
// Until lanes CA and CG serve them, the calls that aren't served yet fail soft: the agent's own default, the dialog.
import { MossIcon, SessionShard, Spot, useCodeRoutines, useDrawing, useLayerMessage, useProjects, useKept, useKeptHere, usePluginApi, useCore, useSpotEntries, useUserSend } from "@waifucave/moss-plugin-sdk/ui";
import { barLink, useBar, type BarLink } from "./bar";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Canvas, type CanvasProps, type View } from "./Canvas";
import type { Point } from "./layout";
import { NewSessionPage, type StartChosen } from "./NewSessionPage";
import { ProjectDialog } from "./ProjectDialog";
import { projectFor, projectSource } from "./project-source";
import { ProjectsPage, type ProjectsPageProps } from "./ProjectsPage";
import { routineSource } from "./routine-source";
import { RoutinesPage } from "./RoutinesPage";
import { useNews } from "./news";
import { startSource, type StartSource } from "./start";
import type { FolderToken } from "./preselect";
import { decodePlaces, encodePlaces, readLastLine, useSessionGraph } from "./source";
import { coalesced, type CoalescedSetting } from "./writes";

/** A drag's end is kept at once in memory; `places` is written at most this often (the setting budget MOSS's pages share). */
export const PLACES_GAP_MS = 8_000;
import { S } from "./strings";

/** `main`'s route as the shell holds it. */
export interface ShellRoute {
  route: string;
  params: Record<string, string>;
}

export interface CanvasStartProps {
  firstChoice?: { model?: string; effort?: string };
  clearFirstChoice?: () => void;
  route?: string;
  /** `session`: the block to bring into view (the fixed canvas tab). `computer` and `folder`: where the new session page opens (a session's own menu). */
  params?: { session?: string; computer?: string; folder?: string; /** The new page starts a chat. */ chat?: string; /** The new session page: a file of the person's library it is about. */ library?: string; /** The new session page: a folder given to the app from outside, by the app's name for it. */ handed?: string };
  /** The person's name, for a chat's greeting. */
  personName?: string;
  navigate?: (route: ShellRoute) => void;
  /** The window's bar's height (the shell's, since this plugin fills `page.bar`): the page runs up under it. */
  barHeight?: number;
  /** The new session page's empty place under its box, for what the window says there (sessions that wait). */
  belowRef?: (el: HTMLElement | null) => void;
  /** Only the box, with the search window's words in it. */
  compose?: { words: string; onWords: (words: string) => void };
  /** The gallery's pictures only. */
  initial?: CanvasProps["initial"];
}

/** A pick's answer, in the shape `ui.pick` gives (`UiPickResult`), or the older one (`{ token, name }`). */
function pickedOf(r: unknown): FolderToken | undefined {
  const o = r as { picked?: FolderToken; token?: string; name?: string } | undefined;
  if (o?.picked !== undefined) return o.picked;
  return typeof o?.token === "string" ? { token: o.token, name: o.name ?? "" } : undefined;
}

export function CanvasStart({ props }: { props: CanvasStartProps }) {
  const core = useCore();
  // Read through a ref: what the page does with it never depends on the object's identity.
  const apiRef = useRef(usePluginApi());
  apiRef.current = usePluginApi();
  const api = apiRef.current;
  const send = useUserSend();
  const graph = useSessionGraph();
  const [kept, setKept] = useKept<View | undefined>("view", undefined);

  // Where the person dragged blocks: read once, written at each drag's end.
  const [places, setPlaces] = useState<Record<string, Point>>({});
  const [placesRead, setPlacesRead] = useState(false);
  useDrawing(!graph.loaded || !placesRead);
  useEffect(() => {
    let live = true;
    void Promise.resolve(apiRef.current.settings?.get?.("places")).then((raw) => live && setPlaces((was) => ({ ...decodePlaces(raw), ...was })), () => undefined).then(() => { if (live) setPlacesRead(true); });
    return () => { live = false; };
  }, []);
  const known = useMemo(() => {
    const ids = new Set(Object.keys(graph.sessions));
    for (const s of Object.values(graph.sessions)) {
      if (s.bot !== undefined) ids.add(`bot:${s.bot}`);
      if (s.startedBy?.kind === "bot") ids.add(`bot:${s.startedBy.bot}`);
      for (const r of s.subagents ?? []) ids.add(`sub:${s.id}:${r.id}`);
    }
    return ids;
  }, [graph.sessions]);
  // The setting is written beside the state, never inside its updater (React may call an updater twice).
  const placesRef = useRef(places);
  placesRef.current = places;
  const placesWriter = useRef<CoalescedSetting<string> | undefined>(undefined);
  placesWriter.current ??= coalesced((v) => Promise.resolve(apiRef.current.settings?.set?.("places", v)), PLACES_GAP_MS);
  // What waits is written when the window hides and when the canvas closes: nothing is lost on a clean close.
  useEffect(() => {
    const w = placesWriter.current!;
    const onVisibility = () => { if (document.visibilityState === "hidden") w.flush(); };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      w.flush();
    };
  }, []);
  const onPlace = useCallback((id: string, at: Point) => {
    const { [id]: _old, ...rest } = placesRef.current;
    const next = { ...rest, [id]: at };
    placesRef.current = next;
    setPlaces(next);
    placesWriter.current!.put(encodePlaces(next, known));
  }, [known]);

  const openTab = useCallback((session: string) => {
    if (props.navigate !== undefined) props.navigate({ route: "agent", params: { session } });
    else void apiRef.current.shell?.go?.({ session });
  }, [props.navigate]); // eslint-disable-line react-hooks/exhaustive-deps

  const call = (method: string, params: unknown) => (core === undefined ? Promise.reject(new Error(windowText("moss.canvas.dynamic.notRunning"))) : Promise.resolve(core.call(method, params)));

  return (
    <Canvas
      sessions={graph.sessions}
      links={graph.links}
      backends={graph.backends}
      botNames={graph.botNames}
      botFaces={graph.botFaces}
      botStates={graph.botStates}
      sessionStates={graph.sessionStates}
      offlineComputers={graph.offlineComputers}
      rows={graph.rows}
      here={graph.here}
      loaded={graph.loaded && placesRead}
      onWaveDone={graph.waveDone}
      onSend={(session, text) => (send === undefined ? Promise.reject(new Error(windowText("moss.canvas.dynamic.noSend"))) : send({ session }, { text }))}
      onOpenTab={openTab}
      {...(props.navigate !== undefined ? { onProjects: () => props.navigate!({ route: "projects", params: {} }) } : {})}
      onOpenInMoss={async (bot) => {
        // (The place alone: which program shows it is the app's to say, and it refuses a page that names one.)
        const r = (await call("app.openIn", { what: { kind: "bot", bot } })) as { opened?: boolean; refused?: string } | undefined;
        if (r?.opened === false) throw new Error(r.refused ?? windowText("moss.canvas.dynamic.openFailed"));
      }}
      lastLine={(session) => readLastLine((page) => Promise.resolve(api.sessions?.history?.(session, page)), session)}
      places={places}
      onPlace={onPlace}
      beginNew={() => {
        // Inside the + press. The recent folders are asked only once `agent.recent` answers: both are lane CA's, served
        // together, and a `ui.pick` that doesn't know `dialog: false` would open the folder dialog on a press of +.
        const recent = call("agent.recent", {});
        return {
          recent: props.firstChoice?.model ? Promise.resolve({ backend: "moss-code", ...props.firstChoice }) : recent.catch(() => undefined),
          folders: recent.then(
            () => call("ui.pick", { kind: "folder", use: "agent.start", recent: true, dialog: false }).then((r) => (r as { recent?: FolderToken[] } | undefined)?.recent, () => undefined),
            () => undefined,
          ),
        };
      }}
      starter={{
        options: (agent) => call("agent.options", { backend: agent }).catch(() => undefined) as never,
        pickFolder: () => call("ui.pick", { kind: "folder", use: "agent.start" }).then(pickedOf),
        start: async (params) => {
          const result = await call("agent.start", params) as { session?: string } | undefined;
          if (result?.session && props.firstChoice) props.clearFirstChoice?.();
          return result?.session;
        },
      }}
      {...(props.params?.session !== undefined ? { focus: props.params.session } : {})}
      {...(kept !== undefined ? { view: kept } : {})}
      onView={setKept}
      {...(props.barHeight !== undefined ? { barHeight: props.barHeight } : {})}
      {...(props.initial !== undefined ? { initial: props.initial } : {})}
    />
  );
}

/** The page a session is started from (`main` keyed `new`). The words typed there are the window's to keep. */
export function NewSessionStart({ props }: { props: CanvasStartProps }) {
  const core = useCore();
  const coreRef = useRef(core);
  coreRef.current = core;
  const send = useUserSend();
  // What stood in the box and was not sent is there in a window that opens later too (kept on this computer).
  const here = useKeptHere();
  const computers = usePluginApi().computers;
  const whenOnline = useCallback((name: string, ready: (token?: string) => void) => {
    return computers?.watch?.(c => {
      if (c.name === name && c.state === "online") ready(here.read().boxes["new"]?.start?.token);
    });
  }, [computers, here]);
  const [saved] = useState(() => here.read().boxes["new"]);
  const [kept, setKept] = useKept<string>("new.draft", () => saved?.words ?? "");
  const files = useRef<readonly string[] | undefined>(undefined);
  const folder = useRef<string | null | undefined>(undefined);
  const words = useRef(kept);
  words.current = kept;
  // Words for a private chat are kept nowhere, and what was kept of them before it was private goes at once (`read` tells what waits to be told).
  const privacy = useKept<boolean>("new.private", false);
  const isPrivate = privacy[0];
  // (Said once its files are known: a box said without them would lose them.)
  const going = useRef(false);
  const tell = useRef((): void => undefined);
  tell.current = () => {
    if (isPrivate) { here.box("new", "", [], null); here.read(); }
    else if (files.current !== undefined) here.box("new", going.current ? "" : words.current, going.current ? [] : files.current, going.current ? null : folder.current);
  };
  useEffect(() => tell.current(), [kept, isPrivate]);
  const stands = useMemo(() => ({
    came: () => here.files("new"), lies: (f: File) => here.file(f),
    now: (at: readonly string[]) => { files.current = at; tell.current(); },
    sent: (how: "going" | "gone" | "refused") => {
      going.current = how === "going";
      if (how === "gone") { words.current = ""; files.current = []; folder.current = null; }
      tell.current();
    },
  }), [here]);
  // The person can go elsewhere while it starts: then it stands in the list, and they stay where they went.
  const onPage = useRef(true);
  useEffect(() => { onPage.current = true; return () => { onPage.current = false; }; }, []);
  const [chosen, setChosen] = useKept<StartChosen | undefined>("new.chosen", undefined);
  const initial = useRef<StartChosen | undefined>(saved?.start === undefined || props.params?.chat !== undefined ? chosen : {
    ...chosen, ...(saved.start ? { computer: saved.start.computer } : {}), restored: saved.start?.token ?? null,
  });
  const choose = (next: StartChosen) => {
    setChosen(next);
    folder.current = next.folder?.token ?? null;
    tell.current();
  };
  // In the search window the words are the window's; the page keeps them too (closing the search then loses nothing), unless words of its own wait there.
  const empty = useRef(kept === "");
  const { compose } = props;
  const draft = compose === undefined ? kept : compose.words;
  const setDraft = compose === undefined ? setKept : (words: string) => { compose.onWords(words); if (empty.current) setKept(words); };
  // A session about a file of the library: its name stands in the box, before what was written there.
  const about = props.params?.library;
  useEffect(() => { if (about !== undefined) setKept((was) => (was.includes(about) ? was : `"${about}" ${was}`)); }, [about]); // eslint-disable-line react-hooks/exhaustive-deps
  const source = useMemo(() => startSource(coreCall(coreRef)), []);
  // Files dropped on the app's icon before there is a session: the page asks for them as it opens, and when the app says there are some.
  const [filesTold, setFilesTold] = useState(0);
  useLayerMessage((m) => { if (m.type === "command" && m.name === "files-handed-new") setFilesTold((n) => n + 1); });
  const projects = useMemo(() => projectSource(coreCall(coreRef)), []);
  const news = useNews(coreCall(coreRef), compose === undefined);
  /** A project made of it, with the words written so far. */
  const [goal, setGoal] = useState<string | undefined>();
  // The voice plugin's button, as the composer has it (its `voice` key): dictation works before there is a session.
  const mics = useSpotEntries("composer.action", "*", {}).entries.filter((e) => e.key === "voice");
  return (
    <div className="cv-project-room">
    <NewSessionPage
      onProject={setGoal} onNews={news} {...(compose === undefined ? { privacy } : {})}
      files={stands}
      {...(mics.length > 0
        ? { mic: (insert: (words: string) => void) => mics.map((e) => <Spot key={`${e.pluginId}#${e.id}`} name="composer.action" spotKey={e.key} entry={`${e.pluginId}#${e.id}`} props={{ insert }} />) }
        : {})}
      initialChat={props.params?.chat !== undefined} {...(props.personName !== undefined ? { personName: props.personName } : {})}
      {...(about !== undefined ? { library: true } : {})} {...(props.params?.handed !== undefined ? { handed: props.params.handed } : {})} source={source} draft={draft} onDraft={setDraft} firstChoice={props.firstChoice} belowRef={props.belowRef}
      {...(compose !== undefined ? { compose: { onPage: () => { setKept(draft); props.navigate?.({ route: "new", params: {} }); } } } : {})}
      {...(props.params?.computer !== undefined ? { at: { computer: props.params.computer, ...(props.params.folder !== undefined ? { folder: props.params.folder } : {}) } } : {})}
      {...(compose === undefined ? { filesTold } : {})}
      {...(compose === undefined && about === undefined ? { chosen: initial.current, onChosen: choose, whenOnline } : {})}
      onStarted={(session) => {
        if (props.firstChoice) props.clearFirstChoice?.();
        // (A private chat stands in no list: its tab opens wherever the person is by now, or they couldn't get to it.)
        if (onPage.current || isPrivate) props.navigate?.({ route: "agent", params: { session } });
      }}
      onSend={(session, text, images, files) => (send === undefined ? Promise.reject(new Error(windowText("moss.canvas.dynamic.noSend"))) : send({ session }, { text, ...(images.length > 0 ? { images: images.map((x) => ({ mediaType: x.mediaType as "image/png" | "image/jpeg" | "image/webp", data: x.data })) } : {}), ...(files.length > 0 ? { files } : {}) }))}
      {...(props.navigate !== undefined ? { onAddEnvironment: () => props.navigate!({ route: "settings", params: { section: "devices" } }) } : {})}
    />
    {goal !== undefined && <ProjectDialog source={source} projects={projects} goal={goal} onClose={() => setGoal(undefined)} onDone={(session) => { setGoal(undefined); setDraft(""); props.navigate?.({ route: "agent", params: { session } }); }} />}
    </div>
  );
}

const coreCall = (core: { current: ReturnType<typeof useCore> }) => (method: string, params: unknown): Promise<unknown> => (core.current === undefined ? Promise.reject(new Error(windowText("moss.canvas.dynamic.notRunning"))) : Promise.resolve(core.current.call(method, params)));

export interface ProjectsStartProps {
  route?: string;
  /** `new`: the dialog for a new one stands open (`join`: the session that goes into it); `edit`: the one of that project. */
  params?: { new?: string; join?: string; edit?: string };
  navigate?: (route: ShellRoute) => void;
  /** The gallery's pictures only. */
  now?: number;
  initial?: ProjectsPageProps["initial"];
}

/** This environment's name, and the time, which goes on while a page is open ("5m"). */
function useHereAndNow(source: StartSource): { here: string | undefined; clock: number } {
  const [here, setHere] = useState<string | undefined>();
  useEffect(() => { let live = true; void source.environments().then((l) => { if (live) setHere(l.find((e) => e.here)?.name); }, () => undefined); return () => { live = false; }; }, [source]);
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => { if (document.visibilityState !== "hidden") setClock(Date.now()); }, 60_000); return () => clearInterval(t); }, []);
  return { here, clock };
}

/** The Projects page (`main` keyed `projects`). */
export function ProjectsStart({ props }: { props: ProjectsStartProps }) {
  const core = useCore();
  const coreRef = useRef(core);
  coreRef.current = core;
  const source = useMemo(() => startSource(coreCall(coreRef)), []);
  const join = props.params?.new === undefined ? undefined : props.params.join;
  const calls = useMemo(() => { const own = projectSource(coreCall(coreRef)); return join === undefined ? own : projectFor(join, own); }, [join]);
  const projects = useProjects();
  const { here, clock } = useHereAndNow(source);
  const go = (params: Record<string, string>) => props.navigate?.({ route: "projects", params });
  return (
    <ProjectsPage
      projects={projects} source={source} calls={calls} now={props.now ?? clock} here={here} {...(props.initial !== undefined ? { initial: props.initial } : {})}
      dialog={props.params?.edit !== undefined ? { edit: props.params.edit } : props.params?.new !== undefined ? {} : undefined}
      onDialog={(d) => go(d === undefined ? {} : d.edit !== undefined ? { edit: d.edit } : { new: "1" })}
      onOpen={(session) => props.navigate?.({ route: "agent", params: { session } })}
    />
  );
}

/** The Routines page (`main` keyed `routines`). */
export function RoutinesStart({ props }: { props: { navigate?: ProjectsStartProps["navigate"]; now?: number } }) {
  const core = useCore();
  const coreRef = useRef(core);
  coreRef.current = core;
  const source = useMemo(() => startSource(coreCall(coreRef)), []);
  const calls = useMemo(() => routineSource(coreCall(coreRef)), []);
  const routines = useCodeRoutines();
  const { here, clock } = useHereAndNow(source);
  return <RoutinesPage routines={routines} source={source} calls={calls} now={props.now ?? clock} here={here} onOpen={(session) => props.navigate?.({ route: "agent", params: { session } })} />;
}

export interface CanvasBarProps {
  route?: string;
  barHeight?: number;
  /** The gallery's and the tests' own link; the document's by default. */
  link?: BarLink;
}

/** The canvas's line on the window's bar (`page.bar` keyed `start`): the number of sessions, the ended ones
 *  folded away, and + at the right end, which opens the + panel under it (the page acts, inside this press). */
export function CanvasBar({ props }: { props: CanvasBarProps }) {
  const link = props.link ?? barLink;
  const bar = useBar(link);
  // Nothing until the page is there to act (it stopped, or hasn't drawn yet): a + that did nothing would be a dead end.
  if (!bar.ready) return <div className="cv-barline" />;
  return (
    <div className="cv-barline">
      <SessionShard size={20} calm />
      <span className="cv-summary" role="status">{S.summary(bar.sessions)}</span>
      {bar.folded > 0 && (
        <button type="button" className="cv-folded" aria-pressed={bar.showEnded} onClick={() => link.toggleEnded()}>
          {bar.showEnded ? S.hideEnded : S.endedCount(bar.folded)}
        </button>
      )}
      <button type="button" className="cv-folded" onClick={() => link.projects()}>{S.projects}</button>
      <button type="button" className="cv-plus" title={S.newSession} aria-label={S.newSession} aria-expanded={bar.panel} aria-haspopup="dialog" onClick={() => link.plus()}>
        <MossIcon name="plus" size={16} />
      </button>
    </div>
  );
}

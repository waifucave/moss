import { windowText } from "./window-text";
// The sidebar on the runtime: the `sidebar` entry. It reads the code sessions (`sessions.read`) through the plugin API
// and lists them by project folder (MOSS Code's window has no bots, spec §9.4), offers New (the shell's page that
// starts a session), and shows the `sidebar.app` entries as app buttons, each opening the `main` key its `opens` field
// names.
//
// The shell hands it where `main` is (`route`) and a way to go elsewhere (`navigate`): B's catalog gives `sidebar` no
// props, so how the sidebar moves the shell is a question for B and E.
import type { ActivityView, ComputerView, SessionView } from "@waifucave/moss-plugin-sdk";
import { oneOfEach } from "@waifucave/moss-plugin-sdk/chat-versions";
type ActivityState = ActivityView["state"];
import { endOfSession } from "@waifucave/moss-plugin-sdk/session-words";
import { fieldText } from "./local";
import { copyText, notCopied, saidWords, errorWords, type AgentMarkProps, sessionShardState, Spot, useCore, useDrawing, useOpenLink, needsYouWords, runTitle, useCodeRoutines, useProjects, useSpotEntries, usePluginApi } from "@waifucave/moss-plugin-sdk/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useMoveSession } from "@waifucave/moss-plugin-sdk/move";
import type { Side } from "./Recents";
import { CHATS, Sidebar } from "./Sidebar";
import { labelText, S } from "./strings";
import { CHAT_LEVEL_WORDS, LEVEL_WORDS } from "@waifucave/moss-plugin-sdk/choice-menu";
import { fullest } from "./AccountMenu";
import { inWorktree, projectOf } from "./worktrees";
import { canNest, nested, parentsIn, placesFor, topOf } from "./nest";
import { needsYouCount, type AgentStatus, type AppUpdate, type AppGlyph, type LinkState, type SidebarApp, type SidebarProject, type PlanUse, type SidebarProps, type SidebarSession, type OutsideRow, type SidebarRoute } from "./types";

/** `main`'s route, as the shell holds it. */
export interface ShellRoute {
  route: string;
  params: Record<string, string>;
}

export interface SidebarEntryProps {
  route: ShellRoute;
  navigate: (route: ShellRoute) => void;
  /** The shell holds whether the sidebar is hidden: set, the sidebar follows it. Hidden, it draws nothing (the window's own button shows it again). */
  collapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
  /** Told how many things the sidebar would be telling the person (a session that needs an answer besides the one shown, the link being down),
   *  whenever the number changes, hidden or not: the window marks its show button while it is above none. */
  onNotice?: (count: number) => void;
  /** The shell's say over closing a session's tab (it may ask first when a panel holds unsaved work). `false`: the tab is
   *  not closed now (the shell is asking, or kept it). None: the sidebar has no tab-close button. */
  onClose?: (id: string) => Promise<boolean> | boolean;
  /** The side the window is on, chats or coding, and the switch between them: the list shows that side alone. None: everything in one list. */
  side?: Side;
  onSide?: (side: Side) => void;
  /** Opens the window's search. */
  onSearch?: () => void;
  /** Told how to look for the sessions agents had outside MOSS, while there is an agent to ask: the search window offers it too. */
  onFinds?: (find: (() => void) | undefined) => void;
  /** The way to the place before and the one after; none in a window that has no such way. */
  places?: { back?: () => void; forward?: () => void };
  /** The sessions in windows of their own (the shell's, one place at a time): their rows are marked, and a click on one brings its
   *  window forward (the shell's `navigate` does it). */
  windows?: readonly string[];
  /** A session to a window of its own (a shift-click on its row, or its menu's item); none: the rows offer no such thing. */
  onOpenWindow?: (id: string) => void;
}

const HELP = "https://moss.waifucave.com/docs/";
/** The page about the phone apps: which there are and how a phone is paired. */
const APPS = `${HELP}phones/`;
const FEEDBACK = "https://github.com/waifucave/moss/issues";
const PLAN_MS = 300_000;

/** The shell's route as the sidebar's, and back. */
export function toSidebarRoute(r: ShellRoute): SidebarRoute {
  switch (r.route) {
    case "new":
      return { kind: "new" };
    case "start":
      return { kind: "start" };
    case "agent":
      return { kind: "agent", agentId: r.params.session ?? "" };
    case "settings":
      return { kind: "settings" };
    case "plugins":
      return { kind: "plugins" };
    default:
      return { kind: "app", appId: r.route };
  }
}

export function toShellRoute(r: SidebarRoute): ShellRoute {
  switch (r.kind) {
    case "new":
      return { route: "new", params: {} };
    case "start":
      return { route: "start", params: {} };
    case "agent":
      return { route: "agent", params: { session: r.agentId } };
    case "settings":
      return { route: "settings", params: {} };
    case "plugins":
      return { route: "plugins", params: {} };
    case "app":
      return { route: r.appId, params: {} };
  }
}

/** A session's status as the sidebar draws it: what waits for the user first, then how it ended (`endOfSession`: a failure
 *  first, and an idle session that has one reads failed), else running. */
export function agentStatus(s: SessionView): AgentStatus {
  if (s.needsYou && s.needsYou.cards + s.needsYou.questions > 0) return "needs-you";
  switch (endOfSession(s)) {
    case undefined: return "running";
    case "finished": return "completed";
    case "stopped": return "stopped";
    case "stalled": return "stalled";
    case "sign-in": return "sign-in";
    case "crashed": return "crashed";
    default: return "failed";
  }
}

/** The link banner from the computers list: the chosen main's mark (`isMain`, the computer that runs the bots: the lease's
 *  holder while it holds, else the chosen main) on a computer that is not this one: offline or asleep, the bots are paused
 *  for want of it; online, one quiet line says they run there. This computer (or no main mark, a single computer): no banner. */
export function linkOf(computers: readonly { name: string; isMain: boolean; state: string; link?: string }[]): LinkState | undefined {
  const main = computers.find((c) => c.isMain && c.link !== "self");
  if (main === undefined) return undefined;
  return main.state !== "online" ? { state: "unreachable", main: main.name } : { state: "running", main: main.name };
}

/** A session that has been archived leaves the sidebar's lists (the Archive page is where it lives). One that has stopped or
 *  failed stays, marked, so what ended and what went wrong are seen. */
export function leftTheList(s: SessionView): boolean {
  return s.archived === true;
}


/** The folder a tree path names, and its parent's name, for a project's label. */
const folderName = (path: string) => path.split("/").filter(Boolean).pop() ?? path;

/** The shell's own glyphs for the apps we ship, by what they open. */
/** The app's own calls, which aren't in the engine's list. */
const ownCall = (core: NonNullable<ReturnType<typeof useCore>>) => core.call as (method: string, params: unknown) => Promise<unknown>;

const GLYPHS: Record<string, AppGlyph> = { archive: "archive", usage: "chart", browser: "globe", plugins: "grid" };

/** How the sessions listing is asked again when it fails: its tries in all and the wait before each; and how long after it was
 *  asked a watch's open must settle to count as late (a retry waits at least 1 s, a first-try open answers in milliseconds).
 *  A seam for the unit. */
export const LISTING = { tries: 5, delayMs: (attempt: number): number => 1_000 * 2 ** attempt, lateMs: 1_000 };

export function SidebarEntry({ props }: { props: SidebarEntryProps }) {
  const api = usePluginApi();
  const [every, setSessions] = useState<SessionView[]>([]);
  /** The list, and the name at the foot, have been read once (or can't be). */
  const [listedOnce, setListedOnce] = useState(false), [namedOnce, setNamedOnce] = useState(false);
  useDrawing(!listedOnce || !namedOnce);
  const shownId = props.route.route === "agent" ? props.route.params.session : undefined;
  // A side chat is its session's: no row, no count and no mark of its own. A chat's versions are one chat.
  const sessions = useMemo(() => oneOfEach(every.filter((s) => s.sideOf === undefined && s.private === undefined), shownId), [every, shownId]);
  // The shell may hold the state (its own sidebar button toggles it); on its own it is local.
  const [ownCollapsed, setOwnCollapsed] = useState(false);
  const collapsed = props.collapsed ?? ownCollapsed;
  const setCollapsed = (next: (c: boolean) => boolean): void => {
    const v = next(collapsed);
    if (props.onCollapsedChange) props.onCollapsedChange(v);
    else setOwnCollapsed(v);
  };
  const [account, setAccount] = useState<{ name: string; detail?: string }>({ name: "" });
  const [link, setLink] = useState<LinkState | undefined>(undefined);
  const [here, setHere] = useState<string>();
  const [levels, setLevels] = useState<ReadonlyMap<string, string>>(() => new Map());
  /** The environments to move a session to: the ones that can be reached. */
  const [reachable, setReachable] = useState<readonly string[]>([]);
  const [offlineComputers, setOfflineComputers] = useState<ReadonlySet<string>>(() => new Set());
  const [sessionActivity, setSessionActivity] = useState<ReadonlyMap<string, ActivityState>>(() => new Map());
  const core = useCore();
  const known = useProjects();
  const routines = useCodeRoutines();
  // What is used of the plans, as the person's own apps told MOSS: read as the window opens and every five minutes.
  const [plan, setPlan] = useState<PlanUse | undefined>(undefined);
  useEffect(() => {
    if (!core) return;
    let live = true;
    const read = () => void core.call("usage.plans", {}).then((r) => { if (live) setPlan(fullest(r?.readings ?? [], Date.now())); }, () => undefined);
    read();
    const again = setInterval(read, PLAN_MS);
    return () => { live = false; clearInterval(again); };
  }, [core]);
  // A downloaded update of the app: read as the window opens (a reload too), and again whenever the app says it changed.
  const [update, setUpdate] = useState<AppUpdate | undefined>(undefined);
  useEffect(() => {
    if (!core) return;
    let live = true, asked = 0;
    const read = () => {
      const mine = ++asked;
      void ownCall(core)("app.update", {}).then((r) => { if (live && mine === asked) setUpdate((r as { state?: unknown } | undefined)?.state === "none" ? undefined : (r as AppUpdate | undefined)); }, () => undefined);
    };
    const off = core.on("moss.update.changed", read);
    read();
    return () => { live = false; off(); };
  }, [core]);
  // The session they talk with aloud: its row says so and ends it, whatever the voice plugin does.
  const [talk, setTalk] = useState<{ id: string; session: string } | undefined>(undefined);
  useEffect(() => {
    if (!core) return;
    let live = true, heard = false;
    const take = (e: { talks?: unknown }) => { if (live) setTalk((Array.isArray(e?.talks) ? (e.talks as { id: string; session: string }[]) : []).at(-1)); };
    const off = core.on("talks_changed", (e) => { heard = true; take(e); });
    void core.call("talk.list", {}).then((r) => { if (!heard) take(r); }, () => undefined);
    return () => { live = false; off(); };
  }, [core]);
  // The session the person has open is read: as it opens, as its turn ends before their eyes, and as they come back to the window.
  const open = props.route.route === "agent" && typeof props.route.params.session === "string" ? props.route.params.session : undefined;
  const openStatus = sessions.find((s) => s.id === open)?.status;
  useEffect(() => {
    if (!core || open === undefined) return;
    const read = () => { if (document.hasFocus()) void (core.call as (m: string, p: unknown) => Promise<unknown>)("session.read", { id: open }).catch(() => undefined); };
    read();
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, [core, open, openStatus]);
  const [sources, setSources] = useState<{ id: string; name: string; computer: string }[]>([]);
  const [outside, setOutside] = useState<{ looking: boolean; rows: readonly OutsideRow[]; failed: readonly string[] } | undefined>(undefined);
  const lookedFor = useRef(0);
  /** What an answer held that came once the list was closed (an agent's start can wait on a card, and a press on it closes the list): the next press shows it. */
  const cameLate = useRef<{ at: number; list: { looking: boolean; rows: readonly OutsideRow[]; failed: readonly string[] } } | undefined>(undefined);
  const [looks, setLooks] = useState(new Map<string, AgentMarkProps["backend"]>());
  const [branching, setBranching] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    let live = true;
    void core?.call("agent.backends", {}).then((result) => {
      if (!live || !Array.isArray(result?.backends)) return;
      setSources(result.backends.flatMap((b: { id: string; name: unknown; outsideSessions?: boolean; userStartable?: boolean; computers?: { installed: boolean; computer: string }[] }) => {
        const here = b.computers?.find(c => c.installed);
        return b.outsideSessions && b.userStartable !== false && here ? [{ id: b.id, name: fieldText(b.name) ?? b.id, computer: here.computer }] : [];
      }));
      setBranching(new Set((result.backends as { id: string; branches?: string }[]).filter((b) => b.branches !== undefined).map((b) => b.id)));
      setLooks(new Map(result.backends.map((b: AgentMarkProps["backend"]) => [b.id, { ...b, name: fieldText(b.name) ?? b.id }] as const)));
    }, () => undefined);
    // The link to the main computer: its mark on the computers list, read once and kept by the watch (`computers.read`). What
    // the watch said is newer than the listing, so a listing that lands after it never puts an older view of that computer back.
    const known = new Map<string, ComputerView>();
    const fromWatch = new Set<string>();
    const showLink = (): void => {
      const all = [...known.values()];
      setLink(linkOf(all));
      setHere(all.find((c) => c.link === "self")?.name);
      setLevels(new Map(all.map((c) => [c.name, c.level])));
      setReachable(all.filter((c) => c.link !== "self" && c.kind !== "phone" && c.state === "online").map((c) => c.name));
      setOfflineComputers(new Set(all.filter((c) => c.link !== "self" && c.state !== "online").map((c) => c.name)));
    };
    const listed = api.computers?.list?.().catch(() => [] as ComputerView[]);
    void listed?.then((all) => { if (!live) return; for (const c of all) if (!fromWatch.has(c.device)) known.set(c.name, c); showLink(); });
    const stopComputers = api.computers?.watch?.((c: ComputerView) => {
      for (const [k, v] of known) if (v.device === c.device && k !== c.name) known.delete(k);
      known.set(c.name, c);
      fromWatch.add(c.device);
      showLink();
    });
    // Live session moods from the activity feed (`activity.read.sessions`): working, thinking, done, idle, asleep.
    const onActivity = (a: { subject?: { kind?: string; id?: string }; state?: string }) => {
      if (!live || a.subject?.kind !== "sessions" || typeof a.subject.id !== "string" || typeof a.state !== "string") return;
      const id = a.subject.id;
      const st = a.state as ActivityState;
      setSessionActivity((cur) => (cur.get(id) === st ? cur : new Map(cur).set(id, st)));
    };
    const stopActivity = api.activity?.watch?.("sessions", onActivity as never);
    void Promise.resolve(api.activity?.list?.("sessions")).then((all) => {
      if (!live || !all || all.length === 0) return;
      setSessionActivity((cur) => {
        let next: Map<string, ActivityState> | undefined;
        for (const a of all as { subject?: { kind?: string; id?: string }; state?: string }[]) {
          if (a.subject?.kind !== "sessions" || typeof a.subject.id !== "string" || typeof a.state !== "string") continue;
          const st = a.state as ActivityState;
          if ((next ?? cur).get(a.subject.id) === st) continue;
          next ??= new Map(cur);
          next.set(a.subject.id, st);
        }
        return next ?? cur;
      });
    }, () => undefined);
    // The account row: who is signed in, and which computer this is.
    void Promise.all([core?.call("account.status", {}).catch(() => undefined), listed]).then(([a, computers]) => {
      if (!live) return;
      const here = computers?.find((c) => c.link === "self");
      const name = a?.user?.name ?? here?.name ?? "";
      setAccount({ name, ...(here && name !== here.name ? { detail: here.name } : {}) });
      setNamedOnce(true);
    });
    // What the watch has said since the window opened: it is newer than any listing, so a listing that lands later (a retry) never puts an older
    // view of a session over one the watch delivered. (The watch has no removal event: a deleted session is archived or simply absent from
    // the next listing, and a listing never brings back one it does not hold.)
    const watched = new Map<string, SessionView>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    // A listing that fails (the engine busy at the window's first paint) is asked again, 5 tries in all, instead of leaving the list empty.
    const load = (attempt: number): void => {
      const asked = api.sessions?.list?.();
      if (asked === undefined) return setListedOnce(true);
      asked.then(
        (listed) => { if (live) setListedOnce(true); if (live) setSessions([...listed.map((x) => watched.get(x.id) ?? x), ...[...watched.values()].filter((w) => !listed.some((x) => x.id === w.id))]); },
        (err: unknown) => {
          console.warn(`sidebar: the sessions listing failed (attempt ${attempt + 1} of ${LISTING.tries}): ${errorWords(err)}`);
          if (live) setListedOnce(true);
          if (live && attempt + 1 < LISTING.tries) timer = setTimeout(() => { if (live) load(attempt + 1); }, LISTING.delayMs(attempt));
        },
      );
    };
    load(0);
    // A session started outside the window (the CLI, another window, a bot's coding task) or changed anywhere shows
    // without a remount (`sessions.watch`, code sessions only). A watch the core could not open at first (its plugin's connection
    // was not up yet) is opened again by the SDK, which hands the values after that to this listener; what happened before it
    // opened was not delivered, so when its open is late (it settled a second or more after it was asked) the sessions are listed
    // once more; a first-try open adds no second listing.
    const askedAt = Date.now();
    const stop = api.sessions?.watch?.((v: SessionView) => {
      watched.set(v.id, v);
      setSessions((list) => (list.some((x) => x.id === v.id) ? list.map((x) => (x.id === v.id ? v : x)) : [...list, v]));
    });
    void (stop as { opened?: Promise<void> } | undefined)?.opened?.then(() => { if (live && Date.now() - askedAt >= LISTING.lateMs) load(0); }, () => undefined);
    return () => {
      live = false;
      if (timer !== undefined) clearTimeout(timer);
      stop?.();
      stopComputers?.();
      stopActivity?.();
    };
  }, [api, core]);

  // A side chat has no row: one that waits for the person is told on its session's.
  const asking = new Map<string, SessionView>();
  for (const x of every) if (x.sideOf !== undefined && needsYouCount(x.needsYou) > 0) asking.set(x.sideOf, x);
  const rowOf = (own: SessionView): SidebarSession => {
    const chat = asking.get(own.id);
    const s = chat === undefined || needsYouCount(own.needsYou) > 0 ? own : { ...own, needsYou: chat.needsYou };
    // A coding session's own level; without one it follows its computer's.
    const level = s.level ?? levels.get(s.computer);
    const { mood } = sessionShardState({
      status: s.status,
      failure: s.failure,
      needsYou: s.needsYou,
      activity: sessionActivity.get(s.id),
      environmentOff: offlineComputers.has(s.computer),
    });
    return {
      id: s.id,
      title: s.title !== undefined && s.title.trim() !== "" ? s.title : s.chat !== undefined ? S.untitledChat : S.untitled,
      status: s.status === "idle" && s.failure === undefined ? "idle" : agentStatus(s),
      mood,
      ...(s.branch ? { branch: s.branch } : {}), ...(inWorktree(s) ? { tree: true as const } : {}),
      // Nothing changed is no number.
      ...(s.changes ? { changes: s.changes, added: s.added ?? 0, removed: s.removed ?? 0 } : {}),
      ...(s.prs?.length ? { prs: s.prs } : {}),
      ...(s.needsYou ? { needsYou: s.needsYou } : {}), ...(s !== own ? { asksIn: chat!.id } : {}),
      ...(s.inputQuestion ? { inputQuestion: true as const } : {}),
      ...(s.backend ? { backend: s.backend, look: looks.get(s.backend) } : {}),
      computer: s.computer, ...(talk?.session === s.id ? { talks: true as const } : {}),
      ...(offlineComputers.has(s.computer) ? { offline: true } : {}),
      ...(s.waiting?.app !== undefined && (s.status === "idle" || s.status === "ready") ? { waitsFor: s.waiting.app, ...(s.waiting.locked === true ? { waitsLocked: true as const } : {}) } : {}),
      ...(s.transcript !== undefined ? { transcript: s.transcript } : {}),
      ...(level !== undefined ? { level: (s.chat !== undefined ? CHAT_LEVEL_WORDS : LEVEL_WORDS)[level]?.short ?? level } : {}), ...(s.computer === here && s.root !== undefined ? { here: true } : {}),
      ...(s.chat !== undefined ? { chat: true as const, ...(here !== undefined && s.computer !== here ? { elsewhere: s.computer } : {}) } : {}),
      ...(s.pinned ? { pinned: true } : {}), ...(s.label !== undefined ? { label: s.label } : {}), ...(s.archived ? { archived: true, ...(s.archivedWhy ? { why: s.archivedWhy } : {}) } : {}), ...(s.unread ? { unread: true } : {}),
      // What the engine never moves has no such row (a bot's task, a project's session without its project, one that works on another environment); the rest it says itself.
      ...(s.kind === "coding" && s.bot === undefined && (s.project === undefined || s.project.id === s.id) && s.sideOf === undefined && !s.archived && s.computer === here && reachable.length > 0 ? { moveTo: reachable } : {}),
      // A chat another environment runs is brought here.
      ...(s.chat !== undefined && s.project === undefined && s.sideOf === undefined && !s.archived && here !== undefined && s.computer !== here && s.computer !== undefined && !offlineComputers.has(s.computer) ? { moveTo: [here] } : {}),
      ...(s.kind === "coding" && s.bot === undefined && s.parent === undefined && s.project === undefined ? { joins: true as const } : {}),
      ...(s.kind === "coding" && !s.archived && s.backend !== undefined && branching.has(s.backend) ? { branches: true as const } : {}),
      ...(canNest(s) ? { nests: { ...(parents.has(s.id) ? { under: parents.get(s.id)! } : {}) } } : {}),
      ...(s.kind === "coding" ? { exports: true as const, ...(s.archived ? {} : { awake: s.awake === true }) } : {}),
    };
  };
  // Code sessions by project folder: a coding session the person started, and a bot's coding task (an agent), which is
  // a code session too. One that came from another stands under it, in that one's folder.
  const listed = sessions.filter((x) => (x.kind === "coding" || x.kind === "agent") && !leftTheList(x));
  const parents = parentsIn(listed);
  const byId = new Map(listed.map((s) => [s.id, s]));
  const projects: SidebarProject[] = [];
  const team = new Map<string, SessionView[]>();
  const place = (row: SidebarSession, pinned: boolean) => {
    const id = pinned ? "moss:pinned" : "moss:projects";
    let group = projects.find((p) => p.id === id);
    if (group === undefined) projects.push((group = { id, path: id, name: pinned ? windowText("moss.sidebar.dynamic.pinned") : windowText("moss.sidebar.dynamic.projects"), sessions: [] }));
    group.sessions.unshift(row);
  };
  for (const row of listed) {
    const s = byId.get(topOf(row.id, parents))!;
    // One in a worktree stands in its project's place; with none of the project's own folder here, all its worktrees share one by its name.
    const tree = projectOf(s, listed);
    const path = tree?.path ?? s.root ?? `home/${s.computer}`;
    // The person's own label comes before the folder: those that share one stand together.
    const own = s.pinned ? { id: "moss:pinned", name: windowText("moss.sidebar.dynamic.pinned") } : s.label !== undefined ? { id: `moss:label:${s.label.toLowerCase()}`, name: s.label } : undefined;
    // A project stays together: pinned, it is its whole group that stands first.
    // The runs of a coding routine stand under it.
    const run = s.kind === "coding" && s.startedBy?.kind === "routine" && !s.project && own === undefined ? s.startedBy.routine : undefined;
    if (run !== undefined) {
      const about = routines?.find((r) => r.id === run), name = about?.name ?? s.title ?? S.untitled;
      let of = projects.find((p) => p.id === `routine:${run}`);
      if (of === undefined) projects.push((of = { id: `routine:${run}`, path: name, name, routine: true, sessions: [] }));
      // Each by its time; a name of its own (the person's, or the routine's from before it was renamed) stands before it.
      const since = about?.running === s.id ? about.needsYouSince : undefined, at = since === undefined ? runTitle(s.startedAt, Date.now()) : needsYouWords(since, Date.now());
      // What a run started stands under it.
      of.sessions.push(row === s ? { ...rowOf(s), title: s.title === undefined || s.title === name ? at : `${s.title} · ${at}` } : rowOf(row));
      continue;
    }
    // A project is one row, its main conversation's (below).
    if (row.project) { team.set(row.project.id, [...(team.get(row.project.id) ?? []), row]); continue; }
    const id = own !== undefined ? own.id : s.chat ? CHATS : tree !== undefined && tree.path === undefined ? `worktrees:${s.computer}/${tree.name}` : path;
    let project = projects.find((p) => p.id === id);
    if (!project) {
      project = own !== undefined
        ? { id, path: own.name, sessions: [], name: own.id.startsWith("moss:label:") ? labelText(own.name) : own.name }
        : id === CHATS ? { id, path: S.chats, sessions: [], name: S.chats }
        : { id, path, sessions: [], name: tree?.name ?? folderName(path), ...(here !== undefined && s.computer !== undefined && s.computer !== here ? { elsewhere: s.computer } : {}) };
      projects.push(project);
    }
    project.sessions.push(rowOf(row));
  }
  // One row per project, with what waits or runs in any of its sessions: the pinned ones first under "Pinned", the others under "Projects".
  const elsewhere = (known ?? []).filter((p) => p.finishedAt === undefined && p.computer !== here && p.pinned);
  const rows = [...team].map(([id, all]) => ({ id, all, about: known?.find((p) => p.id === id) }));
  const order = (id: string) => { const at = (known ?? []).findIndex((p) => p.id === id); return at < 0 ? Infinity : at; };
  for (const { id, all, about } of rows.sort((a, b) => order(a.id) - order(b.id)).reverse()) {
    const lead = all.find((s) => s.id === id), members = all.filter((s) => s.id !== id), base = lead ?? members[0]!;
    // A side chat of any of them that waits counts too; the main conversation's own is opened by the press.
    const chat = lead === undefined || needsYouCount(lead.needsYou) > 0 ? undefined : asking.get(lead.id);
    const count = (k: "cards" | "questions") => all.reduce((n, s) => n + ((needsYouCount(s.needsYou) > 0 ? s : asking.get(s.id))?.needsYou?.[k] ?? 0), 0), needs = { cards: count("cards"), questions: count("questions") };
    const row = rowOf({ ...base, id, title: about?.name ?? base.project!.name, ...(needs.cards + needs.questions > 0 ? { needsYou: needs } : { needsYou: undefined }) } as SessionView);
    if (row.mood === "idle" && members.some((s) => s.status === "prompting" || s.status === "starting")) row.mood = "working";
    delete row.backend;
    // (Its main conversation not listed here: nothing here can move it.)
    if (lead === undefined) delete row.moveTo;
    const pinned = about?.pinned ?? lead?.pinned === true;
    place({ ...row, mark: about ?? {}, of: members.map((s) => s.id), ...(chat !== undefined ? { asksIn: chat.id } : {}), ...(pinned ? { pinned: true } : {}) }, pinned);
  }
  // A pinned one whose conversation isn't here yet: opened, it is brought here first (`go`).
  for (const p of elsewhere) if (!team.has(p.id)) place({ id: p.id, title: p.name, status: "idle", mark: p, computer: p.computer, pinned: true, away: true, ...(p.offline ? { offline: true } : {}), ...((p.state?.needsYou ?? 0) > 0 ? { needsYou: { cards: p.state!.needsYou, questions: 0 } } : {}) }, true);
  const begun = new Map(sessions.map((s) => [s.id, s.startedAt]));
  for (const p of projects) if (p.routine) p.sessions.sort((a, b) => begun.get(b.id)! - begun.get(a.id)!);
  // Two of the same title in one place, one of them in a worktree: its branch's name tells them apart.
  for (const { sessions: rows } of projects) for (const r of rows) if (r.tree && rows.some((x) => x !== r && x.title === r.title)) r.twin = true;
  for (const project of projects) project.sessions = nested(project.sessions, parents);
  // What is pinned, a routine whose run waits, the projects, the labels by name, the folders, then the other routines.
  const rank = (p: SidebarProject) => (p.id === "moss:pinned" ? 0 : p.id === "moss:projects" ? 1 : p.id.startsWith("moss:label:") ? 2 : !p.routine ? 3 : p.sessions.some((x) => needsYouCount(x.needsYou) > 0) ? 0.5 : 4);
  projects.sort((a, b) => rank(a) - rank(b) || (rank(a) === 2 ? a.name.localeCompare(b.name) : 0));

  // What a hidden sidebar still has to tell: a session that needs an answer (the one shown has its own card in view, a side chat's may not be) and the link being down.
  const notice = projects.reduce((n, p) => n + p.sessions.filter((x) => (x.id !== shownId || x.asksIn !== undefined) && (needsYouCount(x.needsYou) > 0 || x.status === "needs-you")).length, 0) + (link !== undefined && (link.state === "unreachable" || link.state === "offline") ? 1 : 0);
  const told = props.onNotice;
  useEffect(() => { told?.(notice); }, [notice, told]);

  const apps: SidebarApp[] = useSpotEntries("sidebar.app").entries.flatMap((e) => {
    const opens = e.fields?.opens;
    const title = fieldText(e.fields?.title);
    if (typeof opens !== "string" || title === undefined) return [];
    // A button whose `opens` names a place the shell has a glyph for wears that glyph, drawn in the text colour, whichever
    // plugin's it is (no plugin's id decides it, F2b); any other wears its own icon.
    const glyph = GLYPHS[opens];
    const icon = glyph ? { glyph } : typeof e.fields?.icon === "string" ? { url: e.fields.icon } : undefined;
    // Its component, the button's badge: by its ref (the runtime's `ref`, or `<plugin>#<id>` in the gallery's).
    const badgeRef = (e as { ref?: string }).ref ?? `${e.pluginId}#${(e as { id?: string }).id ?? ""}`;
    return [{ id: opens, title, ...(icon ? { icon } : {}), badgeRef }];
  });

  // An app's name travels with the route as `title`: the window's title bar reads it there (the shell does not declare `sidebar.app`, so it cannot list the apps itself).
  const go = (r: SidebarRoute) => {
    const to = toShellRoute(r);
    const app = r.kind === "app" ? apps.find((a) => a.id === r.appId) : undefined;
    const goes = () => props.navigate(app !== undefined ? { ...to, params: { ...to.params, title: app.title } } : to);
    const away = r.kind === "agent" && projects.some((p) => p.sessions.some((x) => x.id === r.agentId && x.away));
    if (!away || !core || r.kind !== "agent") return goes();
    setRefused(undefined);
    void core.call("projects.openSession", { project: r.agentId, session: r.agentId }).then((got: { refused?: { why?: string } } | undefined) => {
      if (got?.refused === undefined) return goes();
      setRefused(typeof got.refused.why === "string" ? saidWords(got.refused.why) : S.notDone);
      props.navigate({ route: "projects", params: {} });
    }, (e: unknown) => { setRefused(e instanceof Error && e.message !== "" ? errorWords(e) : S.notDone); props.navigate({ route: "projects", params: {} }); });
  };

  const [refused, setRefused] = useState<string | undefined>();
  const settingsAt = (section: string) => props.navigate({ route: "settings", params: { section } });
  // A row's menu. What asks the engine is the person's own press there; a refusal changes nothing in the list, and is said.
  const openLink = useOpenLink();
  const windows = props.windows ?? [];
  const ask = (method: string, params: unknown) => {
    setRefused(undefined);
    void (core!.call as (m: string, p: unknown) => Promise<unknown>)(method, params).catch((e: unknown) => setRefused(e instanceof Error && e.message !== "" ? errorWords(e) : S.notDone));
  };
  const sessionMenu: SidebarProps["sessionMenu"] = props.onOpenWindow === undefined && !core ? undefined : {
    ...(props.onOpenWindow !== undefined ? { onWindow: (id: string) => (windows.includes(id) ? go({ kind: "agent", agentId: id }) : props.onOpenWindow?.(id)) } : {}),
    onOpenPr: (_id: string, url: string) => void openLink(url).catch(() => false),
    onCopy: (text: string) => void copyText(text).then((ok) => setRefused(ok ? undefined : notCopied())),
    ...(core ? { onOrganize: (id: string, edit: object) => ask("session.organize", { id, edit }), onDelete: (id: string) => ask("session.delete", { id }),
      ...(api.computers?.list === undefined ? {} : { isOut: async (computer: string) => { const all: readonly ComputerView[] = await api.computers!.list!(); return all.length > 0 && !all.some((c) => c.name === computer || c.aliases?.includes(computer) === true); } }), onFolder: (id: string, program?: string) => ask("session.folderOpen", { id, ...(program === undefined ? {} : { program }) }),
      programs: () => (core.call as (m: string, p: unknown) => Promise<{ programs: { id: string; name: string }[] }>)("session.programs", {}).then((r) => r.programs) } : {}),
    ...(core ? { onMove: (id: string, title: string, to: string) => { const s = sessions.find((x) => x.id === id); move.open(id, title, to, s?.project !== undefined ? "project" : s?.chat !== undefined); }, onExport: (id: string) => ask("session.export", { id }), onAwake: (id: string, on: boolean) => ask("session.keepAwake", { id, on }) } : {}),

    ...(core && known !== undefined ? { onNewProject: (id: string) => props.navigate({ route: "projects", params: { new: "1", join: id } }) } : {}),
    ...(core && (known ?? []).length > 0 ? {
      projects: (known ?? []).filter((p) => p.finishedAt === undefined).map((p) => ({ id: p.id, name: p.name })),
      onProject: (session: string, project: string) => {
        setRefused(undefined);
        void (core.call as (m: string, p: unknown) => Promise<{ refused?: { why: string } } | undefined>)("projects.moveSession", { session, project }).then((r) => setRefused(r?.refused === undefined ? undefined : saidWords(r.refused.why)), (e: unknown) => setRefused(e instanceof Error ? errorWords(e) : S.notMoved));
      },
    } : {}),
    ...(core ? {
      onNest: (id: string, under: string | null) => {
        setRefused(undefined);
        void (core.call as (m: string, p: unknown) => Promise<unknown>)("session.organize", { id, edit: { under } }).catch((e: unknown) => setRefused(e instanceof Error && e.message !== "" ? errorWords(e) : S.notNested));
      },
      placesFor: (id: string) => placesFor(id, listed).map((s) => ({ id: s.id, title: s.title?.trim() ? s.title : S.untitled, ...(s.root === undefined ? {} : { folder: folderName(s.root) }) })),
    } : {}),
    // A coding session has a level of its own, changed under its box: it opens there. An agent's task has its environment's, changed in Settings.
    onLevel: (id: string) => props.navigate(sessions.find((x) => x.id === id)?.kind === "coding" ? { route: "agent", params: { session: id, wish: "level" } } : { route: "settings", params: { section: "levels" } }),
    onBranchOff: (id: string) => props.navigate({ route: "agent", params: { session: id, wish: "branch" } }),
  };
  // Every agent is asked at once, on one press.
  const find = () => {
    if (!core) return;
    const nth = ++lookedFor.current, late = cameLate.current;
    cameLate.current = undefined;
    // (The engine takes what it listed for a quarter of an hour.)
    if (late !== undefined && Date.now() - late.at < 10 * 60_000) return setOutside(late.list);
    const show = (list: NonNullable<typeof outside>) => { if (nth === lookedFor.current) setOutside(list); else if (list.rows.length > 0) cameLate.current = { at: Date.now(), list }; };
    setOutside({ looking: true, rows: [], failed: [] });
    void core.call("agent.listOutside", {}).then((r: { sessions: { token: string; folder: string; title: string; updatedAt?: number; backend?: string }[]; failed?: string[] }) => {
      const name = (id: string | undefined) => sources.find((b) => b.id === id)?.name ?? id, many = new Set(r.sessions.map((x) => x.backend)).size > 1;
      show({
        looking: false, failed: (r.failed ?? []).map((id) => name(id)!),
        rows: r.sessions.map(({ backend, ...x }) => ({ ...x, ...(many && backend !== undefined ? { agent: name(backend)! } : {}) })).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)),
      });
    }, () => show({ looking: false, rows: [], failed: sources.map((b) => b.name) }));
  };
  const closeFound = useCallback(() => { lookedFor.current++; setOutside(undefined); }, []);
  // The search window has it too: the shell gets the way to it while an agent here can be asked.
  const findNow = useRef(find);
  findNow.current = () => { if (collapsed) setCollapsed(() => false); if (props.side === "chat") props.onSide?.("code"); find(); };
  const { onFinds } = props, canFind = core !== undefined && sources.length > 0;
  useEffect(() => { if (!canFind) return; onFinds?.(() => findNow.current()); return () => onFinds?.(undefined); }, [canFind, onFinds]);
  const everyArchived = sessions.filter((x) => (x.kind === "coding" || x.kind === "agent") && x.archived === true).map((x) => rowOf(x));

  // The page that moves a session lies over the window, so it steps aside while a request waits in what the window shows: it never lies over one.
  const asks = [...projects.flatMap((p) => p.sessions), ...everyArchived].some((x) => needsYouCount(x.needsYou) > 0 && (shownId === undefined || shownId === x.id));
  const call = useCallback((method: string, params: unknown) => (core!.call as (m: string, p: unknown) => Promise<unknown>)(method, params), [core]);
  const move = useMoveSession({ call: core ? call : undefined, aside: asks, onOpen: (id) => go({ kind: "agent", agentId: id }) });

  // What the list shows: the side's own. (What waits is counted over both, above; the switch says so of the side that isn't shown.)
  const side = props.onSide === undefined ? undefined : props.side ?? "code";
  const ofSide = (x: SidebarSession) => side === undefined || (x.chat === true) === (side === "chat");
  const groups = side === undefined ? projects
    : projects.flatMap((p) => { const mine = p.sessions.filter(ofSide); return p.id === CHATS || (side === "chat" && !p.id.startsWith("moss:")) || mine.length === 0 ? [] : [{ ...p, sessions: mine }]; });
  const newest = new Map(sessions.map((x) => [x.id, x.updatedAt]));
  const chats = side === "chat" ? projects.filter((p) => p.id === CHATS).flatMap((p) => p.sessions).filter((row) => row.heading !== true).map(({ depth: _depth, ...row }) => row).sort((a, b) => (newest.get(b.id) ?? 0) - (newest.get(a.id) ?? 0)) : undefined;
  const archived = everyArchived.filter(ofSide);
  const waitsThere = side !== undefined && projects.some((p) => p.sessions.some((x) => !ofSide(x) && x.id !== shownId && (needsYouCount(x.needsYou) > 0 || x.status === "needs-you")));

  const page = move.page === null ? null : createPortal(move.page, document.querySelector<HTMLElement>(".cl-window") ?? document.body);
  if (collapsed) return page;
  return (
    <>
    {page}
    <Sidebar
      route={toSidebarRoute(props.route)}
      onNavigate={go}
      projects={groups}
      {...(side !== undefined ? { side, onSide: props.onSide!, ...(waitsThere ? { sideWaits: side === "chat" ? "code" as const : "chat" as const } : {}) } : {})}
      {...(chats !== undefined ? { chats } : {})}
      {...(canFind && side !== "chat" ? { discovery: {
        onFind: find, onClose: closeFound, ...(outside === undefined ? {} : { list: outside }),
        onOpen: (token: string) => {
          setRefused(undefined);
          void core!.call("agent.adoptOutside", { token }).then((result) => go({ kind: "agent", agentId: result.session }), (e: unknown) => setRefused(e instanceof Error && e.message !== "" ? errorWords(e) : S.notOpened));
        },
      } } : {})}
      {...(core && talk !== undefined ? { onEndTalk: () => ask("talk.end", { id: talk.id }) } : {})}
      apps={apps}
      projectsPage
      renderAppBadge={(app) => (app.badgeRef !== undefined ? <Spot name="sidebar.app" only={app.badgeRef} props={{}} /> : null)}
      account={account}
      {...(link ? { link } : {})}
      onNew={() => (side === "chat" ? props.navigate({ route: "new", params: { chat: "1" } }) : go({ kind: "new" }))}
      onNewSession={() => go({ kind: "new" })}
      {...(props.onSearch !== undefined ? { onSearch: props.onSearch } : {})}
      {...(props.places !== undefined ? { places: props.places } : {})}
      // Closing a tab drops the panels of the tab shown, so only its row has the button; another tab has nothing to drop.
      {...(props.onClose ? { canCloseAgent: (id: string) => props.route.route === "agent" && props.route.params.session === id, onCloseAgent: (id: string) => void Promise.resolve(props.onClose?.(id)).catch(() => undefined) } : {})}
      onOpenSettings={() => go({ kind: "settings" })}
      onOpenUsage={() => settingsAt("moss/usage#settings")}
      accountLinks={{ onLanguage: () => settingsAt("languages"), onDevices: () => settingsAt("devices"), onKeys: () => settingsAt("keys"), onHelp: () => void openLink(HELP).catch(() => false), onFeedback: () => void openLink(FEEDBACK).catch(() => false), onApps: () => void openLink(APPS).catch(() => false) }}
      {...(plan !== undefined ? { plan } : {})}
      {...(update !== undefined ? { update, onUpdate: () => ask("app.installUpdate", {}) } : {})}
      onOutputs={() => props.navigate({ route: "library", params: { title: S.outputs } })}
      onPlugins={() => go({ kind: "plugins" })}
      onToggleCollapsed={() => setCollapsed((c) => !c)}
      windows={windows}
      {...(props.onOpenWindow !== undefined ? { onOpenWindow: props.onOpenWindow } : {})}
      {...(sessionMenu !== undefined ? { sessionMenu } : {})}
      {...(refused !== undefined ? { refused, onRefusedSeen: () => setRefused(undefined) } : {})}
      archived={archived}
    />
    </>
  );
}

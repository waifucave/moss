import { windowText } from "./window-text";
// The sidebar (the `sidebar` spot, spec §5.5), laid out the way a desktop agent app's is: room for the
// window's controls at the top, then New, Search, Outputs, Plugins and More, then the code sessions grouped
// by project folder (MOSS Code's window has no bots, spec §9.4), banners for safe mode, the pause switch and the link to the main computer, and the
// account with the settings gear at the bottom. Collapsed, it is a rail of icons, each with its
// accessible name. It paints no background of its own: the window frame puts the sidebar's material
// (or its solid colour) behind it.
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { HelpMark, MossIcon, ProjectMark, SessionShard, sessionShardState, useKept } from "@waifucave/moss-plugin-sdk/ui";
import {
  IconRelaunch,
  IconArchive,
  IconArrow,
  IconBranch,
  IconPullRequest,
  IconChart,
  IconAccountChevron,
  IconChevronDown,
  IconChevronRight,
  IconClose,
  IconOwnWindow,
  IconGear,
  IconGlobe,
  IconGrid,
  IconLink,
  IconMore,
  IconMoreSmall,
  IconElsewhere,
  IconOffline,
  IconOutputs,
  IconPause,
  IconTalks, IconWaits,
  IconPlugins,
  IconPlus,
  IconPlusSmall,
  IconPlaceBack,
  IconPlaceForward,
  IconSearch,
  IconShield,
  IconSidebar,
} from "./icons";
import { AccountMenu, PlanRing, planName } from "./AccountMenu";
import { Recents, SideSwitch } from "./Recents";
import { OutsideList } from "./OutsideList";
import { SessionMenu } from "./SessionMenu";
import { labelText, S } from "./strings";
import { needsYouCount } from "./types";
import type { AgentStatus, AppUpdate, SidebarApp, SidebarProject, SidebarProps, SidebarRoute, SidebarSession, TranscriptView } from "./types";

const ARCHIVED = "moss:archived";
/** The one group of the chats (`SessionView.chat`), each of which has a folder of its own that says nothing to a person. */
export const CHATS = "moss:chats";
/** A session whose own sessions are folded away under it, in the kept list of what is folded. */
const under = (id: string) => `under:${id}`;
/** The steps a row goes in at most: past them only the order says whose it is. */
const MAX_STEPS = 4;
const FINISHED: ReadonlySet<AgentStatus | "idle"> = new Set(["completed", "failed", "stopped", "stalled", "crashed", "sign-in"]);

export function sameRoute(a: SidebarRoute, b: SidebarRoute): boolean {
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case "agent":
      return a.agentId === (b as typeof a).agentId;
    case "app":
      return a.appId === (b as typeof a).appId;
    default:
      return true;
  }
}


const SAFE_ASSET = /^(blob:|data:image\/|moss-asset:)/i;

/** The rows drawn: a session's own sessions follow it, each a step further in, and go with it when it is folded; what waits in them is then
 *  told on its row. */
export function drawnRows(sessions: readonly SidebarSession[], folded: (id: string) => boolean): { session: SidebarSession; has: boolean; folded: boolean; waits: boolean }[] {
  const out: { session: SidebarSession; has: boolean; folded: boolean; waits: boolean }[] = [];
  let shut: { row: (typeof out)[number]; depth: number } | undefined;
  sessions.forEach((session, i) => {
    const depth = session.depth ?? 0;
    if (shut !== undefined && depth > shut.depth) {
      if (needsYouCount(session.needsYou) > 0 || session.status === "needs-you") shut.row.waits = true;
      return;
    }
    const has = (sessions[i + 1]?.depth ?? 0) > depth;
    const row = { session, has, folded: has && folded(session.id), waits: false };
    out.push(row);
    shut = row.folded ? { row, depth } : undefined;
  });
  return out;
}


/** A name that fades out at its end when it does not fit (docs/brand.md, "the fade"; never an "…"): measured, so one that fits never fades.
 *  The fade's length is the window's `--cl-fade`. */
export function Fade({ className, children }: { className: string; children: ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const e = ref.current;
    if (e === null) return;
    const measure = () => {
      if (e.scrollWidth > e.clientWidth + 0.5) e.setAttribute("data-cut", "");
      else e.removeAttribute("data-cut");
    };
    measure();
    if (typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver(measure);
    ro.observe(e);
    return () => ro.disconnect();
  }, [children]);
  return <span className={className} ref={ref}>{children}</span>;
}

/** The session's pull requests: the one that is still open says the state, else the newest; the count where there are several. */
function PullRequests({ prs }: { prs: NonNullable<SidebarSession["prs"]> }) {
  const lead = prs.find((p) => p.state === "open" || p.state === "draft") ?? prs[0]!;
  const label = S.prs(prs.length, lead.state, lead.checks);
  return (
    <span className="cl-sidebar__branch cl-sidebar__prs" data-state={lead.state} data-checks={lead.checks} role="img" aria-label={label} title={label}>
      <IconPullRequest />
      {prs.length > 1 && <span>{prs.length}</span>}
    </span>
  );
}

/** The row's name, to write anew: Return or leaving it keeps it, Escape doesn't. */
function NameField({ title, label, max = 200, onDone }: { title: string; /** What it is for, when not the name. */ label?: string; max?: number; onDone: (title: string | undefined) => void }) {
  const [name, setName] = useState(title);
  const field = useRef<HTMLInputElement>(null);
  const over = useRef(false);
  useEffect(() => { field.current?.focus(); field.current?.select(); }, []);
  const done = (keep: boolean) => {
    if (over.current) return;
    over.current = true;
    const next = name.trim();
    onDone(keep && next !== "" && next !== title ? next : undefined);
  };
  return (
    <input ref={field} className="cl-sidebar__name-field" type="text" maxLength={max} value={name} aria-label={label ?? S.renameLabel(title)} spellCheck={false}
      onChange={(e) => setName(e.target.value)} onBlur={() => done(true)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter") { e.preventDefault(); done(true); }
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done(false); }
      }} />
  );
}

/** Only an open menu needs to check all the rows for a request in the page beside it. */
const asksHere = (props: SidebarProps): boolean =>
  (props.projects ?? []).some((p) => p.sessions.some((x) => needsYouCount(x.needsYou) > 0 && (props.route.kind !== "agent" || props.route.agentId === x.id)));

/** A session's row. `fold`: it has sessions of its own under it, and an arrow to fold them away. */
function SessionRow({ session, props, fold }: { session: SidebarSession; props: SidebarProps; fold?: { folded: boolean; /** Something waits in one that is folded away. */ waits: boolean; onFold: () => void } }) {
  const target: SidebarRoute = { kind: "agent", agentId: session.id };
  const selected = sameRoute(props.route, target) || (props.route.kind === "agent" && session.of?.includes(props.route.agentId) === true);
  const finished = FINISHED.has(session.status);
  const derived = sessionShardState({ status: session.status, needsYou: session.needsYou });
  const mood = session.mood ?? derived.mood;
  const reminder = session.inputQuestion && !derived.attention && !fold?.waits;
  const attention = derived.attention ?? (fold?.waits || reminder ? "needs-you" as const : undefined);
  const backend = session.look ?? { id: session.backend ?? "agent", name: session.backend ?? windowText("moss.sidebar.dynamic.agent") };
  const unread = session.unread === true && attention === undefined && !selected && mood !== "thinking" && mood !== "working";
  const statusLabel = [backend.name, session.computer, attention ? S.agentStatus[attention] : unread ? S.unread : mood].filter(Boolean).join(", ");
  // In a window of its own: a small mark, and a click brings that window forward (the shell's navigate does it).
  const own = props.windows?.includes(session.id) === true;
  const does = props.sessionMenu;
  const dots = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState(false);
  const closeMenu = useCallback(() => setMenu(false), []);
  const [naming, setNaming] = useState<false | "title" | "label">(false);
  // Once the name is written the keyboard is back on the row's dots, where it came from.
  const named = useRef(false);
  useLayoutEffect(() => {
    if (!naming && named.current) dots.current?.focus();
    named.current = naming !== false;
  }, [naming]);
  // At the row's end stands one mark: what asks for the person, else that it can't be reached, else that it waits for them to stop using an app, else that it works or is new.
  const offline = session.offline === true && attention === undefined;
  const waitsFor = attention === undefined && !offline ? session.waitsFor : undefined;
  // One the person talks with says so before anything but what asks for them.
  const talks = session.talks === true && attention === undefined;
  const marked = talks || offline || waitsFor !== undefined || attention !== undefined || unread || mood === "thinking" || mood === "working";
  const pr = session.prs?.find((x) => x.state === "open" || x.state === "draft") ?? session.prs?.[0];
  return (
    <li className="cl-sidebar__agent" data-status={session.status} data-own-window={own || undefined} data-depth={session.depth || undefined} data-attention={attention} data-waits={waitsFor !== undefined || talks || undefined} data-menu={menu || undefined} {...(session.depth ? { style: { "--cl-steps": Math.min(session.depth, MAX_STEPS) } as CSSProperties } : {})}>
      {naming && (
        <NameField key={naming} title={naming === "title" ? session.title : session.label ?? ""} {...(naming === "label" ? { label: S.labelName(session.title), max: 40 } : {})} onDone={(words) => {
          setNaming(false);
          if (words !== undefined) does?.onOrganize?.(session.id, naming === "label" ? { label: words } : { title: words });
        }} />
      )}
      <button
        type="button"
        hidden={naming !== false}
        className="cl-sidebar__row cl-sidebar__row--nested"
        aria-current={selected ? "page" : undefined}
        data-session={session.id}
        title={[session.title, [session.backend ? backend.name : undefined, session.computer].filter(Boolean).join(" · "), session.branch ? S.branch(session.branch, session.changes, session.added, session.removed) : undefined].filter(Boolean).join("\n")}
        onClick={(e) => {
          // A shift-click opens the session in a window of its own.
          if (e.shiftKey && props.onOpenWindow !== undefined && !own) { e.preventDefault(); props.onOpenWindow(session.id); return; }
          props.onNavigate(session.asksIn === undefined ? target : { kind: "agent", agentId: session.asksIn });
        }}
        onContextMenu={does === undefined ? undefined : (e) => { e.preventDefault(); setMenu(true); }}
      >
        {/* A row is the session's name (the owner, 12-20): no shard and no agent icon. Its state is one small dot, drawn
            only while it works or waits on the person; the agent and the environment are in its tooltip. */}
        {session.mark !== undefined && <ProjectMark id={session.id} icon={session.mark.icon} colour={session.mark.colour} size={16} />}
        <span className="cl-sidebar__names">
          <Fade className="cl-sidebar__title">{session.title}</Fade>
          {session.backend && <small className="cl-sidebar__where">
            <Fade className="cl-sidebar__title">{[backend.name, session.computer].filter(Boolean).join(" · ")}</Fade>
          </small>}
          {session.why !== undefined && <small className="cl-sidebar__why" title={session.why}><Fade className="cl-sidebar__title">{session.why}</Fade></small>}
        </span>
        {session.label && <Fade className="cl-sidebar__row-label">{labelText(session.label)}</Fade>}
        {fold !== undefined && <span className="cl-sidebar__fold-room" aria-hidden="true" />}
        {session.elsewhere !== undefined && <span className="cl-sidebar__elsewhere" role="img" aria-label={S.onEnvironment(session.elsewhere)} title={S.onEnvironment(session.elsewhere)}><IconElsewhere /></span>}
        {own && (
          <span className="cl-sidebar__own-window" role="img" aria-label={S.inOwnWindow} title={S.inOwnWindow}>
            <IconOwnWindow />
          </span>
        )}
        {/* A worktree of its own: the branch's sign, its name in words only where a row beside it has the same title. */}
        {session.tree && !session.prs?.length && <span className="cl-sidebar__branch cl-sidebar__tree" role="img" aria-label={S.inWorktree(session.branch)} title={S.inWorktree(session.branch)}>
          <IconBranch />
          {session.twin && session.branch !== undefined && <Fade className="cl-sidebar__tree-name">{session.branch.split("/").pop()!}</Fade>}
        </span>}
        {/* Its pull requests only (the look reference of 2026-12-22): the branch and its lines are in the tooltip, under the box and in the overview. */}
        {session.prs?.length ? <PullRequests prs={session.prs} /> : null}
        <span className="cl-sidebar__end" data-empty={(!marked && fold === undefined && !session.prs?.length && !session.tree) || undefined}>
          {talks ? <span className="cl-sidebar__talks" role="img" aria-label={S.talks} title={S.talks}><IconTalks /></span> : offline
            ? <span className="cl-sidebar__offline" role="img" aria-label={S.offlineOn(session.computer)} title={S.offlineOn(session.computer)}><IconOffline /></span>
            : waitsFor !== undefined ? <span className="cl-sidebar__waits" role="img" aria-label={S.waitsForApp(waitsFor, session.waitsLocked)} title={S.waitsForApp(waitsFor, session.waitsLocked)}><IconWaits /></span>
            : <span className="cl-sidebar__state" role="img" aria-label={statusLabel} title={statusLabel} data-mood={mood} data-status={attention} data-reminder={reminder || undefined} data-unread={unread || undefined} />}
        </span>
      </button>
      {fold !== undefined && !naming && (
        <button type="button" className="cl-sidebar__fold" aria-expanded={!fold.folded} aria-label={fold.folded ? S.unfold(session.title) : S.fold(session.title)} onClick={fold.onFold}>
          {fold.folded ? <IconChevronRight /> : <IconChevronDown />}
        </button>
      )}
      {session.talks === true && props.onEndTalk !== undefined && !naming && attention === undefined && (
        <button type="button" className="cl-sidebar__talk" aria-label={S.endTalk} title={S.endTalk} onClick={props.onEndTalk} />
      )}
      {finished && props.onCloseAgent && (props.canCloseAgent?.(session.id) ?? true) && (
        <button type="button" className="cl-sidebar__close" aria-label={S.close(session.title)} title={S.close(session.title)} onClick={() => props.onCloseAgent?.(session.id)}>
          <IconClose />
        </button>
      )}
      {does !== undefined && (
        <button ref={dots} type="button" className="cl-sidebar__close" data-session-menu={session.id} aria-haspopup="menu" aria-expanded={menu} aria-label={S.menu} title={S.menu} onClick={() => setMenu(!menu)}>
          <IconMoreSmall />
        </button>
      )}
      {menu && does !== undefined && (
        <SessionMenu
          opener={dots} row={{ title: session.title, ...(session.chat === true ? { chat: true as const } : {}), ...(session.pinned ? { pinned: true } : {}), ...(session.archived ? { archived: true } : {}), ...(session.level !== undefined ? { level: session.level } : {}), ...(session.transcript !== undefined ? { transcript: session.transcript } : {}) }} ownWindow={own} beside={!asksHere(props)} onClose={closeMenu}
          {...(does.onOpenPr && pr !== undefined ? { onOpenPr: () => does.onOpenPr!(session.id, pr.url) } : {})}
          {...(does.onWindow && !session.archived ? { onWindow: () => does.onWindow!(session.id) } : {})}
          {...(does.onFolder && session.here ? { onFolder: () => does.onFolder!(session.id), onProgram: (program: string) => does.onFolder!(session.id, program), ...(does.programs ? { programs: does.programs } : {}) } : {})}
          {...(does.onLevel && !session.archived ? { onLevel: () => does.onLevel!(session.id) } : {})}
          {...(does.onExport && session.exports ? { onExport: () => does.onExport!(session.id) } : {})}
          {...(does.onAwake && session.awake !== undefined ? { awake: { on: session.awake, onSwitch: (on: boolean) => does.onAwake!(session.id, on) } } : {})}
          {...(does.onBranchOff && session.branches ? { onBranchOff: () => does.onBranchOff!(session.id) } : {})}
          {...(does.onNest && does.placesFor && session.nests && !session.archived ? { nest: { places: () => does.placesFor!(session.id), ...session.nests, onPick: (under: string | null) => does.onNest!(session.id, under) } } : {})}
          {...(does.onProject && session.joins && does.projects?.length ? { projects: does.projects, onProject: (to: string) => does.onProject!(session.id, to) } : {})}
          {...(does.onNewProject && session.joins && !session.archived ? { onNewProject: () => does.onNewProject!(session.id) } : {})}
          {...(does.onMove && session.moveTo?.length ? { moveTo: session.moveTo, onMove: (to: string) => does.onMove!(session.id, session.title, to) } : {})}
          {...(does.onOrganize ? {
            ...(session.archived ? {} : { onPin: () => does.onOrganize!(session.id, { pinned: !session.pinned }), onRename: () => setNaming("title"), labels: {
              ...(session.label === undefined ? {} : { on: session.label }), all: [...new Set((props.projects ?? []).flatMap((p) => p.sessions.flatMap((x) => x.label ?? [])))].sort((a, b) => a.localeCompare(b)),
              onPick: (label: string | null) => does.onOrganize!(session.id, { label }), onNew: () => setNaming("label"),
            }, onTranscript: (transcript: TranscriptView) => does.onOrganize!(session.id, { transcript }), ...(session.unread ? {} : { onUnread: () => does.onOrganize!(session.id, { unread: true }) }) }),
            onArchive: () => does.onOrganize!(session.id, { archived: !session.archived }),
          } : {})}
          {...(does.onCopy ? { onCopyId: () => does.onCopy!(session.id), ...(session.branch ? { onCopyBranch: () => does.onCopy!(session.branch!) } : {}) } : {})}
          {...(does.onDelete ? { onDelete: () => does.onDelete!(session.id), ...(does.isOut && session.computer !== undefined ? { isOut: () => does.isOut!(session.computer!) } : {}) } : {})}
        />
      )}
    </li>
  );
}

/** The Projects page's route. */
const PROJECTS_PAGE: SidebarRoute = { kind: "app", appId: "projects" };
/** The Routines page's. */
const ROUTINES_PAGE: SidebarRoute = { kind: "app", appId: "routines" };
const waits = (s: SidebarSession) => needsYouCount(s.needsYou) > 0 || s.status === "needs-you";

/** A label's name over its sessions: a press folds them away. */
function HeadingRow({ name, fold }: { name: string; fold: { folded: boolean; waits: boolean; onFold: () => void } }) {
  return (
    <li className="cl-sidebar__agent">
      <button type="button" className="cl-sidebar__row cl-sidebar__label" aria-expanded={!fold.folded} aria-label={fold.folded ? S.unfold(name) : S.fold(name)} onClick={fold.onFold}>
        <Fade className="cl-sidebar__title">{name}</Fade>
        {fold.folded ? <IconChevronRight /> : <IconChevronDown />}
        {fold.waits && <span className="cl-sidebar__end"><span className="cl-sidebar__state" role="img" aria-label={S.agentStatus["needs-you"]} title={S.agentStatus["needs-you"]} data-status="needs-you" /></span>}
      </button>
    </li>
  );
}

function ProjectGroup({ project, folded, onFold, isFolded, onFoldRow, props }: { project: SidebarProject; folded: boolean; onFold: () => void; /** Of a session with sessions of its own under it. */ isFolded: (session: string) => boolean; onFoldRow: (session: string) => void; props: SidebarProps }) {
  // An id from React, never from the project's own id: a space or a quote in it would break `aria-controls`.
  const listId = useId();
  const sessions = folded && project.routine ? project.sessions.filter(waits) : project.sessions;
  return (
    <li className="cl-sidebar__project" data-folded={folded || undefined}>
      <div className="cl-sidebar__project-head">
        <button
          type="button"
          className="cl-sidebar__project-toggle"
          aria-expanded={!folded}
          aria-controls={folded && sessions.length === 0 ? undefined : listId}
          aria-label={folded ? S.unfold(project.name) : S.fold(project.name)}
          title={project.path}
          onClick={onFold}
        >
          {project.routine && <MossIcon name="routine" size={16} />}
          <Fade className="cl-sidebar__project-name">{project.name}</Fade>
          {project.elsewhere !== undefined && <span className="cl-sidebar__elsewhere" role="img" aria-label={S.onEnvironment(project.elsewhere)} title={S.onEnvironment(project.elsewhere)}><IconElsewhere /></span>}
          {folded ? <IconChevronRight /> : <IconChevronDown />}
        </button>
        {props.onNewSession && !project.routine && !project.id.startsWith("moss:") && ![ARCHIVED, CHATS].includes(project.id) && (
          <button type="button" className="cl-sidebar__icon-button" aria-label={S.newSessionIn(project.name)} title={S.newSessionIn(project.name)} onClick={() => props.onNewSession?.(project.id)}>
            <IconPlusSmall />
          </button>
        )}
      </div>
      {(!folded || (project.routine && sessions.length > 0)) &&
        (project.sessions.length > 0 ? (
          <ul className="cl-sidebar__sessions" id={listId}>
            {drawnRows(sessions, isFolded).map(({ session, has, folded: shut, waits }) => {
              const fold = { folded: shut, waits, onFold: () => onFoldRow(session.id) };
              return session.heading ? <HeadingRow key={session.id} name={session.title} fold={fold} /> : <SessionRow key={session.id} session={session} props={props} {...(has ? { fold } : {})} />;
            })}
          </ul>
        ) : (
          <div className="cl-sidebar__empty" id={listId}>
            {S.noSessions}
          </div>
        ))}
    </li>
  );
}

function AppIcon({ app }: { app: SidebarApp }) {
  if (app.icon && "url" in app.icon && SAFE_ASSET.test(app.icon.url)) return <img className="cl-sidebar__app-icon" src={app.icon.url} alt="" />;
  const glyph = app.icon && "glyph" in app.icon ? app.icon.glyph : "grid";
  return glyph === "globe" ? <IconGlobe /> : glyph === "archive" ? <IconArchive /> : glyph === "chart" ? <IconChart /> : <IconGrid />;
}

interface Banner {
  key: string;
  icon: ReactNode;
  text: string;
  /** Behind a question mark beside the text: what is useful but not needed here. */
  help?: string;
  action?: { label: string; onClick: () => void };
  tone: "attention" | "info";
}

function banners(props: SidebarProps): Banner[] {
  const out: Banner[] = [];
  if (props.safeMode) {
    out.push({
      key: "safe",
      icon: <IconShield />,
      text: S.safeMode,
      action: props.onOpenPluginManager ? { label: S.pluginManager, onClick: props.onOpenPluginManager } : undefined,
      tone: "attention",
    });
  }
  if (props.paused) {
    out.push({
      key: "paused",
      icon: <IconPause />,
      text: S.paused,
      action: props.onResume ? { label: S.resume, onClick: props.onResume } : undefined,
      tone: "attention",
    });
  }
  if (props.refused !== undefined) out.push({ key: "refused", icon: <IconLink />, text: props.refused, ...(props.onRefusedSeen ? { action: { label: S.refusedSeen, onClick: props.onRefusedSeen } } : {}), tone: "attention" });
  const link = props.link;
  if (link && link.state !== "connected") {
    const text = link.state === "running" ? S.running(link.main) : link.state === "unreachable" ? S.unreachable(link.main) : link.state === "takeover" ? S.takeover(link.main, link.here) : S.offline;
    out.push({
      key: "link", icon: <IconLink />, text,
      ...(link.state === "unreachable" ? { help: S.unreachableHelp(link.main) } : {}),
      tone: link.state === "takeover" || link.state === "running" ? "info" : "attention",
    });
  }
  return out;
}

/** A downloaded update: pressed, MOSS Code installs it and opens again, or says what it waits for first. */
function UpdateRow({ update, onPress }: { update: AppUpdate; onPress?: () => void }) {
  const ready = update.state === "ready", back = update.state === "ready" && update.back === true;
  return (
    <button type="button" className="cl-sidebar__update" data-state={update.state} data-back={back || undefined} aria-disabled={ready ? undefined : true} onClick={ready ? onPress : undefined}>
      <span className="cl-sidebar__update-words" role="status"><Fade className="cl-sidebar__title">{ready ? S.relaunch : update.state === "waiting" ? S.relaunchWaits(update) : S.relaunching}</Fade>{back && <Fade className="cl-sidebar__update-why">{S.relaunchBack}</Fade>}</span>
      {ready && <IconRelaunch />}
    </button>
  );
}

export function Sidebar(props: SidebarProps) {
  // The folded projects and the list's scroll are the user's place: kept across a reload of the window's document (installing
  // a plugin with its own layer loads it again), so the list comes back where it was (`useKept`).
  const [foldedKept, setFoldedKept] = useKept<string[]>("sidebar.folded", () => [...(props.initialFoldedProjects ?? [])]);
  const folded = new Set(foldedKept);
  const accountButton = useRef<HTMLButtonElement>(null);
  const [accountMenu, setAccountMenu] = useState(false);
  const plan = planName(props.plan);
  const closeAccountMenu = useCallback(() => setAccountMenu(false), []);
  const fold = (id: string) => setFoldedKept((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  const rowsFold = { isFolded: (id: string) => folded.has(under(id)), onFoldRow: (id: string) => fold(under(id)) };
  // One put under another is shown there: what that one is folded into opens.
  const rowProps: SidebarProps = props.sessionMenu?.onNest === undefined ? props : { ...props, sessionMenu: { ...props.sessionMenu, onNest: (id, to) => {
    const at = to === null ? undefined : (props.projects ?? []).find((p) => p.sessions.some((x) => x.id === to));
    const shut = to === null ? [] : [...(folded.has(under(to)) ? [under(to)] : []), ...(at !== undefined && folded.has(at.id) !== (at.routine === true) ? [at.id] : [])];
    if (shut.length > 0) setFoldedKept((was) => [...was.filter((x) => !shut.includes(x)), ...shut.filter((x) => !was.includes(x))]);
    props.sessionMenu!.onNest!(id, to);
  } } };
  const [scrolled, setScrolled] = useKept<number>("sidebar.scroll", 0);
  const scroller = useRef<HTMLDivElement | null>(null);
  const finder = useRef<HTMLButtonElement>(null);
  // The rows may arrive after the first render (the list is read from the engine): the place is put back once the list
  // is tall enough to hold it, and never after the user has scrolled themselves.
  const placed = useRef(scrolled <= 0);
  const writing = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el === null || placed.current) return;
    if (el.scrollHeight - el.clientHeight >= scrolled) {
      el.scrollTop = scrolled;
      placed.current = true;
    }
  });
  useEffect(() => () => clearTimeout(writing.current), []);
  const onScroll = () => {
    const el = scroller.current;
    if (el === null || !placed.current) return;
    clearTimeout(writing.current);
    writing.current = setTimeout(() => setScrolled(Math.round(el.scrollTop)), 120);
  };
  const list = banners(props);

  const action = (key: string, icon: ReactNode, label: string, onClick: (() => void) | undefined) =>
    onClick ? (
      <li key={key}>
        <button type="button" className="cl-sidebar__row cl-sidebar__action" aria-current={(props.route.kind === key && (key === "new" || key === "plugins")) || (key === "outputs" && props.route.kind === "app" && props.route.appId === "library") || (key === "projects" && sameRoute(props.route, PROJECTS_PAGE)) || (key === "routines" && sameRoute(props.route, ROUTINES_PAGE)) ? "page" : undefined} onClick={onClick}>
          {icon}
          <Fade className="cl-sidebar__title">{label}</Fade>
        </button>
      </li>
    ) : null;

  const toggle = props.onToggleCollapsed && (
    <button
      type="button"
      className="cl-sidebar__icon-button cl-sidebar__toggle"
      aria-label={S.collapse}
      title={S.collapse}
      aria-expanded
      onClick={props.onToggleCollapsed}
    >
      <IconSidebar />
    </button>
  );

  return (
    <nav className="cl-sidebar" aria-label={S.nav} data-side="code">
      {/* The window's own controls (the traffic lights on macOS) draw over this row's start. */}
      <div className="cl-sidebar__top">
        <span className="cl-sidebar__controls" aria-hidden="true" />
        {toggle}
        {props.places !== undefined && (
          <span className="cl-sidebar__places">
            <button type="button" className="cl-sidebar__icon-button" aria-label={S.back} title={S.back} disabled={props.places.back === undefined} onClick={props.places.back}><IconPlaceBack /></button>
            <button type="button" className="cl-sidebar__icon-button" aria-label={S.forward} title={S.forward} disabled={props.places.forward === undefined} onClick={props.places.forward}><IconPlaceForward /></button>
          </span>
        )}
        {props.onSide !== undefined && props.side !== undefined ? <SideSwitch side={props.side} waits={props.sideWaits} onSide={props.onSide} /> : (
          <span className="cl-sidebar__brand" title={S.app}>
            <SessionShard size={18} calm />
          </span>
        )}
      </div>

      <div className="cl-sidebar__scroll" ref={scroller} onScroll={onScroll}>
        <ul className="cl-sidebar__actions">
          {action("new", <IconPlus />, props.side === "chat" ? S.untitledChat : S.newSession, props.onNew)}
          {action("search", <IconSearch />, S.search, props.onSearch)}
          {action("projects", <MossIcon name="project" size={18} />, S.projectsPage, props.projectsPage ? () => props.onNavigate(PROJECTS_PAGE) : undefined)}
          {action("outputs", <IconOutputs />, S.outputs, props.onOutputs)}
          {action("plugins", <IconPlugins />, S.plugins, props.onPlugins)}
          {action("routines", <MossIcon name="routine" size={18} />, S.routinesPage, props.projectsPage && props.side !== "chat" ? () => props.onNavigate(ROUTINES_PAGE) : undefined)}
          {action("more", <IconMore />, S.more, props.onMore)}
        </ul>
        <section className="cl-sidebar__section" aria-label={props.chats !== undefined ? S.sideChat : S.projects}>
          <ul className="cl-sidebar__list cl-sidebar__projects">
            {(props.projects ?? []).map((project) => (
              <ProjectGroup key={project.id} project={project} folded={folded.has(project.id) !== (project.routine === true)} onFold={() => fold(project.id)} {...rowsFold} props={rowProps} />
            ))}
            {props.chats !== undefined && <Recents chats={props.chats} route={props.route} row={(chat) => <SessionRow key={chat.id} session={chat} props={props} />} />}
            {/* What the person put away: folded until they look, so the fold is kept the other way round. */}
            {(props.archived?.length ?? 0) > 0 && (
              <ProjectGroup project={{ id: ARCHIVED, path: S.archived, name: S.archived, sessions: [...props.archived!] }} folded={!folded.has(ARCHIVED)} onFold={() => fold(ARCHIVED)} {...rowsFold} props={props} />
            )}
          </ul>
        </section>
        {props.discovery !== undefined && (
          <section className="cl-sidebar__section" aria-label={S.outside}>
            <button ref={finder} type="button" className="cl-sidebar__row cl-sidebar__find" aria-haspopup="menu" aria-expanded={props.discovery.list !== undefined}
              onClick={props.discovery.list === undefined ? props.discovery.onFind : props.discovery.onClose}>
              <Fade className="cl-sidebar__title">{S.findOutside}</Fade>
            </button>
            {props.discovery.list !== undefined && <OutsideList opener={finder} beside={!asksHere(props)} {...props.discovery.list} onOpen={props.discovery.onOpen} onClose={props.discovery.onClose} />}
          </section>
        )}

        {props.apps && props.apps.length > 0 && (
          <section className="cl-sidebar__section" aria-label={S.apps}>
            <h2 className="cl-sidebar__heading">{S.apps}</h2>
            <ul className="cl-sidebar__list">
              {props.apps.map((app) => {
                const target: SidebarRoute = { kind: "app", appId: app.id };
                return (
                  <li key={app.id}>
                    <button
                      type="button"
                      className="cl-sidebar__row cl-sidebar__action"
                      aria-current={sameRoute(props.route, target) ? "page" : undefined}
                      onClick={() => props.onNavigate(target)}
                    >
                      <AppIcon app={app} />
                      <Fade className="cl-sidebar__title">{app.title}</Fade>
                      {app.badge ? <span className="cl-sidebar__count">{app.badge}</span> : null}
                      {app.badgeRef !== undefined && props.renderAppBadge ? <span className="cl-sidebar__app-badge">{props.renderAppBadge(app)}</span> : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </div>

      {list.length > 0 && (
        <div className="cl-sidebar__banners">
          {list.map((b) => (
            <div key={b.key} className="cl-sidebar__banner" data-tone={b.tone} role="status">
              {b.icon}
              <span className="cl-sidebar__banner-text">{b.text}</span>
              {b.help !== undefined ? <HelpMark text={b.help} /> : null}
              {b.action && (
                <button type="button" className="cl-sidebar__banner-action" onClick={b.action.onClick}>
                  {b.action.label}
                  <IconArrow />
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {props.update !== undefined && <UpdateRow update={props.update} {...(props.onUpdate !== undefined ? { onPress: props.onUpdate } : {})} />}

      <div className="cl-sidebar__footer">
        <button
          type="button"
          className="cl-sidebar__row cl-sidebar__account"
          aria-label={S.account(props.account.name)}
          title={S.account(props.account.name)}
          ref={accountButton}
          aria-haspopup="menu"
          aria-expanded={accountMenu}
          onClick={() => setAccountMenu(!accountMenu)}
        >
          <span className="cl-sidebar__avatar" aria-hidden="true">
            {props.account.name.slice(0, 1).toUpperCase()}
          </span>
          <span className="cl-sidebar__account-names">
            <Fade className="cl-sidebar__title">{props.account.name}</Fade>
            {plan !== undefined ? <span className="cl-sidebar__account-detail cl-sidebar__account-plan">· {plan}</span>
              : props.account.detail && <Fade className="cl-sidebar__account-detail">· {props.account.detail}</Fade>}
            <IconAccountChevron />
          </span>
        </button>
        {props.plan !== undefined && props.onOpenUsage !== undefined ? <PlanRing use={props.plan} onOpen={props.onOpenUsage} /> : (
          <button type="button" className="cl-sidebar__icon-button" aria-label={S.settings} title={S.settings} onClick={props.onOpenSettings}>
            <IconGear />
          </button>
        )}
        {accountMenu && <AccountMenu opener={accountButton} name={props.account.name} onSettings={props.onOpenSettings} onClose={closeAccountMenu} {...(props.accountLinks ?? {})}
          {...(props.plan !== undefined ? { use: props.plan } : {})} {...(props.onOpenUsage !== undefined ? { onUsage: props.onOpenUsage } : {})} />}
      </div>
    </nav>
  );
}

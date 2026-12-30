// The sidebar's props contract: plain data and callbacks the host routes back (spec §5.5).
import type { ReactNode } from "react";
import type { AgentMarkProps, ProjectColour, ShardMood } from "@waifucave/moss-plugin-sdk/ui";

/** What `main` shows (the shell's `main` spot is keyed by these routes, spec §5.5). */
export type SidebarRoute =
  | { kind: "new" }
  | { kind: "start" }
  | { kind: "agent"; agentId: string }
  | { kind: "settings" }
  | { kind: "plugins" }
  | { kind: "app"; appId: string };

/** `needs-you`: an approval or a question waits in its main conversation. `asleep`: no computer
 *  running it can be reached (spec §6.4). `paused`: the core's pause switch is on (spec §9.2). */

/** What waits for the user: approval cards and questions, counted without their content (lane B). */
export interface NeedsYou {
  cards: number;
  questions: number;
}

/** The two counts as one number, for a badge. */
export const needsYouCount = (n: NeedsYou | undefined): number => (n ? n.cards + n.questions : 0);

export type AgentStatus = "running" | "needs-you" | "completed" | "failed" | "stopped" | "stalled" | "sign-in" | "crashed";

/** A session the user can open as a live tab: a bot's background agent, or a coding session the user
 *  started directly (spec §9.3). */
export interface SidebarAgent {
  id: string;
  /** What it was asked to do. */
  title: string;
  /** The agent backend: "Codex", "OpenCode"… */
  backend: string;
  computer?: string;
  status: AgentStatus;
}


/** One of the shell's own glyphs, for the apps we ship; a third-party app brings an icon file. */
export type AppGlyph = "globe" | "archive" | "chart" | "grid";

/** An app button: an entry in the `sidebar.app` spot, with the fields that spot defines (title,
 *  icon, what it opens). */
export interface SidebarApp {
  id: string;
  title: string;
  icon?: { url: string } | { glyph: AppGlyph };
  badge?: number;
  /** The `sidebar.app` entry whose component draws beside the title (its badge), by its ref. */
  badgeRef?: string;
}

/** This device's link to the computer running the bots (spec §6.4). */
export type LinkState =
  | { state: "connected" }
  /** Another computer runs the bots and can be reached: one quiet line says who. */
  | { state: "running"; main: string }
  /** The main computer is alive but can't be reached: the app says so instead of taking over. */
  | { state: "unreachable"; main: string }
  /** The main is offline and this computer runs the bots until it is back. */
  | { state: "takeover"; main: string; here: string }
  /** No link to any other device. */
  | { state: "offline" };


/** A coding session the user started directly: a live tab like an agent's (spec §9.3), grouped by the
 *  project folder it works in. */
export interface SidebarSession {
  id: string;
  title: string;
  /** The git branch it works on. */
  branch?: string;
  /** It works in a git worktree of its own, beside its project's folder. */
  tree?: true;
  /** Another row beside it has the same title. */
  twin?: true;
  /** Its last turn ended and the person hasn't had it open since. */
  unread?: boolean;
  /** Files it has changed on that branch, and their lines added and removed. */
  changes?: number;
  added?: number;
  removed?: number;
  /** The other environments it can move to, by name: none for one that can't. */
  moveTo?: readonly string[];
  /** The person's own, in no project: it can go into one. */
  joins?: true;
  /** Its agent can go on from an answer in a session of its own. */
  branches?: true;
  /** A coding session: its conversation can be written to a file. */
  exports?: true;
  /** Whether its environment stays awake for it; absent: there is no such switch (a bot's task, one in the archive). */
  awake?: boolean;
  /** Archived: why, in the engine's words, when it wasn't the person's own press. */
  why?: string;
  /** Its pull requests, the newest first. */
  prs?: { number: number; repo: string; title: string; url: string; state: "open" | "draft" | "merged" | "closed"; checks?: "running" | "passed" | "failed" }[];
  status: AgentStatus | "idle";
  /** Live shard mood from real session state (`idle`, `thinking`, `working`, `done`, `asleep`). */
  mood?: ShardMood;
  /** What waits for the user in it (lane B's `SessionView.needsYou`). */
  needsYou?: NeedsYou;
  /** A question in a reply. Only the row shows it, never the counts or the bell. */
  inputQuestion?: true;
  /** Its side chat that waits for the person, when the session itself doesn't: a press on the row goes to that one. */
  asksIn?: string;
  backend?: string;
  look?: AgentMarkProps["backend"];
  computer?: string;
  /** It stands under a session above it: how many steps in. It follows that one. */
  depth?: number;
  /** The person can put it under another session; `under`: the one it stands under now. */
  nests?: { under?: string };
  /** No session: the name of a label, with the sessions that have it under it. */
  heading?: true;
  /** How much of its work its conversation shows; absent: the usual. */
  transcript?: TranscriptView;
  /** Its approval level, by its name. */
  level?: string;
  /** The main conversation of a project: its icon and colour. The row stands for the whole project. */
  mark?: { icon?: string; colour?: ProjectColour };
  /** That project's other sessions: the row is the chosen one while one of them shows. */
  of?: readonly string[];
  /** Its conversation isn't kept on this environment yet: opening the row brings it here. */
  away?: true;
  /** Its folder is on this computer. */
  here?: boolean;
  pinned?: boolean;
  /** The person's own word for it: it stands with the others that have it. */
  label?: string;
  /** A chat (`SessionView.chat`); `elsewhere`: the environment it runs on, when it isn't this one. */
  chat?: true;
  elsewhere?: string;
  archived?: boolean;
  /** Its environment can't be reached now. */
  offline?: boolean;
  /** The app the person is using, which it waits for. */
  waitsFor?: string;
  /** `waitsFor` is an environment whose screen the person has to unlock. */
  waitsLocked?: true;
  /** The person speaks with it aloud now. */
  talks?: true;
}

/** A conversation an agent on this computer had outside MOSS. */
export interface OutsideRow {
  token: string;
  title: string;
  folder: string;
  updatedAt?: number;
  /** The agent's name, where more than one has some. */
  agent?: string;
}

/** A project folder and the sessions in it. */
export interface SidebarProject {
  /** The runs of one routine, the newest first: folded until the person looks, but for one that needs them. */
  routine?: true;
  id: string;
  name: string;
  /** Its tree path (`home/<Computer>/…`). */
  path: string;
  /** The environment that holds it, when it isn't this one. */
  elsewhere?: string;
  sessions: SidebarSession[];
}

/** Who is signed in to this app, at the bottom of the sidebar. */
export interface SidebarAccount {
  name: string;
  /** A second word where no plan's name is known: the computer. */
  detail?: string;
}

export interface SidebarProps {
  route: SidebarRoute;
  onNavigate: (route: SidebarRoute) => void;
  /** The code side's project folders. */
  projects?: SidebarProject[];
  /** The conversations its agents had outside MOSS: looked for on a press, listed beside the sidebar, and one taken in by a pick. */
  discovery?: {
    onFind(): void;
    /** The open list: undefined while it is closed. `failed`: the agents that couldn't be asked. */
    list?: { looking: boolean; rows: readonly OutsideRow[]; failed: readonly string[] };
    onOpen(token: string): void;
    onClose(): void;
  };
  /** Which side the window is on, and the switch at the top; none: no switch, everything in one list. */
  side?: "chat" | "code";
  onSide?: (side: "chat" | "code") => void;
  /** The other side has something that waits for the person. */
  sideWaits?: "chat" | "code";
  /** The chats' side: the chats that aren't pinned, the newest first, in place of the folders. */
  chats?: readonly SidebarSession[];
  /** `sidebar.app` buttons. */
  apps?: SidebarApp[];
  /** Draws an app button's own badge: its `sidebar.app` entry's component (§5.4: a UI spot's entry carries one), in
   *  its own plugin's layer. Display only: a press on it is the button's. */
  renderAppBadge?: (app: SidebarApp) => ReactNode;
  account: SidebarAccount;
  onOpenSettings: () => void;
  /** Where the plans' and the bots' use is told in full; the account's menu has a row for it. */
  onOpenUsage?: () => void;
  /** A downloaded update of MOSS Code, and the press that installs it: a row over the account. None: nothing is ready. */
  update?: AppUpdate;
  onUpdate?: () => void;
  /** The fullest plan window now: a ring at the foot. None: the settings' gear stands there. */
  plan?: PlanUse;
  /** New: a coding session (the shell's page that starts one). */
  onNew?: () => void;
  onSearch?: () => void;
  /** The places before and after the one shown: two buttons after the one that hides the sidebar; one with nowhere to go is grey. */
  places?: { back?: () => void; forward?: () => void };
  /** The files the bots made. */
  onOutputs?: () => void;
  /** Plugins and themes. */
  onPlugins?: () => void;
  onMore?: () => void;
  /** Offers the Projects and the Routines page. */
  projectsPage?: boolean;
  /** A new session in one project. */
  onNewSession?: (projectId: string) => void;
  /** Close a finished agent's or session's tab. */
  onCloseAgent?: (id: string) => void;
  /** Which finished rows get that button (all, when absent): the host says where closing does something. */
  canCloseAgent?: (id: string) => boolean;
  /** Projects drawn folded at first. */
  initialFoldedProjects?: string[];
  link?: LinkState;
  paused?: boolean;
  onResume?: () => void;
  safeMode?: boolean;
  onOpenPluginManager?: () => void;
  /** The sessions in windows of their own: each row says so with a small mark. */
  windows?: readonly string[];
  /** A shift-click on a row: its session to a window of its own. */
  onOpenWindow?: (sessionId: string) => void;
  /** The rest of the account's menu: the language, the devices, the keys and sign-ins, the help pages, a word to the makers. */
  accountLinks?: { onLanguage?: () => void; onDevices?: () => void; onKeys?: () => void; onHelp?: () => void; onFeedback?: () => void; onApps?: () => void };
  /** What a row's menu does (its three dots, or a secondary click); a part left out has no row there. Deleting asks: the engine's sealed
   *  card names what goes and decides. */
  /** What the last thing asked for in a row's menu came to, when it wasn't done. */
  refused?: string;
  onRefusedSeen?: () => void;
  /** Ends the talk that is open. */
  onEndTalk?: () => void;
  sessionMenu?: {
    onWindow?: (id: string) => void;
    onOpenPr?: (id: string, url: string) => void;
    onOrganize?: (id: string, edit: { title: string } | { pinned: boolean } | { label: string | null } | { archived: boolean } | { transcript: TranscriptView } | { unread: true }) => void;
    /** Puts it under another session, or at the top level. */
    onNest?: (id: string, under: string | null) => void;
    /** The sessions it can stand under, the last used first. */
    placesFor?: (id: string) => readonly { id: string; title: string; folder?: string }[];
    onCopy?: (text: string) => void;
    onDelete?: (id: string) => void;
    /** Whether an environment isn't one of the person's any more. */
    isOut?: (computer: string) => Promise<boolean>;
    /** Shows a session's folder on this computer. */
    onFolder?: (id: string, program?: string) => void;
    /** The programs a folder opens in here; asked for as the menu opens. */
    programs?: () => Promise<readonly { id: string; name: string }[]>;
    /** Opens the page that moves a session to another environment. */
    onMove?: (id: string, title: string, to: string) => void;
    /** Puts it into one of `projects`. */
    onProject?: (id: string, project: string) => void;
    onNewProject?: (id: string) => void;
    projects?: readonly { id: string; name: string }[];
    /** Where its permissions are changed. */
    onLevel?: (id: string) => void;
    /** Goes on from its last answer in a session of its own. */
    onBranchOff?: (id: string) => void;
    onExport?: (id: string) => void;
    onAwake?: (id: string, on: boolean) => void;
  };
  /** The sessions the person archived, folded at the list's end: each can be put back. */
  archived?: readonly SidebarSession[];
  /** The button at the sidebar's top that hides it. The window draws a hidden sidebar nowhere: no rail, and its show button is the window's. */
  onToggleCollapsed?: () => void;
}

/** Where MOSS Code's downloaded update stands, as the app says it (`app.update`). */
export type AppUpdate =
  | { state: "installing" }
  /** `back`: the person went back from it, so it isn't installed by itself. */
  | { state: "ready"; back?: true }
  | { state: "waiting"; agents: number; bots: number; for?: "answer" | "unsaved" | "engine" };

/** One window of one of the person's own plans, as its app told MOSS. */
export interface PlanUse {
  /** The app the plan was read from; it stands for the plan's name where the app says none. */
  source?: string;
  plan?: string;
  /** The window's name as the engine gives it. */
  window?: string;
  usedPercent: number;
  resetsAt?: number;
}

/** `session.organize`'s: its answers with one line for the work before each, each run of steps on a line that opens, or every step open. */
export type TranscriptView = "short" | "standard" | "all";

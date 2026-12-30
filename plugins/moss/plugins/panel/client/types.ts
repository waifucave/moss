// The panel's props contract: plain data and callbacks the host routes back (spec §5.5).

/** The kind of session (lane B's `SessionKind`): the column is a coding session's in full, a bot's slim. */
export type SessionKind = "bot" | "side-thread" | "agent" | "coding";

export type SessionAgentStatus = "running" | "needs-you" | "completed" | "failed" | "crashed" | "sign-in" | "stopped" | "stalled";

/** One thing that runs or ran beside the conversation: an agent, a background command. */
export interface SessionTaskRow {
  id: string;
  title: string;
  /** The whole command or task, where the title is a short label for it. */
  full?: string;
  backend: string;
  status: SessionAgentStatus;
  /** A command, not an agent. */
  command?: boolean;
  /** When it began, and ended: how long it runs or took. */
  startedAt?: number;
  endedAt?: number;
  /** How many of its steps failed. */
  failed?: number;
  canStop?: boolean;
  /** It has a transcript of its own to open. */
  opens?: boolean;
  /** The page it serves: its address as shown, and where it is when that isn't this one's: another environment, or inside the session alone (it opens only there). */
  server?: { url: string; elsewhere?: string; inside?: boolean };
  /** The session that is it, its id among the session's tasks where that differs, and what can be read of it. */
  session?: string;
  task?: string;
  steps?: boolean;
  output?: boolean;
  /** What it says of itself now. */
  note?: string;
  /** A task of many agents at once, and those agents: they stand inside it. */
  many?: boolean;
  agents?: SessionTaskRow[];
}

/** One step of a task, and all that one holds. */
export interface TaskStep { id: string; title: string; state: "running" | "done" | "failed"; startedAt: number; endedAt?: number }
export interface TaskInside { steps: TaskStep[]; /** Earlier steps than these. */ more: number; tasks: SessionTaskRow[]; output?: { text: string; cut: boolean; /** What it runs. */ command?: string } }

export interface TasksPanelProps {
  /** Why the last stop or clearing didn't go. */
  problem?: string;
  /** The environment that last supplied these rows is no longer reachable. */
  away?: string;
  tasks: SessionTaskRow[];
  /** The counts of all of them, where the list holds fewer. */
  running?: number;
  finished?: number;
  read: (task: SessionTaskRow) => Promise<TaskInside>;
  /** Moves each time the list was read: an unfolded row reads again too. */
  turn?: number;
  /** Stops one: the session's own, or one that a task's session started. */
  onStop?: (task: SessionTaskRow, session?: string) => void;
  onStopAll?: () => void;
  /** Takes the finished ones out of the list. */
  onClear?: () => void;
  /** `stop` stops it: only for one that can be stopped. */
  onTranscript?: (session: string, title: string, stop?: () => void) => void;
  /** Where the window has a place for the panel's own buttons, beside its tabs: the bin stands there. `null`: not now. Without it the bin
   *  stands on the finished ones' line. */
  tools?: HTMLElement | null;
  /** Opens the page a command serves, in the panel's browser. */
  onOpenAddress?: (url: string) => void;
  /** One the person asked to see (a step's "View live output"): it is unfolded and brought into sight, each ask (`n`) once. */
  openTask?: { id: string; n: number };
  /** The gallery's pictures only. */
  initiallyOpen?: string;
}

export interface SessionPr {
  id: string;
  title: string;
  repo: string;
  number: number;
  state: "open" | "draft" | "merged" | "closed";
  checks?: "running" | "passed" | "failed";
  counts?: { total: number; done: number; failed: number };
  added?: number;
  removed?: number;
  /** Its agent made it elsewhere than on the session's own branch: the agent's name. */
  linkedBy?: string;
}

/** The column beside the conversation. In a code session, what it runs on and what it has made. In a bot's
 *  tab, the slim column: the bot's agents and tasks and its outputs, and nothing about a
 *  folder. Each part is optional. */
export interface SessionViewProps {
  /** The session's kind; a coding session's when absent. A bot's tab (and a side thread) draws only the agents
   *  and outputs. */
  kind?: SessionKind;
  /** The order of its sections, by their names (`order.ts`), and where a new one is kept; without that none can be moved. */
  order?: readonly string[];
  onOrder?: (order: string[]) => void;
  /** Its agents and tasks: the coding agents (ACP) it runs, and its background tasks. */
  agents?: SessionTaskRow[];
  /** How many ran and are over, and the way to the panel that lists them all (a coding session's). */
  finishedTasks?: number;
  /** Of those, how many failed. */
  failedTasks?: number;
  onStopTask?: (task: SessionTaskRow) => void;
  /** Why the last stop didn't go. */
  stopProblem?: string;
  onOpenTasks?: () => void;
  /** Opens the page one of them serves, in the panel's browser. */
  /** The answers the person pinned, the oldest pin first; none, no section. */
  pins?: { items: readonly { seq: number; text: string }[]; onShow?: (seq: number) => void; onUnpin: (seq: number) => void; problem?: string };
  onOpenAddress?: (url: string) => void;
  /** Opens one in the panel: its transcript, with a composer of its own. */
  onOpenAgent?: (id: string) => void;
  /** The agent open in the panel now. */
  openAgent?: string;
  environment?: {
    /** The computer it runs on. */
    computer: string;
    /** It is this computer. */
    here: boolean;
    /** Whether that computer stays awake for this session. */
    awake?: { on: boolean; onSwitch: (on: boolean) => void; problem?: string };
    /** The folders it works in, as paths on that computer. */
    folders: { name: string; path: string; /** Where it sits, shortened. */ at?: string }[];
    /** Its folder's repository, then the others its pull requests are in. */
    repositories?: readonly string[];
    /** Opens what its agent is told for every project, and what it remembers: MOSS's own agent's, on this environment. */
    onInstructions?: () => void;
    onMemory?: () => void;
    branch?: string;
    /** The branch's menu: what it could be switched to, read as it opens. None: the name alone. With no branch, a folder on a commit alone. */
    branches?: BranchMenuProps;
  };
  /** Their plugins by name where the engine gives them; else the counts alone. */
  connectors?: { total: number; needSignIn: number; items?: { plugin: string; name: string; needSignIn: boolean; canSignIn?: true; icon?: true; pages?: { id: string; name: string }[]; /** Turned off for this session. */ off?: boolean }[]; onPage?: (id: string) => void; onOpen?: (plugin?: string) => void; /** Turns one off for this session alone, or on again. */ onSwitch?: (plugin: string, on: boolean) => void; onSignIn?: (plugin: string) => void; note?: string; problem?: string };
  outputs?: {
    /** A page (HTML or Markdown the bot made to be read), a file, or an image. */
    items: { id: string; name: string; kind: "page" | "file" | "image" }[];
    onOpen: (id: string) => void;
    /** More than these. */
    more?: number;
    onShowMore?: () => void;
    /** Why one couldn't be opened. */
    problem?: string;
  };
  /** Its changes (lane D's), and the pull requests they became. A code session's only. */
  changes?: {
    /** The branch the changes are on, against its base. */
    label: string;
    /** The folder they are in. */
    name?: string;
    added: number;
    removed: number;
    files: number;
    onOpenDiff?: () => void;
    onCreatePr?: (draft: boolean) => void;
    /** Its pull request is being made. */
    creating?: boolean;
    /** Why it couldn't be made. */
    problem?: string;
    prs: SessionPr[];
    onOpenPr?: (id: string) => void;
    /** Copies its address. */
    onCopyPr?: (id: string) => void;
    /** Takes a linked one out of the session's. */
    onUnlinkPr?: (id: string) => void;
  };
}

export interface BranchMenuProps {
  read: () => Promise<{ name: string; remote?: boolean; elsewhere?: boolean }[]>;
  /** Switches to a branch, or makes it from here; a refusal's words are shown. */
  onSwitch: (branch: string, create: boolean) => Promise<unknown>;
  onCopy: () => void | Promise<boolean>;
}

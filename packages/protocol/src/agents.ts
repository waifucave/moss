// MOSS protocol area: agents (spec §9.3). Owner: lane K (the Agent tool, ACP backends, the bridge). Pinned by lane
// B at M0, from spike S5 (lane K's report of November 5, §8 "For the spine").
//
// A background agent is a session like any other (`session.*` in sessions.ts): `SendMessage` becomes its next
// prompt, `TaskStop` is `session.stop`, and its task notification is `agent_finished`. Bots start agents with the
// `Agent` tool, in-process; the user starts a coding session directly with `agent.start` (`moss code`). An ACP
// agent reaches MOSS's plugins only through one bridge MCP server, whose connection (role `bridge`) is bound to
// that agent session by its token: its tools, `SendMessage` and `Glossary` (glossary.query, plugins.ts), nothing
// else. Everything handed to an agent counts as stored in plain text; the bridge token is the only secret, in the
// bridge entry's `env` (S5 edit 4).
import { z } from "zod";
import { utf16 } from "./strings";
import { AnyPluginId, ComputerName, Empty, Ok, SessionId, Text, Timestamp, TreePath } from "./common";
import { NOT_A_SETTING } from "./chat-reach";
import { coreEvent, defineEvent, defineMethod } from "./rpc";
import { LIST_SESSIONS_MAX, PLUGIN_CONTACTS_MAX, PluginContact, ReachableSession, SESSION_MESSAGE_MAX_CHARS } from "./reach";
import { SEND_SUMMARY_MAX } from "./session-graph";
import { SessionBranch, SessionIcon } from "./sessions";
import { ProjectDetails, ProjectName, ProjectOpened, ProjectPatch, ProjectToldAll, ProjectView } from "./projects";
import { CodeRoutineBy, CodeRoutineDetails, CodeRoutineId, CodeRoutineOpened, CodeRoutinePatch, CodeRoutineView } from "./code-routines";

/** Facts Settings marks on a backend (S5 edit 4, edit 6; §9.3 "Settings marks it"). */
export const BackendMark = z.enum([
  /** It stores what it is given (env, headers, prompts) in plain text (Antigravity). */
  "stores-plain-text",
  /** It hands its whole environment to the servers it starts (Antigravity). */
  "passes-environment",
  /** It can't take the fenced set as a deny list in its own settings (§9.3). */
  "no-deny-list",
  /** It has no sandbox on this computer, so it starts only after the user's OK (§9.3). */
  "unsandboxed",
  /** Some of its actions never reach a card (Cursor: edits and allowlisted commands inside the root, S5 edit 6). */
  "unasked-actions",
  /** A delegation's model choice becomes the user's own selection (Cursor, S5 edit 11). */
  "persists-model-choice",
]);
export type BackendMark = z.infer<typeof BackendMark>;

/** A colour as a backend's look gives it: `#rrggbb`. */
export const LookColor = z.string().regex(/^#[0-9a-f]{6}$/i);

/** The kinds a backend's icon file may be (its bytes', never its name's): PNG, or SVG only when inert. */
export const ICON_FILE_TYPES = ["png", "svg"] as const;
/** The largest icon file a plugin's `agentBackends` entry may name; a bigger one is no icon (the plugin still loads). */
export const ICON_FILE_MAX_BYTES = 64 * 1024;

/** A backend's icon as `agent.backends` serves it: its plugin's file, checked where the plugin's other files are (at
 *  validation and load: inside the plugin's folder, no symlink out, `ICON_FILE_MAX_BYTES`, its bytes' type, an SVG only
 *  when inert), inline, in a form a sandboxed page shows as an image only (an `<img>` of a `data:` URL; never markup in the
 *  page). `at` is when it was read. */
export const BackendIcon = z.object({
  mediaType: z.enum(["image/png", "image/svg+xml"]),
  /** Base64. */
  data: utf16(Math.ceil(ICON_FILE_MAX_BYTES / 3) * 4),
  at: Timestamp,
});
export type BackendIcon = z.infer<typeof BackendIcon>;

export const AgentBackendView = z.object({
  id: utf16(128, 1),
  name: Text,
  pluginId: AnyPluginId,
  /** Its look (spec revision 20, §9.5; lane CA serves it), from its plugin's `agentBackends` entry: `icon`, the plugin's own
   *  icon file (the owner's ruling of 2026-11-21: each agent's plugin ships its mark); absent when the entry names none or
   *  the file was refused. A reader then draws the SDK's fallback mark (`agentMark`: the name's first letter on `color`,
   *  or on a neutral). `color` and `color2` (a gradient's second) are the entry's. */
  icon: BackendIcon.optional(),
  /** The same mark for a dark theme, where a backend has one for each (the built-in backend's: its mark's on-dark file); a
   *  reader on a dark theme draws it in place of `icon`. */
  iconDark: BackendIcon.optional(),
  color: LookColor.optional(),
  color2: LookColor.optional(),
  protocol: z.enum(["acp", "cloud"]),
  placement: z.enum(["local", "cloud"]),
  /** Whether a person can open a session with it (`agent.start`). False for a backend only a turn's own subagents use. */
  userStartable: z.boolean().default(true),
  canOrchestrate: z.boolean().optional(),
  outsideSessions: z.boolean().optional(),
  /** Whether a session of it can be gone on from in a new one (`session.branch`): from any `answer`, or only as it stands now
   *  (`end`), and then in the same folder. Absent: it can't copy a conversation. */
  branches: z.enum(["answer", "end"]).optional(),
  /** Whether it holds a side chat (`session.sideChat`): it copies its conversation and has a mode in which it changes nothing. */
  sideChats: z.boolean().optional(),
  /** Per computer: installed, its version, sandboxed there, and the marks that apply there. */
  computers: z.array(z.object({
    computer: ComputerName,
    installed: z.boolean(),
    version: utf16(64).optional(),
    sandboxed: z.boolean().optional(),
    marks: z.array(BackendMark).max(16),
  })).max(256),
});
export type AgentBackendView = z.infer<typeof AgentBackendView>;

/** An agent definition from a plugin's `agents` (§5.3): a preset for `Agent`. */
export const AgentDefView = z.object({
  id: utf16(128, 1),
  name: Text,
  pluginId: AnyPluginId,
  backend: utf16(128),
  model: utf16(200).optional(),
  effort: utf16(32).optional(),
  computer: ComputerName.optional(),
  root: TreePath.optional(),
});
export type AgentDefView = z.infer<typeof AgentDefView>;

/** A model a backend offers before any session exists (`agent.options`), with its efforts in order. */
export const BackendModelOption = z.object({
  id: utf16(200, 1),
  name: Text,
  efforts: z.array(utf16(32, 1)).max(16),
  defaultEffort: utf16(32, 1).optional(),
  /** A faster mode of another of the backend's models (the catalog row's `variant`, for MOSS's coding agent): the base
   *  model's id and the provider's own word for the mode. */
  variantOf: z.object({ model: utf16(200, 1), label: utf16(32, 1) }).optional(),
  /** The day its provider ends it, from a month before (`ModelListing.endsOn`). */
  endsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});
export type BackendModelOption = z.infer<typeof BackendModelOption>;

/** What a backend offers to start with (spec revision 20, §9.5), before a session exists: MOSS's coding agent answers
 *  from the model catalog (`source: "catalog"`, its default the person's default model); an ACP agent from the list its
 *  plugin declares: its own list command (`command`) or one file of its own config folder (`file`); else from what a
 *  real session of it reported (`session`, kept per backend in the home's run folder); or from its quirks or a probe
 *  where they give them (`quirks`, `probe`); otherwise `known: false`, a valid answer meaning "unknown until
 *  started" (the session's own picker lists them once it runs). An effort list with no model is the backend's own
 *  efforts where it has them apart from models. */
export const AgentBackendOptions = z.object({
  backend: utf16(128, 1),
  known: z.boolean(),
  source: z.enum(["catalog", "quirks", "probe", "command", "file", "session", "unknown"]),
  models: z.array(BackendModelOption).max(1_000),
  efforts: z.array(utf16(32, 1)).max(16).optional(),
  default: z.object({ model: utf16(200, 1).optional(), effort: utf16(32, 1).optional() }).optional(),
});
export type AgentBackendOptions = z.infer<typeof AgentBackendOptions>;

/** How many agents' last choices `RecentStart.byBackend` keeps. */
export const RECENT_BACKENDS_MAX = 32;

/** How many folders `RecentStart` keeps. */
export const RECENT_FOLDERS_MAX = 8;

/** The person's last start (spec revision 20, §9.5): the backend, model, effort and folder of the session they started
 *  last, in either app or the CLI, kept by the engine per person (`<home>/settings`, lane CA). `root` is a tree path: it
 *  reaches the app's main process and the CLI only, never a page, which gets the folder as a pick token
 *  (`UiPickResult.recent`). */
export const RecentStart = z.object({
  backend: utf16(128, 1).optional(),
  model: utf16(200, 1).optional(),
  effort: utf16(32, 1).optional(),
  computer: ComputerName.optional(),
  /** The folders started in last, newest first, at most `RECENT_FOLDERS_MAX`. */
  roots: z.array(z.object({ root: TreePath, at: Timestamp })).max(RECENT_FOLDERS_MAX),
  /** Each agent's own last model and effort (the person's starts only), so the panel preselects the last used FOR THAT
   *  agent, not only for the agent started last. At most `RECENT_BACKENDS_MAX` agents, newest first. */
  byBackend: z.array(z.object({ backend: utf16(128, 1), model: utf16(200, 1).optional(), effort: utf16(32, 1).optional() })).max(32).optional(),
});
export type RecentStart = z.infer<typeof RecentStart>;

// Where a session starts (`agent.folders`, `agent.repositories`, `agent.clone`, `agent.start`'s `worktree`): each answered by
// the environment it names, over the link for another of the person's. The folders are tree paths: they reach the app's
// main process and the CLI, never a page, which gets pick tokens.

/** A GitHub repository, `owner/name`. */
export const GithubRepo = utf16(140, 3).regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/);
export const START_FOLDERS_MAX = 500;

export const StartFolder = z.object({
  root: TreePath, name: utf16(255, 1),
  /** It is a git repository's own folder, and the branch it is on. */
  repository: z.boolean().optional(),
  branch: utf16(256, 1).optional(),
});
export type StartFolder = z.infer<typeof StartFolder>;

/** A folder a session could start in, with the folders inside it. */
export const StartFolders = z.object({
  root: TreePath, name: utf16(255),
  /** The folder above it; none for the home folder, which a session can't start in. */
  parent: TreePath.optional(),
  folders: z.array(StartFolder).max(START_FOLDERS_MAX),
  /** With the home folder: the folders the person started in last on that environment, the newest first, those still there. */
  recent: z.array(StartFolder).max(RECENT_FOLDERS_MAX).optional(),
  /** More folders than are listed. */
  more: z.boolean(),
  /** Its repository, when it is in one: a worktree can be made of it, from one of these branches. */
  git: z.object({ repository: utf16(200, 1), branch: utf16(256, 1).optional(), branches: z.array(SessionBranch).max(500) }).optional(),
});
export type StartFolders = z.infer<typeof StartFolders>;

export const StartRepository = z.object({
  repo: GithubRepo, private: z.boolean(), pushedAt: Timestamp.optional(),
  /** Its clone on that environment, where MOSS clones to. */
  root: TreePath.optional(),
});
export type StartRepository = z.infer<typeof StartRepository>;

/** How a clone stands (`agent.cloneStatus`). */
export const CloneState = z.discriminatedUnion("state", [
  z.object({ state: z.literal("running"), step: z.enum(["connecting", "downloading", "unpacking"]), percent: z.number().int().min(0).max(100).optional() }),
  z.object({ state: z.literal("done"), folder: StartFolder, /** It was there already. */ existed: z.boolean() }),
  z.object({ state: z.literal("failed"), why: utf16(500, 1) }),
  z.object({ state: z.literal("stopped") }),
]);
export type CloneState = z.infer<typeof CloneState>;

/** What a start was refused for (the error's `data.about`), so a page says it at the right place. */
export const START_ABOUT = ["environment", "folder", "worktree", "clone", "github", "agent", "message"] as const;
export type StartAbout = (typeof START_ABOUT)[number];

/** A bridge tool as the agent sees it: one of the plugin tools in its scope, with a description that stands on its
 *  own, since Cursor and Antigravity keep server instructions out of the prompt (S5 edit 3). */
export const BridgeTool = z.object({
  name: utf16(64, 1),
  description: utf16(10_000),
  inputSchema: z.record(z.string(), z.unknown()),
});

/** The longest ACP line `moss-core code-agent` relays either way (K-M3b), in characters. Escaped inside a JSON string,
 *  a line this long can still pass the socket's 8 MiB (`NDJSON_MAX_LINE_BYTES`), so the relay also checks each request's
 *  encoded size before it sends it. */
export const CODE_AGENT_MAX_LINE = 2 * 1024 * 1024;

/** The notification that carries one ACP line from the coding agent to `moss-core code-agent`, on its bound
 *  connection only (a notification, not a request: nothing answers it). */
export const CODE_AGENT_LINE_NOTIFICATION = "codeAgent.line";
export const CodeAgentLine = z.object({ line: utf16(CODE_AGENT_MAX_LINE, 1) });
export type CodeAgentLine = z.infer<typeof CodeAgentLine>;

/** The notification the daemon sends a bridge connection when the tools its session may see changed (an install, an
 *  update, a removal, an enable or disable, the user's tool setting): the bridge forgets its list and tells its agent
 *  (`notifications/tools/list_changed`). A notification, not a request: nothing answers it. */
export const BRIDGE_TOOLS_CHANGED_NOTIFICATION = "bridge.toolsChanged";

/** It was started on another environment and can't be opened from here yet: a sentence with its name and where it is. Nothing is to be pressed again. */
const StartNote = utf16(1_000, 1);

export const AGENTS_METHODS = {
  agentBackends: defineMethod({
    name: "agent.backends", owner: "K", roles: ["app", "cli", "remote"],
    /** `computer`: another of the person's environments, answered by it; absent, this one. */
    params: z.object({ computer: ComputerName.optional() }), result: z.object({ backends: z.array(AgentBackendView) }),
    doc: "The agent backends plugins contribute, with what each computer has (§5.3, §9.3). To a paired phone (`remote`), for its new-session sheet: only the backends a person can start, and without each program's version line (a phone has no use for it); the engine looks at the programs at most once in a while for phones.",
  }),
  agentDefinitions: defineMethod({
    name: "agent.definitions", owner: "K", roles: ["app", "cli"],
    params: Empty, result: z.object({ definitions: z.array(AgentDefView) }),
    doc: "Agent definitions from plugins, the presets `Agent` offers.",
  }),
  agentListOutside: defineMethod({
    name: "agent.listOutside", owner: "K", roles: ["app", "remote"], userOnly: true, windowOnly: true,
    chat: NOT_A_SETTING.session,
    /** Without a backend: every installed agent that lists its own, asked at once. */
    params: z.object({ backend: utf16(128, 1).optional() }).strict(),
    result: z.object({ sessions: z.array(z.object({
      token: utf16(64, 1), folder: utf16(4096, 1), title: utf16(120, 1), updatedAt: z.number().optional(), backend: utf16(128, 1).optional(),
    })), /** The agents that couldn't be asked. */ failed: z.array(utf16(128, 1)).optional() }),
    doc: "List saved conversations reported by one installed local coding agent, or by all of them. Only the engine holds their ACP ids.",
  }),
  agentAdoptOutside: defineMethod({
    name: "agent.adoptOutside", owner: "K", roles: ["app", "remote"], userOnly: true, windowOnly: true,
    chat: NOT_A_SETTING.session,
    params: z.object({ token: utf16(64, 1) }).strict(), result: z.object({ session: SessionId }),
    doc: "Open a listed conversation as a local coding session, or return its existing tab.",
  }),
  agentStartPrivate: defineMethod({
    name: "agent.startPrivate", owner: "K", roles: ["remote"], userOnly: true, chat: NOT_A_SETTING.session,
    params: z.strictObject({ computer: ComputerName, model: utf16(200).optional(), effort: utf16(32).optional() }),
    result: z.object({ session: SessionId }),
    doc: "Begin a private chat on the linked environment. A separate call so an older engine never opens a lasting chat instead. The phone sends its first message after the start.",
  }),
  agentStart: defineMethod({
    name: "agent.start", owner: "K", roles: ["app", "cli", "remote"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: z.object({
      backend: utf16(128, 1),
      computer: ComputerName,
      /** A folder in the tree; refused if it contains the MOSS home (§9.3). Every start names one but a chat's. */
      root: TreePath.optional(),
      /** A chat, in place of a session in a folder of the person's (`SessionView.chat`): MOSS's own agent, on `computer`, in a
       *  new folder of its own. Never with a root, a worktree, a project or a definition. */
      chat: z.literal(true).optional(),
      /** With `chat`, on this environment, from MOSS Code's own window: a private chat (`SessionView.private`). Asked only of an engine that says
       *  `PRIVATE_CHATS_FEATURE`: an older one would start an ordinary chat. */
      private: z.literal(true).optional(),
      model: utf16(200).optional(),
      effort: utf16(32).optional(),
      projectName: utf16(120, 1).optional(),
      /** Works in a git worktree of its own, made from `root`'s repository, instead of in the folder itself: on a new branch
       *  from `base` (one of the repository's branches), or from the commit the folder is on. */
      worktree: z.object({ base: utf16(256, 1).optional() }).optional(),
      definition: utf16(128).optional(),
      prompt: utf16(1_000_000).optional(),
    }),
    result: z.object({ session: SessionId, note: StartNote.optional() }),
    doc: "Starts a coding session the user drives directly, with no bot (`moss code`, §9.3). From a plugin part (`sessions.start`, the app's door) it takes the model, the effort and a first message too (§9.5). A projectName starts the project lead in this folder. With `chat` it starts a chat, which has a folder of its own and takes none. From a paired phone (`remote`, the owner's decision of 2026-11-24) it starts one on any of the person's environments, in any folder of its home the desktop's own start accepts, by a phone that is still paired and holds an answer key; the cards the start raises are raised as for the desktop's, and answered on the phone. One it names on another of the person's environments is handed on to that one, under the same rules, and kept there.",
  }),
  agentFolders: defineMethod({
    name: "agent.folders", owner: "K", roles: ["app", "cli", "remote"], userOnly: true,
    chat: "reads",
    params: z.object({ computer: ComputerName, root: TreePath.optional(), /** The folders the person started in last at the environment that asks, which says them. */ recent: z.array(TreePath).max(RECENT_FOLDERS_MAX).optional() }),
    result: StartFolders,
    doc: "The folders inside a folder of an environment's home (`root` absent: the home itself), for choosing where a session starts, with the folder's repository and its branches when it is in one. Hidden folders are left out.",
  }),
  agentRepositories: defineMethod({
    name: "agent.repositories", owner: "K", roles: ["app", "cli", "remote"], userOnly: true,
    chat: "reads",
    params: z.object({ computer: ComputerName, refresh: z.boolean().optional() }),
    result: z.object({
      /** Whether that environment's GitHub CLI is there and signed in. Without it the list is empty; a public repository can still be cloned by its name. */
      signedIn: z.boolean(),
      repositories: z.array(StartRepository).max(100),
      more: z.boolean(),
    }),
    doc: "The person's GitHub repositories, the lately pushed first, asked with their own GitHub CLI on that environment and kept for a few minutes. MOSS stores no key.",
  }),
  agentClone: defineMethod({
    name: "agent.clone", owner: "K", roles: ["app", "cli", "remote"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: z.object({ computer: ComputerName, repo: GithubRepo }),
    result: z.object({ clone: utf16(64, 1) }),
    doc: "Begins to clone a GitHub repository into that environment's `MOSS` folder with the person's own sign-in there, and answers at once; `agent.cloneStatus` says how it goes. A clone that is there already is done at once. It appears whole or not at all.",
  }),
  agentCloneStatus: defineMethod({
    name: "agent.cloneStatus", owner: "K", roles: ["app", "cli", "remote"], userOnly: true,
    chat: "reads",
    params: z.object({ computer: ComputerName, clone: utf16(64, 1) }), result: CloneState,
    doc: "How a clone stands: its step and how far it is, or its folder, or why it failed. Kept for an hour after it ended.",
  }),
  agentCloneStop: defineMethod({
    name: "agent.cloneStop", owner: "K", roles: ["app", "cli", "remote"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: z.object({ computer: ComputerName, clone: utf16(64, 1) }), result: Ok,
    doc: "Stops a clone on its way; nothing of it is left.",
  }),
  agentFinishProject: defineMethod({
    name: "agent.finishProject", owner: "K", roles: ["app", "remote"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: z.object({ session: SessionId }), result: Ok,
    doc: "From the app or a paired phone with an answer key, finish coordination on an idle project. Keep the lead conversation and leave each member running as an independent coding session.",
  }),
  projectList: defineMethod({
    name: "projects.list", owner: "K", roles: ["app", "remote"], userOnly: true,
    chat: "reads",
    params: Empty, result: z.object({ projects: z.array(ProjectView).max(4_096) }),
    doc: "The person's coding projects on every environment, finished ones too. An environment that is away is said so, and its projects come without how they stand.",
  }),
  projectGet: defineMethod({
    name: "projects.get", owner: "K", roles: ["app", "remote"], userOnly: true,
    chat: "reads",
    params: z.object({ id: SessionId }), result: ProjectOpened,
    doc: "One project with its sessions, as the environment its main agent runs on says; that one away, as it is known here.",
  }),
  projectCreate: defineMethod({
    name: "projects.create", owner: "K", roles: ["app", "remote"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: ProjectDetails.extend({
      name: ProjectName, icon: SessionIcon.optional(),
      backend: utf16(128, 1), computer: ComputerName, root: TreePath, model: utf16(200).optional(), effort: utf16(32).optional(),
    }).strict(),
    result: z.object({ project: SessionId, note: StartNote.optional() }),
    doc: "Starts a project on any of the person's environments: its main agent in `root` there, with what the person says about it. It works on there with this one off.",
  }),
  projectEdit: defineMethod({
    name: "projects.edit", owner: "K", roles: ["app", "remote"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: z.object({ id: SessionId, patch: ProjectPatch }), result: Ok,
    doc: "Changes what is said about a project, from any environment, also while its own is away. Its main agent hears the goal, folders and instructions at its next start.",
  }),
  projectOpenSession: defineMethod({
    name: "projects.openSession", owner: "K", roles: ["app", "remote"], userOnly: true,
    chat: "reads",
    params: z.object({ project: SessionId, session: SessionId }), result: Ok,
    doc: "Makes a project's session readable here: one another environment keeps gets its copy here, which follows from then on. Refused in a sentence while that one is away.",
  }),
  projectTell: defineMethod({
    name: "projects.tell", owner: "K", roles: ["app", "remote"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: z.object({ id: SessionId, text: utf16(SESSION_MESSAGE_MAX_CHARS, 1), clientMessageId: utf16(64, 1) }), result: ProjectToldAll,
    doc: "The person's words as their own message to every session of a project that isn't archived, wherever each runs. One whose environment is off is named and nothing waits for it; the main agent is told in a line. Refused in a sentence while the project's own environment is away.",
  }),
  projectMoveSession: defineMethod({
    name: "projects.moveSession", owner: "K", roles: ["app", "remote"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: z.object({ session: SessionId, project: SessionId.nullable() }), result: Ok,
    doc: "Puts a coding session of the person's own into a project, or with `null` takes it out, on the environment that keeps it. Its folder, level, model and conversation stay; the main agent is told what it is about in a line.",
  }),
  codeRoutineList: defineMethod({
    name: "coderoutines.list", owner: "K", roles: ["app", "remote"], userOnly: true,
    chat: "reads",
    params: Empty, result: z.object({ routines: z.array(CodeRoutineView).max(4_096), away: z.array(ComputerName).max(64).optional() }),
    doc: "The person's coding routines on every environment. One that is away is said so, with its routines as it last told them.",
  }),
  codeRoutineGet: defineMethod({
    name: "coderoutines.get", owner: "K", roles: ["app", "remote"], userOnly: true,
    chat: "reads",
    params: z.object({ computer: ComputerName, id: CodeRoutineId }), result: CodeRoutineOpened,
    doc: "One coding routine with its instructions and its latest runs, from the environment that runs it. Refused in a sentence while that one is away.",
  }),
  codeRoutineCreate: defineMethod({
    name: "coderoutines.create", owner: "K", roles: ["app", "remote"], userOnly: true,
    chat: NOT_A_SETTING.routine,
    params: CodeRoutineDetails.extend({ computer: ComputerName, by: CodeRoutineBy.optional() }).strict(), result: z.object({ routine: CodeRoutineView }),
    doc: "Makes a coding routine on the environment whose folder it works in. Each run starts a coding session there, at that environment's own approval level, and never above the one `by` names.",
  }),
  codeRoutineEdit: defineMethod({
    name: "coderoutines.edit", owner: "K", roles: ["app", "remote"], userOnly: true,
    chat: NOT_A_SETTING.routine,
    params: z.object({ computer: ComputerName, id: CodeRoutineId, patch: CodeRoutinePatch }), result: z.object({ routine: CodeRoutineView }),
    doc: "Changes, pauses or resumes a coding routine; a run that is going on stays as it was started.",
  }),
  codeRoutineDelete: defineMethod({
    name: "coderoutines.delete", owner: "K", roles: ["app", "remote"], userOnly: true,
    chat: NOT_A_SETTING.routine,
    params: z.object({ computer: ComputerName, id: CodeRoutineId }), result: Ok,
    doc: "Removes a coding routine. The sessions of its runs stay, and a run that is going on ends by itself.",
  }),
  codeRoutineRunNow: defineMethod({
    name: "coderoutines.runNow", owner: "K", roles: ["app", "remote"], userOnly: true,
    chat: NOT_A_SETTING.routine,
    params: z.object({ computer: ComputerName, id: CodeRoutineId }), result: z.object({ session: SessionId }),
    doc: "Runs a coding routine now, its schedule unchanged. Refused while its last run is still going.",
  }),
  codeRoutineStop: defineMethod({
    name: "coderoutines.stop", owner: "K", roles: ["app", "remote"], userOnly: true,
    chat: NOT_A_SETTING.routine,
    params: z.object({ computer: ComputerName, id: CodeRoutineId }), result: Ok,
    doc: "Stops the run of a coding routine that is going on; what it waited for the person with goes too. The next one comes at its time.",
  }),
  codeRoutineOpenRun: defineMethod({
    name: "coderoutines.openRun", owner: "K", roles: ["app", "remote"], userOnly: true,
    chat: "reads",
    params: z.object({ computer: ComputerName, session: SessionId }), result: Ok,
    doc: "Makes the session of a routine's run readable here: one another environment keeps gets its copy here, which follows from then on.",
  }),
  agentOptions: defineMethod({
    name: "agent.options", owner: "CA", roles: ["app", "cli", "remote"],
    params: z.object({ backend: utf16(128, 1), computer: ComputerName.optional() }),
    result: AgentBackendOptions,
    doc: "What a backend offers to start with, before any session exists: its models with their efforts and its defaults, or that they are unknown until it starts (§9.5). A paired phone (`remote`) is answered from what the engine already holds a moment ago, as for `agent.backends`.",
  }),
  agentRecent: defineMethod({
    name: "agent.recent", owner: "CA", roles: ["app", "cli", "remote"],
    params: Empty,
    result: RecentStart,
    doc: "The person's last start: backend, model, effort and the folders started in last (tree paths, for the app's main process and the CLI only; a page gets a pick token) (§9.5). A paired phone (`remote`) is told the same, and its own starts are not part of it: a phone's start is not remembered.",
  }),

  // `moss-core code-agent` (K-M3b): an outside ACP client's (Zed's) relay to MOSS's coding agent, on a `cli`
  // connection that counts as the user. `codeAgent.open` binds the connection to one session; after it the connection
  // takes only `codeAgent.send`, and the session ends when the connection does.
  codeAgentOpen: defineMethod({
    name: "codeAgent.open", owner: "K", roles: ["cli"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: z.object({
      /** The folder the client opened, as an absolute path: a folder of this computer's tree, under the fence. */
      cwd: utf16(4096, 1),
      model: utf16(200).optional(),
      effort: utf16(32).optional(),
    }),
    result: z.object({ session: SessionId }),
    doc: "Opens a coding session the user drives from an outside ACP client, bound to this connection (§9.3).",
  }),
  codeAgentSend: defineMethod({
    name: "codeAgent.send", owner: "K", roles: ["cli"], userOnly: true,
    chat: NOT_A_SETTING.session,
    params: z.object({ line: utf16(CODE_AGENT_MAX_LINE, 1) }), result: Ok,
    doc: "One ACP line from the outside client to the coding agent of this connection's session.",
  }),

  // The bridge (role `bridge`): bound to one agent session by its token.
  bridgeTools: defineMethod({
    name: "bridge.tools", owner: "K", roles: ["bridge"],
    params: Empty, result: z.object({ tools: z.array(BridgeTool), instructions: utf16(64_000) }),
    doc: "The plugin tools in this agent's scope, plus `SendMessage` and `Glossary`, and the instructions the bridge sends as its own.",
  }),
  bridgeCall: defineMethod({
    name: "bridge.call", owner: "K", roles: ["bridge"],
    params: z.object({ callId: utf16(128, 1), tool: utf16(64, 1), input: z.unknown() }),
    result: z.object({ content: z.array(z.unknown()), isError: z.boolean() }),
    doc: "Runs a bridged tool wherever it actually runs, under the same approval rules (§9.3).",
  }),
  bridgeSendMessage: defineMethod({
    name: "bridge.sendMessage", owner: "K", roles: ["bridge"],
    /** `to`: a session's id, or its title when one session this agent may reach has it (spec revision 20, §9.5; lane CM
     *  resolves it under `reachRefusal`). Absent: a bot's agent's bot; refused for a session the person drives. */
    params: z.object({
      /** Left out: only the notice is asked for (`notifyWhenIdle`). */
      text: utf16(1_000_000, 1).optional(), to: utf16(200, 1).optional(),
      summary: utf16(SEND_SUMMARY_MAX, 1).optional(), notifyWhenIdle: z.boolean().optional(),
    }),
    result: z.object({ ok: z.literal(true), /** What became of it, in the words the agent is answered with. */ said: z.string().optional() }),
    doc: "The agent messages its bot or another session it may reach (§9.3, §9.5); it folds in like any session's message. It may ask for one notice when that session has nothing left to do.",
  }),
  bridgeListSessions: defineMethod({
    name: "bridge.listSessions", owner: "CM", roles: ["bridge"],
    params: Empty,
    /** `contacts`: whom it may write to through its plugins; `silent`: the names of those that didn't answer. */
    result: z.object({ sessions: z.array(ReachableSession).max(LIST_SESSIONS_MAX), contacts: z.array(PluginContact).max(PLUGIN_CONTACTS_MAX).optional(), silent: z.array(utf16(60, 1)).max(1_000).optional() }),
    doc: "The sessions this agent's session may message now (`ListSessions`): exactly those `SendMessage` would deliver to (§9.5).",
  }),
} as const;

export const AgentBackendsChangedEvent = coreEvent("agent_backends_changed", {});
export const ProjectsChangedEvent = coreEvent("projects_changed", {});
export const CodeRoutinesChangedEvent = coreEvent("code_routines_changed", {});

export const AGENTS_EVENTS = {
  agentBackendsChanged: defineEvent({
    type: "agent_backends_changed", owner: "K", roles: ["app", "cli"], schema: AgentBackendsChangedEvent,
    fixture: { type: "agent_backends_changed", ts: 1781270000000 },
    doc: "A backend was added, removed or detected anew; clients re-read `agent.backends`.",
  }),
  projectsChanged: defineEvent({
    type: "projects_changed", owner: "K", roles: ["app", "layer"], capability: "sessions.read", schema: ProjectsChangedEvent,
    fixture: { type: "projects_changed", ts: 1781270000000 },
    doc: "A coding project was made, changed, finished or removed, or one of its sessions changed how it stands; clients re-read `projects.list`.",
  }),
  codeRoutinesChanged: defineEvent({
    type: "code_routines_changed", owner: "K", roles: ["app", "layer"], capability: "sessions.read", schema: CodeRoutinesChangedEvent,
    fixture: { type: "code_routines_changed", ts: 1781270000000 },
    doc: "A coding routine was made, changed or removed, or a run of one began, waits for the person or ended; clients re-read `coderoutines.list`.",
  }),
} as const;

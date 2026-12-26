// Every string the conversation view shows, in one place, so moving them to `moss.` keys behind
// `t()` (plan, F-M3) is one mechanical change.
import { END_LABEL } from "@waifucave/moss-plugin-sdk/session-words";

const n = (count: number, one: string, many: string) => (count === 1 ? one : many.replace("#", String(count)));

export const S = {
  // Days and durations (format.ts).
  today: "Today",
  yesterday: "Yesterday",
  seconds: (n: number) => `${n}s`,
  minutes: (n: number) => `${n} min`,
  hours: (n: number) => `${n} h`,
  days: (n: number) => (n === 1 ? "1 day" : `${n} days`),
  justNow: "Just now",
  took: (time: string) => `took ${time}`,

  startedSession: "Started a session",
  startedKnowing: "Started a session that knows this conversation",
  proposalStart: "Start",
  proposalStarting: "Starting",
  proposalNotNow: "Not now",
  proposalFailed: "It couldn't be started. Try again.",
  proposalAside: (title: string) => `Not started: ${title}`,
  proposalWhere: (folder: string, environment: string | undefined, worktree: boolean) => `${folder}${environment === undefined || environment === folder ? "" : ` on ${environment}`}${worktree ? ", in a worktree of its own" : ""}`,
  runLine: "Run in the terminal",
  runningLine: "Running",
  lineSays: "What it says",
  lineEnded: "Finished",
  lineFailed: (code: number) => `Failed with code ${code}`,
  lineStopped: "Stopped",
  lineAway: (environment: string | undefined) => `${environment ?? "Its environment"} can't be reached now.`,
  lineRefused: "It wasn't run. Press again.",
  openTerminal: "Open the terminal",
  typeInTerminal: "Type in terminal",
  openedTerminal: (title: string) => `Opened a terminal: ${title}`,
  startingSession: "Starting a session",
  proposalKnows: "Knows this conversation",
  proposalFresh: "Knows only its task",
  newSession: "New session",
  needsYou: "Needs you",
  empty: (bot: string) => `This is the start of your conversation with ${bot}.`,
  /** A session of another environment that is only listed here: that one can't be reached now. */
  notHere: (environment: string) => `This conversation is on ${environment}, which can't be reached now. It shows here once ${environment} is back.`,
  showEarlier: "Show earlier messages",
  earlierFailed: "Earlier messages couldn't be loaded.",
  showLater: "Show later messages",
  turns: "Conversation turns",
  turn: (n: number, prompt: string, saved: boolean) => `Turn ${n}${saved ? ", pinned" : ""}: ${prompt}`,
  attachmentTurn: "Attachment",
  pin: "Pin",
  unpin: "Unpin",
  jumpToLatest: "Jump to latest",
  newReplies: (n: number) => (n === 1 ? "1 new reply" : `${n} new replies`),
  newLine: "New",
  conversationLabel: (bot: string) => `Conversation with ${bot}`,

  // The turn's own status line.
  turnThinking: (bot: string) => `${bot} is thinking`,
  turnWorking: (bot: string) => `${bot} is working`,
  turnWaiting: (bot: string) => `${bot} is waiting for you`,
  turnCompacting: "Compacting the conversation",
  /** What goes on beside a turn: its agents and commands in the background. */
  needsInput: "Needs your input",
  dismissInput: "Dismiss reminder",
  tokens: (count: string) => `${count} tokens`,
  runningAgents: (all: number, finished: number) => `Running ${all === 1 ? "an agent" : `${all} agents`}${finished > 0 ? ` (${finished} finished)` : ""}`,
  tasksRunning: (count: number) => n(count, "1 task running", "# tasks running"),
  /** An agent its call only sent off: what it does then stands under the call. */
  agentAway: "In the background",
  agentsWorking: (count: number) => n(count, "1 agent working", "# agents working"),
  /** The person is using an app the agent needs: it goes on by itself when they stop. */
  waitsForApp: (app: string, locked?: boolean) => (locked === true ? `Waiting until you unlock ${app}` : `Waiting until you stop using ${app}`),
  commandsRunning: (count: number) => n(count, "1 background command running", "# background commands running"),
  turnUnreachable: (attempt: number, max: number) => `Can't reach the provider, trying again (${attempt} of ${max})`,
  turnRetrying: (attempt: number, max: number) => `Provider busy, retrying (${attempt} of ${max})`,

  // Messages.
  botSaid: (bot: string) => `${bot}`,
  you: "You",
  openAttachment: (name: string) => `Open ${name}`,
  showInFolder: "Show in folder",
  fileNotFound: "not found",
  fileDeleted: "deleted from the library",
  fileAway: (on: string) => `on ${on}, which is off`,
  fileGetting: "getting it",
  getAttachment: (name: string, on: string) => `Get ${name} from ${on} and open it`,
  fileGone: "That file isn't there any more.",
  arrivedLate: "arrived late",
  interrupted: "Interrupted",
  copy: "Copy",
  copied: "Copied",
  copyMessage: "Copy message",
  /** Beside a reply: a side chat about it, and a new session that goes on from it. */
  askBeside: "Ask about this in a side chat",
  branch: "Go on from here in a new session",
  /** In a side chat: a reply, or the words marked in it, to the session it stands beside. */
  sendOn: "Send to the main conversation",
  sentOn: "Sent to the main conversation",
  copyCode: "Copy code",
  copyCommand: "Copy command",
  copyOutput: "Copy output",
  actionFailed: "That didn't work.",
  imageLink: (alt: string) => (alt ? `Image: ${alt}` : "Image"),

  // Thinking.
  thinkingLive: "Thinking",
  thinkingDone: "Thought",
  thinkingFor: (duration: string) => `Thought it through · ${duration}`,
  thinkingHidden: "The provider kept this reasoning hidden.",
  thinkingTruncated: "Cut short: the rest was too long to keep.",

  // Tools.
  toolRunning: "Running",
  /** A background agent's live status words, by what the sessions area or its finish says. */
  agentStatus: { starting: "Starting", ready: "Working", prompting: "Working", working: "Working", cancelling: "Stopping", idle: END_LABEL.finished, completed: END_LABEL.finished, stopped: END_LABEL.stopped, failed: END_LABEL.failed, stalled: END_LABEL.stalled, crashed: END_LABEL.crashed, "sign-in": END_LABEL["sign-in"] } as Record<string, string>,
  toolWaiting: "Waiting for your OK",
  toolSucceeded: "Done",
  toolFailed: "Failed",
  /** After a run's sentence, when some of its calls failed. */
  toolSomeFailed: (count: number) => `, ${count} failed`,
  toolInterrupted: "Interrupted",
  /** In the row of a call whose agent works on in the background. */
  agentAtWork: "Working",
  toolReviewing: "Safety check",
  larger: "Larger",
  pageLarger: (name: string) => `Show ${name} larger`,
  pageBack: "Back to the conversation",
  toolOnComputer: (computer: string) => `on ${computer}`,
  toolNoOutput: "No output",
  /** A finished call's result, counted, beside its title in a card (a theme shows it: `.cl-conv-tools__meta`). */
  /** The name of a computer use call, where a tool's own name would stand. */
  computerUse: "Computer",
  toolLines: (count: number) => n(count, "1 line", "# lines"),
  toolMoreLines: (count: number) => n(count, "1 more line", "# more lines"),
  toolMore: (count: number) => n(count, "1 more", "# more"),
  toolMoreCharacters: "The rest is too long to show here.",
  resultGap: (count: number) => n(count, "1 unchanged line", "# unchanged lines"),
  resultExit: (code: number) => (code === 0 ? "Exited cleanly" : `Exited with code ${code}`),
  resultRange: (from: number, to: number) => (from === to ? `Line ${from}` : `Lines ${from} to ${to}`),
  resultItems: (count: number) => n(count, "1 item", "# items"),
  resultFields: (count: number) => n(count, "1 field", "# fields"),
  resultRaw: "Show raw",
  resultTidy: "Show tidy",
  resultCreated: "Created",
  resultEdited: "Edited",
  toolOpenDiff: (path: string) => `Open the diff for ${path}`,
  toolShowDetails: "Show details",
  showTasks: "Show background tasks",
  /** Beside a step whose command still runs in the background: the way to what it prints. */
  viewLiveOutput: "View live output",
  toolHideDetails: "Hide details",

  // Approvals.
  approvalPending: "Needs your OK",
  approvalShowAll: "Show everything this approves",
  /** Beside the answers, where the whole sentence has no room; it is the button's label and tooltip. */
  approvalShowAllShort: "Show everything",
  approvalAddNote: "Add note",
  approvalNote: "Note for the agent",
  approvalNoteHint: "It reads this with your answer",
  approvalNoteNotKept: "This note can't go with your answer. Write it in the message box instead.",
  approvalNoteLeft: "The agent didn't get your note. Send it now?",
  approvalNoteSend: "Send",
  approvalNoteLeave: "Don't send",
  approvalOtherWays: "Other ways to allow",
  approvalMoreOptions: "More options",
  /** A card folded to its title and buttons (the room is short): opens it, so what it asks can be read before pressing a button. */
  approvalOpen: "Show what it asks",
  /** The card is of a session on another environment, which can't be reached now. */
  approvalAway: (environment: string) => `${environment} can't be reached now. You can answer once it is back.`,
  approvalApproved: "Approved",
  approvalDenied: "Denied",
  approvalExpired: "Denied: no answer in time",
  approvalWithdrawn: "Withdrawn when the turn ended",
  approvalCancelled: "Cancelled: its session stopped",
  approvalWithdrawnInterrupt: "Withdrawn when you interrupted",
  answeredOn: (device: string) => `on ${device}`,

  // Questions.
  questionAsks: (bot: string) => `${bot} asks`,
  questionOther: "Something else",
  questionTypeAnswer: "Type your answer",
  questionSubmit: "Send answer",
  questionAnswered: "You answered",
  questionSkip: "Skip",
  questionSkipped: "You skipped this question",
  questionSkippedOne: "Skipped",
  questionExpired: (bot: string) => `No answer in time; ${bot} went on without it.`,
  questionWithdrawn: "Withdrawn when the turn ended",
  questionWithdrawnInterrupt: "Withdrawn when you interrupted",
  questionSendFailed: "Your answer didn't go through. Try again.",
  questionGoesOnIn: (bot: string, minutes: number) =>
    n(minutes, `${bot} goes on without an answer in 1 minute`, `${bot} goes on without an answer in # minutes`),
  questionPreview: "Preview",
  questionRecommended: "Recommended",
  questionOf: (n: number, all: number) => `${n} of ${all}`,
  questionBefore: "The question before",
  questionNext: "The next question",
  questionSelected: (n: number) => `${n} selected`,
  questionGoOn: "Next",
  questionSend: "Send",
  questionSendAll: "Send all",
  plan: "Plan",
  planStart: "Start",
  planKeep: "Keep planning",
  planSend: "Send",
  planWords: "What should change?",
  planThen: "Goes on with",
  planThenIs: (level: string) => `Once started it goes on with: ${level}`,
  planStarted: "Started",
  planKept: "Kept planning",
  planOver: "Not started",
  questionOwnAnswer: "Answer with your own words",

  // Routines.
  routineRan: (computer: string) => `ran on ${computer}`,
  routineFailed: "Failed",
  routineOpenRun: "Open run",

  // Task notifications.
  taskAgentStatus: {
    completed: "finished",
    failed: "failed",
    stopped: "was stopped",
    stalled: "stopped making progress",
  } as const,
  taskCommandStatus: {
    completed: "Background command finished",
    failed: "Background command failed",
    stopped: "Background command was stopped",
    stalled: "Background command stalled",
  } as const,
  taskExitCode: (code: number) => `exit ${code}`,
  taskOpenTab: "Open tab",
  taskOpenTranscript: "Open transcript",
  showMore: "Show more",
  showLess: "Show less",

  // Agent reports.
  messageFromNested: "Message from nested session",
  agentEnds: "Agent",
  openNamed: (name: string) => `Open ${name}`,
  messageFrom: { agent: "Message from agent", bot: "Message from bot", plugin: "Message from plugin", session: "Message from session" } as const,
  reportAgent: (backend?: string) => (backend ? `${backend} agent` : "agent"),
  reportBot: "bot",
  reportSession: "session",
  reportPlugin: (id: string) => `plugin ${id}`,
  reportFromApp: "from its app page",
  reportFolded: "joined the turn",

  // Notes.
  notePluginId: "plugin",
  noteHookFrom: "Hook from",
  /** The failed turn's note: send the message that began it again. */
  tryAgain: "Try again",
  shortenChat: "Shorten chat",
  failureDetails: "Details",
  shorteningChat: "Shortening chat",
  shortenedChat: "Chat shortened. Send a message to continue.",
  shortenFailed: "MOSS couldn't shorten this chat. Send a shorter message or use a new chat.",
  /** The person's own message in a chat, written anew in its place; each time makes another version, with what followed it. */
  editMessage: "Edit",
  editCancel: "Cancel",
  editSend: "Send",
  editRefused: "It could not be sent. Try again.",
  versionOf: (n: number, all: number) => `${n} / ${all}`,
  versionBefore: "Version before",
  versionAfter: "Version after",
  versionFiles: "The files in this chat are as they are now, with what was changed after this message.",
  tryAgainSending: "Sending\u2026",
  tryAgainRefused: "It could not be sent again: send it from the composer.",

  // Delivery: a message that waits for the next turn, or was dropped.
  deliveryQueued: "Queued",
  deliveryNotDelivered: "Not delivered",
  deliveryNotRun: "Not run: you pressed Stop before it ran",
  /** A bot's agent start MOSS refused: "Codex wasn't started: <the refusal>". */
  agentNotStarted: (backend: string, reason: string) => `${backend} wasn't started: ${reason}`,

  // The files a coding session's steps changed.
  editTitle: {
    edited: (n: number) => (n === 1 ? "Edited 1 file" : `Edited ${n} files`),
    created: (n: number) => (n === 1 ? "Created 1 file" : `Created ${n} files`),
    deleted: (n: number) => (n === 1 ? "Deleted 1 file" : `Deleted ${n} files`),
    renamed: (n: number) => (n === 1 ? "Renamed 1 file" : `Renamed ${n} files`),
  } as const,
  editView: "View changes",
  editMore: (n: number) => `Show ${n} more`,
  editChange: { added: "New", deleted: "Deleted", renamed: "Renamed" } as const,
  editUncounted: "Not counted",
  editLines: (added: number, removed: number) => `${added === 1 ? "1 line" : `${added} lines`} added, ${removed} removed`,

  // Sealed cards with no UI runtime under them.
  sealedUnavailable: "This approval card can only show in MOSS's own window.",
};

export type Strings = typeof S;

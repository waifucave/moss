import { saidBy, windowWords } from "@waifucave/moss-plugin-sdk/ui";
import en from "../locales/en.json" with { type: "json" };

const t = windowWords(en.strings);

// `t()` (plan, F-M3) is one mechanical change.

/** What became of a move or a connection, as the engine writes it for the person (`noticeForPerson`): its label, and its text line by line. */
const outcomeWords = saidBy(en.strings, t, "moss.conversation.outcome.");
const OUTCOME = /^(?:Moved to .+|Connected|Not connected|Finish setup)$/;


export const S = {
  // Days and durations (format.ts).
  get today() { return t("moss.conversation.today"); },
  get yesterday() { return t("moss.conversation.yesterday"); },
  seconds: (n: number) => t("moss.conversation.seconds", { n }),
  minutes: (n: number) => t("moss.conversation.minutes", { n }),
  hours: (n: number) => t("moss.conversation.hours", { n }),
  days: (n: number) => t("moss.conversation.days", { count: n }),
  get justNow() { return t("moss.conversation.justNow"); },
  took: (time: string) => t("moss.conversation.took", { time }),

  get startedSession() { return t("moss.conversation.startedSession"); },
  get startedKnowing() { return t("moss.conversation.startedKnowing"); },
  get proposalStart() { return t("moss.conversation.proposalStart"); },
  get proposalStarting() { return t("moss.conversation.proposalStarting"); },
  get proposalNotNow() { return t("moss.conversation.proposalNotNow"); },
  get proposalFailed() { return t("moss.conversation.proposalFailed"); },
  proposalAside: (title: string) => t("moss.conversation.proposalAside", { title }),
  proposalWhere: (folder: string, environment: string | undefined, worktree: boolean) => {
    const place = environment === undefined || environment === folder ? folder : t("moss.conversation.onEnvironment", { folder, environment });
    return worktree ? t("moss.conversation.worktree", { place }) : place;
  },
  get runLine() { return t("moss.conversation.runLine"); },
  get runningLine() { return t("moss.conversation.runningLine"); },
  get lineSays() { return t("moss.conversation.lineSays"); },
  get lineEnded() { return t("moss.conversation.lineEnded"); },
  lineFailed: (code: number) => t("moss.conversation.lineFailed", { code }),
  get lineStopped() { return t("moss.conversation.lineStopped"); },
  lineAway: (environment: string | undefined) => environment === undefined ? t("moss.conversation.away") : t("moss.conversation.lineAway", { environment }),
  get lineRefused() { return t("moss.conversation.lineRefused"); },
  get openTerminal() { return t("moss.conversation.openTerminal"); },
  get typeInTerminal() { return t("moss.conversation.typeInTerminal"); },
  openedTerminal: (title: string) => t("moss.conversation.openedTerminal", { title }),
  get startingSession() { return t("moss.conversation.startingSession"); },
  get proposalKnows() { return t("moss.conversation.proposalKnows"); },
  get proposalFresh() { return t("moss.conversation.proposalFresh"); },
  get newSession() { return t("moss.conversation.newSession"); },
  get needsYou() { return t("moss.conversation.needsYou"); },
  empty: (bot: string) => t("moss.conversation.empty", { bot }),
  /** A session of another environment that is only listed here: that one can't be reached now. */
  notHere: (environment: string) => t("moss.conversation.notHere", { environment }),
  get showEarlier() { return t("moss.conversation.showEarlier"); },
  get earlierFailed() { return t("moss.conversation.earlierFailed"); },
  get showLater() { return t("moss.conversation.showLater"); },
  get turns() { return t("moss.conversation.turns"); },
  turn: (n: number, prompt: string, saved: boolean) => t(saved ? "moss.conversation.turnPinned" : "moss.conversation.turn", { n, prompt }),
  get attachmentTurn() { return t("moss.conversation.attachmentTurn"); },
  get pin() { return t("moss.conversation.pin"); },
  get unpin() { return t("moss.conversation.unpin"); },
  get jumpToLatest() { return t("moss.conversation.jumpToLatest"); },
  newReplies: (n: number) => t("moss.conversation.newReplies", { count: n }),
  get newLine() { return t("moss.conversation.newLine"); },
  conversationLabel: (bot: string) => t("moss.conversation.conversationLabel", { bot }),

  // The turn's own status line.
  turnThinking: (bot: string) => t("moss.conversation.turnThinking", { bot }),
  turnWorking: (bot: string) => t("moss.conversation.turnWorking", { bot }),
  turnWaiting: (bot: string) => t("moss.conversation.turnWaiting", { bot }),
  get turnLoading() { return t("moss.conversation.turnLoading"); },
  get turnCompacting() { return t("moss.conversation.turnCompacting"); },
  codeRetry: (attempt: number, max: number) => t("moss.conversation.codeRetry", { attempt, max }),
  get connectionProblem() { return t("moss.conversation.connectionProblem"); },
  get connectionDetail() { return t("moss.conversation.connectionDetail"); },
  coreNote: (text: string) => text === en.strings["moss.conversation.effortCleared"] ? t("moss.conversation.effortCleared") : text,
  outcome: (label: string, text: string) => OUTCOME.test(label) ? `${outcomeWords(label)}: ${text.split("\n").map(outcomeWords).join("\n")}` : undefined,
  get compacted() { return t("moss.conversation.compacted"); },
  compactedFrom: (count: string) => t("moss.conversation.compactedFrom", { count }),
  tasksCompleted: (count: number) => t("moss.conversation.tasksCompleted", { count }),
  tasksStopped: (count: number) => t("moss.conversation.tasksStopped", { count }),
  tasksFailed: (count: number) => t("moss.conversation.tasksFailed", { count }),
  andTasks: (next: string) => t("moss.conversation.andTasks", { next }),
  /** What goes on beside a turn: its agents and commands in the background. */
  get needsInput() { return t("moss.conversation.needsInput"); },
  get dismissInput() { return t("moss.conversation.dismissInput"); },
  tokens: (count: string) => t("moss.conversation.tokens", { count }),
  runningAgents: (all: number, finished: number) => finished > 0 ? t("moss.conversation.runningDone", { count: all, finished }) : t("moss.conversation.runningAgents", { count: all }),
  tasksRunning: (count: number) => t("moss.conversation.tasksRunning", { count }),
  /** An agent its call only sent off: what it does then stands under the call. */
  get agentAway() { return t("moss.conversation.agentAway"); },
  agentsWorking: (count: number) => t("moss.conversation.agentsWorking", { count }),
  /** The person is using an app the agent needs: it goes on by itself when they stop. */
  waitsForApp: (app: string, locked?: boolean) => (locked === true ? t("moss.conversation.waitsForAppYes", { app }) : t("moss.conversation.waitsForAppNo", { app })),
  commandsRunning: (count: number) => t("moss.conversation.commandsRunning", { count }),
  turnUnreachable: (attempt: number, max: number) => t("moss.conversation.turnUnreachable", { attempt, max }),
  turnRetrying: (attempt: number, max: number) => t("moss.conversation.turnRetrying", { attempt, max }),

  // Messages.
  botSaid: (bot: string) => t("moss.conversation.botSaid", { bot }),
  get you() { return t("moss.conversation.you"); },
  openAttachment: (name: string) => t("moss.conversation.openAttachment", { name }),
  get showInFolder() { return t("moss.conversation.showInFolder"); },
  get fileNotFound() { return t("moss.conversation.fileNotFound"); },
  get fileDeleted() { return t("moss.conversation.fileDeleted"); },
  fileAway: (on: string) => t("moss.conversation.fileAway", { on }),
  get fileGetting() { return t("moss.conversation.fileGetting"); },
  getAttachment: (name: string, on: string) => t("moss.conversation.getAttachment", { name, on }),
  get fileGone() { return t("moss.conversation.fileGone"); },
  get arrivedLate() { return t("moss.conversation.arrivedLate"); },
  get interrupted() { return t("moss.conversation.interrupted"); },
  get copy() { return t("moss.conversation.copy"); },
  get copied() { return t("moss.conversation.copied"); },
  get copyMessage() { return t("moss.conversation.copyMessage"); },
  /** Beside a reply: a side chat about it, and a new session that goes on from it. */
  get askBeside() { return t("moss.conversation.askBeside"); },
  get branch() { return t("moss.conversation.branch"); },
  /** In a side chat: a reply, or the words marked in it, to the session it stands beside. */
  get sendOn() { return t("moss.conversation.sendOn"); },
  get sentOn() { return t("moss.conversation.sentOn"); },
  get copyCode() { return t("moss.conversation.copyCode"); },
  get copyCommand() { return t("moss.conversation.copyCommand"); },
  get copyOutput() { return t("moss.conversation.copyOutput"); },
  get actionFailed() { return t("moss.conversation.actionFailed"); },
  imageLink: (alt: string) => (alt ? t("moss.conversation.imageLinkYes", { alt }) : t("moss.conversation.imageLinkNo")),

  // Thinking.
  get thinkingLive() { return t("moss.conversation.thinkingLive"); },
  get thinkingDone() { return t("moss.conversation.thinkingDone"); },
  thinkingFor: (duration: string) => t("moss.conversation.thinkingFor", { duration }),
  get thinkingHidden() { return t("moss.conversation.thinkingHidden"); },
  get thinkingTruncated() { return t("moss.conversation.thinkingTruncated"); },

  // Tools.
  get toolRunning() { return t("moss.conversation.toolRunning"); },
  /** A background agent's live status words, by what the sessions area or its finish says. */
  agentStatus: { get starting() { return t("moss.conversation.agentStatus.starting"); }, get ready() { return t("moss.conversation.agentStatus.ready"); }, get prompting() { return t("moss.conversation.agentStatus.prompting"); }, get working() { return t("moss.conversation.agentStatus.working"); }, get cancelling() { return t("moss.conversation.agentStatus.cancelling"); }, get idle() { return t("moss.conversation.agentStatus.idle"); }, get completed() { return t("moss.conversation.agentStatus.completed"); }, get stopped() { return t("moss.conversation.agentStatus.stopped"); }, get failed() { return t("moss.conversation.agentStatus.failed"); }, get stalled() { return t("moss.conversation.agentStatus.stalled"); }, get crashed() { return t("moss.conversation.agentStatus.crashed"); }, get "sign-in"() { return t("moss.conversation.agentStatus.sign-in"); } } as Record<string, string>,
  get toolWaiting() { return t("moss.conversation.toolWaiting"); },
  get toolSucceeded() { return t("moss.conversation.toolSucceeded"); },
  get toolFailed() { return t("moss.conversation.toolFailed"); },
  /** After a run's sentence, when some of its calls failed. */
  toolSomeFailed: (count: number) => t("moss.conversation.toolSomeFailed", { count }),
  get toolInterrupted() { return t("moss.conversation.toolInterrupted"); },
  /** In the row of a call whose agent works on in the background. */
  get agentAtWork() { return t("moss.conversation.agentAtWork"); },
  get toolReviewing() { return t("moss.conversation.toolReviewing"); },
  get toolPricing() { return t("moss.conversation.toolPricing"); },
  get larger() { return t("moss.conversation.larger"); },
  pageLarger: (name: string) => t("moss.conversation.pageLarger", { name }),
  get pageBack() { return t("moss.conversation.pageBack"); },
  toolOnComputer: (computer: string) => t("moss.conversation.toolOnComputer", { computer }),
  get toolNoOutput() { return t("moss.conversation.toolNoOutput"); },
  /** A finished call's result, counted, beside its title in a card (a theme shows it: `.cl-conv-tools__meta`). */
  /** The name of a computer use call, where a tool's own name would stand. */
  get computerUse() { return t("moss.conversation.computerUse"); },
  toolLines: (count: number) => t("moss.conversation.toolLines", { count }),
  toolMoreLines: (count: number) => t("moss.conversation.toolMoreLines", { count }),
  toolMore: (count: number) => t("moss.conversation.toolMore", { count }),
  get toolMoreCharacters() { return t("moss.conversation.toolMoreCharacters"); },
  resultGap: (count: number) => t("moss.conversation.resultGap", { count }),
  resultExit: (code: number) => (code === 0 ? t("moss.conversation.resultExitYes") : t("moss.conversation.resultExitNo", { code })),
  resultRange: (from: number, to: number) => (from === to ? t("moss.conversation.resultRangeYes", { from }) : t("moss.conversation.resultRangeNo", { from, to })),
  resultItems: (count: number) => t("moss.conversation.resultItems", { count }),
  resultFields: (count: number) => t("moss.conversation.resultFields", { count }),
  get resultRaw() { return t("moss.conversation.resultRaw"); },
  get resultTidy() { return t("moss.conversation.resultTidy"); },
  get resultCreated() { return t("moss.conversation.resultCreated"); },
  get resultEdited() { return t("moss.conversation.resultEdited"); },
  toolOpenDiff: (path: string) => t("moss.conversation.toolOpenDiff", { path }),
  get toolShowDetails() { return t("moss.conversation.toolShowDetails"); },
  get showTasks() { return t("moss.conversation.showTasks"); },
  /** Beside a step whose command still runs in the background: the way to what it prints. */
  get viewLiveOutput() { return t("moss.conversation.viewLiveOutput"); },
  get toolHideDetails() { return t("moss.conversation.toolHideDetails"); },

  // Approvals.
  get approvalPending() { return t("moss.conversation.approvalPending"); },
  get approvalShowAll() { return t("moss.conversation.approvalShowAll"); },
  /** Beside the answers, where the whole sentence has no room; it is the button's label and tooltip. */
  get approvalShowAllShort() { return t("moss.conversation.approvalShowAllShort"); },
  get approvalAddNote() { return t("moss.conversation.approvalAddNote"); },
  get approvalNote() { return t("moss.conversation.approvalNote"); },
  get approvalNoteHint() { return t("moss.conversation.approvalNoteHint"); },
  get approvalNoteNotKept() { return t("moss.conversation.approvalNoteNotKept"); },
  get approvalNoteLeft() { return t("moss.conversation.approvalNoteLeft"); },
  get approvalNoteSend() { return t("moss.conversation.approvalNoteSend"); },
  get approvalNoteLeave() { return t("moss.conversation.approvalNoteLeave"); },
  get approvalOtherWays() { return t("moss.conversation.approvalOtherWays"); },
  get approvalMoreOptions() { return t("moss.conversation.approvalMoreOptions"); },
  /** A card folded to its title and buttons (the room is short): opens it, so what it asks can be read before pressing a button. */
  get approvalOpen() { return t("moss.conversation.approvalOpen"); },
  /** The card is of a session on another environment, which can't be reached now. */
  approvalAway: (environment: string) => t("moss.conversation.approvalAway", { environment }),
  get approvalApproved() { return t("moss.conversation.approvalApproved"); },
  get approvalDenied() { return t("moss.conversation.approvalDenied"); },
  get approvalExpired() { return t("moss.conversation.approvalExpired"); },
  get approvalWithdrawn() { return t("moss.conversation.approvalWithdrawn"); },
  get approvalCancelled() { return t("moss.conversation.approvalCancelled"); },
  get approvalWithdrawnInterrupt() { return t("moss.conversation.approvalWithdrawnInterrupt"); },
  answeredOn: (device: string) => t("moss.conversation.answeredOn", { device }),

  // Questions.
  questionAsks: (bot: string) => t("moss.conversation.questionAsks", { bot }),
  get questionOther() { return t("moss.conversation.questionOther"); },
  get questionTypeAnswer() { return t("moss.conversation.questionTypeAnswer"); },
  get questionSubmit() { return t("moss.conversation.questionSubmit"); },
  get questionAnswered() { return t("moss.conversation.questionAnswered"); },
  get questionSkip() { return t("moss.conversation.questionSkip"); },
  get questionSkipped() { return t("moss.conversation.questionSkipped"); },
  get questionSkippedOne() { return t("moss.conversation.questionSkippedOne"); },
  questionExpired: (bot: string) => t("moss.conversation.questionExpired", { bot }),
  get questionWithdrawn() { return t("moss.conversation.questionWithdrawn"); },
  get questionWithdrawnInterrupt() { return t("moss.conversation.questionWithdrawnInterrupt"); },
  get questionSendFailed() { return t("moss.conversation.questionSendFailed"); },
  questionGoesOnIn: (bot: string, minutes: number) =>
    t("moss.conversation.questionGoesOnIn", { count: minutes, bot }),
  get questionPreview() { return t("moss.conversation.questionPreview"); },
  get questionRecommended() { return t("moss.conversation.questionRecommended"); },
  questionOf: (n: number, all: number) => t("moss.conversation.questionOf", { n, all }),
  get questionBefore() { return t("moss.conversation.questionBefore"); },
  get questionNext() { return t("moss.conversation.questionNext"); },
  questionSelected: (n: number) => t("moss.conversation.questionSelected", { n }),
  get questionGoOn() { return t("moss.conversation.questionGoOn"); },
  get questionSend() { return t("moss.conversation.questionSend"); },
  get questionSendAll() { return t("moss.conversation.questionSendAll"); },
  get plan() { return t("moss.conversation.plan"); },
  get planStart() { return t("moss.conversation.planStart"); },
  get planKeep() { return t("moss.conversation.planKeep"); },
  get planSend() { return t("moss.conversation.planSend"); },
  get planWords() { return t("moss.conversation.planWords"); },
  get planThen() { return t("moss.conversation.planThen"); },
  planThenIs: (level: string) => t("moss.conversation.planThenIs", { level }),
  get planStarted() { return t("moss.conversation.planStarted"); },
  get planKept() { return t("moss.conversation.planKept"); },
  get planOver() { return t("moss.conversation.planOver"); },
  get questionOwnAnswer() { return t("moss.conversation.questionOwnAnswer"); },

  // Routines.
  get routineOpenRun() { return t("moss.conversation.routineOpenRun"); },

  // Task notifications.
  taskAgentStatus: {
    get completed() { return t("moss.conversation.taskAgentStatus.completed"); },
    get failed() { return t("moss.conversation.taskAgentStatus.failed"); },
    get stopped() { return t("moss.conversation.taskAgentStatus.stopped"); },
    get stalled() { return t("moss.conversation.taskAgentStatus.stalled"); },
  } as const,
  taskCommandStatus: {
    get completed() { return t("moss.conversation.taskCommandStatus.completed"); },
    get failed() { return t("moss.conversation.taskCommandStatus.failed"); },
    get stopped() { return t("moss.conversation.taskCommandStatus.stopped"); },
    get stalled() { return t("moss.conversation.taskCommandStatus.stalled"); },
  } as const,
  taskExitCode: (code: number) => t("moss.conversation.taskExitCode", { code }),
  get taskOpenTab() { return t("moss.conversation.taskOpenTab"); },
  get taskOpenTranscript() { return t("moss.conversation.taskOpenTranscript"); },
  get showMore() { return t("moss.conversation.showMore"); },
  get showLess() { return t("moss.conversation.showLess"); },

  // Agent reports.
  get messageFromNested() { return t("moss.conversation.messageFromNested"); },
  get agentEnds() { return t("moss.conversation.agentEnds"); },
  openNamed: (name: string) => t("moss.conversation.openNamed", { name }),
  messageFrom: { get agent() { return t("moss.conversation.messageFrom.agent"); }, get bot() { return t("moss.conversation.messageFrom.bot"); }, get plugin() { return t("moss.conversation.messageFrom.plugin"); }, get session() { return t("moss.conversation.messageFrom.session"); } } as const,
  reportAgent: (backend?: string) => (backend ? t("moss.conversation.reportAgentYes", { backend }) : t("moss.conversation.reportAgentNo")),
  get reportBot() { return t("moss.conversation.reportBot"); },
  get reportSession() { return t("moss.conversation.reportSession"); },
  reportPlugin: (id: string) => t("moss.conversation.reportPlugin", { id }),
  get reportFromApp() { return t("moss.conversation.reportFromApp"); },
  get reportFolded() { return t("moss.conversation.reportFolded"); },

  // Notes.
  get notePluginId() { return t("moss.conversation.notePluginId"); },
  get noteHookFrom() { return t("moss.conversation.noteHookFrom"); },
  /** The failed turn's note: send the message that began it again. */
  get tryAgain() { return t("moss.conversation.tryAgain"); },
  get shortenChat() { return t("moss.conversation.shortenChat"); },
  get failureDetails() { return t("moss.conversation.failureDetails"); },
  get shorteningChat() { return t("moss.conversation.shorteningChat"); },
  get shortenedChat() { return t("moss.conversation.shortenedChat"); },
  get shortenFailed() { return t("moss.conversation.shortenFailed"); },
  /** The person's own message in a chat, written anew in its place; each time makes another version, with what followed it. */
  get editMessage() { return t("moss.conversation.editMessage"); },
  get editCancel() { return t("moss.conversation.editCancel"); },
  get editSend() { return t("moss.conversation.editSend"); },
  get editRefused() { return t("moss.conversation.editRefused"); },
  versionOf: (n: number, all: number) => t("moss.conversation.versionOf", { n, all }),
  get versionBefore() { return t("moss.conversation.versionBefore"); },
  get versionAfter() { return t("moss.conversation.versionAfter"); },
  get versionFiles() { return t("moss.conversation.versionFiles"); },
  get tryAgainSending() { return t("moss.conversation.tryAgainSending"); },
  get tryAgainRefused() { return t("moss.conversation.tryAgainRefused"); },

  // Delivery: a message that waits for the next turn, or was dropped.
  get deliveryQueued() { return t("moss.conversation.deliveryQueued"); },
  get deliveryNotDelivered() { return t("moss.conversation.deliveryNotDelivered"); },
  get deliveryNotRun() { return t("moss.conversation.deliveryNotRun"); },
  /** A bot's agent start MOSS refused: "Codex wasn't started: <the refusal>". */
  agentNotStarted: (backend: string, reason: string) => t("moss.conversation.agentNotStarted", { backend, reason }),

  // The files a coding session's steps changed.
  editTitle: {
    edited: (n: number) => t("moss.conversation.editTitle.edited", { count: n }),
    created: (n: number) => t("moss.conversation.editTitle.created", { count: n }),
    deleted: (n: number) => t("moss.conversation.editTitle.deleted", { count: n }),
    renamed: (n: number) => t("moss.conversation.editTitle.renamed", { count: n }),
  } as const,
  get editView() { return t("moss.conversation.editView"); },
  editMore: (n: number) => t("moss.conversation.editMore", { n }),
  editChange: { get added() { return t("moss.conversation.editChange.added"); }, get deleted() { return t("moss.conversation.editChange.deleted"); }, get renamed() { return t("moss.conversation.editChange.renamed"); } } as const,
  get editUncounted() { return t("moss.conversation.editUncounted"); },
  editLines: (added: number, removed: number) => t("moss.conversation.editLines", { count: added, removed }),

  // Sealed cards with no UI runtime under them.
  get sealedUnavailable() { return t("moss.conversation.sealedUnavailable"); },
};

export type Strings = typeof S;

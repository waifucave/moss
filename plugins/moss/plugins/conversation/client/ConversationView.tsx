import { windowLanguage } from "@waifucave/moss-plugin-sdk/ui";
// The bot's one continuous conversation (spec §6.3): every message kind in the order the computer
// running the bot placed it, the answer streaming in, thinking titles, and the turn's own status.
//
// Each message draws through a renderer keyed like the `conversation.message` spot (spec §5.5), each
// tool result through `renderToolResult` (the `tool.result` spot) and the add-ons under a message
// through `renderMessageExtra` (`conversation.message.extra`). The runtime entry (`entry.tsx`) points
// all three at <Spot>s, each falling back to this view's own drawing.
//
// The jump button stays outside the scroller. The shell can float it above the composer in
// the main session, but while an approval waits the footer keeps its own row. Sealed buttons
// must stay clear of both the footer and the title bar (spec §5.5).
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from "react";
import type { MessageContext, MessageSpotProps } from "./context";
import { liveAgents, type AgentStatus } from "./agents";
import { KeepPlace, nearTop } from "./earlier";
import { SendMotion } from "./send-motion";
import { useCardHold } from "./card-hold";
import { afterContentChange, distanceFromBottom, isAtBottom, JUMP_FROM_PX } from "./follow";
import { CodeColours } from "@waifucave/moss-plugin-sdk/code-colours";
import { formatTokens } from "./format";
import type { ManyAtWork } from "./tool-phrases";
import { Elapsed, RunningDots } from "./Running";
import { TurnNavigator } from "./TurnNavigator";
import { AgentReport } from "./messages/AgentReport";
import { ApprovalMessage } from "./messages/ApprovalMessage";
import { BotMessage } from "./messages/BotMessage";
import { ReplyBoundary } from "./ReplyBoundary";
import { LeftNote } from "./messages/LeftNote";
import { FilesMessage } from "./messages/FilesMessage";
import { NoteMessage } from "./messages/NoteMessage";
import { CodeAsk } from "./messages/PlanCard";
import { TaskNotification } from "./messages/TaskNotification";
import { askedOf } from "./messages/asked";
import type { MessageVersions } from "@waifucave/moss-plugin-sdk/chat-versions";
import { branchableOf, SendMarked } from "./messages/beside";
import { ThinkingRow } from "./messages/ThinkingRow";
import { OpenedTerminal } from "./messages/OpenedTerminal";
import { ProposedSession } from "./messages/ProposedSession";
import { StartedSession } from "./messages/StartedSession";
import { EditsBox } from "./messages/EditsBox";
import { ToolRun, type ToolRunProps } from "./messages/ToolRun";
import { UserMessage } from "./messages/UserMessage";
import { AccentContext } from "./openui/block-context";
import type { ReplyAccent } from "./openui/palette";
import { VisualPressContext } from "./openui/press";
import { S } from "./strings";
import { buildTimeline, keepUnchanged, sameData, shortened, streamingText, withEdits, type MessageItem, type Unit, countOn, type TokenCount, writtenSince } from "./timeline";
import { goSmoothly, NewLine, useFresh, type Fresh } from "./fresh";
import { JumpButton } from "./JumpButton";
import { InputPill, questionTop, type InputQuestion } from "./InputPill";

/** How long a view stands still before it counts as resting where it is. */
const REST_MS = 400;
import type {
  AgentReportItem,
  ApprovalItem,
  BotItem,
  ConversationActions,
  ConversationFormat,
  ConversationItem,
  MessageAction,
  NoteItem,
  QuestionItem,
  RanLine,
  SharedTime,
  TaskNotificationItem,
  DeviceRef,
  ToolCall,
  TurnState,
  UserItem,
  TranscriptView,
} from "./types";

type Renderer<T> = ComponentType<MessageSpotProps<T>>;

/** One renderer per `conversation.message` key. */
export interface MessageRenderers {
  user: Renderer<UserItem>;
  bot: ComponentType<MessageSpotProps<BotItem> & { final?: boolean; extra?: ReactNode }>;
  tool: ComponentType<ToolRunProps>;
  approval: Renderer<ApprovalItem>;
  question: Renderer<QuestionItem>;
  "task-notification": Renderer<TaskNotificationItem>;
  "agent-report": Renderer<AgentReportItem>;
  note: Renderer<NoteItem>;
}

export const DEFAULT_RENDERERS: MessageRenderers = {
  user: UserMessage,
  bot: BotMessage,
  tool: ToolRun,
  approval: ApprovalMessage,
  question: CodeAsk,
  "task-notification": TaskNotification,
  "agent-report": AgentReport,
  note: NoteMessage,
};

export interface ConversationViewProps extends ConversationActions {
  /** Agent sessions started from this one, by session id, from the sessions area (live status for the agent cards). */
  agentStatus?: Readonly<Record<string, AgentStatus>>;
  /** What goes on in the background, as counts: agents at work and commands still running. */
  background?: { /** The calls that sent off those of its own agents that work now. */ atWork?: ReadonlySet<string>; /** Its task of many agents. */ many?: ManyAtWork; /** The calls whose command still runs, each with its task's id. */ live?: ReadonlyMap<string, string>; agents: number; commands: number; /** The app the person is using, which it waits for; or, `locked`, the environment they have to unlock. */ app?: string; locked?: true };
  /** Where a new session can go on from: any finished reply, or the last one only. */
  branchFrom?: "answer" | "end";
  /** Short labels for steps with no words of their own (`work-labels.ts`). */
  stepLabels?: MessageContext["stepLabels"];
  /** Opens the panel that lists them; none: the count is words alone. */
  onOpenTasks?: () => void;
  /** That panel stands in front now: the count that opens it says so. */
  tasksShown?: boolean;
  /** Opens that panel with one task unfolded. */
  onOpenTask?: (task: string) => void;
  bot: { id: string; name: string };
  items: readonly ConversationItem[];
  turn?: TurnState;
  /** The tokens the running turn's model has written so far. */
  turnTokens?: number;
  /** How far the person has seen this session, where the host keeps it: what came after is marked as new. */
  fresh?: Fresh;
  /** The session tab already names a waiting turn above its composer. */
  waitingStatus?: boolean;
  /** A note the person wrote on a card that is over and that didn't go to the agent: said where the card stood. */
  leftNote?: { text: string; onSend(): void; onLeave(): void };
  /** The shared clock's now, for deadlines and day labels. */
  now?: SharedTime;
  /** The session this conversation is. */
  session?: string;
  navigateTurns?: boolean;
  /** Under the steps that changed files, a box names them (a coding session's). */
  showEdits?: boolean;
  /** How much of the work it shows. Default: each run of steps on a line that opens. */
  show?: TranscriptView;
  /** Files dropped on the conversation, for the host to attach. Without it, a drop does nothing. */
  onDropFiles?: (files: File[]) => void;
  /** The device this view is on. */
  device?: DeviceRef;
  format?: ConversationFormat;
  /** The sessions of the project this conversation leads, live. */
  members?: MessageContext["members"];
  /** The level the session goes on with once its plan is started. */
  planThen?: string;
  /** What stands at the conversation's very beginning, in place of the line an empty one has (a project's welcome). */
  opening?: () => ReactNode;
  /** Whether the host has read the transcript yet (its first page answered). Until then the view draws no empty state:
   *  "This is the start of your conversation" only once the transcript is known to have nothing in it, never while it
   *  is merely not read yet (a tab drawn again, a session switched). Default: read. */
  loaded?: boolean;
  /** The person's own last message (`Projection.sent`), including one still waiting. */
  sent?: number;
  /** Animate a new Code row only when already following the end. */
  coding?: boolean;
  /** Older items exist beyond what the host has handed over: the view asks for them as the reader nears the top, or when what it has doesn't fill the view. The
   *  button does the same by hand, and is the way on after `earlierFailed` (nothing is asked for by itself then). */
  hasEarlier?: boolean;
  onLoadEarlier?: () => void;
  earlierFailed?: boolean;
  /** The reader is at the end again, after they were further up. */
  onBackAtEnd?: () => void;
  /** The pinned answers (`MessageContext.pinned`). */
  pinned?: ReadonlySet<number>;
  /** The environment the session runs on (`MessageContext.environment`). */
  environment?: string;
  /** The terminals the agent opened that are still there (`MessageContext.terminals`). */
  terminals?: readonly string[];
  /** The commands of replies the person ran (`MessageContext.ran`). */
  ran?: readonly RanLine[];
  windowsThere?: boolean;
  /** The connectors' own pictures (`MessageContext.connectors`). */
  connectors?: Readonly<Record<string, string>>;
  /** It is only listed here: its conversation is with that environment, which couldn't be reached. */
  notHere?: boolean;
  /** A message to go to, by its event's number, once it is among the items; `ask` tells one asking from the next. */
  goTo?: { seq: number; ask: number; /** How far under the view's upper edge; left out: at it. */ top?: number; /** The person's first message there or later. */ later?: true; question?: InputQuestion };
  input?: { question: InputQuestion | undefined; cards: number; missingCard?: boolean; onGo: () => void; onDismiss: () => void };
  /** Where the reader stands once they stopped scrolling: the message at the view's upper edge; undefined: at the end. */
  onPlace?: (at: { seq: number; top: number } | undefined) => void;
  /** In a chat: its messages with versions. */
  versions?: readonly MessageVersions[];
  /** Later items exist beyond what the host has handed over (a transcript read from its start, as the archive's is):
   *  the view asks for them as the reader nears the end, or when what it has doesn't fill the view. */
  hasLater?: boolean;
  onLoadLater?: () => void;
  renderers?: Partial<MessageRenderers>;
  /** The `tool.result` spot: a replacement for a call's result, or `undefined` for the default (`standard`). */
  renderToolResult?: (call: ToolCall, standard: ReactNode) => ReactNode | undefined;
  renderMessageExtra?: (item: MessageItem) => ReactNode;
  /** The last thing in the conversation, under the working line (`conversation.end`). */
  end?: ReactNode;
  /** A finished reply's add-ons sit in the row of its actions, after copy (the theme's `conversation.extra.inline`),
   *  instead of under it. Only for the view's own reply renderer, which draws them there. */
  extraInline?: boolean;
  /** Plugins' small buttons for a message's row of actions (`conversation.message.action`): drawn here, no frame. */
  messageActions?: readonly MessageAction[];
  /** The microphone beside the person's own answer to a question (`MessageContext.mic`). */
  mic?: MessageContext["mic"];
  /** Start at the bottom, following new output (the default), or at the top. */
  initialFollow?: boolean;
  /** Tool items whose runs start open, by item id. */
  initialExpanded?: readonly string[];
  /** A press inside a reply's interface (an `openui-lang` block): the person's next message, as plain text (a button's
   *  label, a form's "Label: value" lines). Called only inside the person's own press. Without it, the interface's
   *  buttons that would send are disabled. */
  onVisualPress?: (text: string) => void;
  /** The colour a card in a reply wears by default: the face colour of the bot whose conversation this is. Left out
   *  (an agent's session has no bot face), the cards stay neutral. */
  accent?: ReplyAccent;
}

/** The turn's status line, or nothing when the turn is idle or its last unit already shows that it
 *  is live (a streaming answer, a live thinking row). */
export function workingText(turn: TurnState | undefined, botName: string, last: Unit | undefined): string | undefined {
  if (!turn?.running) return undefined;
  switch (turn.phase) {
    case "loading":
      return S.turnLoading;
    case "compacting":
      return S.turnCompacting;
    case "retrying":
      if (turn.retry?.coding) return S.codeRetry(turn.retry.attempt, turn.retry.maxRetries);
      return turn.retry ? (turn.retry.status === null ? S.turnUnreachable : S.turnRetrying)(turn.retry.attempt, turn.retry.maxRetries) : S.turnWorking(botName);
    case "waiting":
      return S.turnWaiting(botName);
  }
  if (last?.type === "message" && last.item.kind === "bot" && last.item.streaming) return undefined;
  if (last?.type === "thinking" && last.item.live) return undefined;
  return turn.phase === "working" ? S.turnWorking(botName) : S.turnThinking(botName);
}

/** The turn, with a provider that was asked again taken as answering once no newer word of it comes. */
function useRetryOver(turn: TurnState | undefined): TurnState | undefined {
  const retry = turn?.running === true && turn.phase === "retrying" ? turn.retry : undefined;
  const key = retry === undefined ? undefined : `${turn!.startedAt} ${retry.attempt}`;
  const [over, setOver] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (key === undefined || retry?.forMs === undefined) return;
    const t = setTimeout(() => setOver(key), retry.forMs);
    return () => clearTimeout(t);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return key !== undefined && over === key ? { ...turn!, phase: "working" } : turn;
}

function MessageUnit({
  unit,
  renderers,
  ctx,
  expanded,
  onToggle,
  renderToolResult,
  extra,
}: {
  unit: Exclude<Unit, { type: "day" | "work" }>;
  renderers: MessageRenderers;
  ctx: MessageContext;
  expanded: boolean;
  onToggle: () => void;
  renderToolResult?: (call: ToolCall, standard: ReactNode) => ReactNode | undefined;
  /** The reply's add-ons, for its renderer to set in its actions row. */
  extra?: ReactNode;
}) {
  if (unit.type === "tools") {
    const Tool = renderers.tool;
    return (
      <Tool
        bot={{ id: ctx.botId, name: ctx.botName }}
        session={ctx.session}
        item={{ id: unit.key, kind: "tool", at: unit.at, calls: unit.calls, ...(unit.since !== undefined ? { since: unit.since } : {}) }}
        ctx={ctx}
        expanded={expanded}
        onToggle={onToggle}
        renderResult={renderToolResult}
      />
    );
  }
  if (unit.type === "session") return <StartedSession unit={unit} ctx={ctx} />;
  if (unit.type === "terminal") return <OpenedTerminal unit={unit} ctx={ctx} />;
  if (unit.type === "edits") return <EditsBox files={unit.files} made={unit.made} ctx={ctx} />;
  if (unit.type === "thinking") return <ThinkingRow item={unit.item} ctx={ctx} />;
  const item = unit.item;
  switch (item.kind) {
    case "user": {
      const R = renderers.user;
      return <R bot={{ id: ctx.botId, name: ctx.botName }} session={ctx.session} item={item} ctx={ctx} />;
    }
    case "bot": {
      const R = renderers.bot;
      return <ReplyBoundary part="reply" text={item.text}>
        <R bot={{ id: ctx.botId, name: ctx.botName }} session={ctx.session} item={item} ctx={ctx} final={unit.final} {...(extra !== undefined ? { extra } : {})} />
      </ReplyBoundary>;
    }
    case "approval": {
      const R = renderers.approval;
      return <R bot={{ id: ctx.botId, name: ctx.botName }} session={ctx.session} item={item} ctx={ctx} />;
    }
    case "question": {
      const R = renderers.question;
      return <R bot={{ id: ctx.botId, name: ctx.botName }} session={ctx.session} item={item} ctx={ctx} />;
    }
    case "task-notification": {
      const R = renderers["task-notification"];
      return <R bot={{ id: ctx.botId, name: ctx.botName }} session={ctx.session} item={item} ctx={ctx} />;
    }
    case "agent-report": {
      const R = renderers["agent-report"];
      return <R bot={{ id: ctx.botId, name: ctx.botName }} session={ctx.session} item={item} ctx={ctx} />;
    }
    case "note": {
      const R = renderers.note;
      return <R bot={{ id: ctx.botId, name: ctx.botName }} session={ctx.session} item={item} ctx={ctx} />;
    }
    case "files":
      // No spot key: the view draws a `send_file` row itself, like `thinking`.
      return <FilesMessage item={item} ctx={ctx} />;
    case "proposal":
      return <ProposedSession item={item} ctx={ctx} />;
  }
}


/** One row of the transcript, drawn again only when one of its props changed (`memo`): its unit (kept as the same object
 *  while its data is the same), the shared context, whether it is open, and the stable functions the view hands it. */
const Row = memo(function Row({ unit, renderers, ctx, expanded, toggle, inline, keeps, small, over, renderToolResult, renderMessageExtra }: {
  unit: Exclude<Unit, { type: "day" | "work" }>;
  /** In the stack of waiting cards: this one keeps its words when the room is short (the others fold to their title and buttons). */
  keeps?: boolean;
  /** In the stack: a card about an app, as tall whole as folded, so it never folds. */
  small?: boolean;
  /** A waiting card that came while someone is at another: it stands over them until they are done. */
  over?: boolean;
  renderers: MessageRenderers;
  ctx: MessageContext;
  expanded: boolean;
  toggle: (key: string) => void;
  inline: boolean;
  renderToolResult?: (call: ToolCall, standard: ReactNode) => ReactNode | undefined;
  renderMessageExtra?: (item: MessageItem) => ReactNode;
}) {
  const key = unit.key;
  const onToggle = useCallback(() => toggle(key), [toggle, key]);
  return (
    <div
      className="cl-conv__unit"
      data-unit={unit.type === "message" ? unit.item.kind : unit.type}
      data-quiet={unit.type === "message" && unit.item.kind === "note" && (unit.item.variant === "connection" || unit.item.variant === "compacted" || unit.item.finished) ? "" : undefined}
      data-key={unit.key}
      data-reply={unit.type === "message" && unit.item.kind === "bot" ? unit.item.seq : undefined}
      data-pending={unit.type === "message" && unit.item.kind === "approval" && unit.item.state === "pending" ? "" : undefined}
      data-keeps={keeps === true ? "" : undefined}
      data-final={unit.type === "message" && unit.final === true ? "" : undefined}
      data-small={small === true ? "" : undefined}
      data-over={over === true ? "" : undefined}
    >
      <MessageUnit
        unit={unit}
        renderers={renderers}
        ctx={ctx}
        expanded={expanded}
        onToggle={onToggle}
        renderToolResult={renderToolResult}
        {...(inline && renderMessageExtra ? { extra: renderMessageExtra((unit as { item: MessageItem }).item) } : {})}
      />
      {unit.type === "message" && renderMessageExtra && !inline && <div className="cl-conv__extra">{renderMessageExtra(unit.item)}</div>}
    </div>
  );
});

const NONE_TURNED: ReadonlySet<string> = new Set();

/** The row at the top of what is read, with those before it, nearest first, and how far its top is from the view's. */
function placeOf(el: HTMLElement | null): { keys: string[]; top: number } | undefined {
  if (!el) return undefined;
  const view = el.getBoundingClientRect().top;
  const inset = Number.parseFloat(getComputedStyle(el).scrollPaddingTop) || 0;
  const rows = [...el.querySelectorAll<HTMLElement>(".cl-conv__column > .cl-conv__unit")];
  const at = rows.findIndex((r) => r.getBoundingClientRect().bottom > view + inset);
  if (at < 0) return undefined;
  return { keys: rows.slice(0, at + 1).reverse().map((r) => r.dataset.key ?? ""), top: rows[at]!.getBoundingClientRect().top - view };
}

/** A card that waits for the person's answer: it is drawn in the stack at the conversation's end, not among the transcript's rows. */
/** The questions still open in the transcript. */
const HELD_QUESTION = '.cl-conv__column [data-kind="question"][data-state="pending"]';

const isWaitingCard = (u: Unit): boolean => u.type === "message" && u.item.kind === "approval" && u.item.state === "pending";

/** How many cards about an app stay whole in the stack at once: each is a line and a button; a bot that asks for more has the rest fold like any card. */
const SMALL_CARDS = 2;
/** The card the key answers: the first in the stack that asks about a step (a tool call, a coding agent's), one about an app has no key. */
const keyCardOf = (units: readonly Unit[]): string | undefined => {
  for (const u of units) if (u.type === "message" && u.item.kind === "approval" && isWaitingCard(u) && u.item.access === undefined && ["tool", "agent-permission"].includes(u.item.cardKind ?? "tool")) return u.item.cardId;
  return undefined;
};
const isSmallCard = (u: Unit): boolean => isWaitingCard(u) && u.type === "message" && u.item.kind === "approval" && u.item.access !== undefined;

/** Brings a waiting card into view, its buttons first: a card taller than the view (a narrow window, a long preview) shows
 *  its buttons rather than its head, since a press counts only on a button that shows; the reader scrolls up for the rest. */
function showWaiting(unit: HTMLElement): void {
  unit.scrollIntoView?.({ block: "nearest" });
  unit.querySelector<HTMLElement>(".cl-conv-approval__buttons")?.scrollIntoView?.({ block: "nearest" });
}

const NONE_PINNED: ReadonlySet<number> = new Set();

export function ConversationView(props: ConversationViewProps) {
  const {
    bot,
    items,
    turn: said,
    device,
    hasEarlier,
    loaded = true,
    onLoadEarlier,
    earlierFailed = false,
    hasLater,
    onLoadLater,
    renderToolResult,
    renderMessageExtra,
    extraInline = false,
    messageActions,
    mic,
    initialFollow = true,
    initialExpanded,
    onAnswerQuestion,
    onSkipQuestion,
    onAnswerPlan,
    onPlanLevel,
    onAnswerProposal,
    onOpenLink,
    onOpenFile,
    onOpenOutput,
    onReplyFile,
    onOpenDiff,
    onOpenChanges,
    onOpenTerminal,
    onRunLine,
    followTerminal,
    onOpenThread,
    onOpenAgent,
    onCopy,
    onMessageAction,
    onTryAgain,
    onSideChat,
    onBranch,
    onAgain,
    onEditMessage,
    onVersion,
    onSendOn,
    onPin,
    agentStatus,
  } = props;
  const turn = useRetryOver(said);
  // The clock the view was opened at, when the host passes none: never a new one per render.
  const [openedAt] = useState(() => Date.now());
  const now = props.now ?? openedAt;
  const format = { ...props.format, locale: props.format?.locale ?? windowLanguage() };
  const renderers = useMemo(() => ({ ...DEFAULT_RENDERERS, ...props.renderers }), [props.renderers]);
  // A row is drawn again only when its unit's data changed: a streamed word redraws the streaming row, not the whole
  // transcript (its cost grew with the conversation). Each unit that holds the same data keeps its object, and the
  // rows' other props are kept stable below (the actions and the host's render functions read the latest props).
  const keptUnits = useRef<ReadonlyMap<string, Unit>>(new Map());
  const show = props.show ?? "standard";
  const editsLive = props.showEdits === true ? turn?.running === true : undefined;
  const units = useMemo(() => {
    const built = buildTimeline(items, now, format);
    const edited = editsLive === undefined ? built : withEdits(built, editsLive);
    const { units: out, byKey } = keepUnchanged(keptUnits.current, show === "short" ? shortened(edited) : edited);
    keptUnits.current = byKey;
    return out;
  }, [items, now, format.locale, format.timeZone, editsLive, show]); // eslint-disable-line react-hooks/exhaustive-deps
  const latest = useRef(props);
  latest.current = props;
  const handlers = { onAnswerQuestion, onSkipQuestion, onAnswerPlan, onPlanLevel, onAnswerProposal, onOpenLink, onOpenFile, onOpenOutput, onReplyFile, onOpenDiff, onOpenChanges, onOpenTerminal, onRunLine, followTerminal, onOpenThread, onOpenAgent, onCopy, onMessageAction, onTryAgain, onSideChat, onBranch, onAgain, onEditMessage, onVersion, onSendOn, onPin };
  const present = (Object.keys(handlers) as (keyof typeof handlers)[]).filter((k) => handlers[k] !== undefined).join(",");
  const actions = useMemo<ConversationActions>(() => {
    const out: Record<string, unknown> = {};
    for (const name of present.split(",").filter((n) => n !== "")) out[name] = (...args: unknown[]) => (latest.current[name as keyof typeof handlers] as ((...a: unknown[]) => unknown) | undefined)?.(...args);
    return out as ConversationActions;
  }, [present]);
  // Stable for the view's life (it reads the latest prop), so a finished reply isn't drawn again for a new callback.
  const hasVisualPress = props.onVisualPress !== undefined;
  const visualPress = useMemo(() => (hasVisualPress ? (text: string) => latest.current.onVisualPress?.(text) : undefined), [hasVisualPress]);
  const toolResult = useMemo(() => (renderToolResult === undefined ? undefined : (call: ToolCall, standard: ReactNode) => latest.current.renderToolResult?.(call, standard)), [renderToolResult === undefined]); // eslint-disable-line react-hooks/exhaustive-deps
  const messageExtra = useMemo(() => (renderMessageExtra === undefined ? undefined : (item: MessageItem) => latest.current.renderMessageExtra?.(item)), [renderMessageExtra === undefined]); // eslint-disable-line react-hooks/exhaustive-deps
  const keptAgents = useRef<ReturnType<typeof liveAgents>>([]);
  const agents = useMemo(() => {
    const next = liveAgents(items, agentStatus);
    if (!sameData(next, keptAgents.current)) keptAgents.current = next;
    return keptAgents.current;
  }, [items, agentStatus]);
  const atWork = props.background?.atWork;
  const many = props.background?.many;
  const tasksOpen = props.onOpenTasks !== undefined;
  const openTasks = useCallback(() => latest.current.onOpenTasks?.(), []);
  const live = props.onOpenTask === undefined ? undefined : props.background?.live;
  const openTask = useCallback((task: string) => latest.current.onOpenTask?.(task), []);
  const keyCard = keyCardOf(units);
  const running = turn?.running === true;
  const branchKey = onBranch === undefined ? undefined : JSON.stringify(branchableOf(items, running, props.branchFrom));
  const branchable = useMemo(() => (branchKey === undefined ? undefined : (JSON.parse(branchKey) as NonNullable<MessageContext["branchable"]>)), [branchKey]);
  const askedKey = onAgain === undefined && onEditMessage === undefined && onVersion === undefined ? undefined : JSON.stringify(askedOf(items, running, props.hasEarlier === true, props.versions));
  const asked = useMemo(() => (askedKey === undefined ? undefined : (JSON.parse(askedKey) as NonNullable<MessageContext["asked"]>)), [askedKey]);
  // A message the search found shows its words, folded away or not.
  const found = props.goTo === undefined || props.goTo.top !== undefined || props.goTo.later ? undefined : props.goTo;
  const ctx = useMemo<MessageContext>(
    () => ({ ...(branchable === undefined ? {} : { branchable }), ...(asked === undefined ? {} : { asked }), ...(found === undefined ? {} : { found }), ...(agents.length > 0 ? { agents } : {}), ...(atWork === undefined ? {} : { atWork }), ...(props.stepLabels === undefined ? {} : { stepLabels: props.stepLabels }), ...(many === undefined ? {} : { many, ...(tasksOpen ? { onOpenTasks: openTasks } : {}) }), ...(live === undefined ? {} : { live, onOpenTask: openTask }), ...(props.members === undefined ? {} : { members: props.members }), ...(props.planThen === undefined ? {} : { planThen: props.planThen }), botId: bot.id, botName: bot.name, session: props.session ?? "", now, format, device, turnLive: turn?.running === true, ...(show === "all" ? { stepsOpen: true } : {}), ...(props.environment === undefined ? {} : { environment: props.environment }), ...(props.terminals === undefined ? {} : { terminals: props.terminals }), ...(props.ran === undefined ? {} : { ran: props.ran }), ...(props.windowsThere === true ? { windowsThere: true } : {}), ...(props.connectors === undefined ? {} : { connectors: props.connectors }), ...(props.pinned === undefined ? {} : { pinned: props.pinned }), actions, ...(keyCard !== undefined ? { keyCard } : {}), ...(mic !== undefined ? { mic } : {}), ...(messageActions && messageActions.length > 0 ? { messageActions } : {}) }),
    [bot.id, bot.name, props.session, now, format.locale, format.timeZone, device?.id, device?.name, turn?.running, show, props.environment, props.terminals, props.ran, props.windowsThere, props.connectors, props.pinned, actions, agents, atWork, props.stepLabels, many, tasksOpen, openTasks, live, openTask, messageActions, mic, keyCard, branchable, props.members, props.planThen, asked, found?.seq, found?.ask],
  );

  // A finished reply's add-ons go in its actions row when the theme asks: only where that row shows (its last word in a
  // stretch, no longer streaming).
  const inlineExtra = (unit: Unit): boolean =>
    extraInline && unit.type === "message" && unit.item.kind === "bot" && unit.final === true && unit.item.streaming !== true;

  // The rows the person turned from how the view has them at first: folded, or with every step open in "all". Another view starts afresh.
  const [turned, setTurned] = useState<{ show: TranscriptView; keys: ReadonlySet<string> }>(() => ({ show, keys: new Set((initialExpanded ?? []).map((id) => `tools:${id}`)) }));
  if (turned.show !== show) setTurned({ show, keys: NONE_TURNED });
  const keys = turned.show === show ? turned.keys : NONE_TURNED;
  const toggle = useCallback((key: string) => {
    setTurned((prev) => {
      const next = new Set(prev.keys);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return { ...prev, keys: next };
    });
  }, []);
  const isOpen = (unit: Unit) => (unit.type === "tools" && show === "all") !== keys.has(unit.key);

  // Follow the bottom while the reader is there; otherwise keep their place and offer the way back.
  const viewport = useRef<HTMLDivElement>(null);
  const following = useRef(initialFollow);
  // Where the view last put itself at the bottom. A scroll that leaves it at or below that place is the content growing
  // under it (a row drawn at its real size for the first time, the window narrowing), not the reader: it keeps following.
  const pinnedTop = useRef(-1);
  // The message gone to is held at its place while the rows take their real heights (a view just opened is for a moment no higher than its window, and
  // would be left at its top): until the reader moves, or nothing has grown for a moment.
  const goneTo = useRef<{ key: string; top?: number; sentence?: string; stood: { top: number; height: number } } | undefined>(undefined);
  const settled = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(settled.current), []);
  const rowOf = (el: HTMLElement, key: string) => [...el.querySelectorAll<HTMLElement>(".cl-conv__column > .cl-conv__unit")].find((r) => r.dataset.key === key);
  const standAt = (el: HTMLElement, to: { key: string; top?: number; sentence?: string }) => {
    const row = rowOf(el, to.key);
    if (row === undefined) return;
    row.scrollIntoView({ block: "start" });
    if (to.sentence) {
      const top = questionTop(row, to.sentence);
      if (top !== undefined) el.scrollTop += top - el.getBoundingClientRect().top - (parseFloat(getComputedStyle(el).scrollPaddingTop) || 0) - 48;
    }
    if (to.top !== undefined) el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top - to.top;
    goneTo.current = { ...to, stood: { top: el.scrollTop, height: el.scrollHeight } };
    clearTimeout(settled.current);
    settled.current = setTimeout(() => {
      if (goneTo.current === undefined) return;
      goneTo.current = undefined;
      endIfThere();
    }, 1_000);
  };
  const toBottom = (el: HTMLElement) => {
    goneTo.current = undefined;
    el.scrollTop = el.scrollHeight;
    pinnedTop.current = el.scrollTop;
    hold.scrolled();
  };
  const [showJump, setShowJump] = useState(false);
  // A question someone is at stays where it is (`card-hold.ts`): the end is followed again once they left or answered it.
  const freshLook = useRef<(() => void) | undefined>(undefined);
  const hold = useCardHold(viewport, HELD_QUESTION, () => {
    const el = viewport.current;
    if (!el || !following.current) return;
    toBottom(el);
    setShowJump(false);
    freshLook.current?.();
  });
  const held = (el: HTMLElement): boolean => {
    if (!hold.keep()) return false;
    if (following.current) pinnedTop.current = el.scrollTop;
    return true;
  };
  // The waiting cards stand over the view's lower edge: a held question stays where it is above them, and makes room when it would lie under them.
  const makeRoom = (el: HTMLElement) => {
    const stack = el.querySelector(".cl-conv__stack");
    if (stack === null || !hold.coveredFrom(stack.getBoundingClientRect().top)) return;
    hold.drop();
    if (following.current) toBottom(el);
  };
  // A view that rests at its end follows it, however it came there: opened at a message found by a search, or put back where the reader was, it can stand at the end with
  // no scroll of the reader's to say so. Looked at only once it rests: rows drawn for the first time still change their height, and would take it away from that message.
  const resting = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const more = useRef(false);
  more.current = hasLater === true;
  const endIfThere = () => {
    const el = viewport.current;
    // (A message gone to is held where it is for a moment first: `standAt`.)
    if (!el || el.clientHeight === 0 || goneTo.current !== undefined || more.current || hold.holds() || !isAtBottom(el, latest.current.coding ? 1 : undefined)) return;
    following.current = true;
    pinnedTop.current = el.scrollTop;
    setShowJump(false);
    freshLook.current?.();
  };
  const rests = () => {
    clearTimeout(resting.current);
    if (!following.current) resting.current = setTimeout(endIfThere, REST_MS);
  };
  useEffect(() => () => clearTimeout(resting.current), []);
  // At the end only while nothing is held back below: what came meanwhile is counted, not taken as read.
  const atEnd = useRef({ get current() { return following.current && !hold.holds(); } }).current;
  // Another view changes the height of everything: the reader keeps the row they were at (measured while the old rows still stand), or,
  // where it is folded away now, the nearest one before it.
  const shownAs = useRef(show);
  const place = useRef<{ keys: string[]; top: number } | undefined>(undefined);
  if (shownAs.current !== show) {
    shownAs.current = show;
    place.current = placeOf(viewport.current);
  }
  useLayoutEffect(() => {
    const el = viewport.current;
    const was = place.current;
    place.current = undefined;
    if (!el || !was) return;
    if (following.current) return toBottom(el);
    const rows = new Map([...el.querySelectorAll<HTMLElement>(".cl-conv__column > .cl-conv__unit")].map((r) => [r.dataset.key, r]));
    const row = was.keys.map((k) => rows.get(k)).find((r) => r !== undefined);
    if (!row) return;
    // A row that got shorter could end above what is read: then it stands at the top.
    const at = row.getBoundingClientRect(), inset = Number.parseFloat(getComputedStyle(el).scrollPaddingTop) || 0;
    el.scrollTop += at.top - el.getBoundingClientRect().top - (was.top + at.height > inset ? was.top : inset);
  }, [show]);
  const growth = `${props.leftNote === undefined ? "" : "note:"}${items.length}:${streamingText(items)?.length ?? -1}:${turn?.running ? turn.phase ?? "on" : "off"}`;
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const next = afterContentChange(!held(el) && following.current, el);
    if (next.scrollToBottom) toBottom(el);
    setShowJump(next.showJump);
  }, [growth]);
  // Sending takes the person straight to the end, even from further up. A queued
  // message counts now. When the agent takes it they may be reading again.
  const sentTo = useRef<{ session: string | undefined; sent: number } | undefined>(undefined);
  useLayoutEffect(() => {
    const was = sentTo.current, sent = props.sent;
    // What the first page holds was sent before.
    sentTo.current = !loaded || sent === undefined ? undefined : { session: props.session, sent };
    const el = viewport.current;
    if (!el || was === undefined || sent === undefined || !loaded || was.session !== props.session || sent <= was.sent) return;
    hold.drop();
    following.current = true;
    toBottom(el);
    setShowJump(false);
    freshLook.current?.();
  }, [props.sent, props.session, loaded]); // eslint-disable-line react-hooks/exhaustive-deps
  // A transcript read from its start: the next part comes as the reader nears the end, and at once while what is
  // here doesn't fill the view (nothing to scroll yet).
  /** The way back to the end is offered from a little way up: over the last lines it would only stand on them. */
  const offerEnd = (el: HTMLElement) => {
    if (following.current) { if (!hold.holds()) setShowJump(false); }
    else if (!pendingKey && el.closest('.cl-agent-tab[data-place="main"]')) setShowJump(distanceFromBottom(el) >= JUMP_FROM_PX);
  };
  const offerNow = useRef(offerEnd);
  offerNow.current = offerEnd;
  const nearEnd = (el: HTMLElement) => distanceFromBottom(el) <= el.clientHeight;
  useLayoutEffect(() => {
    const el = viewport.current;
    if (el && hasLater && onLoadLater && nearEnd(el)) onLoadLater();
  }, [growth, hasLater, onLoadLater]);
  // Read back from its end, the other way round: the page before comes as the reader nears the top, and at once while what is here doesn't fill the view. After one
  // that failed only the button asks again, so an environment that can't be read isn't asked without end.
  const readBack = () => {
    const el = viewport.current;
    if (el && hasEarlier && !earlierFailed && onLoadEarlier && nearTop(el)) onLoadEarlier();
  };
  const readBackNow = useRef(readBack);
  readBackNow.current = readBack;
  const front = `${items[0]?.id ?? ""}|${hasEarlier}|${earlierFailed}`;
  useLayoutEffect(() => readBackNow.current(), [front, growth]);
  // The button goes away under the focus with the first message: the transcript takes it, so the keyboard stays in the conversation.
  const earlierPressed = useRef(false);
  useLayoutEffect(() => {
    if (hasEarlier || !earlierPressed.current) return;
    earlierPressed.current = false;
    if (document.activeElement === null || document.activeElement === document.body) viewport.current?.focus({ preventScroll: true });
  }, [hasEarlier]);
  // The message asked for, at the view's upper edge, once it is there; from then on the reader is there, not at the end.
  const shown = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    const el = viewport.current;
    const goTo = props.goTo;
    if (!el || goTo === undefined || shown.current === goTo.ask) return;
    const seq = goTo.later ? items.flatMap((i) => (i.kind === "user" && i.seq !== undefined && i.seq >= goTo.seq ? [i.seq] : []))[0] : goTo.seq;
    const it = (u: Unit) => u.type === "message" && (u.item as { seq?: number }).seq === seq && seq !== undefined;
    const folded = units.find((u) => u.type === "work" && u.units.some(it));
    // Folded into its turn's line, in the short view: that opens first.
    if (folded?.type === "work" && !isOpen(folded)) return toggle(folded.key);
    const unit = folded?.type === "work" ? folded.units.find(it) : units.find(it);
    if (unit === undefined || rowOf(el, unit.key) === undefined) return;
    shown.current = goTo.ask;
    following.current = false;
    pinnedTop.current = -1;
    const q = goTo.question;
    const sentence = q && unit.type === "message" && unit.item.kind === "bot" ? unit.item.text.slice(q.start, q.end) : undefined;
    standAt(el, { key: unit.key, ...(goTo.top === undefined ? {} : { top: goTo.top }), ...(sentence ? { sentence } : {}) });
  }, [props.goTo, units, keys]); // eslint-disable-line react-hooks/exhaustive-deps
  // Content can also grow inside an item already drawn (a code block's last line, a tool run opening, an
  // app page sizing itself): while following, any growth of the column keeps the bottom in view.
  const column = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = viewport.current;
    const inner = column.current;
    if (!el || !inner || typeof ResizeObserver === "undefined") return;
    // How far it can be scrolled: more, when the column grows or the view gets shorter (the message box takes its room in one layout, and lies over it in another).
    const farOf = () => el.scrollHeight - el.clientHeight;
    let far = farOf(), changed = performance.now();
    const observer = new ResizeObserver(() => {
      // Exactly what it grew by lies between it and the end now: it stood at the end, at rest, and goes on there. (More than that, and it grew above: an earlier page came in.)
      const now = performance.now(), grew = farOf() - far, quiet = now - changed >= REST_MS;
      far += grew;
      changed = now;
      if (goneTo.current !== undefined) standAt(el, { key: goneTo.current.key, ...(goneTo.current.top === undefined ? {} : { top: goneTo.current.top }) });
      else {
        if (!following.current && quiet && grew > 0 && !more.current && !hold.holds() && Math.abs(distanceFromBottom(el) - grew) <= 1) following.current = true;
        if (!held(el) && following.current) toBottom(el);
        else rests();
        // What came under a reader who stands a little way up puts the end further off.
        if (!following.current) offerNow.current(el);
      }
      // A tab that had no size when its first page came has one now.
      readBackNow.current();
    });
    // Its edge with its padding: the message box's height is in that, and a box that grows (pictures put in it) covered the end without a word of it.
    observer.observe(inner, { box: "border-box" });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  // A card that starts waiting comes into view at the view's lower edge, even when the reader had scrolled away.
  const pending = units.flatMap((u) => (u.type === "message" && u.item.kind === "approval" && u.item.state === "pending" ? [u.key] : []));
  const pendingKey = pending.join("\n");
  const seenPending = useRef<ReadonlySet<string>>(new Set());
  // Whether the reader was following the bottom when a card started waiting, and whether they have moved the view
  // since (a wheel, a touch, a key or a press in the view; a press on the card's own buttons is in its sealed frame,
  // never here): a card taller than the view leaves the view above the bottom to show its buttons, and once it is
  // answered a reader who didn't move follows the bottom again.
  const followedBeforeCard = useRef<boolean | undefined>(undefined);
  const readerMoved = useRef(false);
  const moved = () => {
    readerMoved.current = true;
    goneTo.current = undefined;
  };
  useLayoutEffect(() => {
    const fresh = pending.filter((key) => !seenPending.current.has(key));
    const hadPending = seenPending.current.size > 0;
    seenPending.current = new Set(pending);
    const el = viewport.current;
    if (fresh.length > 0 && !hadPending) {
      followedBeforeCard.current = following.current;
      readerMoved.current = false;
    }
    if (pending.length === 0 && hadPending) {
      const resume = followedBeforeCard.current === true && !readerMoved.current;
      followedBeforeCard.current = undefined;
      if (resume && el) {
        following.current = true;
        toBottom(el);
        setShowJump(false);
      }
    }
    if (!el || fresh.length === 0) return;
    makeRoom(el);
    const unit = [...el.querySelectorAll<HTMLElement>("[data-pending]")].find((u) => u.dataset.key === fresh[0]);
    if (unit !== undefined && !hold.holds()) showWaiting(unit);
  }, [pendingKey]);
  // A waiting card grows after it comes into view (its sealed frames size themselves as they load), so its buttons
  // could end below the fold, where the reader can't see them and a press never counts: while it waits, each growth
  // brings it into view again, its buttons included. At most once a frame, however many of its frames sized themselves
  // in it: each bringing into view is a layout of the whole view, and a card's seven frames load one after another.
  useEffect(() => {
    const el = viewport.current;
    if (!el || pendingKey === "" || typeof ResizeObserver === "undefined") return;
    const units = [...el.querySelectorAll<HTMLElement>("[data-pending]")];
    const last = new Map<Element, number>();
    let grown: HTMLElement | undefined;
    let frame: number | undefined;
    const raf = typeof requestAnimationFrame === "function" ? requestAnimationFrame : (fn: FrameRequestCallback) => setTimeout(() => fn(0), 16) as unknown as number;
    const cancel = typeof cancelAnimationFrame === "function" ? cancelAnimationFrame : (id: number) => clearTimeout(id);
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const height = entry.contentRect.height;
        const before = last.get(entry.target);
        last.set(entry.target, height);
        if (before === undefined || height > before) grown = entry.target as HTMLElement;
      }
      if (grown === undefined || frame !== undefined) return;
      frame = raf(() => {
        frame = undefined;
        const unit = grown;
        grown = undefined;
        makeRoom(el);
        if (unit?.isConnected && !hold.holds()) showWaiting(unit);
        // The stack stands after the column: while the view follows the end, a card's growth keeps the end in view too.
        if (!hold.holds() && following.current) toBottom(el);
      });
    });
    for (const unit of units) observer.observe(unit);
    return () => {
      observer.disconnect();
      if (frame !== undefined) cancel(frame);
    };
  }, [pendingKey]);
  const tellPlace = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const sayPlace = useRef(() => {});
  sayPlace.current = () => {
    const el = viewport.current;
    if (!el || props.onPlace === undefined) return;
    if (following.current) return props.onPlace(undefined);
    const seqs = new Map(units.flatMap((u) => { const seq = u.type === "message" ? (u.item as { seq?: number }).seq : undefined; return seq === undefined ? [] : [[u.key, seq] as const]; }));
    const at = placeOf(el), key = at?.keys.find((k) => seqs.has(k));
    const row = key === undefined ? undefined : [...el.querySelectorAll<HTMLElement>(".cl-conv__column > .cl-conv__unit")].find((r) => r.dataset.key === key);
    if (row !== undefined) props.onPlace({ seq: seqs.get(key!)!, top: row.getBoundingClientRect().top - el.getBoundingClientRect().top });
  };
  useEffect(() => () => clearTimeout(tellPlace.current), []);
  const onScroll = () => {
    clearTimeout(tellPlace.current);
    tellPlace.current = setTimeout(() => sayPlace.current(), 150);
    const el = viewport.current;
    if (!el) return;
    // At the same height another place is the reader's own doing (a turn picked in the navigator, say): they are let go.
    const at = goneTo.current;
    if (at !== undefined && el.scrollHeight === at.stood.height && Math.abs(el.scrollTop - at.stood.top) > 1) goneTo.current = undefined;
    const away = !following.current;
    // Beside a held card the content grows under a view that stands still: any scroll there is the reader's.
    const stands = pinnedTop.current >= 0 && (hold.holds() ? Math.abs(el.scrollTop - pinnedTop.current) <= 1 : el.scrollTop >= pinnedTop.current - 1);
    following.current = goneTo.current === undefined && (isAtBottom(el, props.coding ? 1 : undefined) || (following.current && stands));
    hold.scrolled();
    offerEnd(el);
    if (hasLater && onLoadLater && nearEnd(el)) onLoadLater();
    freshLook.current?.();
    if (away && following.current) props.onBackAtEnd?.();
    readBack();
  };

  const lastUnit = units[units.length - 1];
  const status = workingText(turn, bot.name, lastUnit);
  const retrying = turn?.phase === "retrying" && turn.retry?.coding === true;
  // A step that runs now is its own running line: it carries the dots and the seconds.
  const stepRuns = !retrying && lastUnit?.type === "tools" && lastUnit.since !== undefined;
  const plain = turn?.running === true && turn.startedAt !== undefined && (turn.phase === "thinking" || turn.phase === "working" || turn.phase === undefined);
  // Kept over the moments the line isn't there (a step has the clock), so the count goes on where it was.
  const counted = useRef<TokenCount | undefined>(undefined);
  if (turn?.running === true && turn.startedAt !== undefined && props.turnTokens !== undefined) counted.current = countOn(counted.current, turn.startedAt, props.turnTokens, writtenSince(items, turn.startedAt));
  const tokens = props.turnTokens === undefined ? undefined : counted.current?.shown;
  // An answer being written shows by itself that work goes on; with a count to tell, the line stays under it, so the count is seen to go on.
  const counts = plain && tokens !== undefined && lastUnit?.type === "message" && lastUnit.item.kind === "bot";
  // The row of a task of many agents says how they stand: where nothing newer was said, the line under it would only say it again.
  const lastAsked = units.findLastIndex((u) => u.type === "message" && u.item.kind === "user");
  const manyInSight = many !== undefined && units.some((u, i) => i > lastAsked && u.type === "tools" && u.calls.some((c) => c.callId === many.call));
  const agentsOn = Math.max(0, (props.background?.agents ?? 0) - (manyInSight ? many!.running : 0));
  const commandsOn = props.background?.commands ?? 0;
  const beside = turn?.running === true
    ? (agentsOn + commandsOn > 0 ? S.tasksRunning(agentsOn + commandsOn) : undefined)
    : [agentsOn > 0 ? S.agentsWorking(agentsOn) : undefined, commandsOn > 0 ? S.commandsRunning(commandsOn) : undefined].filter(Boolean).join(", ") || undefined;
  const besideShown = props.onOpenTasks !== undefined
    ? <button type="button" className="cl-conv-working__beside" aria-expanded={props.tasksShown === true} onClick={props.onOpenTasks}><span>{beside}</span></button>
    : <span className="cl-conv-working__beside">{beside}</span>;
  const sendOn = useCallback((text: string) => latest.current.onSendOn?.(text) ?? Promise.resolve(), []);
  // A question waits: the line under it says so, in place of the running line.
  const questionCard = units.find((u) => u.type === "message" && u.item.kind === "question" && u.item.state === "pending")?.key;
  const asks = turn?.phase === "waiting" && questionCard !== undefined;
  // The step that asked says nothing of its own beside its card, which waits or tells what was answered.
  const cards = useMemo(() => new Set(units.flatMap((u) => (u.type === "message" && u.item.kind === "question" ? [u.item.callId] : []))), [units]);
  const onlyAsks = (u: Unit) => u.type === "tools" && u.calls.every((c) => c.name === "AskUserQuestion" && c.status !== "failed" && cards.has(c.callId));
  // A card waits under the step it is about, which goes on over it with its own dots: a second line would say the same again.
  const stepWaits = turn?.phase === "waiting" && units.some((u) => u.type !== "day" && isWaitingCard(u)) && units.some((u) => u.type === "tools" && u.calls.some((c) => c.status === "running" || c.status === "waiting"));
  // The way back to the end: never while a card or a question waits (its place and its buttons come first), but for what came while that
  // question was held: the button says so.
  const jump = showJump && pendingKey === "" && (!asks || (following.current && hold.holds()));
  const fresh = useFresh({ session: props.session, units, fresh: props.fresh, running, hasEarlier: hasEarlier === true, viewport, following: atEnd });
  freshLook.current = fresh.look;
  const goOn = () => {
    const el = viewport.current;
    if (!el) return;
    hold.drop();
    const next = fresh.count === 0 ? undefined : [...el.querySelectorAll<HTMLElement>(".cl-conv__column > .cl-conv__unit")].find((r) => r.dataset.key === fresh.next);
    if (next !== undefined) {
      // To the first new thing, with the line over it when it stands there: from there on they read down.
      following.current = false;
      pinnedTop.current = -1;
      goSmoothly(el, next.previousElementSibling?.classList.contains("cl-conv-new") ? (next.previousElementSibling as HTMLElement) : next);
    } else {
      following.current = true;
      toBottom(el);
      setShowJump(false);
      fresh.look();
    }
    // The button goes away under the focus: the transcript takes it, so the keyboard stays in the conversation.
    el.focus({ preventScroll: true });
  };
  // The card that keeps its words when the stack's room is short: the one the person opened, else the oldest still waiting.
  const [openCard, setOpenCard] = useState<string | undefined>(undefined);
  const stackedKeys = units.flatMap((u) => (u.type !== "day" && isWaitingCard(u) ? [u.key] : []));
  // The stack stands on the view's lower edge, so only a card that comes in under another moves it: while someone is at one, a new card
  // stands over the others, and takes its place in the order once they are done.
  const [, reorder] = useState(0);
  const stackHold = useCardHold(viewport, ".cl-conv__stack > .cl-conv__unit", () => reorder((n) => n + 1));
  const inStack = useRef<{ keys: readonly string[]; over: ReadonlySet<string> }>({ keys: [], over: new Set() });
  const over = stackHold.holds() ? new Set(stackedKeys.filter((k) => inStack.current.over.has(k) || !inStack.current.keys.includes(k))) : new Set<string>();
  useLayoutEffect(() => { inStack.current = { keys: stackedKeys, over }; });
  const smallKeys = units.flatMap((u) => (u.type !== "day" && isSmallCard(u) ? [u.key] : [])).slice(0, SMALL_CARDS);
  const large = stackedKeys.filter((k) => !smallKeys.includes(k));
  const keeper = openCard !== undefined && large.includes(openCard) ? openCard : large[0];
  const renderRow = (unit: Exclude<Unit, { type: "day" }>): ReactNode => unit.type === "work" ? (
    <Fragment key={unit.key}>
      <div className="cl-conv__unit" data-unit="tools" data-key={unit.key}>
        <ToolRun line bot={{ id: bot.id, name: bot.name }} session={ctx.session} item={{ id: unit.key, kind: "tool", at: unit.at, calls: unit.calls }} ctx={ctx} expanded={isOpen(unit)} onToggle={() => toggle(unit.key)} />
      </div>
      {isOpen(unit) && unit.units.map(renderRow)}
    </Fragment>
  ) : (
    <Row
      // A step's own rows remember what was folded in them: with another view they start as that view has them.
      key={unit.type === "tools" || unit.type === "thinking" ? `${show}:${unit.key}` : unit.key}
      unit={unit}
      renderers={renderers}
      ctx={ctx}
      expanded={isOpen(unit)}
      toggle={toggle}
      inline={inlineExtra(unit)}
      keeps={unit.key === keeper || smallKeys.includes(unit.key)}
      small={smallKeys.includes(unit.key)}
      over={over.has(unit.key)}
      {...(toolResult !== undefined ? { renderToolResult: toolResult } : {})}
      {...(messageExtra !== undefined ? { renderMessageExtra: messageExtra } : {})}
    />
  );
  const stacked = units.filter((u): u is Exclude<Unit, { type: "day" }> => u.type !== "day" && isWaitingCard(u));
  return (
    <VisualPressContext.Provider value={visualPress}>
    <AccentContext.Provider value={props.accent}>
    <CodeColours.Provider value={true}>
    <div
      className="cl-conv"
      data-turn={turn?.running ? turn.phase ?? "running" : undefined}
      onDragOver={(e) => {
        // A file dropped here is the host's to take (as an attachment), never the page's to open.
        if (Array.from(e.dataTransfer?.types ?? []).includes("Files")) e.preventDefault();
      }}
      onDrop={(e) => {
        e.preventDefault();
        const files = Array.from(e.dataTransfer?.files ?? []);
        if (files.length > 0) props.onDropFiles?.(files);
      }}
    >
      <div className="cl-conv__viewport" data-moss-transcript="" ref={viewport} onScroll={onScroll} onWheel={moved} onTouchStart={moved} onPointerDown={moved} onKeyDown={moved} role="log" aria-label={S.conversationLabel(bot.name)} tabIndex={0}>
        <KeepPlace top={front} viewport={viewport} stays={() => !following.current} />
        {props.coding && loaded && (
          <SendMotion key={props.session} viewport={viewport} items={items} last={units[lastAsked]?.key}
            following={() => atEnd.current} pin={toBottom} />
        )}
        <div className="cl-conv__column" ref={column}>
          {earlierFailed && <p className="cl-conv__earlier-failed" role="alert">{S.earlierFailed}</p>}
          {hasEarlier && onLoadEarlier && (
            <button type="button" className="cl-conv__earlier" onClick={() => { earlierPressed.current = true; onLoadEarlier(); }}>
              {S.showEarlier}
            </button>
          )}
          {props.opening !== undefined && loaded && !hasEarlier && props.opening()}
          {units.length === 0 && loaded && props.opening === undefined && <div className="cl-conv__empty">{props.notHere === true && props.environment !== undefined ? S.notHere(props.environment) : S.empty(bot.name)}</div>}
          {units.map((unit, i) =>
            unit.type === "day" ? (i === 0 && (unit.label === S.today || (props.opening !== undefined && !hasEarlier)) ? null : (
              <div key={unit.key} className="cl-conv-day" role="separator" aria-label={unit.label}>
                <span className="cl-conv-day__label">{unit.label}</span>
              </div>
            )) : isWaitingCard(unit) ? null : onlyAsks(unit) ? (unit.key === fresh.line ? <NewLine key={unit.key} /> : null) : unit.key === fresh.line ? (
              <Fragment key={unit.key}><NewLine />{renderRow(unit)}</Fragment>
            ) : (
              renderRow(unit)
            ),
          )}
          {hasLater && onLoadLater && (
            <button type="button" className="cl-conv__later" onClick={onLoadLater}>
              {S.showLater}
            </button>
          )}
          {/* The working line and what stands last, in one box: an entry may take the line in (`data-closes-round`). */}
          <div className="cl-conv-end">
          {asks && (
            <div className="cl-conv-working" data-phase="asks">
              <span className="cl-conv-needs__dot" aria-hidden="true" />
              <span className="cl-conv-needs">{S.needsInput}</span>
              {beside !== undefined && besideShown}
            </div>
          )}
          {(status || counts) && !asks && !stepRuns && !stepWaits && !(turn?.phase === "waiting" && props.waitingStatus) && (
            <div className="cl-conv-working" data-phase={turn?.phase ?? "thinking"}>
              <RunningDots />
              {plain ? <Elapsed key={turn!.startedAt} since={turn!.startedAt!} now={now} /> : <span className="cl-conv-working__text">{status}</span>}
              {retrying && turn.startedAt !== undefined && <Elapsed key={turn.startedAt} since={turn.startedAt} now={now} />}
              {plain && tokens !== undefined && !(lastUnit?.type === "message" && lastUnit.item.kind === "note" && lastUnit.item.variant === "compacted") && <span className="cl-conv-working__tokens" aria-hidden="true">{formatTokens(tokens)}</span>}
              {beside !== undefined && besideShown}
            </div>
          )}
          {turn?.running !== true && !asks && props.background?.app !== undefined && (
            <div className="cl-conv-working" data-phase="background"><span className="cl-conv-working__beside">{S.waitsForApp(props.background.app, props.background.locked)}</span></div>
          )}
          {turn?.running !== true && beside !== undefined && (
            <div className="cl-conv-working" data-phase="background">{besideShown}</div>
          )}
          {props.end}
          </div>
        </div>
        {/* Every waiting card, in order, in one stack at the conversation's end, after the step that waits ("Waiting to run a command"): each card is
            drawn once, here. Read back further up, the stack stays at the view's lower edge, so a card's buttons are always in view (a card whose
            buttons are gone for two seconds is drawn by the app in a window of its own). The stack is as tall as its cards, up to the room; past
            that each card gives up its share by scrolling its words (title and buttons stay). */}
        {(stacked.length > 0 || props.leftNote !== undefined) && (
          <div
            className="cl-conv__stack"
            data-count={Math.max(1, large.length)}
            onClick={(e) => {
              // The press on a folded card's "Show what it asks": that card keeps its words, the others fold.
              const open = (e.target as HTMLElement).closest("[data-open-card]");
              const key = open?.closest<HTMLElement>("[data-key]")?.dataset.key;
              if (key !== undefined) setOpenCard(key);
            }}
          >
            {/* (As tall as it is, like a card about an app: never squeezed or folded.) */}
            {props.leftNote !== undefined && <div className="cl-conv__unit" data-unit="left-note" data-keeps="" data-small=""><LeftNote {...props.leftNote} /></div>}
            {stacked.map(renderRow)}
          </div>
        )}
      </div>
      {props.navigateTurns && props.session && !pendingKey && (
        <TurnNavigator key={props.session} units={units} {...(onPin !== undefined ? { pinned: props.pinned ?? NONE_PINNED, onPin } : {})} viewport={viewport}
          onJump={() => { following.current = false; pinnedTop.current = -1; }} />
      )}
      {onSendOn !== undefined && <SendMarked root={viewport} send={sendOn} />}
      <div className="cl-conv__footer">
        {/* The turn's state for screen readers: outside the log, so the log only ever gains messages. */}
        <span className="cl-conv__announce" role="status">
          {status ?? ""}
        </span>
        <span className="cl-conv__announce" aria-live="polite">{jump && fresh.count > 0 ? S.newReplies(fresh.count) : ""}</span>
        <JumpButton shown={jump} count={fresh.count} running={running} onPress={goOn} />
        {props.input && !pendingKey && props.input.cards === 0 && (questionCard || props.input.missingCard || props.input.question) && (
          <InputPill viewport={viewport} card={props.input.missingCard ? "earlier" : questionCard} question={props.input.question} onGo={props.input.onGo} onDismiss={props.input.onDismiss} />
        )}
      </div>
    </div>
    </CodeColours.Provider>
    </AccentContext.Provider>
    </VisualPressContext.Provider>
  );
}

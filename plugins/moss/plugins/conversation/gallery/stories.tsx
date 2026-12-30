// Every conversation state the gallery shows. Each story is plain data rendered through the real
// components, with the mock runtime drawing what the core would (sealed frames, MCP Apps views).
import { botFaceLook, faceAccentPaint, MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { faceAccent } from "../client/openui/palette";
import { TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ConversationView, type ConversationViewProps } from "../client/ConversationView";
import type { MessageContext } from "../client/context";
import { MarkdownText } from "../client/Markdown";
import { PlanCard } from "../client/messages/PlanCard";
import { CodeQuestion } from "../client/messages/CodeQuestion";
import { QuestionMessage } from "../client/messages/QuestionMessage";
import { openUIFence } from "../client/openui/Block";
import { AccentContext } from "../client/openui/block-context";
import { ThinkingRow } from "../client/messages/ThinkingRow";
import type { BotItem, ConversationItem, Question, QuestionItem, ToolCall } from "../client/types";
import {
  approval,
  bot,
  CONFIRM_CARD,
  ELICITATION_CARD,
  user,
  APPROVAL_PENDING,
  APPROVAL_STATES,
  AWAY_EDIT,
  NO_INTERNET,
  NO_INTERNET_CARD,
  CONNECTOR_CARD,
  CONNECTOR_SIGN_IN,
  ACCESS_CARDS,
  APP_ACCESS,
  APP_ACCESS_KINDS,
  OTHER_CARDS,
  ATTACHMENTS,
  BASIC,
  BLENDER_CALL_ID,
  BOT,
  DEVICE,
  DEVICES,
  EVENTS,
  FORMAT,
  GREETING,
  INTERRUPT,
  DELIVERY,
  NOTES,
  NOW,
  QUESTION_ANSWERED,
  QUESTION_EXPIRED,
  QUESTION_FREE,
  QUESTION_MULTI,
  QUESTION_PREVIEW,
  QUESTION_SINGLE,
  FILES_ELSEWHERE,
  REPLY_FILES,
  SEALED_CARDS,
  STATUS_RETRYING,
  STREAMING,
  THINKING,
  TOOLS,
  HELPERS,
  HELPERS_AT_WORK,
  HELPERS_OPEN,
  MANY_AGENTS,
  MANY_AT_WORK,
  TOOLS_OPEN,
  VISUAL,
  VISUAL_FALLBACK,
  VISUAL_PROGRAM_LINES,
  VISUAL_PROGRAM_LINES_PICKED,
  VISUAL_PROGRAM_TRIP,
  VISUAL_STREAMING,
  VISUAL_WIDE,
  VISUAL_TEXT,
  REPLY_REPORT, REPLY_CHARTS, REPLY_CHOICES,
  at,
  longConversation,
  openuiBlock,
  thinking,
  CONNECTOR_PICTURE,
  CONNECTOR_STEPS,
} from "./fixtures";
import { mockRuntime } from "./mock-runtime";
import type { Story } from "./story";

const noop = () => undefined;

// The cards pending and their sealed frames' words (an MCP Apps view draws nothing until the app serves them: the
// SDK's AppView is empty, so the tool's text result shows).
const runtime = mockRuntime({ cards: SEALED_CARDS, access: ACCESS_CARDS, options: { [NO_INTERNET_CARD]: ["wait", "allow"], [CONNECTOR_CARD]: ["later", "sign-in"] } }, { titledCards: [NO_INTERNET_CARD, CONFIRM_CARD, ELICITATION_CARD, CONNECTOR_CARD] });

const COMMON: Omit<ConversationViewProps, "items"> = {
  bot: BOT,
  session: "s_alpha",
  now: NOW,
  device: DEVICE,
  format: FORMAT,
  onAnswerQuestion: noop,
  onOpenLink: noop,
  onOpenFile: noop,
  onOpenDiff: noop,
  onOpenThread: noop,
  onOpenAgent: noop,
  onCopy: noop,
};

function View(props: Partial<ConversationViewProps> & { items: readonly ConversationItem[] }) {
  return (
    <TestLayer runtime={runtime}>
      <ConversationView {...COMMON} {...props} />
    </TestLayer>
  );
}

const NAMED_PLACES: ConversationItem[] = [
  user(at(0, 16, 7), "Where did you leave the calendar?"),
  bot(at(0, 16, 7), "The page is [calendar.tsx](/Users/sam/garden/src/calendar.tsx:42), and it reads [planting.csv](data/planting.csv). The built pages are in `/Users/sam/garden/out`.\n\n- The pictures it shows: `~/Pictures/season-photos`\n- Build it again with `bun run build`"),
];

const ROWS_CARD = "card-rows";
const rowsRuntime = mockRuntime({ cards: { [ROWS_CARD]: {
  title: "Let a routine run at a higher level?", what: "It would run without asking until you take it back.", detail: "Routine: Nightly backup\nBot: Alpha\nLevel: Fully automatic",
} } }, { titledCards: [ROWS_CARD] });
const ROWS: ConversationItem[] = [
  user(at(0, 16, 7), "Let the backup run without asking me each night."),
  approval(at(0, 16, 7), { cardId: ROWS_CARD, cardKind: "change", options: [{ id: "deny", kind: "deny" }, { id: "approve", kind: "approve" }] }),
];

/** The card with "Show all" pressed. */
function OpenedRows() {
  const page = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const t = setInterval(() => { const b = page.current?.querySelector<HTMLButtonElement>('.cl-conv-approval__show-all[aria-expanded="false"]'); if (b) { clearInterval(t); b.click(); } }, 20);
    return () => clearInterval(t);
  }, []);
  return <div ref={page} style={{ display: "contents" }}><TestLayer runtime={rowsRuntime}><ConversationView {...COMMON} items={ROWS} /></TestLayer></div>;
}

/** A long conversation of which the newest part is there, the rest a page at a time and a moment after it is asked for, as an engine gives it. */
function ReadBack() {
  const [all] = useState(() => {
    // Answers of very different heights, with a table of steps or a piece of code in some: none is as tall as the view takes a row it hasn't drawn to be.
    const items = longConversation(32).map((item, i) => (item.kind === "bot" ? { ...item, text: item.text + ["", "\n\nThe steps were:\n\n- built\n- tested\n- shipped", "\n\n```ts\nconst step = 1;\nconst next = step + 1;\nrun(next);\n```", "\n\nMore on this one. ".repeat(6)][(i >> 1) % 4] } : item) as ConversationItem);
    return [{ ...items.find((i) => i.kind === "user")!, id: "first", text: "The first message." } as ConversationItem, ...items];
  });
  const [from, setFrom] = useState(all.length - 20);
  // Each page once, as the app's own reading does: what has come and isn't drawn yet isn't asked for again. It comes after a moment; where the check holds it
  // (`data-hold`), when the check says so (`read-on`), so nothing of it hangs on how fast the machine is.
  const asked = useRef<number | undefined>(undefined);
  const at = useRef<HTMLDivElement>(null);
  const earlier = () => {
    const el = at.current;
    if (asked.current === from || el === null) return;
    asked.current = from;
    const come = () => { delete el.dataset.asked; setFrom(Math.max(0, from - 15)); };
    if (el.dataset.hold === undefined) return void setTimeout(come, 300);
    el.dataset.asked = "";
    el.addEventListener("read-on", come, { once: true });
  };
  return <div ref={at} data-read-from={from} style={{ display: "contents" }}><View items={all.slice(from)} hasEarlier={from > 0} onLoadEarlier={earlier} /></div>;
}

/** Message parts on their own, in the conversation's column, for states a whole view cannot hold
 *  still (an opened row, a half-made answer). */
function Parts({ children }: { children: ReactNode }) {
  return (
    <TestLayer runtime={runtime}>
      <div className="cl-conv" style={{ height: "auto" }}>
        <div className="cl-conv__column">{children}</div>
      </div>
    </TestLayer>
  );
}

const CTX: MessageContext = { botId: BOT.id, botName: BOT.name, session: "s_alpha", now: NOW, format: FORMAT, device: DEVICE, turnLive: false, actions: COMMON };

/** A coding session asks: its question can be skipped, and a voice plugin's microphone stands beside the person's own words. */
const ASKING: MessageContext = {
  ...CTX, actions: { ...COMMON, onSkipQuestion: () => undefined },
  mic: () => <span className="cl-voice-talk"><button type="button" className="cl-voice-talk__button" aria-label="Dictate" style={{ display: "inline-grid", placeItems: "center", width: 28, height: 28, border: 0, background: "none" }}><MossIcon name="microphone" size={18} /></button></span>,
};
const QUESTION_OWN: QuestionItem = {
  ...QUESTION_MULTI,
  questions: [QUESTION_MULTI.questions[0]!, {
    question: "The nightly backup takes about an hour and the photos are copied before it. When should it start, so that both are done before you sit down to work?", header: "Time", multiSelect: false,
    options: [
      { label: "At two (Recommended)", description: "Both are done by four, and nothing else runs at that hour. The laptop has to be open." },
      { label: "At four", description: "Done by six, right before the day starts." },
      { label: "Only at weekends", description: "The longest wait for a copy, and the least traffic during the week." },
    ],
  }],
};
/** A person's own colour, which the window gives (shell/client/person-colour.ts): the arrow and the chip wear it. */
const PERSON_PAINT = faceAccentPaint("#EF6B81")!;
const PERSON = { "--cl-person": "#EF6B81", "--cl-person-mark": PERSON_PAINT.ink, "--cl-person-line": `light-dark(${PERSON_PAINT.rimLight}, ${PERSON_PAINT.rimDark})` } as CSSProperties;
/** How that call can end: each question with its answer, or why it has none. */
const over = (id: string, more: Partial<QuestionItem>): QuestionItem => ({ ...QUESTION_OWN, id: `${QUESTION_OWN.id}-${id}`, state: "answered", ...more });
const [ENVIRONMENTS, TIME] = QUESTION_OWN.questions as [Question, Question];
const PLAN_TEXT = `# Dark mode for the settings page

1. Move the colours of \`settings.css\` onto the theme's tokens. Today eleven of them are written out.
2. Follow the system's choice, with a switch for **Light**, **Dark** and **System**.
3. Test both, and take pictures of every tab.

## Not sure yet

The page's layout stays as it is. What I am least sure of: the charts keep colours of their own.`;
const plan = (id: string, more: Partial<QuestionItem> = {}): QuestionItem => ({
  ...QUESTION_MULTI, id: `plan-${id}`, callId: `plan-${id}`, questions: [{ question: "Start with this plan?", header: "Plan", multiSelect: false, options: [{ label: "Start" }, { label: "Keep planning" }], plan: PLAN_TEXT }], ...more,
});
const PLANNING: MessageContext = { ...ASKING, planThen: "ask-risky", actions: { ...COMMON, onAnswerPlan: async () => undefined, onPlanLevel: async () => undefined } };
const PLANS_OVER: QuestionItem[] = [
  plan("started", { state: "answered", answers: { "Start with this plan?": "Start" } }),
  plan("words", { state: "answered", answers: { "Start with this plan?": "Leave the charts alone, and do the switch first." } }),
  plan("kept", { state: "answered", answers: { "Start with this plan?": "Keep planning" } }),
];
const QUESTIONS_OVER: QuestionItem[] = [
  over("one", { questions: [TIME], answers: { [TIME.question]: "At two (Recommended)" }, answeredOn: "iPhone" }),
  over("several", { answers: { [ENVIRONMENTS.question]: "Studio, Laptop, the old one in the attic", [TIME.question]: "After the backup of the photos, and only on days when the laptop is at home. If the photos are not done by five, wait for the next night." } }),
  over("two-lines", { questions: [ENVIRONMENTS], answers: { [ENVIRONMENTS.question]: "Laptop, Studio, the old one in the attic and the one the office lent us" } }),
  over("part", { answers: { [TIME.question]: "At four" } }),
  over("long", { questions: [TIME], answers: { [TIME.question]: `Not at a fixed hour. ${"First the photos, then the documents, and the rest only when both are done and nothing else runs. ".repeat(9)}` } }),
  over("skipped", { questions: [ENVIRONMENTS], state: "skipped" }),
  over("expired", { questions: [ENVIRONMENTS], state: "expired" }),
];

/** The `tool.result` spot in use: a plugin draws its own tool's result. */
function blenderResult(call: ToolCall): ReactNode | undefined {
  if (call.callId !== BLENDER_CALL_ID) return undefined;
  return (
    <figure className="story-render">
      <div className="story-render__image" aria-label="island-preview.png" />
      <figcaption>island-preview.png · 1920 × 1080 · drawn by the Blender plugin</figcaption>
    </figure>
  );
}

/** The `conversation.message` spot in use: a visual-novel speech box for the bot, plus an add-on
 *  under every message (`conversation.message.extra`). */
function SpeechBox({ item }: { item: BotItem; ctx: MessageContext; final?: boolean }) {
  return (
    <div className="story-speech">
      <div className="story-speech__name">{BOT.name}</div>
      <div className="story-speech__text">{item.text}</div>
    </div>
  );
}

export const stories: Story[] = [
  {
    id: "conversation/fade-task",
    title: "Long task names fade before the outcome in both directions",
    width: 440,
    render: () => <View items={["Compare the release notes for each of the supported desktop environments and check their captions", "مراجعة التغييرات في الملفات وإعداد تقرير مفصل عن نتائج الاختبارات في كل بيئة"].map((title, i) => ({
      id: "failed-" + i, at: NOW + i, kind: "note" as const, text: title, finished: [{ title, status: "failed" as const }],
    }))} />,
  },
  { id: "conversation/math", title: "Math in a reply", render: () => (
    <div className="cl-conv-md"><MarkdownText text={"The roots of $ax^2+bx+c=0$ are\n\n$$x=\\frac{-b\\pm\\sqrt{b^2-4ac}}{2a}$$\n\n> Compare $5 and $10."} /></div>
  ) },
  { id: "conversation/empty", title: "A new conversation", render: () => <View items={[]} /> },
  { id: "conversation/greeting", title: "The bot's greeting", render: () => <View items={GREETING} /> },
  {
    id: "conversation/basic",
    title: "An exchange, across two days",
    notes: "Markdown: headings, lists, quotes, a table, a code block with copy, links. The last message came from the phone.",
    render: () => <View items={BASIC.map((it, i) => (it.kind === "bot" ? { ...it, seq: i + 1 } : it))} messageActions={[{ ref: "moss/voice#speak", title: "Speak", icon: "/_t/moss-voice/assets/speak.svg", on: "assistant" }]} onMessageAction={async () => undefined} />,
  },
  {
    id: "conversation/beside",
    title: "A side chat's answers",
    notes: "Under each answer the one way to the main conversation, in words and always there; a new session from an answer and a side chat about it are the main conversation's, drawn here together.",
    render: () => <View items={BASIC.map((it, i) => (it.kind === "bot" ? { ...it, seq: i + 1 } : it))} onSideChat={noop} onBranch={noop} onSendOn={async () => undefined} />,
  },
  {
    id: "conversation/streaming",
    title: "An answer streaming in",
    notes: "A live thinking row, tool calls, and the answer arriving mid code block with the caret.",
    render: () => <View items={STREAMING} turn={{ running: true, phase: "thinking" }} />,
  },
  {
    id: "conversation/thinking",
    title: "Thinking titles",
    notes: "Titled, untitled and hidden blocks once done; a live one breathing while the turn runs.",
    render: () => <View items={THINKING} turn={{ running: true, phase: "thinking" }} />,
  },
  {
    id: "conversation/thinking-open",
    title: "A thinking row opened",
    render: () => (
      <Parts>
        <OpenThinking />
      </Parts>
    ),
  },
  {
    id: "conversation/tools",
    title: "Tool runs in every state",
    notes: "Grouped runs, outputs cut at 16 lines, diffs, web sites, an MCP Apps page, a plugin's own result view (tool.result), a failure, an interruption, and a call under the safety check.",
    render: () => (
      <View items={TOOLS} turn={{ running: true, phase: "working" }} initialExpanded={TOOLS_OPEN} renderToolResult={blenderResult} />
    ),
  },
  {
    id: "conversation/helpers",
    title: "Agents sent off together",
    notes: "One row that stays one: both at work; one of them back, opened, each with how it stands; both back.",
    render: () => <View items={HELPERS} turn={{ running: false }} background={{ agents: 3, commands: 0, atWork: HELPERS_AT_WORK }} initialExpanded={HELPERS_OPEN} />,
  },
  {
    id: "conversation/many-agents",
    title: "Many agents at work",
    notes: "One row for all of them, with how many are back and what they used so far.",
    render: () => <View items={MANY_AGENTS} turn={{ running: false }} background={{ agents: 6, commands: 0, atWork: new Set([MANY_AT_WORK.call]), many: MANY_AT_WORK }} onOpenTasks={() => undefined} />,
  },
  {
    id: "conversation/connector-steps",
    title: "A connector's steps",
    notes: "The picture is the one the connector's own server gave (a made-up one here), in the run's row and in its steps; the second connector has none, so its steps keep the drawing.",
    render: () => <View items={CONNECTOR_STEPS} initialExpanded={[CONNECTOR_STEPS[1]!.id]} connectors={{ "mcp-notes-notes": CONNECTOR_PICTURE }} />,
  },
  {
    id: "conversation/approval",
    height: 640,
    title: "An approval waiting for the user",
    notes: "Every word inside the card is a sealed frame the core draws; the plugin only places them.",
    render: () => <View items={APPROVAL_PENDING} turn={{ running: true, phase: "waiting" }} />,
  },
  {
    id: "conversation/note-left",
    title: "A note that didn't go",
    notes: "The request was answered in another place while a note stood in its card: the note's words, whole, with a press to send them now and one to leave them.",
    render: () => <View items={GREETING} leftNote={{ text: "Yes, but leave the tests alone and name the next file after this one.", onSend: () => undefined, onLeave: () => undefined }} />,
  },
  {
    id: "conversation/approval-away",
    height: 640,
    title: "An approval of a session whose environment can't be reached",
    notes: "It stays, and says so over its answers, before anyone presses.",
    render: () => <View items={AWAY_EDIT} turn={{ running: true, phase: "waiting" }} />,
  },
  {
    id: "conversation/approval-states",
    height: 640,
    title: "Approvals after the fact, and one with a deadline",
    notes: "Approved on the phone, denied, expired, withdrawn when a turn ended; a routine's card is denied after 10 minutes (the core's sealed expires field says when).",
    render: () => <View items={APPROVAL_STATES} />,
  },
  {
    id: "conversation/approval-kinds",
    height: 640,
    title: "A plugin's confirm and a sign-in link",
    notes: "Lane B's confirm card names the asking plugin, its id and source in the sealed source field; the elicitation card seals the link's host and the link itself. One sealed button per option.",
    render: () => <View items={OTHER_CARDS} />,
  },
  {
    id: "conversation/no-internet",
    height: 640,
    title: "No internet: Wait, or the local model",
    render: () => <View items={NO_INTERNET} />,
  },
  {
    id: "conversation/approval-rows",
    height: 640,
    title: "A change that asks, everything shown: its labelled rows start at the question's own edge",
    render: () => <OpenedRows />,
  },
  {
    id: "conversation/connector-sign-in",
    title: "A connector that waits for a sign-in",
    render: () => <View items={CONNECTOR_SIGN_IN} />,
  },
  {
    id: "conversation/approval-app",
    height: 640,
    title: "Whether a bot may use an app",
    notes: "The app's own icon, one question, Always allow; the other answers are behind More options.",
    render: () => <View items={APP_ACCESS} turn={{ running: true, phase: "waiting" }} />,
  },
  {
    id: "conversation/approval-app-kinds",
    height: 640,
    title: "An app with no icon that can run commands, and the mouse and keyboard",
    render: () => <View items={APP_ACCESS_KINDS} turn={{ running: true, phase: "waiting" }} />,
  },
  {
    id: "conversation/questions",
    title: "Questions waiting for an answer",
    notes: "One choice; several questions with chips and a multi-select; free text with a deadline.",
    render: () => <View items={[QUESTION_SINGLE, QUESTION_MULTI, QUESTION_FREE, EVENTS.find((e) => e.id === "ar-4")!]} turn={{ running: true, phase: "waiting" }} background={{ agents: 14, commands: 2 }} onOpenTasks={() => undefined} />,
  },
  {
    id: "conversation/questions-pages",
    title: "The second of two questions, several choices",
    notes: "One question at a time; boxes where several may be chosen; the button waits for a choice.",
    render: () => <Parts><div className="cl-conv__column" style={{ width: "100%" }}><CodeQuestion item={QUESTION_MULTI} ctx={CTX} initialDraft={[{ selected: ["Studio"], other: "" }, { selected: [], other: "3:30" }]} /></div></Parts>,
  },
  {
    id: "conversation/question-own",
    title: "The person's own answer, on several lines",
    notes: "The option the agent would take wears a chip; the last row grows with the words, the microphone and the arrow under them; the pages at the left, Skip at the right.",
    render: () => <Parts><div className="cl-conv__column" style={PERSON}><CodeQuestion item={QUESTION_OWN} ctx={ASKING} initialPage={1} initialDraft={[{ selected: ["Studio"], other: "" }, { selected: [], other: "After the backup of the photos, and only on days when the laptop is at home. If the photos are not done by five, wait for the next night." }]} /></div></Parts>,
  },
  {
    id: "conversation/plan",
    height: 1100,
    title: "A finished plan",
    notes: "What the agent wrote, whole, and the two answers; the level it goes on with at the left. Below: with words written, which go along with Keep planning.",
    render: () => <Parts><div className="cl-conv__column" style={PERSON}><PlanCard item={plan("one")} ctx={PLANNING} plan={PLAN_TEXT} /><PlanCard item={plan("two")} ctx={PLANNING} plan={PLAN_TEXT} initialWords="Leave the charts alone, and do the switch first." /></div></Parts>,
  },
  {
    id: "conversation/plan-over",
    height: 900,
    title: "Plans that are over",
    notes: "Started; sent back with words; kept planning. The plan's first part in grey, the rest behind Show more.",
    render: () => <Parts><div className="cl-conv__column" style={PERSON}>{PLANS_OVER.map((q) => <PlanCard key={q.id} item={q} ctx={PLANNING} plan={PLAN_TEXT} />)}</div></Parts>,
  },
  {
    id: "conversation/questions-over",
    height: 1500,
    title: "Questions that are over",
    notes: "A thin frame, the question in grey, what was given in a filled row with a tick: one choice; two questions with several choices and own words; one of two skipped; a long answer, cut; skipped; no answer in time.",
    render: () => <Parts><div className="cl-conv__column" style={PERSON}>{QUESTIONS_OVER.map((q) => <CodeQuestion key={q.id} item={q} ctx={ASKING} />)}</div></Parts>,
  },
  {
    id: "conversation/question-states",
    title: "A half-made answer with a preview, answered, expired",
    render: () => (
      <Parts>
        <QuestionMessage item={QUESTION_PREVIEW} ctx={CTX} initialDraft={[{ selected: ["Stage left"], other: "" }]} />
        <QuestionMessage item={QUESTION_ANSWERED} ctx={CTX} />
        <QuestionMessage item={QUESTION_EXPIRED} ctx={CTX} />
      </Parts>
    ),
  },
  {
    id: "conversation/events",
    title: "Routines, background agents and other bots",
    notes: "An agent reporting mid-work; another bot's message; finished, stalled and command notifications.",
    render: () => <View items={EVENTS} />,
  },
  {
    id: "conversation/notes",
    title: "Notes",
    notes: "A compaction divider, the core's notices, a plugin's note, a hook's warning, an error.",
    render: () => <View items={NOTES} />,
  },
  {
    id: "conversation/interrupt",
    title: "The user interrupts",
    notes: "The answer, the running command and the pending card stop at once; the new message starts the next step.",
    render: () => <View items={INTERRUPT} turn={{ running: true, phase: "thinking" }} />,
  },
  {
    id: "conversation/delivery",
    title: "Queued, not delivered and not run",
    notes: "The person's three messages: one waits for the next turn, one was dropped with its reason, one was stopped before it ran (muted, not a fault).",
    render: () => <View items={DELIVERY} />,
  },
  {
    id: "conversation/devices",
    title: "Messages from other devices",
    notes: "From the phone and the web page; a message that arrived late keeps its send time.",
    render: () => <View items={DEVICES} />,
  },
  {
    id: "conversation/status",
    title: "The turn's status line",
    notes: "A provider retry, a compaction, waiting on the user.",
    render: () => (
      <div className="story-stack">
        {(
          [
            { running: true, phase: "retrying", retry: { attempt: 3, maxRetries: 10, status: 529 } },
            { running: true, phase: "compacting" },
            { running: true, phase: "waiting" },
          ] as const
        ).map((turn) => (
          <View key={turn.phase} items={STATUS_RETRYING} turn={turn} />
        ))}
      </div>
    ),
  },
  {
    id: "conversation/attachments",
    title: "A message with images and a file",
    render: () => <View items={ATTACHMENTS} />,
  },
  {
    id: "conversation/reply-files",
    title: "A reply showing its files",
    notes: "A Markdown picture drawn inline from its preview, then one send_file call's files: a card, a gone file greyed with 'not found', and a too-large one. A click opens the real file; a secondary click offers Show in folder.",
    render: () => <View items={REPLY_FILES} />,
  },
  {
    id: "conversation/reply-files-elsewhere",
    title: "Files that lie on another environment",
    notes: "Nothing is copied by itself: the sign says a click gets it and opens it. One whose environment is off says so, and one the person deleted from the library.",
    render: () => <View items={FILES_ELSEWHERE} onReplyFile={(_seq, n) => (n === 1 ? { exists: true, on: "Studio" } : n === 2 || n === 5 ? { on: "Laptop", state: "away" } : n === 3 ? { state: "deleted" } : { exists: true })} />,
  },
  {
    id: "conversation/named-places",
    title: "A coding session that moved: its reply's links and paths, and one pressed that stayed",
    notes: "A link to a file with its line, a folder and code that is one whole path open where the thing is now; a command is only code. Under it, what a press says about a folder that stayed on the other environment.",
    render: () => (
      <>
        <View items={NAMED_PLACES} onOpenFile={() => undefined} />
        <div className="cl-conv__notice"><p role="status">season-photos is a folder on Laptop, so it can't be opened here.</p></div>
      </>
    ),
  },
  {
    id: "conversation/turns",
    title: "Turn navigator",
    height: 600,
    width: 1040,
    render: () => <View items={longConversation(32)} navigateTurns />,
  },
  {
    id: "conversation/turns-hover",
    title: "Turn preview",
    height: 600,
    width: 1040,
    render: () => <div style={{ display: "contents" }} data-act={JSON.stringify({ kind: "hover", target: ".cl-turns__tick:nth-child(16)" })}>
      <View items={longConversation(32)} navigateTurns />
    </div>,
  },
  {
    id: "conversation/earlier-failed",
    title: "Earlier messages that couldn't be loaded",
    notes: "Said at the top, with the button that asks again; nothing is asked for by itself after that.",
    height: 420,
    render: () => <View items={longConversation()} hasEarlier earlierFailed onLoadEarlier={noop} initialFollow={false} />,
  },
  {
    id: "conversation/read-back",
    title: "Read back to the first message",
    notes: "Each page comes by itself near the top, and what is read stays where it is. The gallery's browser reads it back and measures that (the shell's gallery/read-back.mjs).",
    height: 420,
    render: () => <ReadBack />,
  },
  {
    id: "conversation/long",
    title: "Scrolled up in a long conversation",
    notes: "Older messages load on demand; new output below offers the way back without moving the reader.",
    height: 420,
    render: () => <View items={longConversation()} hasEarlier onLoadEarlier={noop} initialFollow={false} />,
  },
  ...(["coral", "custom", "ink"] as const).flatMap((pin) => (pin === "ink" ? ["after"] as const : ["before", "after"] as const).map((version): Story => {
    const name = pin === "coral" ? "Juniper" : "Fern";
    const look = botFaceLook(name, { color: pin === "custom" ? "#22765B" : pin });
    const accent = version === "before" && pin === "custom" ? undefined : faceAccent(look);
    return {
      id: `conversation/reply-${pin}-${version}`,
      title: `${name} · visual replies · ${version}`,
      width: 1320,
      render: () => (
        <TestLayer runtime={runtime}>
          <div className="cl-conv" data-reply-baseline={version === "before" ? "" : undefined} style={{ height: "auto", padding: 24 }}>
            <AccentContext.Provider value={accent}>
              <div className="cl-conv-md" style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 20 }}>
                <MarkdownText text={openuiBlock(REPLY_REPORT)} renderFence={openUIFence} onOpenLink={noop} onAction={noop} />
                <MarkdownText text={openuiBlock(REPLY_CHOICES)} renderFence={openUIFence} onAction={noop} />
                <MarkdownText text={openuiBlock(REPLY_CHARTS)} renderFence={openUIFence} onAction={noop} />
              </div>
            </AccentContext.Provider>
          </div>
        </TestLayer>
      ),
    };
  })),
  {
    id: "conversation/visual-answer",
    title: "A reply that carries interface",
    notes: "OpenUI Lang blocks drawn live: a card with a table, a bar chart and buttons, a booking form, and a tip calculator whose total follows the field and the slider, over a line chart. A press sends the button's label, or the form's 'Label: value' lines, as the person's next message.",
    render: () => <View items={VISUAL} onVisualPress={noop} />,
  },
  {
    id: "conversation/visual-answer-wide",
    title: "A wide table and a chart",
    height: 1100,
    notes: "An eight-column table over a line chart. In MOSS Code's reading column the card takes the column's width; in a MOSS bubble it keeps the bubble's 560 px and the table scrolls.",
    render: () => <View items={VISUAL_WIDE} onVisualPress={noop} />,
  },
  {
    id: "conversation/visual-answer-streaming",
    title: "Interface arriving mid-stream",
    notes: "The block draws as it comes: the header and the table are there, the chart is still being written; the buttons wait for the reply to finish.",
    render: () => <View items={VISUAL_STREAMING} turn={{ running: true, phase: "working" }} onVisualPress={noop} />,
  },
  {
    id: "conversation/visual-answer-fallback",
    title: "A block that can't be drawn",
    notes: "It names a component the library hasn't, so it shows as the code it is and the rest of the reply reads on.",
    render: () => <View items={VISUAL_FALLBACK} onVisualPress={noop} />,
  },
  {
    id: "conversation/visual-colours-trip",
    title: "A card in a bot's colours",
    notes: "The trip card (table, bar chart, buttons) as the reply of three bots, each in its own face colour: the first bar series wears it (the second takes the next palette colour); the text, the table, the buttons and the card stay neutral.",
    render: () => (
      <Parts>
        {(["coral", "mint", "violet"] as const).map((accent, i) => (
          <div key={accent} style={{ marginBottom: 24 }}>
            <div className="cl-conv-md" style={{ marginBottom: 8 }}>
              <strong>{["Juniper", "Basil", "Mauve"][i]}</strong> ({accent})
            </div>
            <AccentContext.Provider value={accent}>
              <div className="cl-conv-md">
                <MarkdownText text={openuiBlock(VISUAL_PROGRAM_TRIP)} renderFence={openUIFence} onAction={noop} />
              </div>
            </AccentContext.Provider>
          </div>
        ))}
      </Parts>
    ),
  },
  {
    id: "conversation/visual-colours-lines",
    title: "A line chart of three series",
    notes: "Above, a bot's own colours: the first series is the bot's colour and the others take the next palette colours in a fixed order. Below, the agent picked each series' colour, a figure's and the buttons'. Each line also has its own dash and marker, so the series stay apart without hue.",
    render: () => (
      <Parts>
        {([["A bot's own colours (Basil, mint)", VISUAL_PROGRAM_LINES], ["Colours the agent picked", VISUAL_PROGRAM_LINES_PICKED]] as const).map(([label, program]) => (
          <div key={label} style={{ marginBottom: 24 }}>
            <div className="cl-conv-md" style={{ marginBottom: 8 }}>
              <strong>{label}</strong>
            </div>
            <AccentContext.Provider value="mint">
              <div className="cl-conv-md">
                <MarkdownText text={openuiBlock(program)} renderFence={openUIFence} onAction={noop} />
              </div>
            </AccentContext.Provider>
          </div>
        ))}
      </Parts>
    ),
  },
  {
    id: "conversation/visual-colours-text",
    title: "Formatted text inside a card",
    notes: "Bold, italic, code and a link in a paragraph, a note's title and text and a list's rows: inline Markdown only.",
    render: () => <View items={VISUAL_TEXT} accent="coral" onVisualPress={noop} />,
  },
  {
    id: "conversation/replaced-parts",
    title: "Parts replaced by a plugin",
    notes: "A plugin fills conversation.message for `bot` with a speech box, and adds a line under every message.",
    render: () => (
      <View
        items={BASIC.slice(2)}
        renderers={{ bot: SpeechBox }}
        renderMessageExtra={(item) => (item.kind === "bot" ? <span className="story-extra">♡ 2 reactions</span> : null)}
      />
    ),
  },
];

function OpenThinking() {
  const items = [
    thinking(at(0, 15, 2), {
      title: "Mapping what the old sync stores",
      durationMs: 12_400,
      text: "The old sync keeps a cursor per device and a pending queue.\n\nThe new one keeps an append-only log with a lease epoch per event, so the cursor maps onto the last seen sequence number and the queue becomes unsent events.",
      truncated: true,
    }),
    thinking(at(0, 15, 3), { reasoning: "hidden", durationMs: 3_100 }),
  ];
  return (
    <>
      {items.map((item) => (
        <ThinkingRow key={item.id} item={item} ctx={CTX} defaultOpen />
      ))}
    </>
  );
}

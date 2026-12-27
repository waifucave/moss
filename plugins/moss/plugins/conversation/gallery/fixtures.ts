// Mock conversations for the gallery and the tests. Plain data, as the shell will hand it over in M2.
// Times are pinned (UTC, en-US) so every render reads the same.
import type {
  AgentReportItem,
  ApprovalItem,
  BotItem,
  ConversationFormat,
  ConversationItem,
  NoteItem,
  QuestionItem,
  RoutineResultItem,
  TaskNotificationItem,
  ThinkingItem,
  ToolCall,
  ToolItem,
  UserItem,
} from "../client/types";
import type { SealedCardData } from "./mock-runtime";
import { STOPPED_BEFORE_RUN_WHY } from "../client/types";

export const FORMAT: ConversationFormat = { locale: "en-US", timeZone: "UTC" };
/** Thursday, November 5, 2026, 16:30 UTC. */
export const NOW = Date.UTC(2026, 10, 5, 16, 30);
export const BOT = { id: "alpha", name: "Alpha" };
export const DEVICE = { id: "dev_studio", name: "Studio" };
const IPHONE = { id: "dev_iphone", name: "iPhone" };
const LAPTOP = { id: "dev_laptop", name: "Laptop" };
const WEB = { id: "dev_web", name: "clover.waifucave.com" };

/** A time on a day relative to NOW's day (0 = today, -1 = yesterday). */
export const at = (dayOffset: number, h: number, m: number) => Date.UTC(2026, 10, 5 + dayOffset, h, m);

let seq = 0;
const id = (prefix: string) => `${prefix}-${++seq}`;

export const user = (time: number, text: string, extra: Partial<UserItem> = {}): UserItem => ({
  kind: "user", id: id("u"), at: time, text, device: DEVICE, ...extra,
});
export const bot = (time: number, text: string, extra: Partial<BotItem> = {}): BotItem => ({
  kind: "bot", id: id("b"), at: time, text, ...extra,
});
export const thinking = (time: number, extra: Partial<ThinkingItem> = {}): ThinkingItem => ({
  kind: "thinking", id: id("t"), at: time, live: false, reasoning: "summary", ...extra,
});
export const tool = (time: number, call: Partial<ToolCall> & Pick<ToolCall, "name">): ToolItem => {
  const itemId = id("c");
  return { kind: "tool", id: itemId, at: time, call: { callId: `call-${itemId}`, status: "succeeded", ...call } };
};
export const approval = (time: number, extra: Partial<ApprovalItem> = {}): ApprovalItem => ({
  kind: "approval", id: id("a"), at: time, cardId: id("card"), state: "pending", ...extra,
});
export const question = (time: number, extra: Partial<QuestionItem> & Pick<QuestionItem, "questions">): QuestionItem => ({
  kind: "question", id: id("q"), at: time, callId: id("call"), state: "pending", ...extra,
});
export const note = (time: number, text: string, extra: Partial<NoteItem> = {}): NoteItem => ({
  kind: "note", id: id("n"), at: time, text, ...extra,
});

// ---------------------------------------------------------------- plain exchanges

export const GREETING: ConversationItem[] = [
  bot(at(-2, 9, 0), "Hi, I'm **Alpha**. I live on your environments and remember what we talk about.\n\nTell me what you're working on, or ask me anything."),
];

export const BASIC: ConversationItem[] = [
  user(at(-1, 18, 5), "Can you summarize what changed in the moss repo this week?"),
  bot(
    at(-1, 18, 6),
    [
      "Here's the week in the `moss` repo:",
      "",
      "## Highlights",
      "",
      "1. **The rename landed.** Every package now lives under `@waifucave/*`.",
      "2. **Spikes started** for the transport, the browser and the layers.",
      "3. CI runs on all three OSes, with Windows still red on the bash fence.",
      "",
      "> The plugin section of the spec is frozen as of revision 16.",
      "",
      "| Area | PRs | Status |",
      "| --- | --- | --- |",
      "| Rename | 1 | In review |",
      "| Spikes | 6 | Open |",
      "",
      "To catch up locally:",
      "",
      "```sh",
      "git fetch origin --prune",
      "git log --oneline origin/main..origin/c0/rename",
      "```",
      "",
      "Or with dates, only the parts it touches:",
      "",
      "```sh",
      "git log --no-merges --date=short --format='%h %ad %an %s' origin/main..origin/c0/rename -- packages/core/src packages/plugin-sdk/src packages/protocol/src plugins/moss",
      "```",
      "",
      "The full list is on [GitHub](https://github.com/waifucave/moss/pulls).",
    ].join("\n"),
  ),
  user(at(0, 9, 12), "Thanks! What's on my calendar today?", { device: IPHONE }),
  bot(at(0, 9, 12), "Three things today:\n\n- **10:30** design review with the island team\n- **13:00** lunch with Mira\n- **16:00** dentist, so I'll keep the afternoon quiet"),
];

// ---------------------------------------------------------------- streaming and thinking

export const STREAMING: ConversationItem[] = [
  user(at(0, 16, 20), "Why did last night's deploy fail?"),
  thinking(at(0, 16, 20), { title: "Reading the deploy logs", durationMs: 4200, text: "The deploy job ran at 02:10. I should read the job log first, then the migration output." }),
  tool(at(0, 16, 21), { name: "Bash", detail: "gh run view 4412 --log-failed", computer: "Studio", output: "migrate | error: column \"owner_id\" of relation \"bots\" already exists\nmigrate | exit status 1" }),
  tool(at(0, 16, 21), { name: "Read", detail: "home/Studio/projects/hub/migrations/0042_owner.sql", computer: "Studio", output: "ALTER TABLE bots ADD COLUMN owner_id uuid;" }),
  thinking(at(0, 16, 22), { title: "Comparing the migration with the schema", live: true, reasoning: "summary" }),
  bot(at(0, 16, 22), "The deploy failed in the **migration step**: `0042_owner.sql` adds `owner_id`, but the column already exists because the hotfix on Monday added it by hand.\n\nTwo ways out:\n\n1. Make the migration idempotent:\n\n```sql\nALTER TABLE bots ADD COLUMN IF NOT EXISTS", { streaming: true }),
];

export const THINKING: ConversationItem[] = [
  user(at(0, 15, 2), "Plan the move from the old sync to the new one."),
  thinking(at(0, 15, 2), {
    title: "Mapping what the old sync stores",
    durationMs: 12_400,
    text: "The old sync keeps a cursor per device and a pending queue. The new one keeps an append-only log with a lease epoch per event, so the cursor maps onto the last seen sequence number and the queue becomes unsent events.",
  }),
  thinking(at(0, 15, 3), { durationMs: 8_000, text: "Both stores can be read side by side, so the move can be gradual." }),
  thinking(at(0, 15, 3), { reasoning: "hidden", durationMs: 3_100 }),
  bot(at(0, 15, 4), "Here's a plan in three steps. First, read both stores side by side…"),
  user(at(0, 15, 10), "And the rollback?"),
  thinking(at(0, 15, 10), { title: "Weighing a rollback window", live: true }),
];

// ---------------------------------------------------------------- tools

const DEPLOY_LOG = Array.from({ length: 56 }, (_, i) => `[build] step ${i + 1}/56 ${i % 7 === 0 ? "compiling" : "ok"}`).join("\n");

const runA = tool(at(0, 14, 0), { name: "Bash", detail: "git status --short", computer: "Studio", output: " M plugins/moss/shell/moss.json\n?? plugins/moss/composer/" });
const runC = tool(at(0, 14, 3), {
  name: "mcp__moss__WebSearch",
  detail: "electron WebContentsView partition per session",
  output: "3 results",
  sites: [
    { url: "https://www.electronjs.org/docs/latest/api/web-contents-view" },
    { url: "https://github.com/electron/electron/issues/41300" },
    { url: "https://developer.chrome.com/docs/web-platform/site-isolation" },
  ],
});
const runD = tool(at(0, 14, 4), { name: "mcp__charts__Plot", detail: "build times by day", output: "Rendered a chart.", app: { resourceUri: "ui://charts/build-times" } });
const runF = tool(at(0, 14, 4), { name: "mcp__opensky__js", does: "does:browser", computer: "Studio", output: "The box is 52 points tall." });
const runE = tool(at(0, 14, 4), { name: "mcp__blender__Render", detail: "scene: island-preview", computer: "Laptop", output: "home/Laptop/renders/island-preview.png" });

const helper = (detail: string, reads: readonly string[], extra: Partial<ToolCall> = {}) => tool(at(0, 14, 0), { name: "Agent", detail, output: "", children: reads.map((r, i) => ({ callId: `${detail}-${i}`, name: "Read", detail: r, status: "succeeded" as const })), ...extra });
const BOTH = [helper("Check the texts", ["src/texts/en.json", "src/texts/de.json"]), helper("Check the pictures", ["public/cart.png"])], ONE = [helper("Check the texts", ["src/texts/en.json"]), helper("Check the pictures", ["public/cart.png"])], BACK = [helper("Check the texts", ["src/texts/en.json"]), helper("Check the pictures", ["public/cart.png"])];
/** Agents sent off together: both at work, one of them back, and both back. */
export const HELPERS: ConversationItem[] = [user(at(0, 14, 0), "Have two helpers check the texts and the pictures"), ...BOTH, bot(at(0, 14, 1), "Two of them, at the same time."), ...ONE, bot(at(0, 14, 2), "The texts are fine."), ...BACK, bot(at(0, 14, 3), "Both are back.")];
export const HELPERS_AT_WORK = new Set([...BOTH, ONE[1]!].map((x) => x.call.callId));
export const HELPERS_OPEN = [ONE[0]!.id];

/** A task of many agents that runs, sent off after the agent looked around. */
const MANY_CALL = tool(at(0, 14, 0), { name: "Workflow", output: "" });
export const MANY_AGENTS: ConversationItem[] = [
  user(at(0, 14, 0), "Go through all the texts of the site and find what is out of date"),
  bot(at(0, 14, 0), "There are 48 pages. I split them among many agents."), MANY_CALL,
];
export const MANY_AT_WORK = { call: MANY_CALL.call.callId, running: 6, finished: 14, tokens: 412_000 };

export const TOOLS: ConversationItem[] = [
  user(at(0, 14, 0), "Clean up the plugin manifests and check the build."),
  runA,
  tool(at(0, 14, 0), { name: "Bash", detail: "bun test", computer: "Studio", output: "84 pass\n0 fail\nRan 84 tests across 9 files. [1.2s]" }),
  tool(at(0, 14, 0), { name: "Bash", detail: "bun run build", computer: "Studio", output: DEPLOY_LOG }),
  tool(at(0, 14, 1), { name: "Read", detail: "home/Studio/projects/moss/plugins/moss/shell/moss.json", computer: "Studio", output: "{\n  \"manifest\": 1,\n  \"name\": \"Shell\"\n}" }),
  tool(at(0, 14, 1), { name: "Read", detail: "home/Studio/projects/moss/docs/moss-spec.md", computer: "Studio", output: "# MOSS — direction spec\n…" }),
  bot(at(0, 14, 1), "The manifests parse. I'll tidy the two that still list old fields."),
  tool(at(0, 14, 2), {
    name: "Edit",
    detail: "home/Studio/projects/moss/plugins/moss/shell/moss.json",
    computer: "Studio",
    output: "Edited 1 place.",
    diff: { path: "plugins/moss/shell/moss.json", added: 4, removed: 2, diffId: "d1" },
  }),
  tool(at(0, 14, 2), {
    name: "Write",
    detail: "home/Studio/projects/moss/plugins/moss/composer/moss.json",
    computer: "Studio",
    output: "Wrote 9 lines.",
    diff: { path: "plugins/moss/composer/moss.json", added: 9, removed: 0, diffId: "d2" },
  }),
  thinking(at(0, 14, 3), { title: "Checking how Electron isolates sessions", durationMs: 2_600 }),
  runC,
  tool(at(0, 14, 3), { name: "mcp__moss__WebFetch", detail: "https://www.electronjs.org/docs/latest/api/web-contents-view", output: "WebContentsView: a view that displays a WebContents…" }),
  bot(at(0, 14, 4), "Electron keeps one partition per session, so each bot's tabs stay apart. Here are this week's build times:"),
  runD,
  bot(at(0, 14, 4), "And the island preview, rendered on Laptop:"),
  runE,
  bot(at(0, 14, 4), "Looking at the composer's own page, and whether somebody asked for it."),
  runF,
  tool(at(0, 14, 4), { name: "mcp__linear__find_issue", detail: "composer height", computer: "Studio", status: "failed", output: "No issue with that name.\nLooked in 3 projects." }),
  bot(at(0, 14, 5), "Checking the types."),
  tool(at(0, 14, 5), { name: "Bash", detail: "bun run typecheck", computer: "Studio", status: "failed", output: "client/Composer.tsx(41,7): error TS2322: Type 'string' is not assignable to type 'number'.\nFound 1 error." }),
  bot(at(0, 14, 6), "One type error left in the composer. Fixing it now."),
  tool(at(0, 14, 6), { name: "Edit", detail: "home/Studio/projects/moss/plugins/moss/composer/client/Composer.tsx", computer: "Studio", output: "Edited 1 place." }),
  tool(at(0, 14, 6), { name: "Bash", detail: "bun run dev", computer: "Studio", status: "interrupted" }),
  bot(at(0, 14, 7), "Reinstalling, since the lockfile moved."),
  tool(at(0, 14, 7), { name: "Bash", detail: "rm -rf node_modules && bun install", computer: "Studio", status: "running", reviewing: true }),
];

/** The runs to show open: the first, the web search and the plugin tool's. */
/** Two connectors' steps, the first with a picture of its own. */
export const CONNECTOR_STEPS: ConversationItem[] = [
  user(at(0, 14, 0), "What did we decide about the harbour trip?"),
  tool(at(0, 14, 0), { name: "mcp__mcp-notes-notes__search_pages", detail: "harbour trip", output: "3 pages" }),
  tool(at(0, 14, 0), { name: "mcp__mcp-notes-notes__read_page", detail: "Harbour trip, plans", output: "Leave at nine, back by six." }),
  bot(at(0, 14, 1), "You settled on Saturday. I'll check that it is free."),
  tool(at(0, 14, 1), { name: "mcp__mcp-calendar-calendar__list_events", detail: "Saturday", output: "Nothing planned" }),
  bot(at(0, 14, 2), "Saturday is free."),
];
/** A made-up picture of a connector's own, as its server would give one: no maker's sign. */
export const CONNECTOR_PICTURE = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#3a7d5c"/><circle cx="24" cy="26" r="10" fill="#f2efe4"/><path d="M14 50 34 30l16 20z" fill="#f2c14e"/></svg>');

export const TOOLS_OPEN = [runA.id, runC.id, runE.id, runF.id];

export const TOOL_APPS = { [runD.call.callId]: { resourceUri: "ui://charts/build-times" } };

/** The `tool.result` spot's example: a plugin draws Blender renders its own way. */
export const BLENDER_CALL_ID = runE.call.callId;

// ---------------------------------------------------------------- approvals

export const APPROVAL_PENDING_CARD = "card-push";
/** A request of a session that is not on show: its line stands under the new session page. */
export const WAITING_CARD = "card-install";

export const APPROVAL_PENDING: ConversationItem[] = [
  user(at(0, 16, 1), "Ship the branch to main."),
  tool(at(0, 16, 1), { name: "Bash", detail: "git log --oneline -3", computer: "Studio", output: "c2002b2 C0: the lockfiles name the renamed packages\n747580b CI runs on demand only\nd6b8c9a README says where MOSS stands" }),
  bot(at(0, 16, 2), "Everything is committed. Pushing needs your OK, since it rewrites the remote branch."),
  tool(at(0, 16, 2), { name: "Bash", detail: "git push origin main --force-with-lease", about: "Push the rewritten history to the main branch", computer: "Studio", status: "waiting" }),
  approval(at(0, 16, 2), {
    cardId: APPROVAL_PENDING_CARD,
    computer: "Studio",
    options: [
      { id: "allow_once", kind: "approve" },
      { id: "allow_always", kind: "approve", remember: "always" },
      { id: "deny", kind: "deny" },
    ],
  }),
];

/** A second waiting card, the longest one the stock card draws (many words in every part): the gallery's worst case for a pinned card's height. */
export const LONG_CARD = "card-long";

/** A third waiting card, an ordinary one: the stack at three cards (the first keeps its words, the others fold when the room is short). */
export const THIRD_CARD = "card-third";

export const AGENT_CARD = "card-agent";

/** A coding agent's edit (`agent-permission`): a tool card's shape, so the app says it in a line and a preview, the rest one press away. */
export const AGENT_EDIT: ConversationItem[] = [
  approval(at(0, 16, 3), {
    cardId: AGENT_CARD,
    cardKind: "agent-permission",
    computer: "Studio",
    options: [
      { id: "allow_once", kind: "approve" },
      { id: "allow_always", kind: "approve", remember: "always" },
      { id: "deny", kind: "deny" },
    ],
  }),
];

/** The same on another environment, which can't be reached now: the card says so before anyone presses. */
export const AWAY_EDIT: ConversationItem[] = [{ ...(AGENT_EDIT[0] as Extract<ConversationItem, { kind: "approval" }>), id: "a-away", computer: "Laptop", away: "Laptop" }];

export const APP_CARD = "card-app";
export const TERMINAL_CARD = "card-terminal";
export const MOUSE_CARD = "card-mouse";
const APP_OPTIONS = [
  { id: "always", kind: "approve" as const }, { id: "session", kind: "approve" as const, more: true as const },
  { id: "once", kind: "approve" as const, more: true as const }, { id: "refuse", kind: "deny" as const, more: true as const },
];

/** Whether an app, and the mouse and keyboard, may be used: the small card, its other answers behind "More options". */
export const APP_ACCESS: ConversationItem[] = [
  approval(at(0, 16, 4), { cardId: APP_CARD, cardKind: "tool", access: "app", computer: "Studio", options: APP_OPTIONS }),
];
export const APP_ACCESS_KINDS: ConversationItem[] = [
  approval(at(0, 16, 4), { cardId: TERMINAL_CARD, cardKind: "tool", access: "app", computer: "Studio", options: APP_OPTIONS }),
  approval(at(0, 16, 5), { cardId: MOUSE_CARD, cardKind: "tool", access: "foreground", computer: "Studio", options: APP_OPTIONS }),
];
/** The person's own browser as an app: the one card for it, and the cards when it can't be used, each with MOSS's browser on it
 *  (`packages/core/src/approvals/browser-choice.ts` has the words). */
export const CHROME_CARD = "card-chrome";
export const CHROME_REFUSED_CARD = "card-chrome-refused";
export const CHROME_PERMISSIONS_CARD = "card-chrome-permissions";
export const CHROME_CONNECT_CARD = "card-chrome-connect";
export const CHROME_ADD_CARD = "card-chrome-add";
const BROWSER_APPROVE = (id: string) => ({ id, kind: "approve" as const });
export const BROWSER_CARDS: Record<string, readonly { id: string; kind: "approve" | "deny"; more?: true }[]> = {
  [CHROME_CARD]: APP_OPTIONS,
  [CHROME_REFUSED_CARD]: [BROWSER_APPROVE("builtin"), { id: "no", kind: "deny" }],
  [CHROME_PERMISSIONS_CARD]: [BROWSER_APPROVE("setup"), BROWSER_APPROVE("builtin"), { id: "no", kind: "deny", more: true }],
  [CHROME_CONNECT_CARD]: [BROWSER_APPROVE("connect"), { id: "no", kind: "deny" }],
  [CHROME_ADD_CARD]: [BROWSER_APPROVE("page"), BROWSER_APPROVE("builtin"), { id: "no", kind: "deny", more: true }],
};
const looked = (minute: number, title: string, extra: Partial<ToolCall> = {}) =>
  tool(at(0, 16, minute), { name: "mcp__opensky__js", detail: title, computer: "Studio", ...extra });
export const CHROME_ASKS: ConversationItem[] = [
  user(at(0, 16, 1), "Use my Chrome and see which orders in the shop's admin are still unpaid."),
  bot(at(0, 16, 1), "I'll look in your Chrome."),
  looked(2, "open Chrome", { status: "running" }),
  approval(at(0, 16, 2), { cardId: CHROME_CARD, cardKind: "tool", access: "app", computer: "Studio", options: APP_OPTIONS }),
];
const cant = (cardId: string): ConversationItem[] => [
  user(at(0, 16, 1), "Use my Chrome and see which orders in the shop's admin are still unpaid."),
  looked(2, "open Chrome"),
  bot(at(0, 16, 2), "I can't use your Chrome right now. I'll go on as soon as you've chosen."),
  approval(at(0, 16, 2), { cardId, cardKind: "tool", access: "app", computer: "Studio", options: [...BROWSER_CARDS[cardId]!] }),
];
export const CHROME_REFUSED: ConversationItem[] = cant(CHROME_REFUSED_CARD);
export const CHROME_PERMISSIONS: ConversationItem[] = cant(CHROME_PERMISSIONS_CARD);
export const CHROME_CONNECT: ConversationItem[] = cant(CHROME_CONNECT_CARD);
export const CHROME_ADD: ConversationItem[] = cant(CHROME_ADD_CARD);
export const CHROME_IN_USE: ConversationItem[] = [
  user(at(0, 16, 1), "Use my Chrome and see which orders in the shop's admin are still unpaid."),
  bot(at(0, 16, 1), "I'll look in your Chrome."),
  looked(2, "open Chrome"),
  looked(2, "open the orders in a tab of my own"),
  bot(at(0, 16, 3), "You're using Chrome right now, so I'll go on when you stop."),
];
/** A made-up app's icon (a page with lines), 64 px. */
export const APP_ICON = "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAChklEQVR42u2bS27bMBCGcwMdRUfQtYouqiNo0zpteoqmtdOulPiV7nKIIIkjSqbfcrKZzgDKJqjBoUWLEsEBvqU5///BsJRAOjvz48ePH415fd2HSIykiETAMrLKQpnCUxaPqkXQcihjZLJ4gCQdKP4eyhzUKv/ysg+QOwQ6CmUPjixfYvkSDyih41CH4BgBiQPl30i0yu/3ZYSAY0Q6AlIHBaTM8rsQAUdR3yeU5S5GwFFijoDUYQEpR4B0WIBUCtjttuAyRgVMb//Ch4+frEIZrAmwXf4NowK22y1wOf/63Xp5yqCTmSFgA1yKIofp9BYGV3+sQLspg05mowK6iFLAZrMBl/EC1ALW4DJKAev1GrhM8EfI9lWAMuhkNiqgLfcB1gT0WnAfQBkMC1gBFyEyGE+m0B/8tgLtpgw6mZUCVqsVuIwX4AUoZrlcgssYFTAaTxr7taddrRPQ9CWvEQGLxRK49M4vmrve4y6dbIdgCFgAl9lsBqPRBH71r04K7aBdOtkOYVRAF1EKkHIBLuMFqAVIcBmlgPlcApfhcGz9r0HKoJPZqIC2/D/AmoAvDd4HHIIyGBVQFHPg8vj4BDf4Fbz8ObAC7aYMOpmNCugiXoBq8nwOLsMQUEgEHEVyBKTcA69vRrV/xemMBgWoH5ERoogR4GDqUsbdZ4CYIyDkHvi59612eTqjQQG8x+mFyFMEVNzfP0B6PYQfl/2joM/SGZxdBuA9KFkJiLIsB5egTlrPC+OHEocE6D0sXQkIkDsHylOH494ZyDKBEgQeIKCjUPZ6b408P4sASRDoGJS5Xvl3IiIk7UBxymjupan/iAiRuFokW1BYVlko0+lem/Pjx4+T8w92NWCPwmvNdwAAAABJRU5ErkJggg==";

export const CONFIRM_CARD = "card-confirm";
export const ELICITATION_CARD = "card-elicitation";

/** Lane B's other card kinds: a plugin's `confirm(text)`, and an MCP server's sign-in link. */
export const OTHER_CARDS: ConversationItem[] = [
  bot(at(0, 16, 5), "The Tarot panel wants to post today's spread to your journal. That's its own question, so it asks you:"),
  approval(at(0, 16, 5), {
    cardId: CONFIRM_CARD,
    cardKind: "confirm",
    pluginId: "tarot-panel",
    options: [{ id: "approve", kind: "approve" }, { id: "deny", kind: "deny" }],
  }),
  bot(at(0, 16, 6), "Linear needs you to sign in again before I can read the sprint board."),
  approval(at(0, 16, 6), {
    cardId: ELICITATION_CARD,
    cardKind: "elicitation",
    options: [{ id: "open_link", kind: "approve" }, { id: "decline", kind: "deny" }],
  }),
];

/** The one card with no internet: its title, one sentence, Wait and Allow, and nothing to open. */
export const NO_INTERNET_CARD = "card-no-internet";
export const NO_INTERNET: ConversationItem[] = [
  user(at(0, 16, 7), "What does this folder build?"),
  note(at(0, 16, 7), "No internet. This is sent when the connection is back.", { tone: "info" }),
  approval(at(0, 16, 7), {
    cardId: NO_INTERNET_CARD, cardKind: "change", subject: "local-model",
    options: [{ id: "wait", kind: "deny" }, { id: "allow", kind: "approve" }],
  }),
];

/** A connector the session's agent called waits for the person's sign-in. */
export const CONNECTOR_CARD = "card-connector";
export const CONNECTOR_SIGN_IN: ConversationItem[] = [
  user(at(0, 16, 8), "What is open on the sprint board?"),
  bot(at(0, 16, 8), "The board needs you to sign in first. Tell me when you have, and I'll read it."),
  approval(at(0, 16, 8), {
    cardId: CONNECTOR_CARD, cardKind: "change", subject: "connector-sign-in",
    options: [{ id: "later", kind: "deny" }, { id: "sign-in", kind: "approve" }],
  }),
];

export const APPROVAL_STATES: ConversationItem[] = [
  approval(at(0, 9, 0), { cardId: "card-approved", state: "approved", answeredOn: "iPhone" }),
  approval(at(0, 9, 5), { cardId: "card-denied", state: "denied", answeredOn: "Studio" }),
  approval(at(0, 9, 10), { cardId: "card-expired", state: "expired" }),
  approval(at(0, 9, 15), { cardId: "card-withdrawn", state: "withdrawn", withdrawnBy: "turn-end" }),
  approval(at(0, 9, 17), { cardId: "card-cancelled", state: "cancelled" }),
  note(at(0, 16, 22), "The Nightly backup routine needs your OK:", { tone: "info" }),
  approval(at(0, 16, 22), { cardId: "card-routine", computer: "Studio", expiresAt: at(0, 16, 32) }),
];

/** OpenSky's logo as the engine answers it (the gallery's `plugin-icons.js`); none in a test. */
const LOGO = (globalThis as { __mossPluginIcons?: Record<string, string> }).__mossPluginIcons?.["moss/opensky/assets/icon.png"]?.split(",")[1];
const OPENSKY = { kind: "app" as const, ...(LOGO === undefined ? {} : { icon: LOGO }) };
/** What the stand-in runtime knows of the cards that ask about an app: the kind and the icon the system gave. */
export const ACCESS_CARDS: Record<string, { kind: "app" | "foreground"; icon?: string }> = {
  [APP_CARD]: { kind: "app", icon: APP_ICON }, [TERMINAL_CARD]: { kind: "app" }, [MOUSE_CARD]: { kind: "foreground" },
  [CHROME_CARD]: { kind: "app", icon: APP_ICON }, [CHROME_REFUSED_CARD]: { kind: "app", icon: APP_ICON }, [CHROME_PERMISSIONS_CARD]: { kind: "app", icon: "browser" },
  [CHROME_CONNECT_CARD]: OPENSKY, [CHROME_ADD_CARD]: OPENSKY,
};

export const SEALED_CARDS: Record<string, SealedCardData> = {
  [NO_INTERNET_CARD]: { title: "No internet. Use the local model instead?", what: "LFM3-VL 2B answers until the connection is back." },
  [CONNECTOR_CARD]: { title: "Sign in to this connector?", source: "Connector: Sprint board\nAddress: mcp.board.example", what: "Its page opens in your browser." },
  [APPROVAL_PENDING_CARD]: {
    title: "Run a command",
    summary: "Allow Alpha to run this on Studio?",
    step: "Push the rewritten history to the main branch",
    preview: "git push origin main --force-with-lease",
    command: "git push origin main --force-with-lease",
    always: "Always: Alpha may run exactly this command on Studio, in any folder",
    computer: "Studio",
    reason: "The safety reviewer asks because a force push can drop other people's commits.",
    expires: "Waits for your answer",
  },
  [LONG_CARD]: {
    title: "Run a command",
    summary: "Allow Alpha to run this on Studio?",
    preview: "find ~/projects/garden-planner -name '*.orig' -not -path '*/node_modules/*' -print0 | xargs -0 rm -v && rsync -a --delete ~/projects/garden-planner/build/ ~/backups/garden-planner/build/",
    command: "find ~/projects/garden-planner -name '*.orig' -not -path '*/node_modules/*' -print0 | xargs -0 rm -v && rsync -a --delete ~/projects/garden-planner/build/ ~/backups/garden-planner/build/ && git -C ~/projects/garden-planner gc --prune=now && du -sh ~/projects/garden-planner ~/backups/garden-planner",
    always: "Always: Alpha may run exactly this command on Studio, in any folder",
    computer: "Studio",
    risk: "Deletes files in two folders and rewrites a backup folder: anything in the backup that is not in the build folder is removed",
    reason: "The safety reviewer asks because the command removes files and a delete in the backup folder cannot be undone. It touches every subfolder here except node_modules, so it may remove files you keep there on purpose, such as notes, exports and a local copy of the data. Review the paths before you allow it.",
    expires: "Waits for your answer",
  },
  [THIRD_CARD]: {
    title: "Run a command",
    summary: "Allow Alpha to run this on Studio?",
    preview: "rm -rf build/ .cache/old-builds/",
    command: "rm -rf build/ .cache/old-builds/",
    always: "Always: Alpha may run exactly this command on Studio, in any folder",
    computer: "Studio",
    reason: "The safety reviewer asks because the command deletes 4.2 GB in the working folder and cannot be undone.",
    expires: "Waits for your answer",
  },
  [AGENT_CARD]: {
    title: "An agent wants to edit files",
    summary: "Allow this coding session to edit ~/work/docs-site/story.md on Studio?",
    preview: "Changes one line",
    source: "Agent moss-code · Started by You · Folder ~/work/docs-site",
    what: "Edit",
    paths: "~/work/docs-site/story.md",
    always: "Always: your own sessions may change …/docs-site/story.md on Studio",
    computer: "Studio",
  },
  "card-approved": { title: "Delete 14 files in home/Studio/Downloads" },
  "card-denied": { title: "Buy a domain: moss-bots.app ($12)" },
  "card-expired": { title: "Install a plugin: tarot-panel" },
  "card-withdrawn": { title: "Run a command on Laptop" },
  "card-migrate": { title: "Run a command on Studio" },
  "card-cancelled": { title: "Read the shared calendar" },
  [APP_CARD]: { title: "Allow Alpha to use Notebook?", summary: "Allow Alpha to use Notebook?" },
  [TERMINAL_CARD]: { title: "Allow Alpha to use Shell?", summary: "Allow Alpha to use Shell?", reason: "This app can run commands." },
  [MOUSE_CARD]: { title: "Allow Alpha to use your mouse and keyboard?", summary: "Allow Alpha to use your mouse and keyboard?" },
  [CHROME_CARD]: { title: "Allow MOSS Code to use Google Chrome?", summary: "Allow MOSS Code to use Google Chrome?" },
  [CHROME_REFUSED_CARD]: { title: "Use MOSS Code's browser instead?", summary: "Use MOSS Code's browser instead?", reason: "You don't let bots and agents use Google Chrome. You can change that in Settings." },
  [CHROME_CONNECT_CARD]: { title: "Let agents work in Chrome behind your windows?", summary: "Let agents work in Chrome behind your windows?", reason: "They get tabs of their own and leave yours alone. It adds OpenSky for Chrome." },
  [CHROME_ADD_CARD]: { title: "Add OpenSky for Chrome", summary: "Add OpenSky for Chrome", reason: "Google Chrome shows its page now. Everything goes on by itself once it is added." },
  [CHROME_PERMISSIONS_CARD]: { title: "Allow MOSS Code to use Google Chrome?", summary: "Allow MOSS Code to use Google Chrome?", reason: "macOS asks you for two permissions first." },
  [CONFIRM_CARD]: {
    title: "A plugin asks",
    source: "Tarot panel · tarot-panel · from the plugin index",
    what: "Post today's spread to your journal?",
    expires: "Waits for your answer",
  },
  [ELICITATION_CARD]: {
    title: "Sign in to Linear",
    source: "MCP server linear (Linear's own)",
    what: "Open this sign-in link in your browser?",
    host: "linear.app",
    command: "https://linear.app/oauth/authorize?client_id=moss&state=7f2c",
  },
  "card-routine": {
    title: "Run a command on Studio",
    summary: "Allow the Nightly backup routine to run this on Studio?",
    preview: "restic backup ~/Projects --exclude node_modules",
    command: "restic backup ~/Projects --exclude node_modules",
    computer: "Studio",
    risk: "Writes to the backup bucket",
    expires: "Denied at 4:32 PM unless you answer",
  },
};

// ---------------------------------------------------------------- questions

export const QUESTION_SINGLE: QuestionItem = question(at(0, 16, 10), {
  questions: [
    {
      question: "Which database should the hub use?",
      options: [
        { label: "Postgres", description: "What production already runs" },
        { label: "SQLite", description: "One file, no server; fine for one environment" },
        { label: "Keep both", description: "SQLite locally, Postgres on the cloud environment" },
      ],
      multiSelect: false,
    },
  ],
});

export const QUESTION_MULTI: QuestionItem = question(at(0, 16, 11), {
  questions: [
    {
      question: "Which environments should run the nightly backup?",
      header: "Computers",
      options: [
        { label: "Studio" },
        { label: "Laptop" },
        { label: "Cloud environment", description: "Always on; costs a little" },
      ],
      multiSelect: true,
    },
    {
      question: "When should it run?",
      header: "Time",
      options: [{ label: "2:00" }, { label: "4:00" }],
      multiSelect: false,
      placeholder: "Or type a time",
    },
  ],
});

export const QUESTION_FREE: QuestionItem = question(at(0, 16, 12), {
  questions: [{ question: "What should I call the new bot?", options: [], multiSelect: false, placeholder: "A name" }],
  expiresAt: at(0, 16, 38),
});

export const QUESTION_PREVIEW: QuestionItem = question(at(0, 16, 13), {
  questions: [
    {
      question: "Which layout for Luna's tab?",
      options: [
        { label: "Stage left", preview: "row\n├─ stage (avatar)   320px\n└─ column\n   ├─ conversation\n   └─ composer" },
        { label: "Stage on top", preview: "column\n├─ stage (avatar)   240px\n├─ conversation\n└─ composer" },
      ],
      multiSelect: false,
    },
  ],
});

export const QUESTION_ANSWERED: QuestionItem = question(at(0, 11, 0), {
  questions: [{ question: "Which database should the hub use?", options: [{ label: "Postgres" }, { label: "SQLite" }], multiSelect: false }],
  state: "answered",
  answers: { "Which database should the hub use?": "Postgres" },
  answeredOn: "iPhone",
});

export const QUESTION_EXPIRED: QuestionItem = question(at(0, 11, 30), {
  questions: [{ question: "Should the routine also email you the report?", options: [{ label: "Yes" }, { label: "No" }], multiSelect: false }],
  state: "expired",
});

// ---------------------------------------------------------------- events: routines, agents, other bots

const REPORT = [
  "Done. The island now draws at the notch on macOS and as a top strip elsewhere.",
  "",
  "**What changed**",
  "",
  "- `plugins/moss/island/client/Island.tsx`: the notch geometry comes from the app",
  "- `plugins/moss/island/client/strip.tsx`: a new top strip for Windows and Linux",
  "- 14 new tests, all passing on the three OSes",
  "",
  "**Left for you**",
  "",
  "- The Wayland fallback still opens a normal window; it needs a live check.",
  "- I didn't touch the Usage tab.",
  "",
  "Transcript and diffs are in the agent's folder.",
  "",
  "One more thing: the strip's height is a setting now, so a theme can move it.",
].join("\n");

export const EVENTS: ConversationItem[] = [
  {
    kind: "routine-result", id: "r-1", at: at(0, 9, 0),
    routine: { id: "morning-brief", name: "Morning brief", computer: "Studio" },
    trigger: "Every weekday at 9:00",
    status: "succeeded",
    summary: "3 meetings today, 12 new emails (2 need you), and the overnight build passed.",
    threadId: "side-1",
    durationMs: 48_000,
  } satisfies RoutineResultItem,
  {
    kind: "routine-result", id: "r-2", at: at(0, 9, 30),
    routine: { id: "inbox-triage", name: "Inbox triage", computer: "Cloud environment" },
    trigger: "Webhook from GitHub",
    status: "failed",
    summary: "The GitHub token expired, so I couldn't read the new issues.",
    threadId: "side-2",
  } satisfies RoutineResultItem,
  user(at(0, 10, 0), "Have OpenCode rebuild the island as a plugin on Studio."),
  bot(at(0, 10, 0), "Started an OpenCode agent on Studio for it. I'll tell you when it reports."),
  {
    kind: "agent-report", id: "ar-1", at: at(0, 10, 20),
    from: { kind: "agent", id: "agent-island", name: "OpenCode", backend: "OpenCode", computer: "Studio" },
    text: "Halfway there: the notch geometry works. Should the strip be 32 or 40 px tall on Windows?",
    folded: true,
  } satisfies AgentReportItem,
  {
    kind: "agent-report", id: "ar-2", at: at(0, 10, 25),
    from: { kind: "bot", id: "luna", name: "Luna" },
    text: "I drew the tarot for today's reading: **The Star**. Pass it on when you talk to them?",
  } satisfies AgentReportItem,
  {
    kind: "agent-report", id: "ar-3", at: at(0, 10, 30),
    from: { kind: "plugin", id: "tarot-panel", name: "Tarot panel" },
    app: { callId: "call-tarot" },
    text: "The user pinned The Star to today's page.",
  } satisfies AgentReportItem,
  {
    kind: "agent-report", id: "ar-4", at: at(0, 10, 31),
    from: { kind: "session", id: "s-design", name: "Design session: the settings pages", nested: true },
    text: "The settings pages are drawn, light and dark.",
  } satisfies AgentReportItem,
  {
    kind: "task-notification", id: "tn-1", at: at(0, 10, 44),
    task: { kind: "agent", agentId: "agent-island", name: "OpenCode", backend: "OpenCode · kimi-k3, high effort", computer: "Studio" },
    status: "completed",
    report: REPORT,
    transcriptPath: "bots/alpha/agents/agent-island.jsonl",
    durationMs: 44 * 60_000,
  } satisfies TaskNotificationItem,
  {
    kind: "task-notification", id: "tn-2", at: at(0, 11, 2),
    task: { kind: "agent", agentId: "agent-lint", name: "Codex", backend: "Codex", computer: "Laptop" },
    status: "stalled",
    report: "Made no progress for 10 minutes, so it was stopped. The last thing it ran was `bun test --watch`.",
    transcriptPath: "bots/alpha/agents/agent-lint.jsonl",
  } satisfies TaskNotificationItem,
  {
    kind: "task-notification", id: "tn-3", at: at(0, 11, 5),
    task: { kind: "command", taskId: "bg-1", command: "bun run build --watch", computer: "Studio", exitCode: 0 },
    status: "completed",
  } satisfies TaskNotificationItem,
  {
    kind: "task-notification", id: "tn-4", at: at(0, 11, 6),
    task: { kind: "command", taskId: "bg-2", command: "pg_dump hub > hub.sql", computer: "Cloud environment", exitCode: 1 },
    status: "failed",
  } satisfies TaskNotificationItem,
];

// ---------------------------------------------------------------- notes

export const NOTES: ConversationItem[] = [
  note(at(-1, 23, 50), "Alpha summarized the conversation up to here", { variant: "divider" }),
  user(at(0, 8, 0), "Morning! Switch to a faster model for today."),
  note(at(0, 8, 0), "Switched to Grok 5, low effort. The next turn uses it."),
  bot(at(0, 8, 0), "Done. I'll be quicker today."),
  note(at(0, 8, 2), "You're on Laptop. Alpha thinks on Studio.", { from: { kind: "core" } }),
  note(at(0, 8, 5), "2 new tools arrived: mcp__figma__Export and mcp__figma__Inspect."),
  note(at(0, 8, 6), "Drew The Star for today's reading.", { from: { kind: "plugin", id: "tarot-panel", name: "Tarot panel" } }),
  note(at(0, 8, 7), "Blocked a write to package-lock.json.", { tone: "warning", from: { kind: "hook", plugin: "lint-guard" } }),
  note(at(0, 8, 9), "The provider stopped answering (HTTP 529). Send another message to try again.", { tone: "error" }),
  // A plugin's divider that copies the core's compaction words: it still says who drew it.
  note(at(0, 8, 10), "Alpha summarized the conversation up to here", {
    variant: "divider",
    from: { kind: "plugin", id: "story-mode", name: "Story mode" },
  }),
];

// ---------------------------------------------------------------- interrupts, devices, status

export const INTERRUPT: ConversationItem[] = [
  user(at(0, 16, 0), "Deploy the hub to production."),
  tool(at(0, 16, 0), { name: "Bash", detail: "bun run build", computer: "Studio", output: "Built in 14.2s" }),
  bot(at(0, 16, 1), "Built. Now running the migrations against production, then I'll", { interrupted: true }),
  tool(at(0, 16, 1), { name: "Bash", detail: "bun run migrate --env production", computer: "Studio", status: "interrupted" }),
  approval(at(0, 16, 1), { cardId: "card-migrate", state: "withdrawn", withdrawnBy: "interrupt" }),
  user(at(0, 16, 2), "Stop, use the staging database first."),
  thinking(at(0, 16, 2), { title: "Switching to staging", live: true }),
];

export const DELIVERY: ConversationItem[] = [
  user(at(0, 16, 4), "Also check the staging logs.", { delivery: { state: "queued" } }),
  user(at(0, 16, 5), "Send the summary to Mira.", { delivery: { state: "not_delivered", why: "its turn failed" } }),
  user(at(0, 16, 6), "Then clean up the old branches.", { delivery: { state: "not_delivered", why: STOPPED_BEFORE_RUN_WHY } }),
];

export const DEVICES: ConversationItem[] = [
  user(at(0, 12, 0), "Remind me what the fix for the login loop was.", { device: IPHONE }),
  bot(at(0, 12, 0), "The refresh token was rotated twice when two devices refreshed together. Now only the refresher refreshes."),
  user(at(0, 12, 3), "And who's the refresher now?", { device: WEB }),
  bot(at(0, 12, 3), "Studio, your main computer."),
  user(at(0, 12, 2), "Also, check the lease logs", { device: LAPTOP, late: true }),
  bot(at(0, 12, 4), "The lease logs are clean: Studio renewed every 30 seconds all night."),
];

export const STATUS_RETRYING: ConversationItem[] = [
  user(at(0, 16, 25), "Draft the release notes."),
  tool(at(0, 16, 25), { name: "Bash", detail: "git log --oneline v1.110.0..HEAD", computer: "Studio", output: "214 commits" }),
];

export const ATTACHMENTS: ConversationItem[] = [
  user(at(0, 13, 0), "Which of these two mockups reads better? [Image #1] [Image #2] Notes are in [File #1].", {
    attachments: [
      { n: 1, kind: "image", name: "island-a.png", path: "home/Studio/Desktop/island-a.png", previewUrl: swatch("#8ccbf0", "#2b5d7d") },
      { n: 2, kind: "image", name: "island-b.png", path: "home/Studio/Desktop/island-b.png", previewUrl: swatch("#f3c4d8", "#7d2b55") },
      { n: 1, kind: "file", name: "notes.md", path: "home/Studio/Desktop/notes.md" },
    ],
  }),
  bot(at(0, 13, 1), "**B** reads better: the darker rim separates the island from the menu bar, and the badge stays legible."),
];

/** A long conversation, for the "Show earlier" and "Jump to latest" story. */
export function longConversation(count = 14): ConversationItem[] {
  const items: ConversationItem[] = [];
  for (let i = 0; i < count; i++) {
    items.push(user(at(0, 8 + Math.floor(i / 2), (i * 7) % 60), `Question ${i + 1}: what about step ${i + 1}?`));
    items.push(bot(at(0, 8 + Math.floor(i / 2), (i * 7 + 1) % 60), `Step ${i + 1} is done. It took a moment because the build cache was cold, but everything passed.`));
  }
  return items;
}

/** A reply showing its files: a picture from its Markdown, then one `send_file` call's files — a card, a gone
 *  file (greyed, not found) and a too-large one. */
/** Files on other environments: to be got, on one that is off, deleted by the person, and one that is here. */
export const FILES_ELSEWHERE: ConversationItem[] = [{
  kind: "files", id: "rf61", at: at(0, 16, 1), seq: 61, caption: "The plan and what it rests on",
  files: [
    { n: 1, name: "garden-plan.pdf", kind: "file", state: "ok", seq: 61 },
    { n: 2, name: "soil-samples.xlsx", kind: "file", state: "ok", seq: 61 },
    { n: 3, name: "first-draft.md", kind: "file", state: "ok", seq: 61 },
    { n: 4, name: "beds.svg", kind: "file", state: "ok", seq: 61 },
    { n: 5, name: "beds.png", kind: "picture", state: "ok", previewUrl: swatch("#9fce8a", "#3c6b46"), seq: 61 },
  ],
}];

export const REPLY_FILES: ConversationItem[] = [
  bot(at(0, 15, 0), "Here's the island as it stands:", {
    seq: 51,
    files: [
      { n: 1, name: "island.png", kind: "picture", state: "ok", previewUrl: swatch("#8ccbf0", "#2b5d7d"), path: "home/Studio/island.png", seq: 51 },
    ],
  }),
  {
    kind: "files", id: "rf52", at: at(0, 15, 1), seq: 52, caption: "and the build, for whoever wants it",
    files: [
      { n: 1, name: "MOSS-1.2.dmg", kind: "file", state: "ok", path: "home/Studio/build/MOSS-1.2.dmg", seq: 52 },
      { n: 2, name: "old-notes.md", kind: "file", state: "missing", path: "home/Studio/old-notes.md", seq: 52 },
      { n: 3, name: "archive.zip", kind: "file", state: "too_large", path: "home/Studio/archive.zip", seq: 52 },
    ],
  },
];

/** A tiny two-tone image as a data URL, standing in for a photo. */
function swatch(a: string, b: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="180" height="120"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="180" height="120" fill="url(#g)"/><rect x="45" y="12" width="90" height="22" rx="11" fill="#111"/></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

// ─── Visual answers: a reply that carries OpenUI Lang (`openui-lang` blocks, client/openui/) ───

/** A program as a fenced block of a reply. */
export const openuiBlock = (program: string) => "```openui-lang\n" + program + "\n```";

/** A reply with buttons, a table and a chart, then a form: what the gallery draws light and dark. */
export const VISUAL_PROGRAM_TRIP = `root = Card([header, table, chart, choose])
header = CardHeader("Three weekends in May", "Forecast and prices for two")
table = Table(["Weekend", "Sun", "Rain", "Price"], [["May 3", "6 h", "10%", 420], ["May 10", "4 h", "35%", 380], ["May 17", "7 h", "5%", 455]])
chart = BarChart(["May 3", "May 10", "May 17"], [Series("Sun (h)", [6, 4, 7]), Series("Rain (%)", [10, 35, 5])], "Sun and rain")
choose = Buttons([Button("Book May 3"), Button("Book May 17"), Button("Show more dates")])`;

export const VISUAL_PROGRAM_FORM = `root = Card([title, form])
title = CardHeader("Your booking")
form = Form("booking", [name, guests, room, extras, nights], Buttons([Button("Book", null, "primary")]))
name = FormControl("Name", Input("name", "Your name"))
guests = FormControl("Guests", Select("guests", [Option("1", "One"), Option("2", "Two"), Option("3", "Three")], "How many?"))
room = FormControl("Room", RadioGroup("room", [Option("sea", "Sea view"), Option("garden", "Garden")]))
extras = FormControl("Extras", CheckBoxGroup("extras", [Option("bfast", "Breakfast"), Option("park", "Parking")]))
nights = FormControl("Nights", Slider("nights", 1, 7, 1))`;

export const VISUAL_PROGRAM_TIP = `$bill = 84
$tip = 15
root = Card([bill, tip, total, trend])
bill = FormControl("Bill", Input("bill", "0", "number", $bill))
tip = FormControl("Tip %", Slider("tip", 0, 30, 1, $tip))
total = Stat("Each of two pays", @Round($bill * (1 + $tip / 100) / 2, 2))
trend = LineChart(["Mon", "Tue", "Wed", "Thu", "Fri"], [Series("Lunch", [12, 14, 11, 16, 15]), Series("Dinner", [28, 31, 25, 36, 40])], "This week")`;

/** A wide table (eight columns) over a line chart: what MOSS Code's reading column lets a card spread across. */
export const VISUAL_PROGRAM_WIDE = `root = Card([header, table, chart])
header = CardHeader("Coast weekends, spring and early summer", "Sun, rain, wind, water and price for two")
table = Table(["Weekend", "Sun (h)", "Rain", "Wind (km/h)", "Sea (C)", "Hotel", "Train", "Total"], [["May 3", 6, "10%", 14, 13, 280, 140, 420], ["May 10", 4, "35%", 22, 13, 250, 130, 380], ["May 17", 7, "5%", 11, 14, 310, 145, 455], ["May 24", 5, "20%", 18, 15, 300, 140, 440], ["May 31", 8, "0%", 9, 16, 340, 150, 490], ["Jun 7", 7, "10%", 12, 17, 360, 150, 510]])
chart = LineChart(["May 3", "May 10", "May 17", "May 24", "May 31", "Jun 7"], [Series("Sun (h)", [6, 4, 7, 5, 8, 7]), Series("Wind (km/h)", [14, 22, 11, 18, 9, 12])], "Sun and wind by weekend")`;

/** The trip card alone, as one reply (the colours story draws it for three bots). */
export const VISUAL_TRIP_ONLY: ConversationItem[] = [
  user(at(0, 10, 2), "Which weekend in May is best for the coast?"),
  bot(at(0, 10, 3), ["Here are the three May weekends side by side:", "", openuiBlock(VISUAL_PROGRAM_TRIP)].join("\n")),
];

/** A line chart of three series, left to the bot's own colours (the first is the bot's, the rest follow in a fixed order). */
export const VISUAL_PROGRAM_LINES = `root = Card([header, chart])
header = CardHeader("Steps this week", "Three people, one week")
chart = LineChart(["Mon", "Tue", "Wed", "Thu", "Fri"], [Series("Ana", [4200, 6100, 5300, 7000, 6400]), Series("Ben", [3100, 3600, 4800, 4400, 5200]), Series("Caro", [2500, 2900, 3300, 3000, 3900])], "Steps")`;

/** The same chart where the agent picked each series' colour (its names carry meaning here: who is who). */
export const VISUAL_PROGRAM_LINES_PICKED = `root = Card([header, chart, total, pick])
header = CardHeader("Steps this week", "Colours picked by the agent")
chart = LineChart(["Mon", "Tue", "Wed", "Thu", "Fri"], [Series("Ana", [4200, 6100, 5300, 7000, 6400], "ember"), Series("Ben", [3100, 3600, 4800, 4400, 5200], "violet"), Series("Caro", [2500, 2900, 3300, 3000, 3900], "lagoon")], "Steps")
total = Stat("Best day", 7000, "ember")
pick = Buttons([Button("Show Ben", null, "primary", "violet"), Button("Show Caro", null, "secondary", "lagoon")])`;

export const VISUAL_LINES_PICKED: ConversationItem[] = [
  user(at(0, 10, 8), "How did the three of us walk this week? Give each of us a colour."),
  bot(at(0, 10, 9), ["Ana is orange, Ben violet and Caro teal:", "", openuiBlock(VISUAL_PROGRAM_LINES_PICKED)].join("\n")),
];

export const VISUAL_LINES: ConversationItem[] = [
  user(at(0, 10, 8), "How did the three of us walk this week?"),
  bot(at(0, 10, 9), ["Ana walked the most, Caro the least:", "", openuiBlock(VISUAL_PROGRAM_LINES)].join("\n")),
];

/** A card with inline Markdown in its texts: bold, italic, code and a link. */
export const VISUAL_PROGRAM_TEXT = `root = Card([header, text, note, rows])
header = CardHeader("Release notes", "Version 2.4")
text = TextContent("Fixed **three crashes**, made *search* faster and renamed the \`--fast\` flag. Read the [changelog](https://example.com/changelog) for the rest.")
note = Callout("**Heads up**", "Run \`moss update\` once, then restart.", "warning")
rows = List([ListItem("**Search** is faster", "now under *50 ms* on a cold start"), ListItem("A [new theme](https://example.com/themes)", "set in \`Settings\`")])`;

export const VISUAL_TEXT: ConversationItem[] = [
  user(at(0, 10, 11), "What changed in 2.4?"),
  bot(at(0, 10, 12), ["Here is what changed:", "", openuiBlock(VISUAL_PROGRAM_TEXT)].join("\n")),
];

export const VISUAL: ConversationItem[] = [
  user(at(0, 10, 2), "Which weekend in May is best for the coast? Then help me book it."),
  bot(at(0, 10, 3), ["Here are the three May weekends side by side:", "", openuiBlock(VISUAL_PROGRAM_TRIP), "", "May 17 has the most sun and the least rain. When you've picked, fill this in:", "", openuiBlock(VISUAL_PROGRAM_FORM)].join("\n")),
  user(at(0, 10, 5), "And split the dinner bill?"),
  bot(at(0, 10, 6), ["Move the tip and it adds up as you go:", "", openuiBlock(VISUAL_PROGRAM_TIP)].join("\n")),
];

export const VISUAL_WIDE: ConversationItem[] = [
  user(at(0, 10, 8), "Put every weekend side by side, with the wind and the sea."),
  bot(at(0, 10, 9), ["All six weekends, with what each costs for two:", "", openuiBlock(VISUAL_PROGRAM_WIDE)].join("\n")),
];

/** The same reply caught mid-stream: the table done, the chart's statement cut off. */
export const VISUAL_STREAMING: ConversationItem[] = [
  user(at(0, 10, 2), "Which weekend in May is best for the coast?"),
  bot(at(0, 10, 3), "Here are the three May weekends side by side:\n\n" + "```openui-lang\n" + VISUAL_PROGRAM_TRIP.slice(0, VISUAL_PROGRAM_TRIP.indexOf("[6, 4")), { streaming: true }),
];

/** A block that names a component the library hasn't: shown as the code it is, the reply intact. */
export const VISUAL_FALLBACK: ConversationItem[] = [
  user(at(0, 10, 2), "Show me a map of the coast."),
  bot(at(0, 10, 3), ["I can't draw a map here, so here is the program as written:", "", openuiBlock(`root = Card([map])\nmap = CoastMap("Brittany", 12)`), "", "The towns, north to south: Saint-Malo, Dinard, Erquy."].join("\n")),
];

// Both gallery appearances use these same live programs, including bound selections.
export const REPLY_REPORT = `root = Card([title, summary, note, Separator(), forecast, rows, prices])
title = CardHeader("A weekend on the coast", "Friday to Sunday · two guests")
summary = Stack([Stat("Stay", "€320"), Stat("Train", "€84"), Stat("Total", "€404")], "row")
note = TextContent("The **morning train** leaves time for lunch. [Timetable](https://example.org)")
forecast = Callout("Pack a jacket", "The wind picks up on Sunday.", "info")
rows = List([ListItem("Harbour walk", "Friday · 4 pm"), ListItem("See the island route", "Saturday · 10 am", @ToAssistant("Island route"))])
prices = Table(["Room", "Nights", "Total"], [["Garden", 2, 320], ["Sea view", 2, 380]])`;

export const REPLY_CHARTS = `root = Card([sun, wind])
sun = BarChart(["Fri", "Sat", "Sun"], [Series("Sunshine", [6, 9, 5])], "Hours of sun")
wind = LineChart(["Fri", "Sat", "Sun"], [Series("Wind", [12, 16, 24])], "Wind speed (km/h)")`;

export const REPLY_CHOICES = `$room = "garden"
$extras = ["breakfast"]
$nights = 2
$guests = "two"
root = Card([CardHeader("Plan your stay"), request])
request = Form("Stay", [name, guests, room, extras, nights, notes], Buttons([Button("Update plan", null, "primary"), Button("Show alternatives", null, "secondary")]))
name = FormControl("Name", Input("name", "Guest name"))
guests = FormControl("Guests", Select("guests", [Option("one", "One"), Option("two", "Two")], "Guests", $guests))
room = FormControl("Room", RadioGroup("room", [Option("sea", "Sea view"), Option("garden", "Garden")], $room))
extras = FormControl("Extras", CheckBoxGroup("extras", [Option("breakfast", "Breakfast"), Option("bike", "Bike hire")], $extras))
nights = FormControl("Nights", Slider("nights", 1, 5, 1, $nights))
notes = FormControl("Notes", TextArea("notes", "Any special requests?"), "Optional")`;

/** The words of the request that waits in a session not on show; apart from the others, which the conversation's own stories hold. */
export const WAITING_CARDS: Record<string, SealedCardData> = {
  [WAITING_CARD]: {
    title: "Run a command on Studio",
    summary: "Allow this coding session to run this on Studio?",
    step: "Add a checker for the project's Markdown",
    command: "bun add --dev markdown-lint",
    preview: "bun add --dev markdown-lint",
    always: "Always: this session may run exactly this command on Studio, in any folder",
  },
};

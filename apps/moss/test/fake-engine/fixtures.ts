// What the fake engine holds: eight bots in eight moods, their conversations (one with a file and a card in it), two
// cards (one for the bot on screen, one for another, which the router puts in the strip), routines, a live picture,
// plugins with tools, and Settings' data. Made-up data for the tests and the renders only; nothing here is a real
// person's, and the real engine never sees it.
import type { MossApprovalRequest } from "../../../../packages/core/src/approvals/broker";
import { cardSay } from "../../../../packages/core/src/approvals/card-words";
import { editCard } from "../../../../packages/core/src/bots/edit-bot";
import { settingsTools } from "../../../../packages/core/src/settings-list/bot-tools";
import { partCard } from "../../../../packages/core/src/plugin-host/part-connect";
import { setUpCardOf } from "../../../../packages/core/src/plugin-host/set-up-cards";
import { setUpList } from "../../../../packages/core/src/registry/connector-list";
import { connectCard } from "../../../../packages/core/src/registry/ok-cards";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_BOT_FACE } from "../../../../packages/core/src/bots/default-bot";
import { noInternetCard } from "../../../../packages/core/src/local-model/card";
import { retentionCard } from "../../../../packages/core/src/model-retention";
import { MOSS_LOCAL_MODEL } from "../../../../packages/core/src/local-model/model";
import { cardHashInput, type ActivityState, type BotFace, type Card, type RoutineView } from "@waifucave/moss-protocol";

export interface FixtureBot {
  name: string;
  model?: string;
  /** The bot's own effort (`bots.create`'s); none: the model's default. */
  effort?: string;
  instructions?: string;
  mood: ActivityState;
  tool?: string;
  face?: BotFace;
  unread?: boolean;
  /** Minutes ago of the last line. */
  ago: number;
  /** The conversation, oldest first: [who, text, files?]. */
  talk: [who: "user" | "bot", text: string, files?: string[]][];
}

export const BOTS: readonly FixtureBot[] = [
  {
    name: "Juniper", mood: "working", tool: "mcp__moss__Browser", ago: 1, model: "anthropic/claude-sonnet",
    instructions: "You plan trips. Book nothing without asking, keep receipts in the Travel folder, prefer window seats.", talk: [
      ["user", "Can you find me a flight to Lisbon for the 12th? Morning, window seat, under $350."],
      ["bot", "On it. I'll check three airlines and come back with the best two."],
      ["user", "Use my travel notes for the seat and the bag.", ["Travel notes.pdf"]],
      ["bot", "Got them: aisle is out, one checked bag. The 8:05 nonstop is $312.40 with a window seat. I've filled in the booking form; it needs your OK to submit."],
    ],
  },
  { name: "Kite", mood: "asking", unread: true, ago: 3, model: "openai/gpt-5.4-mini", instructions: "You keep the project tidy.", talk: [["user", "Clean up the old build folders in the project."], ["bot", "Two folders are 4.2 GB together. I'd like to delete them; can I go ahead?"]] },
  { name: "Maple", mood: "thinking", ago: 9, talk: [["user", "Plan the week's meals around what's in the fridge."], ["bot", "Thinking through the list you gave me…"]] },
  { name: "Cobalt", mood: "stuck", ago: 22, talk: [["user", "Sync the photos to the backup drive."], ["bot", "The backup drive isn't mounted, so I can't go on. Plug it in and I'll pick up where I stopped."]] },
  { name: "Fern", mood: "done", unread: true, ago: 41, talk: [["user", "Summarise the meeting notes from this morning."], ["bot", "Done: the summary is in your Notes folder, with the three action items at the top."]] },
  { name: "Brook", mood: "listening", ago: 68, talk: [["bot", "I'm listening. What should we work on?"]] },
  { name: "Ada", mood: "idle", ago: 60 * 5, face: { shape: "cup", color: "violet" }, talk: [["user", "Thanks for the reading list!"], ["bot", "Anytime. I'll add new papers as they come out."]] },
  { name: "Onyx", mood: "asleep", ago: 60 * 26, talk: [["bot", "Paused until Monday, as you asked."]] },
];

/** The bots of the iPhone's own picture (SampleData.swift, its side panel), so the strip can be laid beside it: two wait for the
 *  person, three are unread, one sleeps, and there are more than a window shows. */
export const STRIP_BOTS: readonly FixtureBot[] = [
  { name: "Luna", mood: "thinking", ago: 1, model: "anthropic/claude-sonnet", face: { shape: "bowl", color: "orchid" }, talk: [
    ["user", "Can you go through this week's receipts?"],
    ["bot", "## This week's receipts\n\nI sorted **14** receipts and found *two* that need you:\n\n- The hotel invoice has no date\n- A parking receipt is unreadable\n\n1. Send me a new photo\n2. Or tell me the date\n\n> Totals are in `receipts.csv`."],
  ] },
  { name: "Juniper", mood: "idle", ago: 4, face: { shape: "tile", color: "ink" }, talk: [["bot", "Three flights leave before noon. The 8:05 has a window seat."]] },
  { name: "Tansy", mood: "working", tool: "Read", ago: 9, face: { shape: "bowl", color: "iris" }, talk: [["bot", "Booked the table for four."]] },
  { name: "Alpha", mood: "asking", unread: true, ago: 14, face: { shape: "drop", color: "coral" }, talk: [["bot", "The deploy finished. May I remove the two old builds?"]] },
  { name: "Ember", mood: "done", unread: true, ago: 38, face: { shape: "bowl", color: "violet" }, talk: [["bot", "Outreach drafts are ready for you to read."]] },
  { name: "Pip", mood: "asking", unread: true, ago: 52, face: { shape: "drop", color: "sky" }, talk: [["bot", "Your 3 pm clashes with the dentist. Which one should move?"]] },
  { name: "Fig", mood: "idle", ago: 60 * 3, face: { shape: "loaf", color: "mint" }, talk: [["user", "Thanks, that is the one I wanted."]] },
  { name: "Wren", mood: "idle", ago: 60 * 5, face: { shape: "cup", color: "sky" }, talk: [["bot", "The weekly numbers are in the sheet."]] },
  { name: "Briar, who keeps the weekend errands and the paperwork", mood: "idle", ago: 60 * 26, face: { shape: "cup", color: "iris" }, talk: [["bot", "Nothing new in the inbox since Friday."]] },
  { name: "Marlow", mood: "asleep", ago: 60 * 50, face: { shape: "gem", color: "gold" }, talk: [["bot", "I will pick this up when Studio is on."]] },
  { name: "Sorrel", mood: "stuck", ago: 60 * 70, face: { shape: "peak", color: "lagoon" }, talk: [["bot", "The backup drive isn't plugged in, so I stopped here."]] },
  { name: "Moss", mood: "idle", ago: 60 * 90, face: { shape: "ball", color: "lime" }, talk: [["bot", "All quiet."]] },
];

export function botId(name: string): string {
  return name.toLowerCase();
}

/** The next time it is `hour`:`minute` on a day `days` allows (0 Sunday), after `now`; at least an hour away, since in the minute before it a routine's time reads "now". */
function nextAt(now: number, hour: number, minute: number, days: readonly number[] = [0, 1, 2, 3, 4, 5, 6]): number {
  const d = new Date(now);
  d.setHours(hour, minute, 0, 0);
  while (d.getTime() <= now + 3_600_000 || !days.includes(d.getDay())) d.setDate(d.getDate() + 1);
  return d.getTime();
}

export function routinesOf(bot: string, now: number): RoutineView[] {
  const base = { bot, computer: "Studio", level: "ask-risky" };
  const file = (n: string) => `home/Studio/.moss/routines/${bot}/${n}.md`;
  if (bot === "juniper") {
    return [
      { ...base, id: `${bot}-prices`, name: "Watch flight prices", file: file("prices"), triggers: [{ type: "schedule", summary: "Every day at 7:00" }], state: "active", made: { by: "conversation", at: now - 9 * 86_400_000 }, nextRunAt: nextAt(now, 7, 0) },
      { ...base, id: `${bot}-inbox`, name: "Sort the travel inbox", file: file("inbox"), triggers: [{ type: "schedule", summary: "Weekdays at 9:00" }], state: "active", nextRunAt: nextAt(now, 9, 0, [1, 2, 3, 4, 5]) },
      { ...base, id: `${bot}-visa`, name: "Visa paperwork reminders", file: file("visa"), triggers: [{ type: "schedule", summary: "Mondays at 8:30" }], state: "paused" },
      { ...base, id: `${bot}-passport`, name: "Pick up the passport", file: file("passport"), triggers: [{ type: "schedule", summary: `at ${new Date(nextAt(now, 16, 0)).toISOString()}` }], state: "active", once: true, thread: "main", nextRunAt: nextAt(now, 16, 0) },
      { ...base, id: `${bot}-ferry`, name: "Ferry to Barreiro", file: file("ferry"), triggers: [{ type: "schedule", summary: "every 12h" }], state: "active", chat: true, thread: "fork", lately: { runs: 9, brought: 2 }, made: { by: "itself", at: now - 6 * 86_400_000 }, nextRunAt: nextAt(now, 19, 0) },
    ];
  }
  if (bot === "fern") return [{ ...base, id: `${bot}-notes`, name: "Meeting notes digest", file: file("notes"), triggers: [{ type: "schedule", summary: "30 12 * * 1-5" }], state: "active", thread: "new", zone: "America/New_York" },
    // One that was to run while the environment slept: listed until its bot was told.
    { ...base, id: `${bot}-birthday`, name: "Remind them of the birthday", file: file("birthday"), triggers: [{ type: "schedule", summary: `at ${new Date(nextAt(now, 9, 0) - 86_400_000).toISOString()}` }], state: "paused", once: true, thread: "main", pausedWhy: "It didn't run: its environment was asleep. Its bot is told as soon as it can work." }];
  return [];
}

/** Each bot's memory folder, as `memory.list` and `memory.read` serve it. */
export const MEMORY: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  juniper: {
    "MEMORY.md": "# Juniper's memory\n\n- [Trips](trips.md): where Sam is going this year.\n<b>not markup</b>\n",
    "trips.md": "Lisbon in March. Kyoto in October.\n",
  },
};

export function sealedCard(c: Omit<Card, "hash">): Card {
  return { ...c, hash: createHash("sha256").update(cardHashInput(c)).digest("hex") } as Card;
}

/** The one card with no internet, as the engine makes it, in Juniper's conversation. */
export function noInternetCardAt(now: number): Card {
  const { kind, change, fields, options } = noInternetCard("bot:juniper", "juniper", MOSS_LOCAL_MODEL.displayName);
  return sealedCard({ id: "card_no_internet", kind, ...(change === undefined ? {} : { change, subject: change }), computer: null, session: "bot:juniper", bot: "juniper", origin: "user", issuedAt: now, expiresAt: null, fields, options: options! });
}

/** Claude Opus 5.6 refused for want of data retention, as the engine makes the card, in Juniper's conversation. */
export function retentionCardAt(now: number): Card {
  const { kind, change, fields, options } = retentionCard("bot:juniper", "juniper", "Claude Opus 5.6", "Claude Opus 5.5");
  return sealedCard({ id: "card_retention", kind, ...(change === undefined ? {} : { change, subject: change }), computer: null, session: "bot:juniper", bot: "juniper", origin: "user", issuedAt: now, expiresAt: null, fields, options: options! });
}

/** The app-access scenes' cards: whether a bot may use an app (one with its icon, one that can run commands), and the mouse and keyboard. */
export function appCardsAt(now: number): Card[] {
  const ask = (bot: string, row: string, title: string, over: Record<string, unknown> = {}, note?: string): Card => sealedCard({
    id: `card_${bot}_app`, kind: "tool", access: "app", accessRow: row, computer: "Studio", session: `bot:${bot}`, bot, origin: "user", issuedAt: now - 30_000, expiresAt: null,
    fields: { title: { type: "text", text: title }, computer: { type: "text", text: "Studio" }, ...(note === undefined ? {} : { reason: { type: "text", text: note } }) },
    options: [
      { id: "always", kind: "approve", label: "Always allow" }, { id: "session", kind: "approve", label: "Allow until MOSS restarts", more: true },
      { id: "once", kind: "approve", label: "Allow once", more: true }, { id: "refuse", kind: "deny", label: "Refuse", more: true },
    ],
    say: { ask: title, labels: { title: "Request", computer: "Environment", ...(note === undefined ? {} : { reason: "Good to know" }) }, always: "Always allow counts for all bots and agents.", said: ["computer", "title"] },
    ...over,
  } as Omit<Card, "hash">);
  return [
    ask("juniper", "opensky:com.example.notebook", "Allow Juniper to use Notebook?"),
    ask("kite", "opensky:com.example.shell", "Allow Kite to use Shell?", {}, "This app can run commands."),
    ask("cobalt", "opensky:foreground", "Allow Cobalt to use your mouse and keyboard?", { access: "foreground" }),
  ];
}

/** A question of macOS that a bot needs answered (engine: approvals/question-card.ts): asked, asked again right after "Always allow" for its own answer,
 *  where macOS took no press from a program, and asked for by a routine's run. */
export function questionCardsAt(now: number): Card[] {
  const card = (bot: string, name: string, state: "asks" | "given" | "stays" | "routine"): Card => {
    const title = state === "stays" ? "Press it at the Mac" : "Answer macOS on Studio?";
    return sealedCard({
      id: `card_${bot}_macos`, kind: "tool", access: "foreground", accessRow: "opensky:system-question", computer: "Studio", session: `bot:${bot}`, bot, origin: "user", issuedAt: now - 30_000, expiresAt: null,
      fields: { ...(state === "stays" ? {} : { reason: { type: "text", text: state === "routine" ? `${name} · Look after the game: “The game doesn't open without it.”` : `${name}: “I need it to run the tests you asked for.”` } }), detail: { type: "text", text: "macOS: “claude” is an app downloaded from the Internet. Are you sure you want to open it?" }, title: { type: "text", text: title }, computer: { type: "text", text: "Studio" } },
      options: state === "stays" ? [{ id: "ok", kind: "deny", label: "OK" }] : [{ id: "b0", kind: "approve", label: "Cancel" }, { id: "b1", kind: "approve", label: "Open" }, ...(state === "given" ? [] : [{ id: "always", kind: "approve", label: "Always allow" }]), { id: "no", kind: "deny", label: "Not now" }],
      say: { ask: title, labels: { title: "Request", computer: "Environment", reason: "Why", detail: "macOS asks" }, said: ["computer", "title"], title, acts: ["detail", "reason"],
        ...(state === "asks" ? { always: `Always allow counts for ${name} on Studio. MOSS can then open programs and give them access to this Mac without asking you.` } : {}),
        line: state === "stays" ? "macOS wants this pressed at the Mac itself. The question is still on Studio's screen." : state === "given" ? `${name} may answer macOS on Studio from now on. Choose the answer to this question yourself.` : `${name} wants the answer “Open”.` },
    } as Omit<Card, "hash">);
  };
  return [card("juniper", "Juniper", "asks"), card("kite", "Kite", "given"), card("cobalt", "Cobalt", "stays"), card("fern", "Fern", "routine")];
}

/** A locked Mac that three bots need (engine: approvals/unlock-card.ts): asked for the first time, with a password kept already, back after the kept one no longer fits, and for a routine's run. */
export const UNLOCK_KEPT = "card_kite_unlock";
export function unlockCardsAt(now: number): Card[] {
  const card = (bot: string, name: string, note?: string): Card => sealedCard({
    id: `card_${bot}_unlock`, kind: "tool", access: "foreground", accessRow: "opensky:unlock-screen", computer: "Studio", session: `bot:${bot}`, bot, origin: "user", issuedAt: now - 30_000, expiresAt: null,
    fields: { ...(note === undefined ? {} : { reason: { type: "text", text: note } }), title: { type: "text", text: "Unlock Delta?" }, computer: { type: "text", text: "Studio" } },
    options: [{ id: "unlock", kind: "approve", label: "Unlock once" }, { id: "always", kind: "approve", label: "Always allow" }, { id: "no", kind: "deny", label: "Not now" }],
    say: { ask: "Unlock Delta?", labels: { title: "Request", computer: "Environment" }, always: `Always allow counts for ${name} on Delta.`, said: ["computer", "title"], title: "Unlock Delta?", acts: ["reason"],
      line: `${name} needs Delta's screen, and it is locked. MOSS types your password and locks Delta again when ${name} is done.` },
  } as Omit<Card, "hash">);
  return [card("juniper", "Juniper"), card("kite", "Kite"), card("cobalt", "Cobalt", "The password kept on Delta is no longer right. Nothing was typed. Enter it again."), card("fern", "Fern", "Fern · Look after the game")];
}

/** What a bot proposes to connect: two of the person's own apps on a Mac and a service with a sign-in, as the engine words and seals them. */
export function connectCardsAt(now: number): Card[] {
  const by = (bot: string, name: string, why: string) => ({ by: `The bot ${name}`, why, session: `bot:${bot}`, bot });
  const card = (bot: string, r: MossApprovalRequest): Card => sealedCard({
    id: `card_${bot}_connect`, kind: "plugin-ok", access: r.access!.kind, accessRow: r.access!.row, computer: r.computers[0] ?? null, session: `bot:${bot}`, bot, origin: "user", issuedAt: now - 30_000, expiresAt: null,
    fields: r.fields, options: r.options!,
    say: cardSay({ card: { kind: "plugin-ok", fields: r.fields, options: r.options! }, effect: r.effect, bot, name: `${bot[0]!.toUpperCase()}${bot.slice(1)}`, computers: r.computers, words: { ...r.words, ask: r.access!.title! } }),
  } as Omit<Card, "hash">);
  return [
    card("juniper", partCard("moss/mac-calendar", "Studio", by("juniper", "Juniper", "To find an evening when you are free."))),
    card("kite", partCard("moss/mac-message-history", "Studio", by("kite", "Kite", "To see what Lin wrote about Friday."))),
    card("cobalt", connectCard({ row: "connector:linear", name: "Linear", does: "connect Linear, so all your bots and sessions can use it", before: "You sign in at Linear next.", more: "Finds, writes and updates your Linear issues, projects and comments." }, by("cobalt", "Cobalt", "To read the issue you named."), undefined, "Studio")),
    card("maple", setUpCardOf(setUpServices(false).find((p) => p.id === "google")!, "Studio", by("maple", "Maple", "To read your calendar for tomorrow."))),
    card("fern", setUpCardOf(setUpServices(false).find((p) => p.id === "canva")!, "Studio", by("fern", "Fern", "To put the invitation into your designs."))),
    card("onyx", setUpCardOf(setUpServices(false).find((p) => p.id === "github")!, "Studio", by("onyx", "Onyx", "To look at the issue you named."))),
  ];
}

/** The services a person sets up by hand, as `plugin.connector.list` gives them; `google`: Google is on. */
export const setUpServices = (google: boolean) => setUpList(["google", "slack", "github", "canva"].map((id) => ({ id: `moss/${id}`, state: google && id === "google" ? "running" as const : "off" as const, enabled: google && id === "google" })));

const madeByEngine = () => JSON.parse(readFileSync(join(import.meta.dir, "../../../../packages/core/test/approvals/engine-cards.json"), "utf8")) as { engine: { card: Card }[] };
/** A start with a model the bot chose and a saved key it uses, as the engine made it, asked by Juniper. */
export function startModelCard(now: number): Card {
  const { hash: _, ...card } = madeByEngine().engine.map((e) => e.card).find((c) => c.fields.command?.type === "code" && c.fields.command.code === "acme/nova-ember-2" && c.fields.host === undefined)!;
  const byJuniper = JSON.parse(JSON.stringify(card).replaceAll("Cook ", "Juniper ")) as Omit<Card, "hash">;
  return sealedCard({ ...byJuniper, id: "card_start_model", issuedAt: now - 30_000, session: "bot:juniper", bot: "juniper", ownedBy: undefined } as Omit<Card, "hash">);
}

/** A card that says who wanted a change, as the engine made it (packages/core/test/approvals/engine-cards.json): MOSS's own for a setting, in
 *  Juniper's conversation, and the engine's for a plugin nobody has said yes to yet. */
export function wantedCard(now: number, which: "wanted" | "wanted-plugin"): Card {
  const made = madeByEngine();
  const kind = which === "wanted" ? "change" : "plugin-ok";
  const { hash: _, ...card } = made.engine.map((e) => e.card).find((c) => c.kind === kind && c.fields.reason?.type === "rows" && (kind === "plugin-ok" || c.bot !== undefined))!;
  return sealedCard({ ...card, id: `card_${which}`, issuedAt: now - 30_000, ...(which === "wanted" ? { session: "bot:juniper", bot: "juniper", ownedBy: undefined } : {}) } as Omit<Card, "hash">);
}

/** A plugin the person added in a terminal, as the engine's own card asks it: no bot, no session. */
export function addedPluginCard(now: number): Card {
  const { hash: _, ...card } = madeByEngine().engine.map((e) => e.card).find((c) => c.kind === "plugin-ok" && c.pluginId === "deck")!;
  return sealedCard({ ...card, id: "card_added_plugin", issuedAt: now - 5_000 } as Omit<Card, "hash">);
}

/** Two of the person's own at once: a service they connect, and then the plugin. */
export function addedTwoCards(now: number): Card[] {
  const { hash: _, ...card } = madeByEngine().engine.map((e) => e.card).find((c) => c.fields.title?.type === "text" && c.fields.title.text === "Connect Linear?")!;
  return [sealedCard({ ...card, id: "card_added_first", origin: "user", bot: undefined, session: undefined, issuedAt: now - 60_000 } as Omit<Card, "hash">), addedPluginCard(now)];
}

/** Another bot changed in one call, its look and its instructions, as the engine's own card asks it in Juniper's conversation. */
export function editBotCard(now: number): Card {
  const { hash: _, ...card } = madeByEngine().engine.map((e) => e.card).find((c) => c.fields.title?.type === "text" && c.fields.title.text === "Change another bot?")!;
  return sealedCard({ ...card, id: "card_edit_bot", issuedAt: now - 30_000, session: "bot:juniper", bot: "juniper", ownedBy: undefined, fields: { ...card.fields, source: { type: "code", code: "juniper" } } } as Omit<Card, "hash">);
}

/** The card the engine's own settings tool asks before it sets one of these rows, as Juniper's call raises it. */
async function askedBySettings(id: string, value: string | boolean): Promise<MossApprovalRequest> {
  let asked: MossApprovalRequest | undefined;
  const row = { apps: ["moss"], change: "yes", asOf: 1 } as const;
  const entries = [{ ...row, id: "browser.proxyAddress", section: "opensky", title: "Your proxy's address", kind: "text", value: "" }, { ...row, id: "bot:kite.lan", section: "bot:kite", title: "Kite: local network", kind: "toggle", value: false }];
  const set = settingsTools({
    list: { list: async () => [{ computer: "Studio", device: "a".repeat(32), self: true, online: true, entries }] }, request: async (r: MossApprovalRequest) => { asked = r; return false; },
    origin: () => "user", session: "bot:juniper", bot: "juniper", home: "/nowhere", granted: () => true, routines: () => undefined, step: async () => ({}), dispatch: async () => ({}),
  } as never).find((t) => t.name === "SettingsSet")!;
  await set.run({ id, value });
  if (asked === undefined) throw new Error(`the settings tool asked nothing for ${id}`);
  return asked;
}
const NETWORK_CARDS = {
  proxy: await askedBySettings("browser.proxyAddress", "http://192.168.1.5:3128"),
  "bot-lan": await askedBySettings("bot:kite.lan", true),
  "bot-lan-edit": { computers: [], effect: "other", ...editCard({ editor: "juniper", target: { id: "kite", name: "Kite" }, byRule: false, instructions: undefined, lines: [{ label: "Local network", was: "Off", now: "On" }] }) } as unknown as MossApprovalRequest,
};
/** What widens what bots' pages reach, asked in Juniper's conversation with the engine's own requesters: the built-in browser's proxy, and another
 *  bot's local network, from the settings tool and from `EditBot`. */
export function networkCard(now: number, which: keyof typeof NETWORK_CARDS): Card {
  const r = NETWORK_CARDS[which];
  return sealedCard({
    id: `card_juniper_${which}`, kind: "change", change: "core-setting", computer: null, session: "bot:juniper", bot: "juniper", origin: "user", issuedAt: now - 30_000, expiresAt: null, fields: r.fields, options: r.options!,
    say: cardSay({ card: { kind: "change", fields: r.fields, options: r.options! }, effect: r.effect, bot: "juniper", name: "Juniper", computers: [], words: r.words! }),
  } as Omit<Card, "hash">);
}

/** A command a coding agent of Juniper's asks to run, in the shape the engine gives such a card (agents/manager.ts `cardFields`). */
export function agentCard(now: number): Card {
  return sealedCard({
    id: "card_juniper_agent", kind: "agent-permission", computer: "Studio", session: "coding_garden", bot: "juniper", origin: "bot", issuedAt: now - 30_000, expiresAt: null,
    fields: {
      title: { type: "text", text: "Run a command?" },
      what: { type: "text", text: "Bash" },
      command: { type: "code", code: "pnpm install --frozen-lockfile" },
      computer: { type: "text", text: "Studio" },
      source: { type: "rows", rows: [
        { label: "Agent", value: "codex" }, { label: "Started by", value: "juniper" }, { label: "Folder", value: "home/Studio/projects/garden-planner" },
        { label: "The agent's title", value: "pnpm install --frozen-lockfile" }, { label: "Its session's title", value: "Fix the garden planner's build", name: true },
      ] },
      reason: { type: "text", text: "This agent was started by a bot (named below); the agent is asking, not the bot itself." },
    },
    options: [{ id: "approve", kind: "approve", label: "Allow once" }, { id: "deny", kind: "deny", label: "Deny" }],
  } as unknown as Omit<Card, "hash">);
}

const START_TASK = "Write a short, fun file called hello_kitchen.md in the current folder containing a 5-line poem about cooking pasta, then reply with one sentence confirming it's done and which model you are.";
/** Juniper's one card in the pictures of cards (`CardSet`): starting a coding agent, in the engine's words (`start`) and as an engine from
 *  before the words sent it (`start-old`), and a card of things no build has heard of (`invented`). */
export function askingCard(now: number, which: "start" | "start-old" | "invented"): Card {
  const base = { computer: "Beta", session: "bot:juniper", bot: "juniper", origin: "user" as const, issuedAt: now - 30_000, expiresAt: null };
  if (which === "invented") {
    return sealedCard({
      ...base, id: "card_juniper_invented", kind: "moon-landing",
      fields: {
        title: { type: "text", text: "Book the picnic?" },
        spot: { type: "place", name: "The meadow by the lake", seats: { adults: 4, children: 2 } },
        menu: ["Tomato focaccia", "Lemon pasta salad", "Peaches"],
        weather: { type: "forecast", rain: false, high: 24.5 },
        sketch: { type: "picture", mime: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAGAAAAAoCAIAAACO8WhuAAAAjUlEQVR42u3Xuw2DQBBF0VeiC7Eoi5gyHLoSh8SkjhAYs9rPkW4FJ5k3md8f7RQEgAAButj6enwHaE/nrFEG1DlllDF1jhsBAgQIECBXzA6ypP1iAgSoZqDnMt1dM0AFLOpRS3Mihb3SAcqtWOkM5e9Y6dvlulSG0vkhQIAAAQIECBAgQAIECBAgQK21AeILxWqEstfiAAAAAElFTkSuQmCC" },
      },
      options: [{ id: "book", kind: "approve", label: "Book it" }, { id: "later", kind: "postpone", label: "Ask me on Friday" }, { id: "no", kind: "deny", label: "Not now" }],
      say: { ask: "Juniper wants to book a picnic for Saturday", labels: { title: "Request", spot: "Where", menu: "What to bring", weather: "The forecast", sketch: "A sketch of the spot" }, said: ["title"] },
    } as unknown as Omit<Card, "hash">);
  }
  const old = which === "start-old";
  return sealedCard({
    ...base, id: `card_juniper_${old ? "startold" : "start"}`, kind: "tool",
    fields: {
      title: { type: "text", text: "Start an agent" },
      what: old ? { type: "code", code: "Start opencode: a coding agent outside MOSS's sandbox" } : { type: "text", text: "A coding agent works outside MOSS's sandbox." },
      detail: { type: "code", code: START_TASK, ...(old ? {} : { language: "text" }) },
      computer: { type: "code", code: "Beta" },
      rule: { type: "rows", rows: [{ label: "kind", value: "tool" }, { label: "target", value: "Start opencode" }, { label: "bot", value: "juniper" }, { label: "computers", value: "Beta" }] },
    },
    options: [{ id: "approve", kind: "approve", label: "Approve" }, { id: "always", kind: "approve", label: "Always allow", remember: "always" }, { id: "deny", kind: "deny", label: "Not now" }],
    ...(old ? {} : { say: { ask: "Juniper wants to start OpenCode on Beta", labels: { title: "Request", what: "Good to know", computer: "Environment", detail: "What it is asked to do", rule: "What Always keeps" }, always: "Always: Juniper may start OpenCode on Beta", said: ["computer", "rule", "title"] } }),
  });
}

/** `third`: one more card waiting (Cobalt's), for the strip scene with three cards. */
export function cardsAt(now: number, third = false, long = false): Card[] {
  // `long`: Juniper's short card and one long card (Cobalt's: a long command, long facts), for the strip scene that holds a card too tall for the strip's room.
  if (long) {
    const [juniper] = cardsAt(now);
    return [
      juniper!,
      sealedCard({
        id: "card_cobalt_long", kind: "tool", computer: "Studio", session: "bot:cobalt", bot: "cobalt", origin: "user", issuedAt: now - 150_000, expiresAt: null,
        fields: {
          title: { type: "text", text: "Run a long command on Studio?" },
          what: { type: "text", text: "Bash" },
          command: { type: "code", code: "find ~/projects/garden-planner -name '*.orig' -not -path '*/node_modules/*' -print0 | xargs -0 rm -v &&\nrsync -a --delete ~/projects/garden-planner/build/ ~/backups/garden-planner/build/ &&\ngit -C ~/projects/garden-planner gc --prune=now &&\ndu -sh ~/projects/garden-planner ~/backups/garden-planner &&\nfind ~/backups/garden-planner -type f -mtime +30 -print &&\nls -la ~/backups/garden-planner/build | head -40 &&\ntar -czf ~/backups/garden-planner-$(date +%F).tgz -C ~/projects garden-planner", language: "sh" },
          risk: { type: "text", text: "Deletes files in two folders and rewrites a backup folder: anything in the backup that is not in the build folder is removed, and a delete in the backup folder cannot be undone" },
          computer: { type: "text", text: "Studio" },
        },
        options: [{ id: "allow_once", kind: "approve", label: "Run it" }, { id: "deny", kind: "deny", label: "Not now" }],
      }),
    ];
  }
  return [
    sealedCard({
      id: "card_juniper_book", kind: "tool", computer: "Studio", session: "bot:juniper", bot: "juniper", origin: "user", issuedAt: now - 30_000, expiresAt: null,
      fields: {
        title: { type: "text", text: "Submit the booking form?" },
        what: { type: "text", text: "Browser: click Book on example-air.test" },
        command: { type: "text", text: "Press \u201cBook\u201d: 8:05 nonstop to Lisbon, seat 14A, $312.40" },
        risk: { type: "text", text: "Spends money: $312.40 on your saved card" },
        computer: { type: "text", text: "Studio" },
      },
      options: [{ id: "allow_once", kind: "approve", label: "Book it" }, { id: "deny", kind: "deny", label: "Not now" }],
    }),
    sealedCard({
      id: "card_kite_delete", kind: "tool", computer: "Studio", session: "bot:kite", bot: "kite", origin: "user", issuedAt: now - 90_000, expiresAt: null,
      fields: {
        title: { type: "text", text: "Delete two folders?" },
        what: { type: "text", text: "Bash" },
        command: { type: "code", code: "rm -rf build/ .cache/old-builds/", language: "sh" },
        risk: { type: "text", text: "The reviewer wrote: “It deletes two build folders, one of them hidden, which can't be taken back.”" },
        computer: { type: "text", text: "Studio" },
      },
      say: { ask: "Kite wants to run a command on Studio", labels: { command: "Command", risk: "Why it asks" }, said: ["title"], title: "Run a command?", line: "Kite wants to delete two build folders.", acts: ["command"], words: "The sentence is Kite's own description." },
      options: [{ id: "allow_once", kind: "approve", label: "Allow" }, { id: "deny", kind: "deny", label: "Deny" }],
    }),
    ...(third
      ? [sealedCard({
          id: "card_cobalt_sync", kind: "tool", computer: "Studio", session: "bot:cobalt", bot: "cobalt", origin: "user", issuedAt: now - 150_000, expiresAt: null,
          fields: {
            title: { type: "text", text: "Copy the backup to the external drive?" },
            what: { type: "text", text: "Bash" },
            command: { type: "code", code: "rsync -a ~/Documents/ /Volumes/Backup/Documents/", language: "sh" },
            risk: { type: "text", text: "Writes 18 GB to the Backup drive" },
            computer: { type: "text", text: "Studio" },
          },
          options: [{ id: "allow_once", kind: "approve", label: "Copy" }, { id: "deny", kind: "deny", label: "Not now" }],
        })]
      : []),
  ];
}

/** The models the person has set up (`models.list`). */
export const MODELS = [
  { id: "anthropic/claude-sonnet", name: "Claude Sonnet", provider: "anthropic", providerName: "Anthropic", plugin: "moss/model-anthropic", efforts: ["low", "medium", "high"], defaultEffort: "medium", images: true, signedIn: true },
  { id: "anthropic/claude-haiku", name: "Claude Haiku", provider: "anthropic", providerName: "Anthropic", plugin: "moss/model-anthropic", efforts: [], images: true, signedIn: true },
  { id: "openai/gpt-5.4-mini", name: "GPT-5.4 mini", provider: "openai", providerName: "OpenAI", plugin: "moss/model-openai", efforts: ["low", "high"], images: true, signedIn: false, endsOn: "2027-02-18" },
];

/** A model title of about 140 characters (the renders' long-model scene): a provider's catalogue can name a model this long. */
export const LONG_MODEL_TITLE = "Claude Sonnet with the extended context window, the long-form research preset and the regional data residency option for European workloads";

/** `models.list` for the renders' long-model scene: the fixture's models with Juniper's (Claude Sonnet) under that long title, and
 *  a fast mode of it (`variantOf`), so a bot panel on it shows Runs on, Speed and Effort together. */
export const LONG_MODELS = [
  ...MODELS.map((m) => (m.id === "anthropic/claude-sonnet" ? { ...m, name: LONG_MODEL_TITLE } : m)),
  { id: "anthropic/claude-sonnet-fast", name: `${LONG_MODEL_TITLE} (fast)`, provider: "anthropic", providerName: "Anthropic", plugin: "moss/model-anthropic", efforts: ["low", "medium", "high"], defaultEffort: "medium", images: true, signedIn: true, variantOf: { model: "anthropic/claude-sonnet", label: "fast" } },
];

/** The person's own values on the tools (one differs from its declared default; permissions mixed). */
export const TOOL_VALUES: readonly { server: string; tool: string; availability?: "off" | "on-demand" | "always"; permission?: "allow" | "ask" | "deny" }[] = [
  { server: "moss_browser", tool: "Read", permission: "allow" },
  { server: "moss_browser", tool: "Fill", availability: "off" },
  { server: "opensky", tool: "Type", permission: "deny" },
  { server: "opensky", tool: "Screenshot", availability: "on-demand", permission: "allow" },
];

export const PLUGINS = [
  { id: "moss/browser", name: "MOSS Browser", enabled: true, server: "moss_browser", tools: { Open: "preload", Read: "preload", Click: "on-demand", Fill: "on-demand" } },
  { id: "opensky", name: "Computer use", enabled: true, server: "opensky", tools: { Screenshot: "preload", Click: "on-demand", Type: "on-demand" } },
  { id: "moss/voice", name: "MOSS Voice", enabled: true, server: "moss_voice", tools: {} },
  { id: "fish-audio", name: "Fish Audio", enabled: true, server: "fish_audio", tools: {} },
  { id: "moss/model-anthropic", name: "Anthropic models", enabled: true, server: "model_anthropic", tools: {} },
] as const;

/** A browser page drawn as an SVG, for the live picture's frames (rasterised by the fake engine). */
export const PAGE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="800" viewBox="0 0 1280 800">
  <rect width="1280" height="800" fill="#ffffff"/>
  <rect width="1280" height="64" fill="#0b3d6b"/>
  <rect x="32" y="20" width="150" height="24" rx="6" fill="#ffffff" opacity="0.9"/>
  <rect x="980" y="20" width="268" height="24" rx="12" fill="#ffffff" opacity="0.25"/>
  <rect x="32" y="100" width="1216" height="120" rx="14" fill="#eef3f8"/>
  <rect x="64" y="130" width="260" height="22" rx="5" fill="#0b3d6b" opacity="0.85"/>
  <rect x="64" y="168" width="420" height="16" rx="5" fill="#5b6b7b" opacity="0.6"/>
  <rect x="1040" y="140" width="176" height="44" rx="10" fill="#f0694c"/>
  <g fill="#f7f9fb" stroke="#dde5ee">
    <rect x="32" y="250" width="1216" height="140" rx="14"/>
    <rect x="32" y="410" width="1216" height="140" rx="14"/>
    <rect x="32" y="570" width="1216" height="140" rx="14"/>
  </g>
  <g fill="#1b1d2b" opacity="0.8">
    <rect x="64" y="285" width="140" height="26" rx="5"/><rect x="64" y="445" width="140" height="26" rx="5"/><rect x="64" y="605" width="140" height="26" rx="5"/>
  </g>
  <g fill="#5b6b7b" opacity="0.45">
    <rect x="64" y="330" width="520" height="16" rx="5"/><rect x="64" y="490" width="460" height="16" rx="5"/><rect x="64" y="650" width="500" height="16" rx="5"/>
  </g>
  <g fill="#0b7a4b"><rect x="1080" y="290" width="136" height="30" rx="6"/><rect x="1080" y="450" width="136" height="30" rx="6" opacity="0.5"/><rect x="1080" y="610" width="136" height="30" rx="6" opacity="0.5"/></g>
  <rect x="24" y="242" width="1232" height="156" rx="18" fill="none" stroke="#e5a72e" stroke-width="4"/>
</svg>`;

// ---------------------------------------------------------------------------------------------
// The README world (`startFakeEngine({ world: "readme" })`, the renders' `readme-` scenes): the pictures in the README, with
// natural words, the catalog's current model names and the computer "Studio". The test world above is not changed by it.
// ---------------------------------------------------------------------------------------------

export const README_BOTS: readonly FixtureBot[] = [
  // The bot the app comes with, first (core's `default-bot.ts` has its name and face); the picture of its conversation (`readme-chat`).
  {
    name: "MOSS", mood: "idle", ago: 0, model: "anthropic/claude-opus-5-6", face: DEFAULT_BOT_FACE, talk: [
      ["user", "Which train should I take to Porto on Friday?"],
      ["bot", "There are three direct ones.\n\n| Leaves | Arrives | Price |\n|---|---|---|\n| 8:05 | 11:10 | €24 |\n| 9:35 | 12:40 | €31 |\n| 12:05 | 15:10 | €19 |\n\nI'd take the 9:35. You arrive in time for lunch."],
      ["user", "Good. Put it in the trip plan"],
      ["bot", "Done. The museum moves to the afternoon."],
    ],
  },
  {
    name: "Juniper", mood: "asking", ago: 1, model: "anthropic/claude-opus-5-6",
    instructions: "You plan trips. Book nothing without asking, keep receipts in the Travel folder, prefer window seats.", talk: [
      ["user", "Find me a morning flight to Lisbon on the 12th. Window seat, under $350."],
      ["bot", "On it. I'll compare three airlines and come back with the best two."],
      ["user", "Use my travel notes for the seat and the bag.", ["Travel notes.pdf"]],
      ["bot", "Got them: window seat, one checked bag. The 8:05 nonstop is $312.40 with seat 14A free. I've filled in the booking form; it needs your OK to submit."],
    ],
  },
  {
    name: "Maple", mood: "working", tool: "Read", ago: 2, model: "anthropic/claude-sonnet-5-5", talk: [
      ["user", "Plan this week's dinners around what's in the fridge."],
      ["bot", "Spinach, rice and chickpeas need using first, so Monday to Wednesday are built around them. I'm pricing the shopping list now."],
    ],
  },
  { name: "Kite", mood: "thinking", ago: 6, talk: [["user", "Draft a short reply to the landlord about the boiler repair."], ["bot", "Sure. I'll mention the two mornings you're home next week."]] },
  { name: "Cobalt", mood: "stuck", ago: 22, talk: [["user", "Back up the photos from March to the external drive."], ["bot", "The external drive isn't plugged in, so I've stopped here. Plug it in and I'll pick up where I left off."]] },
  { name: "Fern", mood: "done", unread: true, ago: 41, talk: [["user", "Summarise the meeting notes from this morning."], ["bot", "Done: the summary is in your Notes folder, with the three action items at the top."]] },
  { name: "Ada", mood: "idle", ago: 60 * 5, face: { shape: "cup", color: "violet" }, talk: [["user", "Thanks for the reading list!"], ["bot", "Anytime. I'll add new papers as they come out."]] },
  { name: "Onyx", mood: "asleep", ago: 60 * 26, talk: [["bot", "Paused until Monday, as you asked."]] },
];

/** Maple's question in the README's conversation picture (an open card, the status line under it). */
export const README_QUESTION = { header: "Tuesday", question: "Should Tuesday be vegetarian?", options: ["Yes, a lentil curry", "No, keep the salmon"] } as const;

/** The README's one approval card: Juniper's booking, in her conversation. */
export function readmeCardsAt(now: number): Card[] {
  return [
    sealedCard({
      id: "card_juniper_book", kind: "tool", computer: "Studio", session: "bot:juniper", bot: "juniper", origin: "user", issuedAt: now - 30_000, expiresAt: null,
      fields: {
        title: { type: "text", text: "Submit the booking form?" },
        what: { type: "text", text: "Browser: click Book on the airline's site" },
        command: { type: "text", text: "Press \u201cBook\u201d: 8:05 nonstop to Lisbon, seat 14A, $312.40" },
        risk: { type: "text", text: "Spends $312.40 on your saved card" },
        computer: { type: "text", text: "Studio" },
      },
      options: [{ id: "allow_once", kind: "approve", label: "Book it" }, { id: "deny", kind: "deny", label: "Not now" }],
    }),
  ];
}

const README_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const anthropic = { provider: "anthropic", providerName: "Anthropic", plugin: "moss/model-anthropic", images: true, signedIn: true } as const;
/** The README's models (the catalog's ids and names), all signed in; Opus 5.5's fast mode as `models.list` sends it. */
export const README_MODELS = [
  { id: "anthropic/claude-opus-5-6", name: "Claude Opus 5.6", ...anthropic, efforts: README_EFFORTS, defaultEffort: "medium" },
  { id: "anthropic/claude-sonnet-5-6", name: "Claude Sonnet 5.6", ...anthropic, efforts: README_EFFORTS, defaultEffort: "medium" },
  { id: "anthropic/claude-opus-5-5", name: "Claude Opus 5.5", ...anthropic, efforts: README_EFFORTS, defaultEffort: "medium" },
  { id: "anthropic/claude-opus-5-5-fast", name: "Claude Opus 5.5 (fast)", ...anthropic, efforts: README_EFFORTS, defaultEffort: "medium", variantOf: { model: "anthropic/claude-opus-5-5", label: "fast" } },
  { id: "anthropic/claude-haiku-5-5", name: "Claude Haiku 5.5", ...anthropic, efforts: README_EFFORTS, defaultEffort: "medium" },
  { id: "openai/gpt-6.2-sol", name: "GPT-6.2 Sol", provider: "openai", providerName: "OpenAI", plugin: "moss/model-openai", efforts: README_EFFORTS, defaultEffort: "medium", images: true, signedIn: true },
];
/** The README world's default model (`models.list`'s `default`), as the default bot's. */
export const README_DEFAULT_MODEL = "anthropic/claude-opus-5-6";

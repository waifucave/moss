// MOSS protocol area: bots as engine data (spec revision 19, §6.1 "A bot is engine data", "A bot's data is its folder
// under the home's `bots/`", §6.9, §6.10, §13 Split 1; items 101, 113, 114, 124; G8, R5). Owner: lane BT (bots as engine
// data and the one-time move). Shapes pinned by lane SP; nothing here is served yet.
//
// * A bot is a folder under the home: `bots/<seg>/` (`<seg>` the id with `/` written `--`, §5.1), holding its record
//   (`BOT_RECORD_FILE`: name, model, effort, greeting, face pins, who made it), its instructions file
//   (`BOT_INSTRUCTIONS_FILE`, the `<bot-instructions>` block, read at each turn), its memory and its agents' transcripts.
//   The record is the user's: the core writes it, and no bot does (§9.1). Today's fence already keeps every bot out of
//   `bots/<seg>/` but its `memory/` (`fence/fence.ts`, `per-caller.ts`), so the record sits at the folder's root; the
//   instructions file has a folder of its own (`instructions/`), which lane BT, with lane C's fence, opens to the bot
//   itself and to the bot that made it, under `instructionsEditRule`, and to no one else.
// * Bots are listed, made, changed and archived through `bot.records`, `bot.create`, `bot.edit` and `bot.remove` (which
//   archives: the folder moves to the home's archive, `bot.archived` lists it and `bot.restore` brings it back; nothing is
//   deleted without the person's own separate delete). One bot's single conversation is `bot.conversation`, and its
//   routines are `routine.list { bot }` (sessions.ts). MOSS's list reads each bot's last line and unread state
//   (`bot.summaries`), which is conversation text, so it needs `conversation.read` where `bot.records` needs only
//   `bots.read`.
// * A bot holds no plugin's data (the controller's ruling of 2026-11-17 on item 113): what a plugin keeps per bot, a
//   speech plugin's choice for that bot included, is that plugin's own bot-scoped setting (§5.9 `Setting.scope: "bot"`).
//   MOSS's window lists every plugin's bot-scoped settings for one bot (`bot.pluginSettings`) and draws them from their
//   schema, generically; it sets one through `plugin.settings.set { id, key, value, bot }`.
// * A bot makes a bot through one core tool (`MAKE_BOT_TOOL`): the new bot lands behind an OK card that names its maker;
//   the maker sets its name, instructions and face, and its model defaults to the maker's (any model the person has set
//   up). `bot.create` stays the person's.
// * The one-time move (`BotMoveJournal`): each bot a plugin brought (the old `bot` entry, sessions.ts `BotView`) becomes a
//   record with the same id, its plugin's instructions, greeting and model, the user's layer over them,
//   and its memory, transcripts and routines where they already are. To be retired once moved: the plugin bot format
//   (`plugin-bot.ts`), `bot.setUserLayer` and `BotView`'s `theme` and `layout` (§6.1, G8).
import { z } from "zod";
import { utf16 } from "./strings";
import { AnyPluginId, BotId, ChangeResult, DeletionResult, Ok, SessionId, Sha256Hex, Text, Timestamp } from "./common";
import { PluginSettingView } from "./plugins";
import { NOT_A_SETTING } from "./chat-reach";
import { coreEvent, defineEvent, defineMethod } from "./rpc";

/** The record's file and the instructions file, inside `bots/<seg>/`. */
export const BOT_RECORD_FILE = "bot.json";
export const BOT_INSTRUCTIONS_FILE = "instructions/instructions.md";
/** The move's journal, under the home: written once, when every plugin bot has been moved or left. In the fenced
 *  `user-layers/` folder (a subfolder, so the user layers' loader, which reads the folder's own `.json` files, skips it). */
export const BOT_MOVE_JOURNAL = "user-layers/moved/bots.json";
/** How many bots one paired phone (one device) may make in any 24 hours (the owner's follow-up of 2026-11-24 to PH3). A person
 *  makes a few bots a day at most; five leaves room for that and for a bad afternoon of trying names, and bounds a lost phone to
 *  five bots a day, which the owner archives on the desktop when he revokes it. The desktop's create has no cap. */
export const PHONE_BOT_CREATES_PER_DAY = 5;

/** A bot's character on a paired phone (`bot.figure`, `bot.figureRead`): how many files one may have, how large they may be in all and the page
 *  that draws them, and how much of one a read answers (the phone link carries at most 1 MiB in a frame). */
export const BOT_FIGURE_FILES_MAX = 512;
export const BOT_FIGURE_TOTAL_MAX = 256 * 1024 * 1024;
export const BOT_FIGURE_PAGE_MAX = 16 * 1024 * 1024;
export const BOT_FIGURE_PIECE = 512 * 1024;
export const BOT_FIGURE_PIECE_B64_MAX_LENGTH = Math.ceil(BOT_FIGURE_PIECE / 3) * 4;
/** What a character's file is served to its page as. Data alone: never a document, a script, a style or an SVG. */
export const BOT_FIGURE_MEDIA = ["application/json", "application/octet-stream", "text/plain", "audio/mpeg", "audio/ogg", "audio/wav", "image/png", "image/jpeg", "image/webp", "image/gif", "image/avif"] as const;
const BotFigureFile = z.object({
  /** Its place in the character's folder, as the page asks for it: a name to hand back to the page, never one to ask the engine with. */
  path: utf16(1_024, 1), sha256: Sha256Hex, size: z.number().int().nonnegative().max(BOT_FIGURE_TOTAL_MAX), media: z.enum(BOT_FIGURE_MEDIA),
});
export type BotFigureFile = z.infer<typeof BotFigureFile>;
/** A bot's character: what it is called, the one module that draws it, and its files. */
export const BotFigureView = z.object({
  name: utf16(200),
  page: z.object({ sha256: Sha256Hex, size: z.number().int().positive().max(BOT_FIGURE_PAGE_MAX) }),
  files: z.array(BotFigureFile).min(1).max(BOT_FIGURE_FILES_MAX),
  /** Which of the files the page begins with. */
  main: utf16(1_024, 1),
  /** What the plugin tells its own page (the format, for one): handed on as it is, at most 16 KB. */
  about: z.record(z.string(), z.unknown()),
});
export type BotFigureView = z.infer<typeof BotFigureView>;

/** The living-bots kit's traits (§6.9; the controller's ruling of 2026-11-17): a name makes them all, and the person may
 *  pin each of the four. The allowed values mirror the kit's own lists (`apps/moss`'s `SHAPES`, the names of `PALETTE` and `NEUTRAL`,
 *  `EYES`, `TEMPERS`) as plain strings, so the engine never imports the app; a test on the app's side keeps them equal. */
export const BOT_FACE_SHAPES = ["ball", "drop", "dome", "bowl", "pill", "loaf", "tile", "peak", "gem", "cup"] as const;
export const BOT_FACE_COLORS = ["gold", "coral", "sky", "mint", "violet", "lagoon", "lime", "orchid", "ember", "iris", "ink"] as const;
export const BOT_FACE_EYES = ["round", "tall", "dot", "calm", "capsule"] as const;
export const BOT_FACE_MATERIALS = ["flat", "glow", "clay", "glass", "fold"] as const;
export const BOT_FACE_TEMPERS = ["steady", "restless", "slow", "bright"] as const;
/** The largest face seed: the kit's seeds are unsigned 32-bit numbers. */
export const BOT_FACE_SEED_MAX = 4_294_967_295;
const botFaceShape = {
  shape: z.enum(BOT_FACE_SHAPES).optional(),
  /** One of the kit's colour names (`ink` is black in light mode and white in dark), or any `#rrggbb`. */
  color: z.union([z.enum(BOT_FACE_COLORS), z.string().regex(/^#[0-9a-f]{6}$/i)]).optional(),
  eyes: z.enum(BOT_FACE_EYES).optional(),
  material: z.enum(BOT_FACE_MATERIALS).optional(),
  temper: z.enum(BOT_FACE_TEMPERS).optional(),
  /** The number the kit draws the rest of the face from (its proportions, its eyes' size and spacing, its breathing),
   *  as the bot's name gave it when the bot was made, so a rename never changes the drawing. Absent: the name's own. */
  seed: z.number().int().min(0).max(BOT_FACE_SEED_MAX).optional(),
};
/** A face's pins as a record holds them; a trait left out comes from the name. Loose: a trait a newer build pins
 *  is kept and passed on unchanged by a build that does not know it, never a reason to refuse the record. */
export const BotFace = z.looseObject(botFaceShape);
export type BotFace = z.infer<typeof BotFace>;
/** The same pins as an input (making a bot, editing its face): strict, so a trait nobody pins — a typo — is
 *  refused at the door instead of being kept as if meant. */
export const BotFaceInput = z.strictObject(botFaceShape);
export type BotFaceInput = z.infer<typeof BotFaceInput>;

/** Who made a bot: the person, another bot (which may then edit its instructions with no card), or the move. */
export const BotMaker = z.discriminatedUnion("kind", [
  z.looseObject({ kind: z.literal("user") }),
  z.looseObject({ kind: z.literal("bot"), id: BotId }),
  z.looseObject({ kind: z.literal("move"), plugin: AnyPluginId }),
  /** The default bot MOSS offers (Alpha, §6.2). */
  z.looseObject({ kind: z.literal("default") }),
]);
export type BotMaker = z.infer<typeof BotMaker>;

/** The record on disk (`bots/<seg>/bot.json`), format 1. Loose: a field a newer build adds is kept and passed
 *  on unchanged by a build that does not know it, so mixed builds never lose or fork a bot. */
export const BotRecord = z.looseObject({
  record: z.literal(1),
  id: BotId,
  name: Text,
  /** A qualified catalog id; unset: the user's default model (§6.1). */
  model: utf16(200).optional(),
  effort: utf16(32).optional(),
  /** The "visual answers" switch: the bot's instructions carry the catalogue of buttons, charts and forms it may draw in
   *  a reply. Absent reads as on; only an explicit `false` turns it off. */
  visualAnswers: z.boolean().optional(),
  /** Whether it does things by itself: its own first words, and a look a few times a day for something useful to do. Absent reads as on; only an explicit
   *  `false` turns it off. */
  ownWork: z.boolean().optional(),
  greeting: utf16(20_000).optional(),
  face: BotFace.optional(),
  madeBy: BotMaker,
  createdAt: Timestamp,
});
export type BotRecord = z.infer<typeof BotRecord>;

/** The most characters a bot's picture takes, and all of them together in one answer that lists the bots. */
export const BOT_PORTRAIT_MAX = 16_384;
export const BOT_PORTRAITS_MAX = 512 * 1024;
/** A bot's picture: a small WebP or PNG, inline. */
export const BOT_PORTRAIT = /^data:image\/(?:webp|png);base64,[A-Za-z0-9+/]+=*$/;
/** A bot as clients show it: its record, its main session and its state (the activity feed has the finer one). */
export const BotRecordView = BotRecord.omit({ record: true }).extend({
  mainSession: SessionId,
  /** The instructions file's size, so a client knows it isn't empty without reading it. */
  instructionsBytes: z.number().int().nonnegative(),
  /** Its picture, where a plugin gave it one (a setting about its `portrait`): square, its face in the middle. What shows a bot small shows
   *  this in a circle in place of the face its traits draw. */
  portrait: utf16(BOT_PORTRAIT_MAX).regex(BOT_PORTRAIT).optional(),
});
export type BotRecordView = z.infer<typeof BotRecordView>;

/** A change to a bot's record or instructions. A field set to `null` is cleared (back to what the name or the user's
 *  default gives); a field left out is unchanged. */
export const BotPatch = z.object({
  name: Text.optional(),
  instructions: utf16(200_000).optional(),
  model: utf16(200).nullable().optional(),
  effort: utf16(32).nullable().optional(),
  /** `null` clears it back to on. */
  visualAnswers: z.boolean().nullable().optional(),
  /** `null` clears it back to on. */
  ownWork: z.boolean().nullable().optional(),
  greeting: utf16(20_000).nullable().optional(),
  face: BotFaceInput.nullable().optional(),
});
export type BotPatch = z.infer<typeof BotPatch>;

/** One of a bot's looks for something to do by itself, and what came of it: `nothing` worth doing (the usual), something it `did`, `stopped` at its limit,
 *  `failed`, or still `running`. `found`: what it found to do. `said`: how what it then wrote to the person begins; absent when it wrote nothing. */
export const BotLook = z.object({
  at: Timestamp, endedAt: Timestamp.optional(),
  outcome: z.enum(["running", "nothing", "did", "stopped", "failed"]),
  found: utf16(400).optional(), said: utf16(400).optional(),
});
export type BotLook = z.infer<typeof BotLook>;

/** The core tool a bot makes a bot with (the controller's ruling of 2026-11-17): its input, and what the bot is told. The
 *  new bot exists only after the person's yes on the OK card, which names the maker; `model` must be one the person has
 *  set up, and defaults to the maker's own. */
export const MAKE_BOT_TOOL = "MakeBot";
export const MakeBotInput = z.strictObject({
  name: utf16(80, 1),
  instructions: utf16(200_000).optional(),
  face: BotFaceInput.optional(),
  model: utf16(200).optional(),
  effort: utf16(32).optional(),
  greeting: utf16(20_000).optional(),
  visualAnswers: z.boolean().optional(),
  ownWork: z.boolean().optional(),
});
export type MakeBotInput = z.infer<typeof MakeBotInput>;
export const MakeBotResult = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("made"), id: BotId }),
  z.object({ outcome: z.literal("declined") }),
  /** The model named isn't one the person has set up. */
  z.object({ outcome: z.literal("refused"), why: utf16(500) }),
]);
export type MakeBotResult = z.infer<typeof MakeBotResult>;

/** The core tool a bot changes a bot with: `MakeBot`'s fields, each changed when given and left as it is when not; `null` clears a model
 *  (the person's default), an effort or a greeting. Who may change what is the tool's to judge (bots/edit-bot.ts). */
export const EDIT_BOT_TOOL = "EditBot";
export const EditBotInput = z.strictObject({
  bot: utf16(200, 1),
  ...MakeBotInput.partial().shape,
  model: utf16(200).nullable().optional(),
  effort: utf16(32).nullable().optional(),
  greeting: utf16(20_000).nullable().optional(),
});
export type EditBotInput = z.infer<typeof EditBotInput>;

/** The home's archive of removed bots: each one's whole folder (record, instructions, memory, conversation), under its
 *  segment and the time it was archived. */
export const BOT_ARCHIVE_DIR = "archive/bots";
export const ArchivedBot = z.object({ id: BotId, name: Text, archivedAt: Timestamp });
export type ArchivedBot = z.infer<typeof ArchivedBot>;

/** The person's own order of their bots, one for the whole environment: every window and phone of theirs shows it. Ids of bots
 *  that aren't there are passed over, and a bot it doesn't name stands at the end. How it is applied: `bot-order.ts`. */
export const BotOrder = z.object({
  /** The pinned bots, on top. */
  pinned: z.array(BotId).max(1024),
  /** The other bots, from the first time the person moved one; absent, they stand by their last message. */
  others: z.array(BotId).max(1024).optional(),
});
export type BotOrder = z.infer<typeof BotOrder>;

/** One line of MOSS's list (§6.10): the bot's last line of activity, its time and whether the user has read it. */
export const BotSummary = z.object({
  id: BotId,
  last: z.object({ text: utf16(200), from: z.enum(["user", "bot", "note"]), at: Timestamp }).optional(),
  unread: z.boolean(),
});
export type BotSummary = z.infer<typeof BotSummary>;

/** Who may edit a bot's instructions file, and how (§6.1, item 114): the bot itself and a bot it made, with no card; any
 *  other bot, with a card; the user, in MOSS's window. A session that is no bot's (a coding session, an agent) never. */
export function instructionsEditRule(editor: { kind: "user" } | { kind: "bot"; id: string } | { kind: "other" }, target: Pick<BotRecord, "id" | "madeBy">): "free" | "card" | "refused" {
  if (editor.kind === "user") return "free";
  if (editor.kind === "other") return "refused";
  if (editor.id === target.id) return "free";
  if (target.madeBy.kind === "bot" && target.madeBy.id === editor.id) return "free";
  return "card";
}

/** What became of one plugin bot in the move. */
export const BotMoveOutcome = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("moved"), id: BotId, plugin: AnyPluginId }),
  /** A record of that id was already there (made earlier, or moved on another computer): kept, the plugin's ignored. */
  z.object({ outcome: z.literal("kept"), id: BotId, plugin: AnyPluginId }),
  z.object({ outcome: z.literal("failed"), id: BotId, plugin: AnyPluginId, why: utf16(500) }),
]);
export type BotMoveOutcome = z.infer<typeof BotMoveOutcome>;

/** The move's journal (`BOT_MOVE_JOURNAL`): at each start the move takes only what it doesn't settle yet (a `failed`
 *  entry, a pre-split bot it doesn't name); `moved` and `kept` entries are final. `at` is the first completion's time,
 *  never moved forward: what the home holds of a bot dated before it is pre-split. */
export const BotMoveJournal = z.object({
  move: z.literal(1),
  at: Timestamp,
  bots: z.array(BotMoveOutcome).max(1024),
});
export type BotMoveJournal = z.infer<typeof BotMoveJournal>;

export const BotRecordChangedEvent = coreEvent("bot_record_changed", { bot: BotRecordView });
export const BotRecordRemovedEvent = coreEvent("bot_record_removed", { id: BotId });
export const BotSummaryChangedEvent = coreEvent("bot_summary_changed", { summary: BotSummary });
export const BotOrderChangedEvent = coreEvent("bot_order_changed", { order: BotOrder });
export const BotsMovedEvent = coreEvent("bots_moved", { journal: BotMoveJournal });

export const BOTS_METHODS = {
  botRecords: defineMethod({
    name: "bot.records", owner: "BT", roles: ["app", "cli", "remote", "layer"], capability: "bots.read",
    params: z.object({}),
    result: z.object({ bots: z.array(BotRecordView).max(1024) }),
    doc: "Every bot as engine data: its record, its main session and the size of its instructions.",
  }),
  botCreate: defineMethod({
    /** The user's, in MOSS's window or the CLI, and from a paired phone (the owner's decision of 2026-11-24, as `agent.start`): a
     *  phone with an answer key the registry still holds, checked at each call, giving a name, a model and what the bot should do (its
     *  `instructions`, the owner, 2026-12-22; `effort` and `face` from a phone are refused, not dropped), at most `PHONE_BOT_CREATES_PER_DAY` a day per device. A bot
     *  making a bot is an open point (the lane map's undefined points). */
    name: "bot.create", owner: "BT", roles: ["app", "cli", "remote"], userOnly: true,
    chat: { action: "bot.create" },
    params: z.object({ name: Text, instructions: utf16(200_000).optional(), model: utf16(200).optional(), effort: utf16(32).optional(), face: BotFaceInput.optional() }),
    result: z.object({ bot: BotRecordView }),
    doc: "Makes a bot: a folder under the home's bots/ with its record and instructions file; its id comes from its name. From a paired phone it is the same call with the same checks, and takes the name, the model and the instructions: a call that also carries an effort or a face is refused, so the app learns. It works only while the phone is paired with an answer key, and each device makes at most " + PHONE_BOT_CREATES_PER_DAY + " bots in any 24 hours (the desktop's own create has no such cap). The phone archives, restores or removes no bot and sets no user layer.",
  }),
  botEdit: defineMethod({
    /** The app's and the user's terminal; a plugin's door to it (`bots.edit`, through the app's door for parts) is lane
     *  BT's to add, as a sealed card from any other layer. */
    name: "bot.edit", owner: "BT", roles: ["app", "cli"], userOnly: true, change: "core",
    chat: { action: "bot.edit" },
    params: z.object({ id: BotId, patch: BotPatch }),
    result: ChangeResult,
    doc: "Changes a bot's record or instructions for the user; the next turn uses it.",
  }),
  botRemove: defineMethod({
    name: "bot.remove", owner: "BT", roles: ["app", "cli"], userOnly: true,
    chat: { action: "bot.remove" },
    params: z.object({ id: BotId }),
    result: Ok,
    doc: "Archives a bot: its whole folder moves to the home's archive, from which bot.restore brings it back; nothing is deleted.",
  }),
  botDelete: defineMethod({
    /** The person only (the deletion lane, item 4): from an app on the engine's sealed card naming what goes, in their own
     *  terminal with `confirm: true`. Never a bot (no bot deletes a bot), an agent, a plugin, a routine, a phone, the
     *  web page or another computer. Works on a bot that is listed or archived. */
    name: "bot.delete", owner: "BT", roles: ["app", "cli"], userOnly: true, change: "sensitive",
    chat: { action: "bot.delete" },
    params: z.object({ id: BotId, confirm: z.literal(true).optional() }),
    result: DeletionResult,
    doc: "Deletes a bot for good, listed or archived: its record, instructions, conversation and side threads, memory, scratch files, agents' transcripts, routines, the user's changes to it, its plugin settings' values and the rules saved for it. Archive (`bot.remove`) keeps it instead.",
  }),
  botArchived: defineMethod({
    name: "bot.archived", owner: "BT", roles: ["app", "cli"],
    params: z.object({}),
    result: z.object({ bots: z.array(ArchivedBot).max(1024) }),
    doc: "The archived bots the person can bring back.",
  }),
  botRestore: defineMethod({
    name: "bot.restore", owner: "BT", roles: ["app", "cli"], userOnly: true,
    chat: { action: "bot.restore" },
    params: z.object({ id: BotId }),
    result: z.object({ bot: BotRecordView }),
    doc: "Brings an archived bot back as it was; refused while another bot has its id.",
  }),
  botLooks: defineMethod({
    name: "bot.looks", owner: "BT", roles: ["app", "cli", "remote"], userOnly: true, chat: "reads",
    /** `id`: the bot's conversation. */
    params: z.object({ id: SessionId }),
    result: z.object({ looks: z.array(BotLook).max(300), /** When it looks next. */ next: Timestamp.optional() }),
    doc: "A bot's looks for something to do by itself over the last 30 days, the newest first, and when it looks next. The environment that runs the bots has them.",
  }),
  botFigure: defineMethod({
    name: "bot.figure", owner: "BT", roles: ["remote"], userOnly: true, chat: NOT_A_SETTING.noControl,
    params: z.strictObject({ bot: BotId }),
    result: z.object({ figure: BotFigureView.optional() }),
    doc: "The character a plugin gives a bot (its `figures` entry), for a paired phone to draw in place of the bot's face: its name, the page's one module and its files, each with its size and SHA-256. Without one, or where it can't be drawn, `figure` is absent and the face stays.",
  }),
  botFigureRead: defineMethod({
    name: "bot.figureRead", owner: "BT", roles: ["remote"], userOnly: true, chat: NOT_A_SETTING.noControl,
    params: z.strictObject({ bot: BotId, sha256: Sha256Hex, /** From this byte on; the first piece without it. */ offset: z.number().int().nonnegative().max(BOT_FIGURE_TOTAL_MAX).optional() }),
    result: z.object({
      dataBase64: utf16(BOT_FIGURE_PIECE_B64_MAX_LENGTH),
      /** Where the next piece begins, while there is one. */
      next: z.number().int().positive().optional(),
    }),
    doc: "One piece, at most `BOT_FIGURE_PIECE` bytes, of a file `bot.figure` listed for this bot when it was last asked, by its SHA-256. A hash that isn't on that list is refused, and so is a file that changed since: the phone asks `bot.figure` again.",
  }),
  botInstructionsGet: defineMethod({
    /** The person's own client only (`userOnly`): what they edit in MOSS's window, so an edit never writes over text they
     *  couldn't see. A plugin, a bot, an agent or a peer is refused. Capped as the write is (200,000 characters). */
    name: "bot.instructions.get", owner: "BT", roles: ["app", "cli", "remote"], userOnly: true,
    chat: "reads",
    params: z.object({ id: BotId }),
    result: z.object({ text: utf16(200_000) }),
    doc: "A bot's instructions file as it is now, for the person editing it.",
  }),
  botInstructionsSet: defineMethod({
    /** The phone's half of `bot.edit` (the owner, 2026-12-22: what a bot should do is said when it is made on the phone, and
     *  changed there too): the instructions and nothing else, the person's own act from a device still paired with an answer
     *  key. The desktop edits with `bot.edit`. */
    name: "bot.instructions.set", owner: "BT", roles: ["remote"], userOnly: true,
    chat: { tool: "EditBot" },
    params: z.strictObject({ id: BotId, text: utf16(200_000) }),
    result: ChangeResult,
    doc: "Saves a bot's instructions from a paired phone, whole; the next turn uses them.",
  }),
  botPluginSettings: defineMethod({
    /** Every plugin's bot-scoped settings (§5.9 `Setting.scope: "bot"`) with their values for one bot, for MOSS's window to
     *  draw from their schema; a value is set with `plugin.settings.set { id, key, value, bot }`. */
    name: "bot.pluginSettings", owner: "BT", roles: ["app", "cli"],
    params: z.object({ id: BotId }),
    result: z.object({ plugins: z.array(z.object({ pluginId: AnyPluginId, name: Text, settings: z.array(PluginSettingView).max(256) })).max(512) }),
    doc: "One bot's values of every plugin's bot-scoped settings, with their schema, for a window to draw generically.",
  }),
  botConversation: defineMethod({
    name: "bot.conversation", owner: "BT", roles: ["app", "cli", "remote", "layer"], capability: "conversation.read",
    params: z.object({ id: BotId, before: z.number().int().nonnegative().optional(), limit: z.number().int().min(1).max(500) }),
    result: z.object({ session: SessionId, events: z.array(z.record(z.string(), z.unknown())), hasMore: z.boolean() }),
    doc: "A page of one bot's single conversation, newest last (its main session's history); sealed card fields never reach a plugin. A phone's page that holds few messages, because a turn worked long, goes on back to the messages before that work and leaves the work itself out: it can hold more than `limit` events.",
  }),
  botSummaries: defineMethod({
    name: "bot.summaries", owner: "BT", roles: ["app", "remote", "layer"], capability: "conversation.read",
    params: z.object({}),
    result: z.object({ summaries: z.array(BotSummary).max(1024) }),
    doc: "Each bot's last line of activity, its time and whether the user has read it, for MOSS's list.",
  }),
  botMarkRead: defineMethod({
    name: "bot.markRead", owner: "BT", roles: ["app", "remote"], userOnly: true,
    chat: NOT_A_SETTING.talk,
    params: z.object({ id: BotId, at: Timestamp }),
    result: Ok,
    doc: "The user has read a bot's conversation up to a time: its unread dot goes.",
  }),
  botOrder: defineMethod({
    name: "bot.order", owner: "BT", roles: ["app", "cli", "remote"], capability: "bots.read",
    chat: "reads",
    params: z.object({}),
    result: z.object({ order: BotOrder }),
    doc: "The person's own order of their bots: the pinned ones, and the others once they moved one (before that they stand by their last message).",
  }),
  botSetOrder: defineMethod({
    /** The person's own act, from the window or a paired phone, as `bot.markRead`: it moves rows in their lists and nothing else. */
    name: "bot.setOrder", owner: "BT", roles: ["app", "remote"], userOnly: true,
    chat: NOT_A_SETTING.order,
    params: z.object({ order: BotOrder }),
    result: z.object({ order: BotOrder }),
    doc: "Keeps the person's order of their bots, whole: the answer is what is kept (each bot once, a pinned one among the pinned).",
  }),
  botMoveStatus: defineMethod({
    name: "bot.move.status", owner: "BT", roles: ["app", "cli"],
    params: z.object({}),
    result: z.object({
      journal: BotMoveJournal.optional(), pending: z.array(AnyPluginId).max(1024),
      /** The journal is there but unreadable: the move is held, and this says why, for the person (read 65's S4). */
      held: z.object({ reason: utf16(500) }).optional(),
    }),
    doc: "The move of plugin bots into records: what it did, which plugin bots still wait for it (tried again at each start), or why it is held.",
  }),
} as const;

export const BOTS_EVENTS = {
  botRecordChanged: defineEvent({
    type: "bot_record_changed", owner: "BT", roles: ["app", "cli", "remote", "layer"], schema: BotRecordChangedEvent, capability: "bots.read",
    fixture: { type: "bot_record_changed", ts: 1781270000000, bot: { id: "alpha", name: "Alpha", model: "anthropic/claude-sonnet", madeBy: { kind: "default" }, createdAt: 1781270000000, mainSession: "s_alpha", instructionsBytes: 1200 } },
    doc: "A bot was made or its record or instructions changed.",
  }),
  botRecordRemoved: defineEvent({
    type: "bot_record_removed", owner: "BT", roles: ["app", "cli", "remote", "layer"], schema: BotRecordRemovedEvent, capability: "bots.read",
    fixture: { type: "bot_record_removed", ts: 1781270000000, id: "nova" },
    doc: "A bot was removed.",
  }),
  botSummaryChanged: defineEvent({
    type: "bot_summary_changed", owner: "BT", roles: ["app", "remote", "layer"], schema: BotSummaryChangedEvent, capability: "conversation.read",
    fixture: { type: "bot_summary_changed", ts: 1781270000000, summary: { id: "alpha", last: { text: "Done: the report is in your folder.", from: "bot", at: 1781270000000 }, unread: true } },
    doc: "A bot's last line or unread state changed.",
  }),
  botOrderChanged: defineEvent({
    type: "bot_order_changed", owner: "BT", roles: ["app", "cli", "remote"], schema: BotOrderChangedEvent, capability: "bots.read",
    fixture: { type: "bot_order_changed", ts: 1781270000000, order: { pinned: ["alpha"], others: ["nova", "juniper"] } },
    doc: "The person moved, pinned or unpinned a bot.",
  }),
  botsMoved: defineEvent({
    type: "bots_moved", owner: "BT", roles: ["app", "cli"], schema: BotsMovedEvent,
    fixture: { type: "bots_moved", ts: 1781270000000, journal: { move: 1, at: 1781270000000, bots: [{ outcome: "moved", id: "alpha", plugin: "alpha" }] } },
    doc: "The one-time move of plugin bots into records ran.",
  }),
} as const;

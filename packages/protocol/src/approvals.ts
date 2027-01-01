// MOSS protocol area: approvals (spec §5.5 "Approvals are core data that plugins show but cannot read", §9.1,
// §9.3). Owner: lane C (sealed-card data, ids, hashes and signed answers, C-M3); lane E renders sealed frames
// (E-M3). Pinned by lane B at M0.
//
// A card is core data. The app's main process and the native iOS app get its sealed fields; a plugin with the
// `approvals` capability hears only which cards are pending and where (`card_pending`), and places their sealed
// frames, never their text. The core takes an answer only from a sealed frame, through the app's main process (role
// `app`) on a channel the core minted for that card (`card.frame`), or from a paired device's own app, signed with
// its answer key over the card's id and hash, the option, the time and the children checked. The answer key is apart
// from the device's link key (review N1): a phone's own key, or a desktop app's key the OS keeps from plugin code where
// it can (`ANSWER_KEY_HOLDERS`; the owner accepted that on Linux, and on Windows without a TPM, it can't). A phone
// answers with its own answer key too, never its link key: no fallback.
// Servers, cloud computers and browsers never sign: the web companion answers no card. A signed answer counts
// whichever computer relays it (review N4); a sealed frame's only from the app on its own channel. The receiver
// rebuilds its own card for a bound call and refuses a signed card that says anything else. Every device shows a
// pending card; the first answer wins, and a signed answer is used once per card id on every computer, since it also
// travels as the proof of a raise (`SignedCardAnswer`).
//
// The card's hash is SHA-256 over its canonical JSON (RFC 8785, JCS: keys sorted by UTF-16 code units, numbers and
// strings as ECMAScript serializes them), never over another language's default encoder. The phone recomputes the hash
// from the card it shows and signs that, never the hash it was sent. `generated/moss/fixtures/card-hash-vectors.json`
// pins the encoding (nulls, `/`, non-ASCII, U+2028, emoji, large integers).
import { z } from "zod";
import { utf16 } from "./strings";
import {
  AnyPluginId, BotId, CardId, MAX_CHILD_PLUGINS, ComputerName, DeviceId, Empty, OkCheckboxId, SessionId, Sha256Hex, Text, Timestamp, TreePath, TurnOrigin,
} from "./common";
import { NOT_A_SETTING } from "./chat-reach";
import { coreEvent, defineEvent, defineMethod } from "./rpc";

/** What a card asks about. */
export const CARD_KINDS = [
  /** A bot's tool call at its computer's level (risky commands, deletes, purchases, screen control; §9.1). */
  "tool",
  /** An ACP agent's `session/request_permission` (§9.3). */
  "agent-permission",
  /** A plugin's OK: found on disk, or an update or edit that adds a trigger, or new card styling (§5.1, §5.5, §5.6). */
  "plugin-ok",
  /** A sensitive change, or a change to the core's settings from a layer other than `moss`'s (§5.5). */
  "change",
  /** A plugin's `confirm(text)` (§5.4). */
  "confirm",
  /** An MCP server's or an agent's URL-mode elicitation, such as a sign-in link (spike S5 §7, §12): the link is sealed,
   *  so no plugin can swap it. `host` is the link's site and `command` the whole link; approving opens it in the
   *  user's browser (the app does, never a plugin), denying declines. */
  "elicitation",
  /** A session asks to drive the person's own logged-in browser partition, `user` (ruling R10; lane L): a bot or a
   *  coding session uses its own partition otherwise. One card per session, never an "always"; on a yes the browser
   *  lets that session alone use it (`allowPersonsBrowser(session, true)`). */
  "person-browser",
] as const;
export const CardKind = z.enum(CARD_KINDS);
export type CardKind = z.infer<typeof CardKind>;

/** The sensitive changes (§5.5 "Sensitive changes are approvals too"), plus the cloud computer cards (§9.2), an agent
 *  with no sandbox (§9.3), a core setting changed from another layer, and replacing this desktop's answer key
 *  (`answer-key-rotate`: the current key's hand-over signature and the user's yes on this card, answered by anything
 *  but the key it replaces). */
export const ChangeSubject = z.enum([
  "routine-level", "computer-level", "device-add", "device-revoke", "main-computer", "plugin-load", "dev-folder",
  "repo-trust", "saved-rule", "connector-permission", "computer-create", "computer-resize", "computer-delete",
  "agent-unsandboxed", "core-setting", "answer-key-rotate",
  /** A paired computer's app has a new answer key that came with no hand-over from the one this computer holds (the app
   *  reinstalled there, its data cleared): "<computer>'s MOSS has a new key: accept it?", answered on THIS computer by the
   *  person, never by the computer presenting the key (lane XC, xc-6). */
  "peer-answer-key",
  /** A program on THIS computer whose answer key was lost (an app reinstalled, its data cleared) registers a new one: "MOSS
   *  has a new key on this computer: accept it?", answered by another of the person's devices' own keys (on macOS also by
   *  the signed app's own press), never by the new key (lane XC, xc-6b). Also its OK-only notice when the person's
   *  terminal took the key. */
  "answer-key-lost",
  /** Downloading an agent's adapter (spec §9.3 "An adapter MOSS provides"): the package and version, where it comes from, that
   *  it is code MOSS will run to talk to that agent, and its size where known. Nothing is fetched without the yes. */
  "agent-adapter",
  /** A bot's first turn on a provider its plugin chose, not the user (the controller's ruling on #298): "<bot> wants
   *  to use <provider> (<model>) with your stored key". A yes holds for that bot and provider only. */
  "bot-provider",
  /** Removing a plugin from a part of the app's own tree (the controller's ruling): "Remove <name>?", its saved keys and
   *  settings on this computer deleted, its data set aside. Only the yes removes. */
  "plugin-remove",
  /** A setting that feeds a host the plugin's keys or requests go to: the old host and the new one. */
  "plugin-setting-host",
  /** Signing a plugin out from the Plugins page: its saved sign-in on this computer is deleted. */
  "plugin-sign-out",
  /** Removing an index that installed plugins came from: they get no more updates from it. */
  "plugin-index-remove",
  /** Applying an update from an index or npm from the Plugins page: its new code runs on the OK given before. */
  "plugin-update",
  /** The user's statement that they are 18 or older, asked from a part (F2): only their yes on the card makes it. */
  "plugin-confirm-adult",
  /** The one-time copy of the old install's home (spec §12, item 125): the core's own card at a fresh home's first start
   *  (bring the data over, or start fresh; quit the old app first while it runs), and its notice after the copy (what
   *  to set up again, and the old engine's own `autostart disable`). */
  "home-copy",
  /** Deleting things for good (the deletion lane), each only by the person: their own terminal with its own
   *  confirmation, or their yes on this card, which names what goes and what stays. The waifucave account
   *  (`account.delete`), a session or a bot's conversation (`session.delete`), a bot (`bot.delete`), and everything MOSS
   *  keeps on this computer (`home.erase`). */
  "account-delete", "session-delete", "bot-delete", "home-erase",
  /** No internet: whether the model on this computer answers until the connection is back (Allow), or the messages wait for it (Wait). One card for
   *  every chat on the computer, in the chat that asked. */
  "local-model",
  // Another model as the default, where the present one can't be used (`model-retention.ts`).
  "default-model",
  /** A connector a session uses waits for the person's sign-in: the yes opens its page in their browser (`connector-sign-in-card.ts`). */
  "connector-sign-in",
]);
export type ChangeSubject = z.infer<typeof ChangeSubject>;

/** The sealed fields a plugin can place by name with `<Card.Field name>` (plugin SDK UI API). A card may leave any
 *  out; a plugin may leave any out too (§5.5). `title`: the card's heading. `what`: what it asks, in a sentence ("Run
 *  this command?"). `command`: the command, the edit or the call's input, as code. `computer`: where it runs. `risk`:
 *  the safety reviewer's verdict. `reason`: why the bot wants it. `source`: who asks (the bot, the agent, the plugin
 *  with its id and source). `host`: the site a link or a fetch goes to (an elicitation's link). `paths`: the files it
 *  touches. `detail`: anything more, as rows. `expires`: when it is denied unanswered. `rule`: on a card that offers an
 *  "always", the rule that answer would store, as rows the broker writes from the very record it saves (`kind`, `target`,
 *  `bot`, `computers`), so a card can say exactly how far the "always" reaches. */
export const CARD_FIELD_NAMES = [
  "title", "what", "command", "computer", "risk", "reason", "source", "host", "paths", "detail", "expires", "rule",
] as const;
export const CardFieldName = z.enum(CARD_FIELD_NAMES);
export type CardFieldName = z.infer<typeof CardFieldName>;

/** A sealed field's content. Strings come from the built-in tables and trusted packs only (§5.5 "Translations").
 *  Wherever a sealed field is drawn (the app's frames, the iOS app), control characters and bidirectional marks show
 *  as visible escapes (`\u202E`), and a field too long for its space is never cut silently: it says so and offers the
 *  rest, so what the user approves is what runs. */
/** Sealed text holds no lone surrogate (review N6): Swift's strings can't, so the iOS app would hash another card. A
 *  card's hash maps any that slips through to U+FFFD anyway (`canonicalJson`). */
const sealed = (max: number) => utf16(max).refine((s) => s.isWellFormed(), { message: "a lone surrogate" });

export const SealedValue = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: sealed(4000) }),
  z.object({ type: z.literal("code"), code: sealed(64_000), language: utf16(32).optional() }),
  z.object({ type: z.literal("list"), items: z.array(sealed(4000)).max(200) }),
  z.object({ type: z.literal("rows"), rows: z.array(z.object({ label: sealed(200), value: sealed(4000), name: z.literal(true).optional() })).max(100) }),
]);
export type SealedValue = z.infer<typeof SealedValue>;

/** An option's id, as cards and answers name it. */
export const CARD_OPTION_ID_RE = /^[a-z0-9_-]{1,64}$/;
export const CardOptionId = utf16(64, 1).regex(CARD_OPTION_ID_RE);

/** A sealed button. `<Card.Approve>` and `<Card.Deny>` place the first option of their kind, or a named one. An
 *  "always" option saves MOSS's own rule; an agent still gets `allow_once` (§9.3, spike S5 edit 5). */
export const CardOption = z.object({
  id: CardOptionId,
  kind: z.enum(["approve", "deny"]),
  label: Text,
  remember: z.enum(["always"]).optional(),
  /** Drawn behind the card's "More options" control, never beside its first answer. A client that doesn't know the mark
   *  draws the option as any other. */
  more: z.literal(true).optional(),
});
export type CardOption = z.infer<typeof CardOption>;

/** What a card about an app asks for (`opensky/access`): one app (the person's own browser counts as one), or the person's
 *  own mouse and keyboard. Its answers are kept by the engine per environment and shown in Settings. */
export const ACCESS_KINDS = ["app", "foreground"] as const;
export const AccessKind = z.enum(ACCESS_KINDS);
export type AccessKind = z.infer<typeof AccessKind>;

/** Who a card is for and where it came from, without its text: what a plugin with `approvals` hears. */
export const CardMeta = z.object({
  id: CardId,
  kind: CardKind,
  computer: ComputerName.nullable(),
  /** The environment that raised it and takes its answer, while it can't be reached from this one. Written by the engine that shows another
   *  environment's card, beside what the card says and signs; never by the one that raised it. */
  away: ComputerName.optional(),
  session: SessionId.optional(),
  bot: BotId.optional(),
  /** A plugin's card: whose. Absent on the OK (`plugin-ok`) of a connector alone: it has no files, so there is nothing of a plugin to name or review. */
  pluginId: AnyPluginId.optional(),
  /** The plugins whose own card this is, written by the core (never by a requester): the plugin whose tool's call
   *  raised it, in any session or bot's turn, and the plugin its bot's record says the bot was moved from. A plugin with
   *  plain `approvals` hears and places these alone; `approvals.all` hears every card. */
  ownedBy: z.array(AnyPluginId).max(2).optional(),
  origin: TurnOrigin,
  /** Somebody else than the person wanted it: a bot, an agent, a routine or a plugin, in a turn no message of theirs started. It says where the card shows
   *  (`personsCard`) and nothing else; `origin` stays the asker's word on how long it waits. Never on a card that binds a call. */
  wantedByOther: z.literal(true).optional(),
  /** The card has boxes to tick (a plugin that brings others): it is answered on its whole page, which draws them. */
  boxes: z.literal(true).optional(),
  /** What a `change` card is about (`device-add`, `plugin-remove`…): the subject only, never the card's words. A plugin that draws the
   *  cards its own page raised (Settings places the ones it started) reads it to know which are its to place. Absent on any other
   *  card, and on a card an older engine sent: then nothing is read from it. */
  subject: ChangeSubject.optional(),
  /** The card asks whether a bot or an agent may use an app, or the mouse and keyboard: a small card of its own shape (the app's
   *  icon, one question, "More options"). Its kind is `tool`, so a client that doesn't know the mark draws a tool card. */
  access: AccessKind.optional(),
  issuedAt: Timestamp,
  /** Set when the turn's origin isn't the user's: denied then, 10 minutes after it was issued (§5.5). */
  expiresAt: Timestamp.nullable(),
  /** The options' ids and kinds, which one is "always" and which sit behind "More options", so a plugin can place each button; never
   *  their labels. */
  options: z.array(CardOption.pick({ id: true, kind: true, remember: true, more: true })).max(8),
});
export type CardMeta = z.infer<typeof CardMeta>;

/** The one call a card approves, when it approves a call: the computer that runs it, the method, and SHA-256 over the
 *  canonical JSON of `{ method, params }` (`callBindingInput`). A receiver takes a signed answer as proof only for the
 *  call its card binds (§8.5: a raise travels only with its signed answer). `source` only for `tree.transfer` (R15):
 *  the computer the files leave, `computer` being the one they go to; either end takes the answer, once. */
export const CallBinding = z.object({ computer: ComputerName, source: ComputerName.optional(), method: utf16(128, 1), params: Sha256Hex });
export type CallBinding = z.infer<typeof CallBinding>;

/** Ruling R15, as lane J built it (#179's review, F2): a move or copy between two computers is one call that one card
 *  binds, `tree.transfer`, with the operation, both tree paths and both computers. The card's `binds.computer` is the
 *  `destination` and `binds.source` the `source`; each holder rebuilds the card from these params and checks the one
 *  signed answer against it (`verifySignedAnswer` takes either end as itself). A binding only, never a method on the
 *  wire: the files move by `tree.receive` and `tree.send` (computers.ts). */
export const TREE_TRANSFER = "tree.transfer";
export const TreeTransferParams = z.strictObject({
  operation: z.enum(["move", "copy"]),
  from: TreePath,
  to: TreePath,
  source: ComputerName,
  destination: ComputerName,
});
export type TreeTransferParams = z.infer<typeof TreeTransferParams>;

/** How the engine describes a card to a screen that knows nothing about its kind, so any app can draw it in plain words with no
 *  list of its own: `ask`, the one sentence of what is being asked ("Cook wants to start OpenCode on Beta"); `labels`, a heading
 *  for each field the card carries, by the field's name; `always`, one line for what the "always" answer would keep ("Always:
 *  Cook may start OpenCode on Beta"), only on a card that offers one; `said`, the fields those sentences already say in full,
 *  which a screen may keep behind its "show everything" instead of repeating them. Written by the broker alone, from the same
 *  request the fields come from, and inside the card's hash. Never on a card that binds a call (`binds`): the computer that
 *  holds the call rebuilds that card from its own tables, and an older one doesn't know this. A screen without it (an older
 *  engine, a bound card) draws the fields under its own headings.
 *
 *  The same in two lines, for a screen that draws a card as a short question over one sentence: `title`, two to five words with a
 *  question mark ("Run a command?"); `line`, who asks and what will happen ("Alpha wants to delete the old build folder."); `acts`,
 *  the fields that always stand open under it (what runs, is written or is sent: the command, the file or folder, the address), the
 *  first look's own, while every other field, `always` and `words` stand behind "Details"; `words`, on a card whose `line` is what
 *  the asker wrote of its own call, the sentence that says so. An older engine sends none of the four. */
export const CardSay = z.object({
  ask: sealed(1000),
  labels: z.record(utf16(64, 1), sealed(80)),
  always: sealed(1000).optional(),
  said: z.array(utf16(64, 1)).max(32),
  title: sealed(200).optional(),
  line: sealed(1000).optional(),
  acts: z.array(utf16(64, 1)).max(32).optional(),
  words: sealed(300).optional(),
});
export type CardSay = z.infer<typeof CardSay>;

/** The whole card, for the app's main process and the native iOS app only. `hash` is SHA-256 over
 *  `cardHashInput(card)`; a signed answer covers it. */
export const Card = CardMeta.extend({
  hash: Sha256Hex,
  change: ChangeSubject.optional(),
  binds: CallBinding.optional(),
  fields: z.partialRecord(CardFieldName, SealedValue),
  options: z.array(CardOption).min(1).max(8),
  /** With `access`: the id of the app's row in Settings, for its icon (`settings.icon` on the card's `computer`). */
  accessRow: utf16(300, 1).optional(),
  /** A plugin OK covers the plugin and its children, with a checkbox per child (§5.1). */
  children: z.array(z.object({ id: OkCheckboxId, label: Text, checked: z.boolean() })).max(MAX_CHILD_PLUGINS + 1).optional(),
  say: CardSay.optional(),
});
export type Card = z.infer<typeof Card>;

/** How an answer proves it came from the user (§5.5). A sealed frame's click or key press counts only when the app
 *  saw it come from the hardware, while the button showed whole and uncovered and no computer-use action ran; the core
 *  takes it only from role `app`, on the channel it minted for that card. A device's answer is signed with its answer
 *  key, apart from its link key (a phone's own, a desktop app's; never a server's, a cloud computer's or a browser's,
 *  review N1), with `at` inside `answerTimeOk`'s bounds, and counts whichever computer relays it (review N4). */
export const CardAnswerProof = z.discriminatedUnion("via", [
  z.object({
    via: z.literal("sealed-frame"),
    /** The channel the core minted for this card's frame (`card.frame`). */
    frame: utf16(128, 1),
    input: z.enum(["click", "key"]),
    at: Timestamp,
  }),
  z.object({
    via: z.literal("device"),
    device: DeviceId,
    at: Timestamp,
    /** Ed25519 with the device's answer key over `cardAnswerSigningInput(...)`, base64; with `program`, with that
     *  program's key over `programCardAnswerSigningInput(...)` (surfaces.ts; spec revision 19, ruling C). */
    signature: utf16(256, 1),
    /** The desktop program whose key signed it (`moss`, `code`, `host`; lane RT): the proof names its key. Absent: the
     *  device's single answer key (a phone's, or MOSS Code's from before the split). */
    program: z.enum(["moss", "code", "host"]).optional(),
  }),
]);
export type CardAnswerProof = z.infer<typeof CardAnswerProof>;

export const CardOutcome = z.enum(["approved", "denied", "expired", "withdrawn", "cancelled"]);
export type CardOutcome = z.infer<typeof CardOutcome>;

/** Canonical JSON: keys sorted at every depth, no spaces. The input to a card's hash. */
export function canonicalJson(value: unknown): string {
  // A lone surrogate becomes U+FFFD first, so every language hashes the same string (review N6).
  if (typeof value === "string") return JSON.stringify(value.toWellFormed());
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k.toWellFormed())}:${canonicalJson(obj[k])}`).join(",")}}`;
}

/** What a card's `hash` covers: everything but the hash itself and `away`, which the environment that shows the card adds to it and takes off again. */
export function cardHashInput(card: Omit<Card, "hash"> | Card): string {
  const { hash: _hash, away: _away, ...rest } = card as Card;
  return canonicalJson(rest);
}

/** What a card says, apart from where and when it was shown: its kind, the change or call it approves, its sealed
 *  fields and its options (review N1). A receiver that takes a signed answer as proof rebuilds its own card for the
 *  call from its built-in tables and compares this, so a card whose text says one thing can't bind another call. */
export type CardContent = Pick<Card, "kind" | "fields" | "options"> & Partial<Pick<Card, "change" | "binds" | "children" | "say">>;
export function cardContentInput(card: CardContent): string {
  return canonicalJson({ kind: card.kind, change: card.change, binds: card.binds, fields: card.fields, options: card.options, children: card.children?.map(({ id, label }) => ({ id, label })), say: card.say });
}

// Keeps its old spelling on purpose: clients that keep the old name speak this value on the wire.
/** What a paired device signs to answer a card: the card's id and hash, the option, the time, and the children it
 *  checked (a plugin OK's checkboxes), sorted and joined by `,` on the last line (empty when there are none). */
export function cardAnswerSigningInput(a: { id: string; hash: string; option: string; at: number; children?: readonly string[] }): string {
  const children = [...(a.children ?? [])].sort().join(",");
  return `clover/card-answer/2\n${a.id}\n${a.hash}\n${a.option}\n${a.at}\n${children}`;
}

/** How far a device's clock may stray from the shared clock when it signs an answer. */
export const CARD_ANSWER_SKEW_MS = 60_000;

/** An answer's time must fall between the card's issue (less the skew) and the earlier of now (plus the skew) and the
 *  card's expiry. */
export function answerTimeOk(card: Pick<Card, "issuedAt" | "expiresAt">, at: number, now: number): boolean {
  const latest = Math.min(now + CARD_ANSWER_SKEW_MS, card.expiresAt ?? Number.POSITIVE_INFINITY);
  return at >= card.issuedAt - CARD_ANSWER_SKEW_MS && at <= latest;
}

/** The text a `CallBinding`'s `params` hash covers. */
export function callBindingInput(method: string, params: unknown): string {
  return canonicalJson({ method, params });
}

/** A paired device's answer as proof for another computer: the whole card, so the receiver recomputes its hash and
 *  checks what it binds, and the signature over `cardAnswerSigningInput`. The receiver verifies it itself, takes only
 *  an approve option, and uses a card id once (C's `verifySignedAnswer`). */
export const SignedCardAnswer = z.object({
  card: Card,
  option: CardOptionId,
  children: z.array(OkCheckboxId).max(MAX_CHILD_PLUGINS + 1).optional(),
  device: DeviceId,
  at: Timestamp,
  /** Ed25519 over `cardAnswerSigningInput(...)`, base64; with `program`, over `programCardAnswerSigningInput(...)`
   *  (surfaces.ts) with that program's key (spec revision 19, ruling C). */
  signature: utf16(256, 1),
  /** The desktop program whose key signed it (`moss`, `code`, `host`); absent: the device's single answer key. */
  program: z.enum(["moss", "code", "host"]).optional(),
});
export type SignedCardAnswer = z.infer<typeof SignedCardAnswer>;

/** One way's answer about one command (`reviewer.compare`). `unsure` and `refused` are a decision model's, which then counts for nothing. */
export const ReviewerAnswer = z.object({
  verdict: z.enum(["safe", "unsafe", "unsure", "refused", "failed"]),
  ms: z.number().int().nonnegative(),
  costUsd: z.number().nonnegative().optional(),
  /** The risk a decision model picked. */
  risk: utf16(64).optional(),
  /** How likely a decision model finds it safe, 0 to 1. */
  safe: z.number().min(0).max(1).optional(),
  /** What kind of failure it was, never a provider's own text. */
  why: utf16(100).optional(),
});
export type ReviewerAnswer = z.infer<typeof ReviewerAnswer>;
export const ReviewerComparison = z.object({
  chat: ReviewerAnswer,
  /** Absent: the reviewer's provider has no decision model that the sign-in here can ask. */
  decision: ReviewerAnswer.optional(),
  models: z.object({ chat: utf16(300).optional(), decision: utf16(300).optional() }),
});
export type ReviewerComparison = z.infer<typeof ReviewerComparison>;

export const APPROVALS_METHODS = {
  reviewerCompare: defineMethod({
    name: "reviewer.compare", owner: "C", roles: ["cli"], userOnly: true, noSessions: true,
    chat: NOT_A_SETTING.noControl,
    params: z.object({ command: utf16(20_000, 1), cwd: utf16(4096, 1).optional() }),
    result: ReviewerComparison,
    doc: "From the person's terminal: what the command reviewer's chat model and its provider's decision model each say of one command, with the time and the cost. The command is never run, kept or logged.",
  }),
  cardList: defineMethod({
    /** A terminal (`cli`) only reads: the cards of the conversations it follows (`session.attach`), and it may be the person's own alone,
     *  never one that a session started. It answers none (`card.answer`). */
    name: "card.list", owner: "C", roles: ["app", "cli", "remote"], noSessions: true,
    params: Empty, result: z.object({ cards: z.array(Card) }),
    doc: "Every pending card with its sealed fields, for the app's main process and the iOS app; to the person's own terminal those of the conversations it follows, to read.",
  }),
  cardGet: defineMethod({
    name: "card.get", owner: "C", roles: ["app", "remote"], noSessions: true,
    params: z.object({ id: CardId }),
    result: z.object({
      card: Card,
      outcome: CardOutcome.optional(),
      option: utf16(64).optional(),
      /** The device whose answer won, when one did. */
      device: DeviceId.optional(),
      resolvedAt: Timestamp.optional(),
    }),
    doc: "One card, pending or resolved, so the app can still draw a resolved card's sealed fields where it shows.",
  }),
  cardPending: defineMethod({
    name: "card.pending", owner: "C", roles: ["layer"], capability: "approvals",
    params: Empty, result: z.object({ cards: z.array(CardMeta) }),
    doc: "Pending cards' ids and computers, never their text (§5.5 `approvals.watch`).",
  }),
  cardFrame: defineMethod({
    name: "card.frame", owner: "C", roles: ["app"],
    params: z.object({ id: CardId }), result: z.object({ channel: utf16(128, 1) }),
    doc: "Mints the channel a card's sealed frame answers on; a sealed-frame proof names it, and only for this card.",
  }),
  cardAnswer: defineMethod({
    name: "card.answer", owner: "C", roles: ["app", "remote", "peer"],
    params: z.object({
      id: CardId, hash: Sha256Hex, option: CardOptionId, proof: CardAnswerProof,
      /** A plugin OK's checked children (and its parts beside its bot, `<id>#app`); a device signs them too. */
      children: z.array(OkCheckboxId).max(MAX_CHILD_PLUGINS + 1).optional(),
    }),
    result: z.object({ accepted: z.boolean(), reason: utf16(500).optional() }),
    doc: "Answers a card from a sealed frame, or with a paired device's signature; the first answer wins.",
  }),
  cardConfirm: defineMethod({
    name: "card.confirm", owner: "C", roles: ["layer"],
    /** The plugin is the layer connection's own; a host half's `confirm` goes through `pluginHost.api`. */
    params: z.object({ text: utf16(2000, 1) }),
    result: z.object({ answer: z.enum(["yes", "no", "timeout"]) }),
    doc: "A plugin's `confirm(text)`: a sealed card naming the plugin; denied after 10 minutes unanswered (§5.4).",
  }),
} as const;

export const CardRequestedEvent = coreEvent("card_requested", { card: Card });
export const CardPendingEvent = coreEvent("card_pending", { card: CardMeta });
export const CardResolvedEvent = coreEvent("card_resolved", {
  id: CardId,
  outcome: CardOutcome,
  option: utf16(64).optional(),
  /** The device that answered, when one did. */
  device: DeviceId.optional(),
});

export const APPROVALS_EVENTS = {
  cardRequested: defineEvent({
    type: "card_requested", owner: "C", roles: ["app", "remote"], schema: CardRequestedEvent,
    fixture: {
      type: "card_requested", ts: 1781270000000,
      card: {
        id: "card_0a1b2c3d", kind: "tool", computer: "Studio", session: "s_alpha", bot: "alpha", origin: "routine",
        issuedAt: 1781270000000, expiresAt: 1781270600000,
        hash: "a".repeat(64),
        fields: {
          title: { type: "text", text: "Run a command?" },
          command: { type: "code", code: "rm -rf build/", language: "sh" },
          computer: { type: "text", text: "Studio" },
          risk: { type: "text", text: "Deletes a folder" },
        },
        options: [
          { id: "allow_once", kind: "approve", label: "Allow" },
          { id: "allow_always", kind: "approve", label: { en: "Always allow", fr: "Toujours autoriser" }, remember: "always" },
          { id: "deny", kind: "deny", label: "Deny" },
        ],
      },
    },
    doc: "A new card, with its sealed fields.",
  }),
  cardPending: defineEvent({
    type: "card_pending", owner: "C", roles: ["layer"], capability: "approvals", schema: CardPendingEvent,
    fixture: {
      type: "card_pending", ts: 1781270000000,
      card: {
        id: "card_0a1b2c3d", kind: "tool", computer: "Studio", session: "s_alpha", bot: "alpha", origin: "routine",
        issuedAt: 1781270000000, expiresAt: 1781270600000,
        options: [{ id: "allow_once", kind: "approve" }, { id: "deny", kind: "deny" }],
      },
    },
    doc: "A new card, without its text, for plugins that place sealed frames.",
  }),
  cardResolved: defineEvent({
    type: "card_resolved", owner: "C", roles: ["app", "remote", "layer"], capability: "approvals",
    schema: CardResolvedEvent,
    fixture: { type: "card_resolved", ts: 1781270004000, id: "card_0a1b2c3d", outcome: "approved", option: "allow_once" },
    doc: "A card was answered, expired, withdrawn (an interrupt) or cancelled (its session stopped).",
  }),
} as const;

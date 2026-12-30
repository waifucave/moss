// The sealed frames' runtime (spec §5.5; plan §4 E M3): the store behind the per-card frames the sdk's `<Card>` places.
// The app's main process hears the cards with their sealed fields (`card_requested`, the app's role), keeps them, and
// answers each button's frame itself: one frame per sealed element, mounted under its own token — crypto-random,
// twenty bytes, bound at mint to the frame that may answer and the window it sits in — over `card.answer` with the
// desktop's `{via:"device", device, at, signature}` proof signed by the answer key (lane H's). Pure apart from the
// signer, so the tests drive it under Bun.
//
// What never happens here: a plugin reads the sealed fields (the events on the layer's role carry ids only
// (`card_pending`), a plugin's page carries no field's url, each token serves once (the store marks it served),
// and nothing signs except the answer key. A part's
// token is bound to its own document's frame (the mint holds it; the answer's sender's parent must match), the
// fallback's `own` channel to its window's main frame. The channel's lifetime covers the *serve* alone: an answer
// self-expires with a mint's own band (a reader takes their time), and the core's own `card.answer` decides the
// card's fate, not a local guess (S5, S6).
import { randomBytes } from "node:crypto";
import { CardSay, CHILDREN_OWN_CARD_ONLY, cardAnswerSigningInput, checkTicks, KeptTicks, programCardAnswerSigningInput, type AccessKind, UNLOCK_OWN_CARD_ONLY, UnlockEntries } from "@waifucave/moss-protocol";
import type { SealedLook, TokenValue } from "@waifucave/moss-plugin-sdk";
import { PRESS_BOUND_MS, PressBound, type FreshVerdict, type NoneWhy, type PressRef } from "./press-bound";

/** What the app hears of a card: the whole sealed one (`card_requested`, or `card.get`'s re-read for a resolved one a
 *  plugin still shows). The store keeps `hash` and the fields verbatim from the core; nothing else ships anywhere. */
export interface SealedCard {
  id: string;
  kind: string;
  /** A `change` card's subject (`plugin-update`…), as the core sent it. */
  change?: string;
  computer: string | null;
  session?: string;
  bot?: string;
  pluginId?: string;
  /** The plugins whose own card this is, as the core wrote it (a call to that plugin's tool, its moved bot's): a part with
   *  plain `approvals` places these alone. */
  ownedBy?: readonly string[];
  origin: string;
  /** Somebody else than the person wanted it (`CardMeta.wantedByOther`). */
  wantedByOther?: true;
  issuedAt: number;
  expiresAt: number | null;
  hash: string;
  fields: Readonly<Record<string, unknown>>;
  options: readonly { id: string; kind: "approve" | "deny"; label: unknown; remember?: "always"; more?: true }[];
  /** A card that asks whether an app may be used here (protocol/src/access-card.ts), and the Settings row its icon is kept under. */
  access?: AccessKind;
  accessRow?: string;
  /** A plugin OK's (or a group card's) checkboxes, as the core sent them: drawn only on the app's own card page, where the person may change
   *  the ticks, and answered with exactly the ticked ids (`checkTicks`). */
  children?: readonly { id: string; label: unknown; checked: boolean }[];
  /** The card in the engine's own words (`Card.say`), as it sent them: inside the hash the answer covers. */
  say?: CardSay;
}

/** The answer's signature comes from the answer key: the app is the signer of its own frames' answers. */
export interface AnswerSigner {
  sign(message: Uint8Array): Uint8Array;
}

/** One frame's own identity, for the binding and the sender's check: a frame's `processId:routingId` key. */
export type FrameKey =
  | { parent: { processId: number; routingId: number } }
  | { main: { processId: number; routingId: number } };

/** The answer's signer, the device it signs for, and the option a sealed button answers with. */
export interface SealedFrame {
  /** The frame's own token: `se_` + 20 crypto-random bytes' hex (B4's fix, reviewed). */
  token: string;
  cardId: string;
  /** `field:<name>` for a sealed field's frame, `button:<option id>` for a button's, `own` for the app's own card's
   *  page. */
  element: string;
  /** The frame's own window (its page's own answers run there). */
  windowId?: number;
}

export type SealedOutcome = "approved" | "denied" | "expired" | "withdrawn" | "cancelled";

export type SealedValue = {
  type: "text";
  text: string;
} | {
  type: "code";
  code: string;
  language?: string;
} | {
  type: "list";
  items: readonly string[];
} | {
  type: "rows";
  rows: readonly { label: string; value: string; /** A human name (a device's, a bot's, a person's): its joiners may draw (`sealedEscape`). */ name?: true }[];
};

/** The first seal frame's channel, and each's own binding. `parent`: the document frame that asked for the part's
 *  frame (the sender's page's parent in the frame tree must match); `main`: the fallback card's window's main frame
 *  (the sender must be it). */
interface Channel {
  cardId: string;
  element: string;
  at: number;
  windowId?: number;
  tokens?: Readonly<Record<string, TokenValue>>;
  /** A button's look: the mark the core draws on it (✓ ✕ ↗), when the part asked for one the button may wear. */
  look?: SealedLook;
  /** The binding's own key, as `token()` in the store makes it: `p:<pid>:<rid>` for a parent, `m:<pid>:<rid>` for the
   *  main frame. */
  bound?: string;
  /** Set when the scheme served this token's page once; a serve again reads nothing. */
  served?: boolean;
}

const SERVE_TTL_MS = 60_000;
/** An answer's own used-by: `cardAnswerSigningInput`'s `at` inside the check, answered inside the hour of the mint
 *  (a reader takes their time, S5: the serve's ttl is the scheme's alone). */
const ANSWER_TTL_MS = 60 * 60_000;

/** How long after the page said "received" for a press its answer may still be taken, on that press's own fresh report (press-bound.ts: the
 *  report is bound to the press by its number, so it is never older than its press and never another's; the old clock from the report to the
 *  answer, 1,500 ms, lost a press whose page was slow between the two). */
export const FRESH_MAX_AGE_MS = PRESS_BOUND_MS;

/** The app's own fallback card's channel element: the page answers with the user's pick, checked like any button's. */
export const OWN_ELEMENT = "own";

export class SealedFrames {
  private readonly cards = new Map<string, SealedCard>();
  /** A card's channel is gone when its card resolved (the store's own sanity). */
  private readonly resolved = new Set<string>();
  /** A card whose proof the core accepted: served pages' answers carry, and a second answer is "answered already". */
  private readonly answered = new Set<string>();
  /** What the person ticked on a card that still waits: its page is drawn anew whenever the app's own card comes back. */
  private readonly ticked = new KeptTicks();
  /** The window a press came from, by token, bound at the page's first "received" from the sender itself (never a page's word), for a
   *  card minted for no window (the app's own fallback card): the press's mouse-down and the OS cover check are read for it. It is NOT
   *  `windowId`: that one says where a card is held (a window closing folds the cards held in it), and this one never does. */
  private readonly pressWindows = new Map<string, number>();
  /** The frame's channels: one per element of a pending card. */
  private readonly channels = new Map<string, { cardId: string; element: string; at: number; windowId?: number; tokens?: Readonly<Record<string, TokenValue>>; look?: SealedLook; bound?: string; served?: boolean }>();
  /** The answers whose own `card.answer` went out and is not answered back yet: `buildAnswer` burns the channel, the
   *  core's own result (`confirmedAnswer`) sets the card's fate (S6). */
  private readonly pending = new Map<string, string>();
  /** The channel an answer in flight spent, by card: put back if the core refuses the answer (the same frame, on its
   *  own binding and within its own time, may answer again: "Couldn't confirm — try again"), gone once it accepts. */
  private readonly spent = new Map<string, [string, { cardId: string; element: string; at: number; windowId?: number; tokens?: Readonly<Record<string, TokenValue>>; look?: SealedLook; bound?: string; served?: boolean }]>();
  /** The frame tokens whose page has reported itself visible (IOv2), for the fallback rule (§5.5: only show the
   *  fallback when no plugin has both buttons visible within 2 s). */
  private readonly visible = new Set<string>();
  /** Each sealed page's numbered press: "received", the press's own fresh report, one answer (press-bound.ts). */
  private readonly pressBound: PressBound;

  constructor(private readonly now: () => number = Date.now) {
    this.pressBound = new PressBound(now);
  }

  /** The store takes the app's incoming cards off the core events and the re-reads. */
  /** The cards that ask to unlock a screen, and whether they have a field for its password. */
  unlocks = new UnlockEntries(async () => undefined);

  fromCore(card: unknown): void {
    const c = card as Partial<SealedCard>;
    if (c === null || typeof c !== "object" || typeof c.id !== "string" || typeof c.hash !== "string" || !Array.isArray(c.options)) return;
    this.cards.set(c.id, {
      id: c.id, kind: String(c.kind ?? "tool"), ...(typeof c.change === "string" ? { change: c.change } : {}), computer: c.computer ?? null, session: c.session, bot: c.bot,
      pluginId: c.pluginId, ...(Array.isArray(c.ownedBy) ? { ownedBy: c.ownedBy.filter((x): x is string => typeof x === "string") } : {}), origin: String(c.origin ?? "user"), ...(c.wantedByOther === true ? { wantedByOther: true as const } : {}), issuedAt: Number(c.issuedAt ?? this.now()),
      expiresAt: c.expiresAt == null ? null : Number(c.expiresAt), hash: c.hash, fields: c.fields ?? {}, options: c.options,
      ...(Array.isArray(c.children) ? { children: c.children } : {}), ...sayOf(c.say),
      ...(c.access === "app" || c.access === "foreground" ? { access: c.access } : {}), ...(typeof c.accessRow === "string" ? { accessRow: c.accessRow } : {}),
    });
  }

  /** Whether any sealed card is pending (known to the app, not answered or cancelled, not past its expiry). Deliberately not
   *  per window: a card pending anywhere keeps the window still, since moving it under the pointer would defeat "a click
   *  counts only while the button is visible and uncovered". */
  anyPending(): boolean {
    for (const [id, c] of this.cards) {
      if (this.resolved.has(id) || this.answered.has(id)) continue;
      if (c.expiresAt !== null && c.expiresAt <= this.now()) continue;
      return true;
    }
    return false;
  }

  /** lane HS (the reviewer's S): after a reconnect's list, the cards this store knew before the connection that the engine no
   *  longer holds (answered, expired or withdrawn while the connection was down: their `card_resolved` reached no one) are
   *  dropped as withdrawn. A card first heard during the connect is never in `before`, so a card raised then stays. */
  dropUnlisted(before: readonly string[], listed: readonly string[]): string[] {
    const keep = new Set(listed);
    const gone = before.filter((id) => !keep.has(id) && this.isPending(id));
    for (const id of gone) this.resolvedOutcome(id, "withdrawn");
    return gone;
  }

  /** The earliest expiry still ahead among the pending cards (the stand-down is decided again then). */
  nextExpiry(): number | undefined {
    let next: number | undefined;
    for (const [id, c] of this.cards) if (this.isPending(id) && c.expiresAt !== null && (next === undefined || c.expiresAt < next)) next = c.expiresAt;
    return next;
  }

  /** lane HS (R12): the still-pending cards a window holds sealed frames of. A frame alone proves nothing about who draws the
   *  card (a plugin mints frames of its own bot's cards anywhere): `drawerExempt` (host-stacking.ts) decides with the placement. */
  pendingHeldIn(windowId: number): string[] {
    const out = new Set<string>();
    for (const ch of this.channels.values()) if (ch.windowId === windowId && this.isPending(ch.cardId)) out.add(ch.cardId);
    return [...out];
  }

  /** Every card that still waits, oldest first (known, not answered or resolved, not past its expiry). */
  pendingIds(): string[] {
    return [...this.cards.keys()].filter((id) => this.isPending(id));
  }

  /** Whether one card still waits (known, not answered or resolved, not past its expiry). */
  isPending(id: string): boolean {
    const c = this.cards.get(id);
    return c !== undefined && !this.resolved.has(id) && !this.answered.has(id) && (c.expiresAt === null || c.expiresAt > this.now());
  }

  /** Whether an answer to this card is on its way to the core (`buildAnswer` went out, `confirmedAnswer` has not come back). */
  isAnswering(id: string): boolean {
    return this.pending.has(id);
  }

  /** One card, pending or resolved. */
  get(id: string): SealedCard | undefined {
    return this.cards.get(id);
  }

  /** A card the core says is elsewhere now: its channel dies, and its frames' loads get nothing. */
  cancelled(id: string): void {
    this.cards.delete(id);
    this.resolved.add(id);
    this.dropChannels(id);
  }

  /** The own page's word that the person changed a box: exactly the boxes ticked on it now. Ids the card has no box for change nothing. */
  keepTicks(token: string, ids: readonly string[]): boolean {
    const ch = this.channels.get(token), card = ch !== undefined && ch.element === OWN_ELEMENT ? this.cards.get(ch.cardId) : undefined;
    return card !== undefined && this.ticked.keep(card, ids);
  }

  /** A card's boxes as its page draws them now. */
  childrenOf(card: SealedCard): SealedCard["children"] {
    return this.ticked.of(card);
  }

  private dropChannels(cardId: string): void {
    this.ticked.forget(cardId);
    for (const [t, ch] of [...this.channels]) if (ch.cardId === cardId) this.channels.delete(t);
    this.spent.delete(cardId);
  }

  /** Mints one frame's channel: one per element of a pending card, `card.frame`'s channel in the app's own hands. The
   *  binding carries the frame that may answer (a part's token hangs on its document's own frame; the fallback's
   *  `own` on its window's main frame), the window it sits in, and the part's `card.*` tokens (the page's own tokens
   *  go in alone, the part's resolved ones). Same element, same card, same document's frame: replaces the older token; the
   *  menu row that allows once and raises the level stands beside the button of the same option, so each keeps its own
   *  (two documents placing the same card's button, the island's and the conversation's, each keep their own: a token
   *  bound to one frame never answers for another). A card past its non-user expiry, or resolved, mints none. */
  mint(cardId: string, element: string, bind?: FrameKey, windowId?: number, tokens?: Readonly<Record<string, TokenValue>>, look?: SealedLook): { token: string; card: SealedCard } | undefined {
    if (this.resolved.has(cardId) || this.answered.has(cardId)) return undefined;
    const card = this.cards.get(cardId);
    if (card === undefined) return undefined;
    if (card.expiresAt !== null && card.expiresAt <= this.now()) return undefined;
    const token = `se_${randomBytes(20).toString("hex")}`;
    const bound = bind !== undefined ? bindKey(bind) : undefined;
    for (const [t, ch] of [...this.channels]) if (ch.cardId === cardId && ch.element === element && ch.bound === bound && (ch.look === "next") === (look === "next")) this.channels.delete(t);
    this.channels.set(token, { cardId, element, at: this.now(), ...(windowId !== undefined ? { windowId } : {}), ...(tokens !== undefined ? { tokens: { ...tokens } } : {}), ...(look !== undefined ? { look } : {}), ...(bound !== undefined ? { bound } : {}) });
    this.onMinted?.(cardId, element, windowId);
    return { token, card };
  }

  /** Hears each frame minted (the card, the element, the window): the app's timing lines. */
  onMinted?: (cardId: string, element: string, windowId: number | undefined) => void;

  /** Whether a card asks about an app: its own page is a small card. */
  isSmall(cardId: string): boolean {
    return this.cards.get(cardId)?.access !== undefined;
  }

  /** The card a frame token was minted for, as the core sealed it. */
  sealedCardOf(token: string): SealedCard | undefined {
    const ch = this.channels.get(token);
    return ch === undefined ? undefined : this.cards.get(ch.cardId);
  }

  /** The element a frame token was minted for (`field:<name>`, `button:<option>`, `own`). */
  elementOf(token: string): string | undefined {
    return this.channels.get(token)?.element;
  }

  /** The scheme's single serve of a frame's page: once, before its ttl runs. The token is 20 crypto-random bytes
   *  and single-use, so no header gate is needed. The answer's channel stays. */
  serve(token: string): { card: SealedCard; element: string; windowId?: number; tokens?: Readonly<Record<string, TokenValue>>; look?: SealedLook } | undefined {
    const ch = this.channels.get(token);
    if (ch === undefined || ch.served === true || this.now() - ch.at > SERVE_TTL_MS) return undefined;
    ch.served = true;
    return { card: this.cards.get(ch.cardId)!, element: ch.element, ...(ch.windowId !== undefined ? { windowId: ch.windowId } : {}), ...(ch.tokens !== undefined ? { tokens: ch.tokens } : {}), ...(ch.look !== undefined ? { look: ch.look } : {}) };
  }

  /** Who a token's channel belongs to, for the sender's own binding's check: the frame key the mint bound it to, or
   *  undefined (a token that never bound, or past its band). */
  boundOf(token: string): string | undefined {
    return this.channels.get(token)?.bound;
  }

  /** The card a token's channel belongs to. */
  cardOf(token: string): string | undefined {
    return this.channels.get(token)?.cardId;
  }

  /** Binds the window a token's page pressed from, once (a later call changes nothing). A token that is not a live channel binds nothing. */
  bindPressWindow(token: string, windowId: number): void {
    if (!this.channels.has(token) || this.pressWindows.has(token)) return;
    if (this.pressWindows.size >= 256) this.pressWindows.delete(this.pressWindows.keys().next().value!);
    this.pressWindows.set(token, windowId);
  }

  /** The window a press of this token comes from: the one it was minted for, else the one its page pressed from. */
  pressWindowOf(token: string): number | undefined {
    return this.channels.get(token)?.windowId ?? this.pressWindows.get(token);
  }

  /** The window a frame token was minted for, if it was minted for one. */
  windowOf(token: string): number | undefined {
    return this.channels.get(token)?.windowId;
  }

  /** The button of `cardId` that takes the key in a window: placed there with the key's caps, and showing now. */
  keyButton(cardId: string, windowId: number): string | undefined {
    for (const [token, ch] of this.channels) if (ch.cardId === cardId && ch.windowId === windowId && ch.look === "key" && this.visible.has(token)) return token;
    return undefined;
  }

  /** The look a token's button was placed with. */
  lookOf(token: string): SealedLook | undefined {
    return this.channels.get(token)?.look;
  }

  /** Records that a frame's page has reported itself visible or not (IOv2). */
  markVisible(token: string, visible: boolean): void {
    if (visible) this.visible.add(token);
    else this.visible.delete(token);
  }

  /** The page said "received" for a press (its number in its load, press-bound.ts). Only a number above the last of this token's page, in the
   *  load the token's first press named, opens a press. */
  notePress(token: string, press: PressRef): "ok" | "another page load" | "not newer" {
    return this.pressBound.note(token, press);
  }

  /** The report a press asked for (a new observer the page made at the press): whether the button showed whole and uncovered right
   *  then. It is the press's own (same number, after its "received"), one per press, and `takeFresh` spends it with the answer. */
  noteFresh(token: string, press: PressRef, seen: boolean, late = false): "ok" | "no press" | "another press" | "another page load" | "second report" | "already used" {
    return this.pressBound.report(token, press, seen, late);
  }

  /** Spends the press's fresh report for its answer: "ok" if it said the button showed uncovered, "covered" if it said otherwise (or the
   *  page's limit ran out), "none" if the answer has no report of its own press to ride on (no press, another press or load, spent,
   *  over the bound, no report: `noneWhy` says which). */
  takeFresh(token: string, press: PressRef | undefined): FreshVerdict {
    return this.pressBound.take(token, press);
  }

  /** Why the last `takeFresh` that said "none" said it. */
  get noneWhy(): NoneWhy | undefined {
    return this.pressBound.lastWhy;
  }

  /** Whether a frame's page has reported itself visible (its IOv2 verdict): what the smoke run waits for before it
   *  presses, since the page refuses presses it hasn't seen yet. */
  isTokenVisible(token: string): boolean {
    return this.visible.has(token);
  }

  /** Whether a card's approve and deny buttons both show (the fallback rule: only show the fallback when no
   *  plugin has both buttons on screen and visible within 2 s). Matched to the card's own options: at least one
   *  visible button channel for an approve option, and at least one for a deny option. A plugin that places only
   *  Approve never cancels the fallback alone. With a window, only that window's frames count (which surface shows them). */
  buttonsVisible(cardId: string, windowId?: number | ((window: number | undefined) => boolean)): boolean {
    const card = this.cards.get(cardId);
    if (card === undefined) return false;
    // A card with boxes is drawn only on the app's own card (a part's buttons carry no ticks): never "in place" in a part, so the own card stands.
    if ((card.children?.length ?? 0) > 0 || this.unlocks.fieldOf(card.id) !== undefined) return false;
    // A card whose other answers are behind "More options" is in place when every answer it keeps in view shows.
    const inView = card.options.filter((o) => o.more !== true);
    if (inView.length > 0 && inView.length < card.options.length) {
      const seen = new Set<string>();
      for (const [t, ch] of this.channels) if (ch.cardId === cardId && this.visible.has(t) && !(typeof windowId === "function" ? !windowId(ch.windowId) : windowId !== undefined && ch.windowId !== windowId)) seen.add(ch.element);
      return inView.every((o) => seen.has(`button:${o.id}`));
    }
    const approveIds = new Set(card.options.filter((o) => o.kind === "approve").map((o) => o.id));
    const denyIds = new Set(card.options.filter((o) => o.kind === "deny").map((o) => o.id));
    if (approveIds.size === 0 || denyIds.size === 0) return false;
    let approveSeen = false;
    let denySeen = false;
    for (const [t, ch] of this.channels) {
      if (ch.cardId !== cardId || !ch.element.startsWith("button:")) continue;
      if (typeof windowId === "function" ? !windowId(ch.windowId) : windowId !== undefined && ch.windowId !== windowId) continue;
      if (!this.visible.has(t)) continue;
      const optionId = ch.element.slice("button:".length);
      if (approveIds.has(optionId)) approveSeen = true;
      if (denyIds.has(optionId)) denySeen = true;
    }
    return approveSeen && denySeen;
  }

  /** The pending cards with frames in a window, and what they said no longer holds: a closed window's frames are gone (their
   *  marks dropped, their channels die with it: an answer carrying one is unknown); a document of the window loaded again
   *  (`documentKey`, the `p:process:routing` its button frames are bound under) has its frames' marks cleared, so an old
   *  document whose page never said it left (a crashed renderer, a removed frame) is not counted as still showing a button. A
   *  reload names every card that has a channel in the window. */
  windowGone(windowId: number, closed: boolean, documentKey?: string): string[] {
    const held = new Set<string>();
    for (const [t, ch] of [...this.channels]) {
      if (ch.windowId !== windowId || !this.isPending(ch.cardId)) continue;
      if (closed) { held.add(ch.cardId); this.visible.delete(t); this.channels.delete(t); }
      // A reload names only the cards whose frames hang under the document that loaded again: another document's reload in the
      // same window (a third party's frame) changes nothing of theirs.
      else if (documentKey !== undefined && ch.bound === documentKey) { held.add(ch.cardId); this.visible.delete(t); }
    }
    return [...held];
  }

  /** Binds a channel to a frame key after the page has loaded (the fallback's own window's main frame isn't known at
   *  mint time). Fail-closed: a channel with no binding never answers. */
  bindChannel(token: string, frameKey: string): void {
    const ch = this.channels.get(token);
    if (ch !== undefined) ch.bound = frameKey;
  }

  /** The card a token's answer runs for, and its option's default (a button's own; the own page's pick names theirs).
   *  Past the answer's own band (an hour from the mint) or unknown: undefined. */
  private channelOf(token: string): { card: SealedCard; element: string } | undefined {
    const ch = this.channels.get(token);
    if (ch === undefined || this.now() - ch.at > ANSWER_TTL_MS) return undefined;
    return { card: this.cards.get(ch.cardId)!, element: ch.element };
  }

  /** An element's default answer: a button's own option (its channel's), or undefined for the `own` page (its pick
   *  names theirs). */
  optionOf(token: string): string | undefined {
    const ch = this.channels.get(token);
    if (ch === undefined || !ch.element.startsWith("button:")) return undefined;
    return ch.element.slice("button:".length);
  }

  /** Builds the answer's proof ({via:"device", device, at, signature}, B2), burns the channel, and holds the truth of
   *  the answer on the store's own books until the core's own answer (`confirmedAnswer`) reads it: a lost `card.answer`
   *  call doesn't kill the card (S6's fix — the mark goes on accepted answers only). `frameKey` is the sender's own
   *  key, checked against the mint's binding (B4: the token's own sender, always). */
  // lane HS: `program`, for a program with its own key (the background host): its proof names it and signs card-answer/3.
  buildAnswer(token: string, option: string | undefined, children: readonly string[] | undefined, frameKey: string, signer: AnswerSigner, device: string, at = this.now(), program?: "host" | "moss"): { proof: { via: "device"; device: string; at: number; signature: string; program?: "host" | "moss" }; card: SealedCard; kids?: readonly string[] } | { error: string } {
    const ch = this.channels.get(token);
    const card = ch !== undefined ? this.cards.get(ch.cardId) : undefined;
    if (ch === undefined || card === undefined || this.now() - ch.at > ANSWER_TTL_MS || ch.bound !== frameKey) return { error: "no such sealed button" };
    const whole = ch.element === OWN_ELEMENT;
    if (whole === false && !ch.element.startsWith("button:")) return { error: "a field's frame answers nothing" };
    const want = whole ? undefined : ch.element.slice("button:".length);
    const pick = option ?? want;
    if (pick === undefined) return { error: "a button answers its own option" };
    const opt = card.options.find((o) => o.id === pick);
    if (opt === undefined || (!whole && pick !== want)) return { error: "a button answers its own option" };
    if (this.answered.has(card.id)) return { error: "that card is answered already" };
    if (this.pending.has(card.id)) return { error: "that card is answering already" };
    // The boxes: an approve is signed with exactly the ticked ids of boxes this card carries (each once), a deny with none, and a card whose
    // boxes can't be drawn whole is never approved. A part's own button carries no ticks, so it never approves a card that has boxes.
    if (!whole && opt.kind === "approve" && (card.children?.length ?? 0) > 0) return { error: CHILDREN_OWN_CARD_ONLY };
    if (!whole && opt.kind === "approve" && this.unlocks.fieldOf(card.id) !== undefined) return { error: UNLOCK_OWN_CARD_ONLY };
    const ticks = checkTicks(card.children, opt.kind, children);
    if (!ticks.ok) return { error: ticks.why };
    this.channels.delete(token);
    this.spent.set(card.id, [token, ch]);
    const kids = ticks.ticks === undefined ? undefined : [...ticks.ticks];
    // lane HS: start
    const input = program === undefined
      ? cardAnswerSigningInput({ id: card.id, hash: card.hash, option: pick, at, children: kids })
      : programCardAnswerSigningInput({ program, id: card.id, hash: card.hash, option: pick, at, children: kids });
    const sig = signer.sign(new TextEncoder().encode(input));
    this.pending.set(card.id, pick);
    return { proof: { via: "device", device, at, signature: Buffer.from(sig).toString("base64"), ...(program !== undefined ? { program } : {}) }, card, ...(kids !== undefined ? { kids } : {}) };
    // lane HS: end
  }

  /** Whether a press of this token is a "Review in MOSS": a part's own approve button (the island's, a plugin page's) on a card that has
   *  boxes. It answers nothing; it brings the app's own card, which draws the boxes, forward. */
  needsReview(token: string, option?: string): boolean {
    const ch = this.channels.get(token);
    const card = ch === undefined ? undefined : this.cards.get(ch.cardId);
    if (ch === undefined || card === undefined || !this.isPending(card.id) || !ch.element.startsWith("button:") || ((card.children?.length ?? 0) === 0 && this.unlocks.fieldOf(card.id) === undefined)) return false;
    const pick = option ?? ch.element.slice("button:".length);
    return card.options.find((o) => o.id === pick)?.kind === "approve";
  }

  /** The core's own answer marked the card's fate: its frames' business ends either way, and the store's own pending
   *  pick stands for the display that still shows it. */
  confirmedAnswer(cardId: string, accepted: boolean): void {
    const pick = this.pending.get(cardId);
    if (accepted === true && pick !== undefined) {
      this.answered.add(cardId);
      const card = this.cards.get(cardId);
      if (card !== undefined) (card as { picked?: string }).picked = pick;
    }
    // A refused answer leaves the card able to answer again from this desktop: only the core's own outcome closes
    // the card's frames. An accepted answer burns them.
    this.pending.delete(cardId);
    if (accepted === true) this.dropChannels(cardId);
    else {
      // The refused answer's frame answers again, on the channel it had (its binding and its time unchanged), unless
      // the card was resolved or the channel replaced meanwhile.
      const back = this.spent.get(cardId);
      this.spent.delete(cardId);
      if (back !== undefined && !this.resolved.has(cardId) && !this.answered.has(cardId) && this.cards.has(cardId)) {
        const [token, ch] = back;
        if (![...this.channels.values()].some((c) => c.cardId === cardId && c.element === ch.element)) this.channels.set(token, ch);
      }
    }
  }

  /** The core events' reason to drop or keep a card's frames: an outcome names what closed it, and every outcome ends
   *  the frames' business (the core takes the first answer). */
  resolvedOutcome(id: string, outcome: SealedOutcome): void {
    this.dropChannels(id);
    if (outcome === "approved" || outcome === "denied") {
      this.answered.add(id);
    } else this.cards.delete(id);
  }

  /** For the tests: how many cards and live channels are held. */
  get size(): { cards: number; channels: number } {
    return { cards: this.cards.size, channels: this.channels.size };
  }
}

function bindKey(k: FrameKey): string {
  const f = "parent" in k ? k.parent : k.main;
  return ("parent" in k ? "p:" : "m:") + `${f.processId}:${f.routingId}`;
}

/** The engine's words for a card, taken only as the protocol has them; anything else leaves the card to this app's own headings. */
function sayOf(say: unknown): { say?: CardSay } {
  const r = say === undefined ? undefined : CardSay.safeParse(say);
  return r?.success === true ? { say: r.data } : {};
}

/** The proof carries the card's content the hash binds (B's contract), never the app-side extras. */
export function cardContentOf(card: SealedCard): unknown {
  return { id: card.id, hash: card.hash, kind: card.kind, fields: card.fields, options: card.options, ...(card.computer !== null ? { computer: card.computer } : {}) };
}

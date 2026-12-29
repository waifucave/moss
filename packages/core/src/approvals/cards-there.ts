// The cards of the person's coding sessions and of their bots on every environment of theirs (the owner's rulings:
// §5.5, item 91, and of 2026-12-23): a card is raised and judged by the environment that runs the session, and the others show it too.
//
// * **Shown here**: that environment says that its cards changed (`list.changed`), and this one reads its list (`card.list`, by the one door), which holds
//   only what this computer may have. Shown in this computer's own apps: a card of a coding session that is listed here under that same environment, and
//   a card of a bot that is here too, whatever of the bot's raised it (its conversation, a routine's run, an agent of its own).
// * **On a phone linked to this one**: a phone that is paired with that environment too, and that it names for this card: whoever may have a card
//   is its word alone, since it can check only the keys it has. It goes on to no other phone, and to no other environment, from here.
// * **Answered here**: by this computer's own app or such a phone, with that device's own signature, which goes to that environment as it is
//   (`card.answer`, by the one door). That one checks it as it checks every device's, and the first answer closes the card everywhere. Nothing about an answer is
//   decided here.
// * **Away**: the card stays and says that its environment can't be reached (`away`), and so does an answer. Once a link is back the list is read
//   again.
import { Card, CardId, CardOutcome, DeviceId, type CardMeta } from "@waifucave/moss-protocol";
import { z } from "zod";
import type { AnswerOrigin, AnswerResult, ApprovalBroker, ApprovalEvent, CardAnswer, CardRecord } from "../contracts/approval-broker";
import { cardMetaOf } from "../contracts/approval-broker";
import { ContractError, type Unsubscribe } from "../contracts/common";
import { awayWords } from "../links/away";
import { OlderPlace } from "../agents/older-place";
import type { DurableSessionHost } from "../sessions/durable-host";

/** Cards of one environment shown here at a time, and answered ones remembered. */
const SHOWN_MAX = 100, GONE_MAX = 500;
/** What an environment says with its changed cards: which of the phones paired with it may have each. */
const Phones = z.object({ phones: z.record(CardId, z.array(DeviceId).max(64)).optional() });
/** What it says when they changed. */
export const CardsChanged = Phones.extend({ type: z.literal("cards_changed") });
const List = z.object({ cards: z.array(z.unknown()).max(10_000) });
const Got = z.object({ outcome: CardOutcome.optional(), resolvedAt: z.number().int().nonnegative().optional(), option: z.string().max(64).optional(), device: z.string().max(64).optional() });
const Answered = z.object({ accepted: z.boolean(), reason: z.string().max(500).optional() });

export interface CardLinks {
  host: Pick<DurableSessionHost, "get" | "keptHere" | "watch"> & Partial<Pick<DurableSessionHost, "setRemoteCards">>;
  /** This computer's device: the one whose key its own apps sign with. */
  device: string;
  /** The person's other environments whose link is up. */
  up(): readonly string[];
  /** Whether the person has this bot here. */
  bot(id: string): boolean;
  /** Whether `computer` is one of the person's environments now. */
  paired(computer: string): boolean;
  /** The phones paired with this environment that can answer cards. */
  phones?(): readonly string[];
  /** Whether the person lets phones answer cards here. */
  phonesAnswer?(): boolean;
  /** Tells `computer` that the cards of sessions kept here changed. */
  tell(computer: string, what: z.infer<typeof Phones>): Promise<unknown>;
  /** The person's own call on `computer`, by the one door (`KeptThere.act`). */
  call(computer: string, method: "card.list" | "card.get" | "card.answer", params: Record<string, unknown>): Promise<unknown>;
  log?(line: string): void;
}

interface Shown { card: Card; computer: string; /** Its environment, as the person reads it. */ name: string; /** The phones it may go on to. */ phones: readonly string[] }
type Broker = Pick<ApprovalBroker, "cards" | "get" | "frameChannel" | "answer" | "answerableBy" | "watch">;
const key = (computer: string): string => computer.toLowerCase();

/** This environment's broker, with the cards of the others beside its own. */
export class CardsEverywhere implements Omit<Broker, "answer"> {
  /** What each environment listed last, shown here or not (yet). */
  readonly #listed = new Map<string, Card[]>();
  readonly #shown = new Map<string, Shown>();
  readonly #gone = new Map<string, { record: CardRecord; phones: readonly string[] }>();
  readonly #listeners = new Set<(e: ApprovalEvent) => void>();
  readonly #reading = new Map<string, { again: boolean }>();
  readonly #older = new Set<string>();
  /** The phones each environment named for its cards, by card. */
  readonly #phones = new Map<string, Record<string, string[]>>();
  readonly #names = new Map<string, string>();
  readonly #marks = new Set<(card: Card) => void>();
  readonly #offs: Unsubscribe[] = [];
  #links: CardLinks | undefined;
  #telling = false;

  constructor(private readonly o: { broker: Broker }) {}

  /** The sessions and the links, once they are there. */
  join(links: CardLinks): void {
    this.#links = links;
    this.#offs.push(this.o.broker.watch((e) => {
      const card = e.type === "requested" ? e.card : this.o.broker.get(e.cardId)?.card;
      if (card === undefined || !this.#mine(card) || this.#telling) return;
      this.#telling = true;
      queueMicrotask(() => { this.#telling = false; for (const c of links.up()) if (!this.#older.has(key(c))) void this.#tell(c); });
    }), links.host.watch((v) => { for (const [c, cards] of this.#listed) if (cards.some((card) => card.session === v.id)) this.#show(c); }));
  }

  /** A card of this environment's that the others show: a bot's, or one of a coding session that is kept here. */
  #mine(card: Card): boolean {
    const v = card.session === undefined ? undefined : this.#links!.host.get(card.session);
    return card.bot !== undefined || (v !== undefined && v.private !== true && v.kind === "coding" && v.bot === undefined && this.#links!.host.keptHere(v.id));
  }

  async #tell(computer: string): Promise<void> {
    const { broker } = this.o, links = this.#links; // (let go when the engine stops, also while one is told)
    if (links === undefined) return;
    const phones = links.phones?.() ?? [];
    const may = broker.cards().filter((c) => this.#mine(c)).slice(0, SHOWN_MAX).flatMap((c) => { const who = phones.filter((d) => broker.answerableBy(c.id, d)); return who.length === 0 ? [] : [[c.id, who] as const]; });
    try { await links.tell(computer, may.length === 0 ? {} : { phones: Object.fromEntries(may) }); } catch (err) {
      if (err instanceof OlderPlace) this.#older.add(key(computer));
      // (Away: its next link tells it.)
      links.log?.(`cards: ${computer} wasn't told that this environment's cards changed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** A link to `computer` is up: it reads this environment's cards, as this one reads its. */
  up(computer: string): void { this.#older.delete(key(computer)); void this.#tell(computer); this.#reached(computer); }

  /** The link to `computer` is down: its cards say so. */
  down(computer: string): void { this.#reached(computer); }

  #reached(computer: string): void {
    for (const s of this.#shown.values()) if (s.computer === key(computer)) for (const fn of [...this.#marks]) fn(this.#seen(s));
  }

  /** A shown card with what is to be said of its environment now. */
  #seen(s: Shown): Card {
    const card = structuredClone(s.card);
    return this.#links?.up().some((c) => key(c) === s.computer) === true ? card : { ...card, away: s.name };
  }

  /** Hears a shown card again when its environment can't be reached any more, or can again. */
  watchReached(fn: (card: Card) => void): Unsubscribe { this.#marks.add(fn); return () => void this.#marks.delete(fn); }

  /** `computer` says that its cards changed. */
  heard(computer: string, raw: unknown = {}): { ok: true } {
    this.#phones.set(key(computer), Phones.parse(raw).phones ?? {});
    this.#names.set(key(computer), computer);
    void this.#read(computer);
    return { ok: true };
  }

  /** The person's environments changed: the cards of one that was removed go. */
  /** Or their bots did. */
  refresh(): void { for (const c of [...this.#listed.keys()]) this.#show(c); }

  async #read(computer: string): Promise<void> {
    const links = this.#links;
    if (links === undefined) return;
    const busy = this.#reading.get(key(computer));
    if (busy !== undefined) { busy.again = true; return; }
    const now = { again: true };
    this.#reading.set(key(computer), now);
    try {
      while (now.again) {
        now.again = false;
        const cards = List.parse(await links.call(computer, "card.list", {})).cards.flatMap((c) => {
          const card = Card.safeParse({ ...(c as object), away: undefined });
          // (A newer MOSS's: it is answered there.)
          if (!card.success) links.log?.(`cards: one of ${computer}'s can't be shown by this MOSS`);
          // As it came, with what a newer MOSS says beside what this one knows: its hash is over all of it, and a phone checks that.
          const { away: _away, ...whole } = c as Card;
          return card.success ? [whole as Card] : [];
        });
        this.#listed.set(key(computer), cards);
        this.#show(key(computer));
      }
    } catch (err) {
      links.log?.(`cards: ${computer}'s couldn't be read: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.#reading.delete(key(computer));
      // A reconnect or card change may have requested a fresh list while a read
      // on the old connection was still pending. A failed read must not consume it.
      if (now.again && this.#links === links) void this.#read(computer);
    }
  }

  /** What is shown of one environment's cards, after its list, its sessions or the pairing changed. */
  #show(computer: string): void {
    const links = this.#links!;
    const paired = links.paired(computer);
    if (!paired) { this.#listed.delete(computer); this.#phones.delete(computer); }
    const now = (this.#listed.get(computer) ?? []).filter((card) => {
      const v = card.session === undefined ? undefined : links.host.get(card.session);
      const its = card.bot !== undefined ? links.bot(card.bot) : v !== undefined && v.kind === "coding" && v.bot === undefined && !links.host.keptHere(v.id) && key(v.computer) === computer;
      return its && this.o.broker.get(card.id) === undefined && !this.#gone.has(card.id);
    }).slice(0, SHOWN_MAX);
    const ids = new Set(now.map((c) => c.id));
    let changed = false;
    for (const [id, s] of this.#shown) if (s.computer === computer && !ids.has(id)) {
      changed = true;
      void this.#close(id, s, paired);
    }
    for (const card of now) {
      const phones = this.#phones.get(computer)?.[card.id] ?? [], known = this.#shown.get(card.id);
      if (known !== undefined) { known.phones = phones; continue; }
      const shown: Shown = { card, computer, name: this.#names.get(computer) ?? computer, phones };
      changed = true;
      this.#shown.set(card.id, shown);
      this.#emit({ type: "requested", card: this.#seen(shown) });
    }
    if (changed) links.host.setRemoteCards?.([...this.#shown.values()].flatMap(({ card }) => card.session ?? []));
  }

  /** It is closed where it was raised: so it is here, with what that environment says of its end. */
  async #close(id: string, s: Shown, ask: boolean): Promise<void> {
    this.#shown.delete(id);
    const record: CardRecord = { card: s.card, outcome: "withdrawn" };
    this.#gone.set(id, { record, phones: s.phones });
    if (this.#gone.size > GONE_MAX) this.#gone.delete(this.#gone.keys().next().value!);
    if (ask) try {
      const got = Got.parse(await this.#links!.call(s.computer, "card.get", { id }));
      if (got.outcome !== undefined) Object.assign(record, { outcome: got.outcome, ...(got.resolvedAt === undefined ? {} : { resolvedAt: got.resolvedAt }), ...(got.option === undefined ? {} : { optionId: got.option }), ...(got.device === undefined ? {} : { device: got.device }) });
    } catch { /* Away again, or it keeps the card no longer: it is closed all the same. */ }
    this.#emit({ type: "resolved", cardId: id, outcome: record.outcome!, ...(record.optionId === undefined ? {} : { optionId: record.optionId }), ...(record.device === undefined ? {} : { device: record.device }) });
  }

  #emit(e: ApprovalEvent): void { for (const fn of [...this.#listeners]) fn(e); }

  /** What a plugin hears of a card (`cardMetaOf`). Its session is named only where this environment has that session: an agent run here for another
   *  one's bot is that one's to open. */
  meta(card: Card): CardMeta {
    const meta = cardMetaOf(card), { session, ...rest } = meta;
    return session === undefined || this.#links === undefined || this.#links.host.get(session) !== undefined ? meta : rest;
  }

  cards(): Card[] { return [...this.o.broker.cards(), ...[...this.#shown.values()].map((s) => this.#seen(s))]; }
  get(id: string): CardRecord | undefined {
    const shown = this.#shown.get(id);
    return this.o.broker.get(id) ?? structuredClone(shown === undefined ? this.#gone.get(id)?.record : { card: this.#seen(shown) });
  }
  /** Another environment's card is for this computer's own apps, and for a phone that environment named for it. */
  answerableBy(id: string, device: string | undefined): boolean {
    const s = this.#shown.get(id) ?? this.#gone.get(id);
    if (s === undefined) return this.o.broker.answerableBy(id, device);
    return device === undefined || (this.#links?.phonesAnswer?.() !== false && s.phones.includes(device));
  }
  /** (None for another environment's card: it is answered with a signature only.) */
  frameChannel(id: string): string | undefined { return this.o.broker.frameChannel(id); }

  async answer(id: string, a: CardAnswer, from: AnswerOrigin): Promise<AnswerResult | { why: string }> {
    const s = this.#shown.get(id), links = this.#links;
    if (s === undefined || links === undefined) return this.#gone.has(id) ? "already-answered" : this.o.broker.answer(id, a, from);
    // This computer's own app, or the phone itself: each with its own key.
    const by = from.role === "app" && from.device === undefined ? links.device : from.role === "remote" && from.device !== undefined && this.answerableBy(id, from.device) ? from.device : undefined;
    if (by === undefined || a.proof.via !== "device" || a.proof.device !== by) return "bad-origin";
    const { computer } = s;
    try {
      const r = Answered.parse(await links.call(computer, "card.answer", { id, hash: a.hash, option: a.optionId, proof: a.proof, ...(a.children ? { children: [...a.children] } : {}) }));
      void this.#read(computer);
      return r.accepted ? "accepted" : { why: r.reason ?? "It wasn't taken." };
    } catch (err) {
      const there = s.name;
      links.log?.(`cards: an answer didn't reach ${there}: ${err instanceof Error ? err.message : String(err)}`);
      return { why: err instanceof ContractError && ["offline", "timeout", "closed", "computer_offline"].includes(err.code) ? awayWords(there, { out: () => !links.paired(computer), there: "this is answered there" }) : `${there} didn't take the answer.` };
    }
  }

  watch(fn: (e: ApprovalEvent) => void): Unsubscribe {
    const off = this.o.broker.watch(fn);
    this.#listeners.add(fn);
    return () => { off(); this.#listeners.delete(fn); };
  }

  close(): void { for (const off of this.#offs.splice(0)) off(); this.#listeners.clear(); this.#marks.clear(); this.#links?.host.setRemoteCards?.([]); this.#links = undefined; }
}

// The cards that belong to no conversation: a plugin to allow (installed from a terminal, say), a setting, a device. No chat shows them, so on a phone they
// would wait behind the bell alone. Each is pushed once, as a card of a chat is, and its notification goes when it is over.
import type { Unsubscribe } from "../contracts/common";
import type { ApprovalBroker } from "../contracts/approval-broker";
import type { Card } from "@waifucave/moss-protocol";
import type { CoreNoticeSink, PhoneHow } from "./core-updates";
import { notifyLine } from "./service";

type Update = Parameters<CoreNoticeSink["core"]>[0];

const isLoose = (c: Card): boolean => c.session === undefined && c.bot === undefined;
/** What it asks, as its own heading says it. */
const headingOf = (c: Card): string => {
  const title = c.fields.title;
  return notifyLine(c.say?.title ?? c.say?.ask ?? (title !== undefined && "text" in title ? title.text : ""), 120);
};

export class LooseCards {
  readonly #waiting = new Set<string>();
  readonly #off: Unsubscribe;

  constructor(private readonly broker: Pick<ApprovalBroker, "watch" | "cards" | "answerableBy">, private readonly o: {
    phone(update: Update, how: PhoneHow): void;
    /** One was answered, or withdrawn: the phones' numbers and notifications follow (`PhoneAlerts.settle`). */
    over(): void;
  }) {
    // (Those that wait already were told of when they came.)
    for (const c of broker.cards()) if (isLoose(c)) this.#waiting.add(c.id);
    this.#off = broker.watch((e) => {
      if (e.type === "resolved") {
        if (this.#waiting.delete(e.cardId)) o.over();
        return;
      }
      if (!isLoose(e.card) || this.#waiting.has(e.card.id)) return;
      this.#waiting.add(e.card.id);
      const title = headingOf(e.card);
      // Once what asked for it has gone on: a card that is settled in the same step wakes nobody.
      queueMicrotask(() => { if (this.#waiting.has(e.card.id)) o.phone({ kind: "card", card: e.card.id }, title === "" ? {} : { title }); });
    });
  }

  /** One entry for each, as `CoreNotices.waiting` has them for the conversations. */
  waiting(): Update[] { return [...this.#waiting].map((card) => ({ kind: "card", card })); }

  /** Whether this paired phone may be told of it: not the phone a card is about, where it may not answer. */
  tells(card: string, phone: string): boolean { return this.broker.answerableBy(card, phone); }

  close(): void { this.#off(); this.#waiting.clear(); }
}

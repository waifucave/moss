// The broker's cards as `core.event`s (C-M3 item 2; protocol approvals.ts): `card_requested` with the sealed card for
// the app and remote clients, `card_pending` (the card without its text) for plugins with `approvals`, and
// `card_resolved` for all three. The sender (`MossServer.coreEvent`) then routes each by role, area and capability.
import type { ApprovalBroker } from "../contracts/approval-broker";
import { cardMetaOf } from "../contracts/approval-broker";
import type { Unsubscribe } from "../contracts/common";
import { topPluginIdOf, type Card, type CardMeta } from "@waifucave/moss-protocol";
import type { CoreEventInput, CoreEventOptions } from "../ipc/core-events";

/** Who hears a card (the owner's ruling for plain `approvals`, 2026-11-17): a plugin holding `approvals.all` (what the island,
 *  the pill and the window's own parts hold: every card), and with `approvals` alone, a plugin the card's `ownedBy` names, by
 *  top-level id: the plugin whose tool's call raised it, in any session or bot's turn, and the plugin its bot was moved from.
 *  A card the core's own tools raised, a session's card of no plugin's tool, a plugin's OK or a change from Settings reaches
 *  `approvals.all` alone. No plugin's id decides it: `capabilities` is what the plugin was granted and may use now. */
export const cardAudience = (card: { ownedBy?: readonly string[] }) => (pluginId: string, capabilities: readonly string[]): boolean =>
  capabilities.includes("approvals") && (capabilities.includes("approvals.all") || (card.ownedBy ?? []).includes(topPluginIdOf(pluginId)));

/** A broker that says itself what a plugin hears of a card (`CardsEverywhere.meta`); any other's is the card without its text. */
export interface SaysMeta { meta?(card: Card): CardMeta }
export const metaOf = (b: SaysMeta, card: Card): CardMeta => b.meta?.(card) ?? cardMetaOf(card);

/** Tells again of a card another environment raised, when that one can't be reached any more, or can again: the same card with its `away`. */
export function cardReachEvents(shown: { watchReached(fn: (card: Card) => void): Unsubscribe } & Pick<ApprovalBroker, "answerableBy"> & SaysMeta, send: (event: CoreEventInput, opts?: CoreEventOptions) => unknown, now: () => number): Unsubscribe {
  return shown.watchReached((card) => {
    send({ type: "card_requested", ts: now(), card }, { exceptDevice: (device) => !shown.answerableBy(card.id, device) });
    send({ type: "card_pending", ts: now(), card: metaOf(shown, card) }, { forPlugin: cardAudience(card) });
  });
}

/** Forwards `broker`'s events to `send` (the server's `coreEvent`), stamped with the shared clock's `now`. */
export function approvalCoreEvents(broker: Pick<ApprovalBroker, "watch" | "answerableBy"> & SaysMeta, send: (event: CoreEventInput, opts?: CoreEventOptions) => unknown, now: () => number): Unsubscribe {
  // A resolved card is told to the plugins that heard it raised, and to no others.
  const owners = new Map<string, { ownedBy?: readonly string[] }>();
  return broker.watch((e) => {
    const ts = now();
    if (e.type === "requested") {
      owners.set(e.card.id, e.card.ownedBy === undefined ? {} : { ownedBy: e.card.ownedBy });
      // A card about a device, or a computer's alone, is never sent to a device that may not answer it.
      send({ type: "card_requested", ts, card: e.card }, { exceptDevice: (device) => !broker.answerableBy(e.card.id, device) });
      send({ type: "card_pending", ts, card: metaOf(broker, e.card) }, { forPlugin: cardAudience(e.card) });
      return;
    }
    const owner = owners.get(e.cardId) ?? {};
    owners.delete(e.cardId);
    send({
      type: "card_resolved", ts, id: e.cardId, outcome: e.outcome,
      ...(e.optionId === undefined ? {} : { option: e.optionId }), ...(e.device === undefined ? {} : { device: e.device }),
    }, { forPlugin: cardAudience(owner), exceptDevice: (device) => !broker.answerableBy(e.cardId, device) });
  });
}

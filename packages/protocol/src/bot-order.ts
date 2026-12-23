// How the person's own order of their bots is applied and changed (`bot.order`), the same in the desktop's list and on the phones
// (`BotOrder.swift` and `BotOrder.kt` are this file in their language, held to the same cases: `test/bot-order-cases.json`). Pure
// and dependency-free (its own subpath, `@waifucave/moss-protocol/bot-order`).
//
// The pinned ones stand on top in his order. The others stand by their last message until he moves a bot; from then on his order
// counts and nothing jumps, and a bot he hasn't placed (a new one) stands at the end.

export interface OrderOfBots { pinned: string[]; others?: string[] }
export interface OrderedBot { id: string; name: string; lastAt?: number }

export function arrangeBots<T extends OrderedBot>(bots: readonly T[], order: OrderOfBots): { pinned: T[]; others: T[] } {
  const by = new Map(bots.map((b) => [b.id, b] as const));
  const take = (ids: readonly string[]): T[] => ids.flatMap((id) => {
    const bot = by.get(id);
    by.delete(id);
    return bot === undefined ? [] : [bot];
  });
  const pinned = take(order.pinned);
  if (order.others === undefined) {
    const rest = [...by.values()].sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return { pinned, others: rest };
  }
  const placed = take(order.others);
  return { pinned, others: [...placed, ...by.values()] };
}

/** The order once `id` stands at `index` of the pinned or of the others, counted without it. */
export function placeBot(bots: readonly OrderedBot[], order: OrderOfBots, id: string, to: { pinned: boolean; index: number }): OrderOfBots {
  const now = arrangeBots(bots, order);
  const pinned = now.pinned.map((b) => b.id).filter((x) => x !== id), others = now.others.map((b) => b.id).filter((x) => x !== id);
  const group = to.pinned ? pinned : others;
  group.splice(Math.max(0, Math.min(group.length, to.index)), 0, id);
  return { pinned, others };
}

/** Pin puts a bot last among the pinned, Unpin first among the others. Neither is a move: the others go on standing by their last
 *  message where they did. */
export function pinBot(bots: readonly OrderedBot[], order: OrderOfBots, id: string, pinned: boolean): OrderOfBots {
  if (order.others !== undefined) return placeBot(bots, order, id, { pinned, index: pinned ? Number.MAX_SAFE_INTEGER : 0 });
  const rest = order.pinned.filter((x) => x !== id);
  return { pinned: pinned ? [...rest, id] : rest };
}

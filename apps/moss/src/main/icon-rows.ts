// The bots as the menu on MOSS's icon lists them (moss-app-release/icon-menu): in the person's own order, each with what is new there.
import type { IconRow } from "@waifucave/moss-app-release/icon-menu";
import { windowText } from "../shared/window-words";
import { needsYou } from "../shared/needs-you";
import type { MossView } from "../shared/view";

/** `undefined`: the bots aren't all read yet, and the menu stays as it is. */
export function botIconRows(view: Pick<MossView, "bots" | "cards" | "secretPrompts" | "pieces" | "botsLoading">): IconRow[] | undefined {
  if (view.pieces.bots !== "ready" || view.botsLoading === true) return undefined;
  const waiting = needsYou(view);
  const row = (b: MossView["bots"][number]): IconRow => ({ id: b.id, title: b.name, ...(waiting.has(b.id) ? { news: windowText("moss.bots.menu.waiting") } : b.unread ? { news: windowText("moss.bots.new") } : {}) });
  // Who needs the person stands before who only wrote; the menu puts both on top.
  return [...view.bots.filter((b) => waiting.has(b.id)), ...view.bots.filter((b) => !waiting.has(b.id))].map(row);
}

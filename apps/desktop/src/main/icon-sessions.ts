// The coding sessions as the menu on MOSS Code's icon lists them (moss-app-release/icon-menu): those that wait for the person, then the
// last ones. Kept from the engine's list and its `session_changed` events, as `waiting.ts`. Pure.
import type { IconRow } from "@waifucave/moss-app-release/icon-menu";
import type { SessionView } from "@waifucave/moss-protocol";
import { kitText } from "../../../../packages/plugin-sdk/src/ui/kit-text";
import { recentCode } from "../code-menu";
import type { WaitingRow } from "./waiting";

type Seen = Pick<SessionView, "id" | "kind" | "title" | "status" | "updatedAt" | "archived" | "needsYou" | "sideOf" | "chat" | "bot">;

export class IconSessions {
  readonly #seen = new Map<string, Seen>();

  /** The engine's whole list, on a new connection: what it doesn't hold is gone. */
  list(views: readonly Seen[]): void {
    this.#seen.clear();
    for (const v of views) this.#take(v, v.updatedAt);
  }
  hear(v: Seen): void {
    const had = this.#seen.get(v.id);
    // Its place moves when a turn begins or ends, not with each step of one: two that work at once would trade places all the while.
    this.#take(v, had !== undefined && had.status === v.status ? had.updatedAt : v.updatedAt);
  }
  gone(id: string): void { this.#seen.delete(id); }

  /** `waiting`: the bell's rows (a side chat that asks stands under its session, and is what opens). */
  rows(waiting: readonly WaitingRow[], say: (key: "moss.kit.codeMenu.new" | "moss.kit.codeMenu.iconNeeds") => string = kitText): IconRow[] {
    const asks = new Set(waiting.map((w) => w.id));
    return [
      ...waiting.map((w) => ({ id: w.open, title: w.title || say("moss.kit.codeMenu.new"), news: say("moss.kit.codeMenu.iconNeeds") })),
      ...recentCode([...this.#seen.values()]).filter((r) => !asks.has(r.id)).map((r) => ({ id: r.id, title: r.untitled ? say("moss.kit.codeMenu.new") : r.title })),
    ];
  }

  #take(v: Seen, at: number): void {
    // A bot's own tasks stand with the bot.
    if (v.kind !== "coding" || v.bot !== undefined) return;
    const { id, kind, title, status, archived, needsYou, sideOf, chat } = v;
    this.#seen.set(id, { id, kind, title, status, updatedAt: at, archived, needsYou, sideOf, chat });
  }
}

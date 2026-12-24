// MOSS Code's window has two sides, switched at the sidebar's top: chats (`SessionView.chat`) and coding. What the window shows says which
// one it is on; a page that belongs to neither (Settings, the plugins, an app) leaves it where it was.
import type { SessionView } from "@waifucave/moss-plugin-sdk";
import { chatOf } from "@waifucave/moss-plugin-sdk/chat-versions";
import type { ShellRoute } from "./Shell";

export type Side = "chat" | "code";
/** The side, and the last place on each, to go back to. */
export interface Sides { side: Side; last: Partial<Record<Side, ShellRoute>> }

/** The page that starts a chat, and the one that starts a coding session. */
export const newRoute = (side: Side): ShellRoute => ({ route: "new", params: side === "chat" ? { chat: "1" } : {} });

/** The side a route is on; undefined for one of neither, and for a session not known yet. */
export function sideOf(route: ShellRoute | undefined, session: Pick<SessionView, "chat"> | undefined): Side | undefined {
  if (route?.route === "new") return route.params.chat !== undefined ? "chat" : "code";
  if (route?.route === "start") return "code";
  return route?.route === "agent" && session !== undefined ? (session.chat !== undefined ? "chat" : "code") : undefined;
}

/** The strip's tabs with the session shown: a chat has one, whichever of its versions that shows. */
export function withTab(tabs: readonly string[], shown: string, sessions: readonly SessionView[] | undefined): readonly string[] {
  if (tabs.includes(shown)) return tabs;
  const at = sessions?.find((s) => s.id === shown);
  const same = at?.chat === undefined ? undefined : tabs.find((id) => { const s = sessions!.find((x) => x.id === id); return s?.chat !== undefined && chatOf(s) === chatOf(at); });
  return same === undefined ? [...tabs, shown] : tabs.map((id) => (id === same ? shown : id));
}

/** Where the switch leads: the last place on that side while it is still there, else where the side begins. */
export function placeOn(side: Side, last: Sides["last"], sessions: readonly SessionView[] | undefined): ShellRoute {
  const was = last[side];
  const there = was !== undefined && (was.route !== "agent" || sessions?.some((s) => s.id === was.params.session && s.archived !== true) === true);
  return there ? was : side === "chat" ? newRoute("chat") : { route: "start", params: {} };
}

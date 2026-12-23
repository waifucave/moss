// The chats' side of the sidebar: the switch between chats and coding at its top, and the chats under "Recents", the newest first, the rest
// behind "View all".
import { useKept } from "@waifucave/moss-plugin-sdk/ui";
import { useId, type ReactNode } from "react";
import { IconChat, IconChevronDown, IconChevronRight, IconCode } from "./icons";
import { S } from "./strings";
import { needsYouCount, type SidebarRoute, type SidebarSession } from "./types";

export type Side = "chat" | "code";
/** How many chats "Recents" shows before "View all". */
export const RECENTS = 8;

export function SideSwitch({ side, waits, onSide }: { side: Side; waits?: Side | undefined; onSide: (side: Side) => void }) {
  const half = (which: Side, label: string, icon: ReactNode) => {
    const name = waits === which && side !== which ? S.sideWaits(label) : label;
    return (
      <button type="button" className="cl-sidebar__switch-option" aria-pressed={side === which} aria-label={name} title={name} data-waits={(waits === which && side !== which) || undefined} onClick={() => onSide(which)}>
        {icon}
      </button>
    );
  };
  return <div className="cl-sidebar__switch" role="group" aria-label={S.sides}>{half("chat", S.sideChat, <IconChat />)}{half("code", S.sideCode, <IconCode />)}</div>;
}

/** The first of them, and any past those that is open or waits for the person. */
export function shownChats(chats: readonly SidebarSession[], all: boolean, route: SidebarRoute): readonly SidebarSession[] {
  return all ? chats : chats.filter((c, i) => i < RECENTS || (route.kind === "agent" && route.agentId === c.id) || needsYouCount(c.needsYou) > 0);
}

export function Recents({ chats, route, row }: { chats: readonly SidebarSession[]; route: SidebarRoute; row: (chat: SidebarSession) => ReactNode }) {
  const [folded, setFolded] = useKept<boolean>("sidebar.recentsFolded", false);
  const [all, setAll] = useKept<boolean>("sidebar.recentsAll", false);
  const list = useId();
  return (
    <li className="cl-sidebar__project" data-folded={folded || undefined}>
      <div className="cl-sidebar__project-head">
        <button type="button" className="cl-sidebar__project-toggle" aria-expanded={!folded} aria-controls={folded ? undefined : list} onClick={() => setFolded(!folded)}>
          <span className="cl-sidebar__project-name">{S.recents}</span>
          {folded ? <IconChevronRight /> : <IconChevronDown />}
        </button>
      </div>
      {!folded && (chats.length === 0 ? <div className="cl-sidebar__empty" id={list}>{S.noChats}</div> : (
        <ul className="cl-sidebar__sessions" id={list}>
          {shownChats(chats, all, route).map(row)}
          {chats.length > RECENTS && (
            <li><button type="button" className="cl-sidebar__row cl-sidebar__row--nested cl-sidebar__view-all" onClick={() => setAll(!all)}>{all ? S.viewFewer : S.viewAll}</button></li>
          )}
        </ul>
      ))}
    </li>
  );
}

import { windowText } from "./window-text";
import { windowLanguage } from "@waifucave/moss-plugin-sdk/ui";
// The conversations the person's agents had outside MOSS, listed beside the sidebar as "Nest under" lists the sessions: a search, and one line for each
// with its folder and when it was last used. A pick takes it in; the sidebar itself holds only what is in MOSS.
import { ChoiceMenu } from "@waifucave/moss-plugin-sdk/choice-menu";
import { useLayoutEffect, useState, type RefObject } from "react";
import { MenuPlace, sessionsFound } from "./SessionMenu";
import { S } from "./strings";
import type { OutsideRow } from "./types";

/** "Just now", "5 min ago", "2 h ago", then the day, as the system writes one. */
export function lastUsed(at: number, now: number): string {
  const min = Math.floor((now - at) / 60_000);
  if (min < 1) return windowText("moss.sidebar.dynamic.now");
  if (min < 60) return windowText("moss.sidebar.dynamic.minutes", { min });
  if (min < 24 * 60) return windowText("moss.sidebar.dynamic.hours", { hours: Math.floor(min / 60) });
  const day = new Date(at);
  return day.toLocaleDateString(windowLanguage(), { day: "numeric", month: "short", ...(day.getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" }) });
}

const folderOf = (path: string) => path.split("/").filter((x) => x !== "").at(-1) ?? S.noFolder;

export function OutsideList({ opener, beside, looking, rows, failed, onOpen, onClose }: {
  opener: RefObject<HTMLButtonElement | null>;
  /** Nothing in the window waits for an answer: the list may stand over the conversation. */
  beside: boolean;
  looking: boolean;
  rows: readonly OutsideRow[];
  failed: readonly string[];
  onOpen(token: string): void;
  onClose(): void;
}) {
  const [words, setWords] = useState("");
  const [now] = useState(() => Date.now());
  // Opened from the search window its row may have come only now, and lie out of sight.
  const [, setThere] = useState(false);
  useLayoutEffect(() => { opener.current?.scrollIntoView?.({ block: "nearest" }); setThere(true); }, [opener]);
  if (opener.current === null) return null;
  const { rows: found, limited } = sessionsFound(rows, words, (r) => `${r.folder} ${r.agent ?? ""}`);
  const note = [looking ? S.looking : rows.length === 0 ? (failed.length === 0 ? S.noneOutside : "") : found.length === 0 ? S.noSuchSession : limited ? S.sessionsLimited : "", failed.length > 0 ? S.notAsked(failed) : ""].filter((x) => x !== "").join(" ");
  return (
    <MenuPlace opener={opener} beside=".cl-sidebar__find" width={beside ? 520 : 296} over={beside} past={beside} size={found.length + note.length}>
      <ChoiceMenu label={S.outside} side="start" place="below" opener={opener} onClose={onClose}
        find={{ label: S.searchSessions, value: words, onChange: setWords }} {...(note === "" ? {} : { note })}
        sections={found.length === 0 ? [] : [{ items: found.map((r) => ({
          id: r.token, label: r.title, action: true, value: [r.agent, folderOf(r.folder), r.updatedAt === undefined ? undefined : lastUsed(r.updatedAt, now)].filter((x) => x !== undefined).join(" · "), onPick: () => onOpen(r.token),
        })) }]} />
    </MenuPlace>
  );
}

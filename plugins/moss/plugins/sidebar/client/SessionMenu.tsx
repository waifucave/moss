// A session's menu (the look reference of 2026-12-22): what can be done with it, each with the letter that does it while the menu is open.
// It hangs from the row's three dots and stays inside the sidebar's width, so it never lies over a conversation or a request waiting in it.
import { ChoiceMenu, type MenuItem } from "@waifucave/moss-plugin-sdk/choice-menu";
import { MossIcon, type MossIconName } from "@waifucave/moss-plugin-sdk/ui";
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { S } from "./strings";

export interface SessionMenuProps {
  /** The menu's place: under this button, its right edge on the button's row. */
  opener: RefObject<HTMLButtonElement | null>;
  row: { title: string; branch?: string; pinned?: boolean; archived?: boolean; pr?: string };
  ownWindow: boolean;
  onOpenPr?: () => void;
  onWindow?: () => void;
  onPin?: () => void;
  onRename?: () => void;
  onCopyId?: () => void;
  onCopyBranch?: () => void;
  onArchive?: () => void;
  onDelete?: () => void;
  onClose: () => void;
}

const WIDTH = 248;

export function SessionMenu(p: SessionMenuProps) {
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top: number } | undefined>(undefined);
  const row = p.opener.current?.closest<HTMLElement>("li");
  // In the window's own box, over the sidebar's list (which would cut it), at the row's place in it.
  const host = p.opener.current?.closest<HTMLElement>(".cl-window") ?? document.body;
  useLayoutEffect(() => {
    if (row == null || box.current === null) return;
    const r = row.getBoundingClientRect(), of = host.getBoundingClientRect(), h = box.current.offsetHeight, room = of.bottom;
    // Under the row; over it where the window ends first.
    const top = r.bottom + 4 + h > room - 8 && r.top - 4 - h > of.top + 8 ? r.top - 4 - h : r.bottom + 4;
    setAt({ left: Math.max(8, r.right - of.left - Math.min(WIDTH, r.width)), top: Math.max(8, top - of.top) });
  }, [row, host]);
  const icon = (name: MossIconName) => <MossIcon name={name} size={16} />;
  const item = (id: string, label: string, on: (() => void) | undefined, name: MossIconName, hotkey?: string, more: Partial<MenuItem> = {}): MenuItem[] =>
    on === undefined ? [] : [{ id, label, action: true, icon: icon(name), onPick: on, ...(hotkey === undefined ? {} : { hotkey }), ...more }];
  const sections = [
    { items: [...item("pr", S.openPr, p.onOpenPr, "pull-request", "G"), ...item("window", p.ownWindow ? S.showWindow : S.openInWindow, p.onWindow, "window", "O")] },
    { items: [...item("pin", p.row.pinned ? S.unpin : S.pin, p.onPin, "pin", "P"), ...item("rename", S.rename, p.onRename, "edit", "R")] },
    { items: [...item("copy-id", S.copyId, p.onCopyId, "copy"), ...item("copy-branch", S.copyBranch, p.onCopyBranch, "branch")] },
    { items: [...item("archive", p.row.archived ? S.putBack : S.archive, p.onArchive, "archive", "A"), ...item("delete", S.deleteSession, p.onDelete, "trash", "Backspace", { danger: true })] },
  ].filter((s) => s.items.length > 0);
  return createPortal(
    <div ref={box} className="cl-sidebar__menu" style={at === undefined ? { visibility: "hidden" } : { left: at.left, top: at.top, width: Math.min(WIDTH, row?.clientWidth ?? WIDTH) }}>
      <ChoiceMenu label={S.menuOf(p.row.title)} side="start" place="below" sections={sections} opener={p.opener} onClose={p.onClose} />
    </div>,
    host,
  );
}

// A session's menu (the look reference of 2026-12-22): what can be done with it, each with the letter that does it while the menu is open.
// It hangs from the row's three dots inside the sidebar's width. A row's own menu stands beside it, over the conversation; while a request waits
// there it stands under it instead, so no menu ever lies over a request.
import { ChoiceMenu, type MenuItem } from "@waifucave/moss-plugin-sdk/choice-menu";
import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { S } from "./strings";
import type { TranscriptView } from "./types";

export interface SessionMenuProps {
  /** The menu's place: under this button, its right edge on the button's row. */
  opener: RefObject<HTMLButtonElement | null>;
  row: { title: string; pinned?: boolean; archived?: boolean; level?: string; transcript?: TranscriptView; chat?: true };
  ownWindow: boolean;
  /** Nothing in the window waits for an answer: a row's own menu may stand beside this one, over the conversation. */
  beside: boolean;
  onOpenPr?: () => void;
  onWindow?: () => void;
  onFolder?: () => void;
  onProgram?: (id: string) => void;
  programs?: () => Promise<readonly { id: string; name: string }[]>;
  onUnread?: () => void;
  onPin?: () => void;
  onRename?: () => void;
  /** Its label, the ones other sessions have, and the change of it (`new`: a name is asked for). */
  labels?: { on?: string; all: readonly string[]; onPick(label: string | null): void; onNew(): void };
  /** The other environments it can move to, and the pick of one: the page that moves it opens. */
  moveTo?: readonly string[];
  onMove?: (to: string) => void;
  /** The projects it can go into, by their names. */
  projects?: readonly { id: string; name: string }[];
  onProject?: (project: string) => void;
  /** Goes on from its last answer in a session of its own. */
  onBranchOff?: () => void;
  onLevel?: () => void;
  /** How much of its work its conversation shows. */
  onTranscript?: (view: TranscriptView) => void;
  /** Writes the conversation into a file, where the person's own dialog puts it. */
  onExport?: () => void;
  /** Whether its environment stays awake for it, and the switch of that. */
  awake?: { on: boolean; onSwitch(on: boolean): void };
  onCopyId?: () => void;
  onCopyBranch?: () => void;
  onArchive?: () => void;
  onDelete?: () => void;
  /** Whether its environment isn't one of the person's any more: then it isn't deleted, it goes off the lists. */
  isOut?: () => Promise<boolean>;
  onClose: () => void;
}

/** The window's bar. */
const BAR = 45;

/** Where a menu `h` high stands in its window: under its row, over it where the window ends first. Where neither side has the room it stands on
 *  the window's foot, over the row itself: always whole in the window, which it would otherwise push up as its first row takes the focus. Never over
 *  the window's bar, whose own buttons lie there: in the smallest window it scrolls inside (its greatest height, styles.css). */
export function menuTop(row: { top: number; bottom: number }, h: number, win: { top: number; bottom: number }): number {
  const top = row.bottom + 4 + h <= win.bottom - 8 ? row.bottom + 4 : row.top - 4 - h >= win.top + BAR ? row.top - 4 - h : win.bottom - 8 - h;
  return Math.max(BAR, Math.min(top, win.bottom - 8 - h) - win.top);
}

/** A menu's place: in the window's own box, hung from the opener's row (`beside`), within the row's width and flush with its end. */
export function MenuPlace({ opener, beside, width, over = false, whole = false, children }: { opener: RefObject<HTMLButtonElement | null>; beside: string; width: number; /** Its rows' own menus stand beside it, past the sidebar. */ over?: boolean; /** It stands on `beside`'s own left edge, as wide as that. */ whole?: boolean; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top: number } | undefined>(undefined);
  const row = opener.current?.closest<HTMLElement>(beside);
  // In the window's own box, over the sidebar's list (which would cut it), at the row's place in it.
  const host = opener.current?.closest<HTMLElement>(".cl-window") ?? document.body;
  // The room under the bar, for the menu's greatest height.
  const room = { "--cl-menu-room": `${Math.max(120, host.clientHeight - BAR - 8)}px` } as CSSProperties;
  useLayoutEffect(() => {
    if (row == null || box.current === null) return;
    const r = row.getBoundingClientRect(), of = host.getBoundingClientRect(), h = box.current.offsetHeight;
    setAt({ left: whole ? r.left - of.left : Math.max(8, r.right - of.left - Math.min(width, r.width)), top: menuTop(r, h, of) });
  }, [row, host, width, whole]);
  return createPortal(
    <div ref={box} className="cl-sidebar__menu" data-over={over || undefined} data-row={whole || undefined} style={at === undefined ? { ...room, visibility: "hidden" } : { ...room, left: at.left, top: at.top, width: whole ? row?.clientWidth : Math.min(width, row?.clientWidth ?? width) }}>{children}</div>,
    host,
  );
}

export function SessionMenu(p: SessionMenuProps) {
  const [programs, setPrograms] = useState<readonly { id: string; name: string }[]>([]);
  const ask = useRef(p.programs);
  useEffect(() => { let live = true; void ask.current?.().then((found) => { if (live) setPrograms(found); }, () => undefined); return () => { live = false; }; }, []);
  const [out, setOut] = useState(false);
  const askOut = useRef(p.isOut);
  useEffect(() => { let live = true; void askOut.current?.().then((is) => { if (live) setOut(is); }, () => undefined); return () => { live = false; }; }, []);
  const item = (id: string, label: string, on: (() => void) | undefined, hotkey?: string, more: Partial<MenuItem> = {}): MenuItem[] =>
    on === undefined ? [] : [{ id, label, action: true, onPick: on, ...(hotkey === undefined ? {} : { hotkey }), ...more }];
  const sub = (id: string, label: string, items: MenuItem[]): MenuItem[] => (items.length === 0 ? [] : [{ id, label, submenu: { label, sections: [{ items }] } }]);
  // (A chat is short unless every step was asked for.)
  const view = p.row.transcript ?? (p.row.chat === true ? "short" : "standard");
  const transcript: MenuItem[] = p.onTranscript === undefined ? [] : [{ id: "transcript", label: S.transcript, value: S.transcriptViews[view], submenu: { label: S.transcript, intro: S.transcriptKey, sections: [{ items: (p.row.chat === true ? ["short", "all"] as const : ["short", "standard", "all"] as const).map((v) => ({ id: `transcript-${v}`, label: S.transcriptViews[v], checked: v === view, onPick: () => p.onTranscript!(v) })) }] } }];
  const copies = [...item("copy-id", S.copyId, p.onCopyId), ...item("copy-branch", S.copyBranch, p.onCopyBranch)];
  const stays: MenuItem[] = p.awake === undefined ? [] : [{ id: "awake", label: S.keepAwake, on: p.awake.on, onPick: () => p.awake!.onSwitch(!p.awake!.on) }];
  const further = [{ items: copies }, { items: stays }].filter((s) => s.items.length > 0);
  const more: MenuItem[] = further.length === 0 ? [] : [{ id: "more", label: S.sessionMore, submenu: { label: S.sessionMore, sections: further } }];
  // Where it works, and which project it belongs to: a title over each only where there are both.
  const places = p.onMove === undefined ? [] : (p.moveTo ?? []).flatMap((to) => item(`move:${to}`, to, () => p.onMove!(to)));
  const into = p.onProject === undefined ? [] : (p.projects ?? []).flatMap((x) => item(`project:${x.id}`, x.name, () => p.onProject!(x.id)));
  const moves = [...(places.length > 0 ? [{ ...(into.length > 0 ? { title: S.toEnvironment } : {}), items: places }] : []), ...(into.length > 0 ? [{ title: S.toProject, items: into }] : [])];
  const sections = [
    { items: [...item("pr", S.openPr, p.onOpenPr, "G"), ...sub("open", S.openIn, [...item("window", p.ownWindow ? S.showWindow : S.openInWindow, p.onWindow), ...item("folder", S.openInFolder, p.onFolder), ...(p.onProgram === undefined ? [] : programs.flatMap((x) => item(`program:${x.id}`, x.name, () => p.onProgram!(x.id))))])] },
    { items: [...item("pin", p.row.pinned ? S.unpin : S.pin, p.onPin, "P"), ...item("unread", S.markUnread, p.onUnread, "U"), ...item("rename", S.rename, p.onRename, "R"), ...(p.labels === undefined ? [] : sub("label", S.label, [
      ...p.labels.all.map((l, n) => ({ id: `label-${n}`, label: l, checked: l === p.labels!.on, onPick: () => p.labels!.onPick(l) })),
      ...item("label-new", S.labelNew, p.labels.onNew), ...(p.labels.on === undefined ? [] : item("label-none", S.labelNone, () => p.labels!.onPick(null))),
    ]))] },
    { items: moves.length === 0 ? [] : [{ id: "move", label: S.move, submenu: { label: S.move, sections: moves } }] },
    { items: [
      ...item("branch", S.branchOff, p.onBranchOff, "F"),
      ...item("export", S.exportSession, p.onExport),
      ...transcript,
      ...item("level", S.permissions, p.onLevel, undefined, { opens: true, ...(p.row.level === undefined ? {} : { value: p.row.level }) }),
      ...more,
    ] },
    { items: [...item("archive", p.row.archived ? S.putBack : S.archive, p.onArchive, "A"), ...item("delete", out ? S.takeOffLists : S.deleteSession, p.onDelete, "Backspace", { danger: true })] },
  ].filter((s) => s.items.length > 0);
  return (
    <MenuPlace opener={p.opener} beside="li" width={296} over={p.beside}>
      <ChoiceMenu label={S.menuOf(p.row.title)} side="start" place="below" sections={sections} opener={p.opener} onClose={p.onClose} />
    </MenuPlace>
  );
}

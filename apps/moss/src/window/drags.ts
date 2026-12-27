// A file is dragged from where it shows (a reply, the strip, its tab in the bar): onto a bot in the list or onto the page, where it is attached
// to the message being written to that bot, or out of the window, where it is a file like any other (`dragOut`: main hands it to the system).
import { createContext, useEffect, useRef, type DragEvent } from "react";
import type { Attachment, ShownFile } from "../shared/view";
import { bridge } from "./bridge";

/** What a dragged file is called in the window's own drags; its value is the `ShownFile`. */
export const FILE = "application/x-moss-file";
/** The bot whose files are drawn below here. */
export const FilesOf = createContext<string | undefined>(undefined);
/** The reply's file opens beside the conversation. Keep the two file contexts
 *  independent of the strip, so a conversation doesn't import the whole library. */
export const FilePreview = createContext<((file: Attachment) => void) | undefined>(undefined);

/** Makes an element one to drag a file by, where the app can hand one on (`handFile`). A picture inside it must say `draggable={false}`, or the picture goes instead. */
export const dragOf = (file: ShownFile | undefined): { draggable?: true; onPointerDown?: () => void; onDragStart?: (e: DragEvent) => void } => file === undefined || bridge().handFile === undefined ? {} : {
  draggable: true,
  onPointerDown: () => {
    const mine: { is: boolean } = ready = { is: false };
    void bridge().dragOut?.(file, false).then((is) => { mine.is = is; }, () => undefined);
  },
  onDragStart: (e) => {
    // The system's own drag, which leaves the window; over it again the file comes in like any other. One that isn't ready stays inside.
    if (ready.is) { ready = { is: false }; e.preventDefault(); void bridge().dragOut?.(file, true); return; }
    e.dataTransfer.effectAllowed = "copy"; e.dataTransfer.setData(FILE, JSON.stringify(file));
  },
};
/** Whether the file under the pressed button can be handed to the system. */
let ready: { is: boolean } = { is: false };

/** Takes files that are let go of over a bot's face (`bot`) or over the page (none: the bot that is open). What is under them wears `data-drop`. */
export function useFileDrops(take: (what: { file: ShownFile } | { files: readonly File[] }, bot: string | undefined) => void) {
  const under = useRef<Element | null>(null);
  const mark = (el: Element | null): void => {
    if (under.current === el) return;
    under.current?.removeAttribute("data-drop");
    el?.setAttribute("data-drop", "");
    under.current = el;
  };
  useEffect(() => {
    const end = (): void => mark(null);
    window.addEventListener("dragend", end);
    return () => window.removeEventListener("dragend", end);
  }, []);
  const place = (e: DragEvent): Element | null => {
    const has = e.dataTransfer.types.includes(FILE) || e.dataTransfer.types.includes("Files");
    return has && e.target instanceof Element ? e.target.closest("[data-bot-row], .middle") : null;
  };
  const over = (e: DragEvent): void => {
    const at = place(e);
    mark(at);
    if (at === null) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  };
  return {
    // Marked as it comes in, too: a quick hand is on the card's own page before it has moved over this one twice.
    onDragEnter: over,
    onDragOver: over,
    onDragLeave: (e: DragEvent) => { if (!(e.relatedTarget instanceof Node)) mark(null); },
    onDropCapture: () => mark(null),
    onDrop: (e: DragEvent) => {
      const at = place(e);
      if (at === null) return;
      e.preventDefault();
      const said = e.dataTransfer.getData(FILE), bot = at.getAttribute("data-bot-row") ?? undefined;
      if (said !== "") take({ file: JSON.parse(said) as ShownFile }, bot);
      else if (e.dataTransfer.files.length > 0) take({ files: [...e.dataTransfer.files] }, bot);
    },
  };
}

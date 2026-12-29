import type { HTMLAttributes, ReactNode } from "react";

export type LibraryKind = "page" | "document" | "sheet" | "slides" | "picture" | "video" | "sound" | "file";
/** One file, as the engine lists it (`library.list`). */
export interface LibraryItem {
  id: string; name: string; kind: LibraryKind; at: number; size?: number;
  /** `chat`: that session is a chat. */
  session?: string; title?: string; chat?: true; computer: string; project?: { id: string; name: string };
  /** The bot it is of: of its conversation or a routine's run (no `session` then), or its agent's. */
  bot?: { id: string; name: string };
  /** The person made it here, with no session: its folder as it is named, and its tree path where it can be changed. */
  own?: { folder: string; path?: string };
  /** On an environment that can't be reached now, and nowhere else. */
  off?: true;
  /** The library keeps it, under these ids: it can be deleted from it. `attached`: the person sent it; `bot`: of that bot's conversation. */
  kept?: { files: readonly string[]; attached?: true; bot?: string };
}
export type LibraryFilter = "all" | "page" | "document" | "sheet" | "slides" | "picture" | "video" | "other";
/** Everything, what the sessions made, or the person's own. In the bots' app the bots' and the sessions' stand apart, and what the person sent is theirs. */
export type LibraryFrom = "all" | "sessions" | "own" | LibraryBy;
export type LibraryBy = "by.bots" | "by.sessions" | "by.person";
export type LibrarySort = "newest" | "oldest" | "name";
export type LibraryLook = "grid" | "list";
export interface LibraryPreview { picture?: string; text?: string }
/** The file shown beside the list; undefined while it is read. */
export interface LibraryShown { text?: string; cut?: boolean; url?: string; mediaType?: string; why?: string; /** A page that loads something from the internet. */ partsAway?: boolean }

export interface LibraryProps {
  /** One session's, in its side panel: no title, search or New, and nothing says or leads to the session it stands beside. */
  made?: boolean;
  /** What New offers; `makes`: the ending of the file it makes. */
  news?: readonly { id: string; title: string; makes: string }[];
  onNew?(id: string): void;
  /** To the plugins that make more kinds. */
  onPlugins?(): void;
  /** A menu that is open from the start (the gallery). */
  menuOpen?: "new" | "type" | "sort";
  /** The file beside the list is edited there; `name`: a new one that isn't saved yet, called this. */
  editing?: { name?: string; onName(name: string): void };
  /** Another file was picked, or this one closed, with changes that aren't saved. */
  leaving?: { onStay(): void; onLeave(): void; /** Saved first, then left. */ onSave(): void; saving?: boolean };
  /** A session in the folder of the person's own files, about this one. */
  onStart?(item: LibraryItem): void;
  /** What makes a file one to drag out of the window. */
  drag?(item: LibraryItem): HTMLAttributes<HTMLElement>;
  /** What shows the picked file in place of its text or picture: a plugin's viewer, or the page itself. */
  viewer?: ReactNode;
  /** For a page: whether its source shows instead, and the change of it. */
  source?: { on: boolean; onChange(on: boolean): void };
  items: readonly LibraryItem[];
  /** Nothing is known yet. */
  loading: boolean;
  more: boolean;
  onMore(): void;
  query: string;
  onQuery(q: string): void;
  filter: LibraryFilter;
  onFilter(f: LibraryFilter): void;
  from: LibraryFrom;
  onFrom(f: LibraryFrom): void;
  /** Whose files can be asked for; none: everything, the sessions', the person's own. */
  whose?: readonly LibraryFrom[];
  /** One bot's files alone, where the bots are at hand. */
  bots?: { all: readonly { id: string; name: string }[]; on?: string; onPick(id: string | undefined): void };
  sort: LibrarySort;
  onSort(s: LibrarySort): void;
  look: LibraryLook;
  onLook(l: LibraryLook): void;
  preview(item: LibraryItem): Promise<LibraryPreview>;
  /** A text as it reads (Markdown), small on its card; none: the text as it is. */
  draw?(item: LibraryItem, text: string): ReactNode | undefined;
  /** What the kept files take, and where they lie: said at the end of the list. */
  space?: { bytes: number; on: string };
  /** The picked file is deleted from the library after this question. */
  deleting?: { onKeep(): void; onDelete(): void; busy?: boolean };
  onAskDelete?(): void;
  selected?: LibraryItem;
  shown?: LibraryShown;
  onSelect(item: LibraryItem | undefined): void;
  onEdit?(): void;
  onOpen(action: "open" | "reveal"): void;
  /** Why it wasn't opened. */
  problem?: string;
  onSession(id: string): void;
  /** To the conversation of the bot a file is of. */
  onBot?(id: string): void;
  /** What an empty library says. */
  none?: string;
  now: number;
}

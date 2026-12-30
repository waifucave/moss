// What a panel frame and the host half say over their channel (`openChannel(api, CHANNEL, { app, session })`), and the
// one `ui.send` event the host half sends while it serves a bot's tool call. Bytes travel as the channel message's own
// bytes, never inside the JSON.
import type { Picked } from "../../office/shared/picked";
import type { AppId } from "./apps";
import type { LibraryId, LibraryState } from "./library";
import type { Changed } from "../../office/shared/last-saved";

/** What a panel frame is: one of the editors (a document each) or the photo library. */
export type PanelApp = AppId | LibraryId;

export const CHANNEL = "creative";
export const WHO_EVENT = "creative.who";

export interface ChannelMeta { app: PanelApp; session?: string }

export interface PanelState {
  app: PanelApp;
  session?: string;
  fetched: "absent" | "fetching" | "ready" | "failed";
  ready: boolean;
  hidden: boolean;
  name?: string;
  target?: string;
  /** The document's own file, when the person picked it and its place isn't known (office/shared/picked.ts). */
  picked?: Picked;
  /** The picture the document was opened from and that is kept as it is (`CreativeApp.beside`), where MOSS knows its place. */
  kept?: string;
  /** The shown document's own unsaved report. */
  dirty: boolean;
  activeAt: number;
  /** The photo library only: what it holds and how its backup stands. */
  library?: LibraryState;
}

/** `unread`: the panel couldn't read the file by its path; nothing in it changed. */
export type OpenAnswer = { opened: true } | { opened: false; reason: string; unsaved?: true; restarting?: true; unread?: true };

export type ToPanel =
  /** `was`: what the file at `path` holds (office/shared/last-saved.ts), handed back with each save to it. A panel that reads the file itself works it out. */
  | { op: "open"; name: string; path?: string; discard?: boolean; at?: number; was?: string }
  | { op: "call"; method: "commands" | "docInspect" | "uiInspect" | "execute" | "request" | "screenshot"; args: unknown[] }
  /** `replace`: over a file that changed since it was opened or last saved here. */
  | { op: "save"; replace?: boolean }
  /** Answered with the bytes and `was`, what the document's own file held. */
  | { op: "copy"; format: string; name: string }
  | { op: "adopt"; path: string; was?: string }
  // The photo library (no document): a photo added, a command run, an export or a backup made, a restore.
  | { op: "lib-add"; name: string }
  | { op: "lib-call"; command: string; params?: unknown }
  | { op: "lib-list"; limit: number }
  | { op: "lib-export"; id: number; ext: string }
  | { op: "lib-backup" }
  | { op: "lib-restore"; answer: boolean };

export type ToHost =
  | { op: "state"; state: PanelState }
  | { op: "mine"; nonce: string }
  /** The person's own Open… over unsaved work: the editor restarts to drop it, and this file (it comes as the bytes) waits at the host for the new frame. */
  | { op: "keep"; name: string; at: number }
  | import("./rename").RenameMsg
  /** `fresh`: only where there is no file yet. `was`: only while the file holds that, unless `replace`. */
  | { op: "write"; to: WireTarget; fresh?: true; was?: string; replace?: boolean; /** The copy of the unsaved work, which goes once this is written. */ kept?: string }
  /** For a file the panel writes itself: whether it changed since `was` (asked before), and what it holds now (told after). */
  | { op: "since"; to: WireTarget; was: string }
  | { op: "wrote"; to: WireTarget; was: string; kept?: string }
  /** Whether there is a file at a path. */
  | { op: "there"; path: string }
  // The library's own backup, kept in the plugin's data folder: written in pieces (begin, each piece at its offset, end), read back in pieces.
  | { op: "backup-begin"; total: number; photos?: number }
  | { op: "backup-piece"; offset: number }
  | { op: "backup-end" }
  | { op: "backup-read"; offset: number; length: number }
  | { op: "backup-info" }
  /** A restore at open failed (`on`) or the restored library is confirmed (off): no backup is written over the kept one while it is on. */
  | { op: "backup-hold"; on: boolean }
  /** Whether the once-only sentence was shown before; `mark` records that it is being shown now. */
  | { op: "notice"; mark?: boolean }
  /** The names of the exported files that wait for a place in the panel `id` (none: nothing waits). */
  | { op: "made-waiting"; id: string; names: string[] }
  /** The ones that waited in a panel that is gone; `told`: the person has read it. */
  | { op: "made-lost"; id: string; told?: boolean }
  // PDF only: the computer's own text recognition (host/read.ts): what it reads, the picture of one page (it comes as the bytes), and a Cancel.
  | { op: "read-about" }
  | { op: "read-page"; id: number; language?: string }
  | { op: "read-stop"; id: number };

export type WireTarget = { kind: "path"; path: string } | { kind: "grant"; token: string };

/** The host half's answer to a write: what the file holds now, or that it was changed since `was` and nothing was written. */
export type WriteAnswer = { ok: true; bytes: number; was: string } | { ok: false; changed: Changed };

export type SaveAnswer = { saved: true; name: string; to: string; /** The picture that was kept as it is, when this Save made the document beside it. */ kept?: string } | { saved: false; reason: string; changed?: Changed };

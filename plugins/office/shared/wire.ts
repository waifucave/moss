// What a panel frame and the host half say over their channel (`openChannel(api, CHANNEL, { app, session })`), and the
// one `ui.send` event the host half sends while it serves a bot's tool call. Bytes always travel as the channel
// message's own bytes, never inside the JSON (and never through `host.call`, whose answers are capped).
import type { Picked } from "./picked";
import type { Changed } from "./last-saved";
import type { Refused } from "./save-guard";
import type { AppId } from "./apps";

export const CHANNEL = "office";
/** Sent by the host half inside a tool call: the frames hear it with the calling session (`host.on`'s `call`), and the
 *  frame of that session's tab claims the call over its channel (`{ op: "mine" }`). */
export const WHO_EVENT = "office.who";

export interface ChannelMeta { app: AppId; session?: string }

/** Where a panel stands, as it tells the host half (`{ op: "state" }`), whenever any of it changes. */
export interface PanelState {
  app: AppId;
  session?: string;
  /** Its editor's download: absent, fetching, ready or failed. */
  fetched: "absent" | "fetching" | "ready" | "failed";
  /** The editor has started and answers calls. */
  ready: boolean;
  /** The frame's document is hidden (its panel isn't showing): the editor answers nothing until it shows. */
  hidden: boolean;
  /** The open document's name, and where its Save writes (a path, a picked file's name), if anywhere. */
  name?: string;
  target?: string;
  /** The document's own file, when the person picked it and its place isn't known (office/shared/picked.ts). */
  picked?: Picked;
  dirty: boolean;
  /** A file the editor handed over that waits for the person's Save as… (an export). */
  held?: string;
  /** When the person last used this panel (ms). */
  activeAt: number;
}

/** A panel's answer to `{ op: "open" }`: `opened: true` only once its editor showed the file as a document of its own. Otherwise
 *  why not (`unsaved`: because the open document has unsaved changes, which `discard` may replace). */
export type OpenAnswer = { opened: true } | { opened: false; reason: string; unsaved?: true };

export type ToPanel =
  /** `discard`: the open may replace unsaved work; `at`: when it was asked for (a waiting open never replaces a document
   *  opened after it). `notes`: what the host half found in the file that the person should be told (see shared/save-guard.ts);
   *  `blocked`: what, when no save of the file back over itself can be allowed whatever the editor writes ("equations");
   *  `openId`: which open this is, told back with the round trip's result so a result for an older open is never applied to this one.
   *  `was`: what the file at `path` holds (shared/last-saved.ts), handed back with each save to it.
   *  Answered `{ opened: true }` or `{ opened: false, reason }`. */
  | { op: "open"; name: string; path?: string; discard?: boolean; at?: number; notes?: string[]; blocked?: string; openId?: string; was?: string }
  | { op: "call"; method: "commands" | "docInspect" | "uiInspect" | "execute" | "request" | "screenshot"; args: unknown[] }
  /** `replace`: over a file that changed since it was opened or last saved here. */
  | { op: "save"; replace?: boolean }
  | { op: "copy"; format: string; name: string }
  | { op: "adopt"; path: string; was: string };

export type ToHost =
  | { op: "state"; state: PanelState }
  | { op: "mine"; nonce: string }
  /** The panel's round trip of the document it opened from `path` (see client/controller.ts): what the editor didn't keep of it
   *  (`kinds`), that it kept all of it (`passed`), or that the round trip couldn't be made (`fallback`). */
  | { op: "checked"; path: string; id?: string; result: { kinds: string } | { passed: true } | { fallback: true; why?: string } }
  | import("../../creative/shared/rename").RenameMsg
  | { op: "write"; to: { kind: "path"; path: string } | { kind: "grant"; token: string }; was?: string; replace?: boolean; /** The copy of the unsaved work, which goes once this is written. */ kept?: string };

/** The host half's answer to `{ op: "write" }`: written, or refused (the file is then as it was): the editor's file lacks
 *  content the document had when it was opened (`kinds`: what, as "pictures (2), comments"), or it couldn't be compared
 *  with the original (see `Refused` in shared/save-guard.ts). */
export type WriteAnswer = { ok: true; bytes: number; was: string } | { ok: false; refused: Refused };

/** A panel's answer to `{ op: "save" }`. */
export type SaveAnswer = { saved: true; name: string; to: string } | { saved: false; reason: string; changed?: Changed };

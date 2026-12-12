// What a panel frame and the host half say over their channel (`openChannel(api, CHANNEL, { app, session })`), and the
// one `ui.send` event the host half sends while it serves a bot's tool call. Bytes always travel as the channel
// message's own bytes, never inside the JSON (and never through `host.call`, whose answers are capped).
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
   *  opened after it). Answered `{ opened: true }` or `{ opened: false, reason }`. */
  | { op: "open"; name: string; path?: string; discard?: boolean; at?: number }
  | { op: "call"; method: "commands" | "docInspect" | "uiInspect" | "execute" | "request" | "screenshot"; args: unknown[] }
  | { op: "save" }
  | { op: "copy"; format: string; name: string }
  | { op: "adopt"; path: string };

export type ToHost =
  | { op: "state"; state: PanelState }
  | { op: "mine"; nonce: string }
  | { op: "write"; to: { kind: "path"; path: string } | { kind: "grant"; token: string } };

/** A panel's answer to `{ op: "save" }`. */
export type SaveAnswer = { saved: true; name: string; to: string } | { saved: false; reason: string };

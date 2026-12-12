// What a panel frame and the host half say over their channel (`openChannel(api, CHANNEL, { app, session })`), and the
// one `ui.send` event the host half sends while it serves a bot's tool call. Bytes travel as the channel message's own
// bytes, never inside the JSON.
import type { AppId } from "./apps";

export const CHANNEL = "creative";
export const WHO_EVENT = "creative.who";

export interface ChannelMeta { app: AppId; session?: string }

export interface PanelState {
  app: AppId;
  session?: string;
  fetched: "absent" | "fetching" | "ready" | "failed";
  ready: boolean;
  hidden: boolean;
  name?: string;
  target?: string;
  /** The shown document's own unsaved report. */
  dirty: boolean;
  activeAt: number;
}

export type OpenAnswer = { opened: true } | { opened: false; reason: string; unsaved?: true; restarting?: true };

export type ToPanel =
  | { op: "open"; name: string; path?: string; discard?: boolean; at?: number }
  | { op: "call"; method: "commands" | "docInspect" | "uiInspect" | "execute" | "request" | "screenshot"; args: unknown[] }
  | { op: "save" }
  | { op: "copy"; format: string; name: string }
  | { op: "adopt"; path: string };

export type ToHost =
  | { op: "state"; state: PanelState }
  | { op: "mine"; nonce: string }
  /** The person's own Open… over unsaved work: the editor restarts to drop it, and this file (it comes as the bytes) waits at the host for the new frame. */
  | { op: "keep"; name: string; at: number }
  | { op: "write"; to: { kind: "path"; path: string } | { kind: "grant"; token: string } };

export type SaveAnswer = { saved: true; name: string; to: string } | { saved: false; reason: string };

// What a panel frame and the host half say over their channel (`openChannel(api, CHANNEL, { app, session })`), and the one
// `ui.send` event the host half sends while it serves a bot's tool call. Bytes travel as the channel message's own bytes, never
// inside the JSON.
import type { AppId } from "./apps";

export const CHANNEL = "media";
export const WHO_EVENT = "media.who";

export interface ChannelMeta { app: AppId; session?: string }

export interface PanelState {
  app: AppId;
  session?: string;
  /** `checking` is the first state, until the panel has asked the engine whether the editor is downloaded. */
  fetched: "checking" | "absent" | "fetching" | "ready" | "failed";
  ready: boolean;
  hidden: boolean;
  name?: string;
  target?: string;
  /** The shown project's own unsaved report. */
  dirty: boolean;
  /** The tree paths of the media files this panel loaded: never written. */
  media?: string[];
  activeAt: number;
}

export type OpenAnswer = { opened: true; note?: string } | { opened: false; reason: string; unsaved?: true; restarting?: true };

export type ToPanel =
  | { op: "open"; name: string; path?: string; discard?: boolean; at?: number }
  /** A media file handed to the open project (imported; the file itself is only read). */
  | { op: "import"; name: string; path?: string }
  | { op: "call"; method: "commands" | "inspect" | "execute" | "request" | "screenshot"; args: unknown[] }
  | { op: "save" }
  | { op: "copy"; name: string; path: string }
  | { op: "export"; format: string; resolution?: string }
  | { op: "adopt"; path: string };

export type ToHost =
  | { op: "state"; state: PanelState }
  | { op: "mine"; nonce: string }
  /** The person's own Open… over unsaved work: the editor restarts to drop it, and this file (it comes as the bytes) waits at the host for the new frame. */
  | { op: "keep"; name: string; at: number }
  /** A media file recorded by a project, asked for by the name it records: the host reads it from beside the project (or refuses). */
  | { op: "media"; project: string; recorded: string }
  | import("../../creative/shared/rename").RenameMsg
  | { op: "write"; to: { kind: "path"; path: string } | { kind: "grant"; token: string } };

export type SaveAnswer = { saved: true; name: string; to: string } | { saved: false; reason: string };

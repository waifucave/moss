// THE CONTRACT between the panel (client/, lane 3D-1) and the host half (host/, lane 3D-2). Types and names only: no
// behaviour lives here. Change it only with both lanes.
//
// 1. STORAGE. One scene document (shared/doc.ts) per scope, in the plugin's synced store under `sceneKey(scope)`:
//      `scene/<sessionId>`          a session's scene (the `session` prop of the panel, a tool call's session)
//      `scene/bot-<botId>`          a bot's own scene, when the panel is shown with no session (only a `bot` prop)
//    A missing key is an empty scene (`emptyDoc()`). The store is 1 MB for the whole plugin, so a document is held to
//    MAX_DOC_BYTES and the host prunes the oldest scenes when it is full. ONLY the host writes the store
//    (`storage.synced.set` is host-only); the panel reads through the `ui` table and hears changes as messages.
//
// 2. THE HOST'S `ui` TABLE (what the panel calls with `host.call(name, args)`; 64 KiB of args, 20 calls a second per plugin):
//      get(GetArgs) -> GetResult                 the scene now
//      apply(ApplyArgs) -> ApplyResult           one operation (shared/ops.ts `applyOp`), saved and announced
//      snapshotDone(SnapshotDone) -> void        the panel's answer to a `snapshot` request
//      exportDone(ExportDone) -> void            the panel's answer to an `export` request
//
// 3. HOST -> PANEL MESSAGES (`api.ui.send(event, value)`, heard with `host.on(event, fn)`; 64 KiB, 50 a second per
//    plugin). Every message names its scope; a panel acts only on its own. `changed` goes out after every applied
//    operation, whoever made it (the person's panel, a bot's tool), so an open panel redraws. `snapshot` and `export`
//    are REQUESTS only an open panel can answer (it holds the GPU view); the host waits a few seconds for the answer
//    and tells its caller plainly when no panel is open.
import type { Op } from "./ops";
import type { SceneDoc } from "./doc";

export const STORAGE_PREFIX = "scene/";
export type Scope = { session: string } | { bot: string };
export const sceneKey = (scope: Scope): string => `${STORAGE_PREFIX}${"session" in scope ? scope.session : `bot-${scope.bot}`}`;

/** Event names of the host's `ui.send`. */
export const EVENT_CHANGED = "scene-changed";
export const EVENT_SNAPSHOT = "scene-snapshot";
export const EVENT_EXPORT = "scene-export";

export type GetArgs = Scope;
export interface GetResult { readonly doc: SceneDoc }

export type ApplyArgs = Scope & { readonly op: Op };
export type ApplyResult =
  | { readonly ok: true; readonly doc: SceneDoc; readonly id?: string; readonly note?: string }
  | { readonly ok: false; readonly error: string };

/** host -> panel: the scene changed (the whole document: it is at most MAX_DOC_BYTES). */
export interface ChangedMessage { readonly scope: Scope; readonly doc: SceneDoc }

/** host -> panel: draw the view to a PNG. `path`, when given, is a file the panel writes the PNG to (`files.write`, up to
 *  1.5 MB) and answers with that path; without one the panel answers with the PNG inline, which must fit a call's 64 KiB
 *  (a small picture). */
export interface SnapshotRequest {
  readonly id: string;
  readonly scope: Scope;
  readonly width?: number;
  readonly height?: number;
  readonly path?: string;
  /** A node to frame, by id; the whole scene when absent. */
  readonly focus?: string;
}
/** panel -> host, `host.call("snapshotDone", …)`. Exactly one of `png` (base64), `path` or `error`. */
export interface SnapshotDone {
  readonly id: string;
  readonly png?: string;
  readonly path?: string;
  readonly error?: string;
}

/** host -> panel: write the scene out as a file in `format` (one of MODEL_FORMATS with `exports`) at `path`. */
export interface ExportRequest {
  readonly id: string;
  readonly scope: Scope;
  readonly format: string;
  readonly path: string;
}
/** panel -> host, `host.call("exportDone", …)`. */
export interface ExportDone {
  readonly id: string;
  readonly ok: boolean;
  readonly error?: string;
  readonly bytes?: number;
}

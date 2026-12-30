// THE CONTRACT between the panel (client/, lane 3D-1) and the host half (host/, lane 3D-2). Types and names only: no
// behaviour lives here. Change it only with both lanes.
//
// 1. STORAGE. One scene document (shared/doc.ts) per scope, named by `sceneKey(scope)`:
//      `scene.s.<safe>-<hash>`      a session's scene
//      `scene.b.<safe>-<hash>`      a bot's scene
//    (at most 128 plain characters, so an id is made safe and hashed: shared/key.ts). The scope is the bot when the panel's
//    props carry a bot, else the session: the rule the host's tools use too. Each is a file of the plugin's data folder on
//    this environment and is never deleted; the synced store (1 MB for the whole plugin) carries scenes to the person's other
//    environments, and two changed apart from each other are both kept (host/store.ts). None kept is an empty scene (`emptyDoc()`). ONLY the host writes
//    either; the panel reads through the `ui` table and hears changes as messages.
//
// 2. THE HOST'S `ui` TABLE (what the panel calls with `host.call(name, args)`; 64 KiB of args, 20 calls a second per plugin):
//      get(GetArgs) -> GetResult                 the scene now
//      swap(SwapArgs) -> ApplyResult             a kept copy becomes the scene, the scene a kept copy
//      copyPage(Scope & {start})                another page of up to 20 kept copies
//      removeCopy(SwapArgs) -> ApplyResult       remove the chosen kept version
//      seen(Scope) -> void                       the person has been told of the kept copies
//      apply(ApplyArgs) -> ApplyResult           one operation (shared/ops.ts `applyOp`), saved and announced
//      snapshotDone(SnapshotDone) -> void        a piece of the panel's answer to a `snapshot` request, or its failure
//      exportData(ExportChunk) -> ExportData     a piece of a file the panel could not write in one call (see ExportChunk)
//      exportDone(ExportDone) -> void            the panel's answer to an `export` request
//      modelInfo(ModelInfo) -> void              what the panel found in a model after loading it
//
// 3. HOST -> PANEL MESSAGES (`api.ui.send(event, value)`, heard with `host.on(event, fn)`; 64 KiB, 50 a second per
//    plugin). Every message names its scope; a panel acts only on its own. `changed` goes out after every applied
//    operation, whoever made it (the person's panel, a bot's tool), so an open panel redraws. `snapshot` and `export`
//    are REQUESTS only an open panel can answer (it holds the GPU view); the host waits a few seconds for the answer
//    and tells its caller plainly when no panel is open.
import { storeKeyOf } from "./key";
import type { Op } from "./ops";
import type { SceneDoc } from "./doc";

export const STORAGE_PREFIX = "scene.";
export type Scope = { session: string } | { bot: string };
/** The store key (shared/key.ts): `scene.<s|b>.<safe id>-<hash>`, valid for the store whatever the id holds. */
export const sceneKey = (scope: Scope): string => storeKeyOf(scope);

/** Event names of the host's `ui.send`. */
export const EVENT_CHANGED = "scene-changed";
export const EVENT_SNAPSHOT = "scene-snapshot";
export const EVENT_EXPORT = "scene-export";
export const EVENT_MESH_OP = "scene-mesh-op";

export type GetArgs = Scope;
/** A kept copy of a scene: changed on `by` at `at` while another environment changed the scene too. `by` is empty where a build before
 *  this told no name. `seen`: the person has been told. */
export interface SceneCopy { readonly id: string; readonly by: string; readonly at: number; readonly seen?: boolean }
/** A scene (or a newer version of it) that is on another environment and hasn't reached this one. */
export interface Elsewhere { readonly by: string; readonly at: number }
export interface GetResult { readonly doc: SceneDoc; readonly moreCopies?: boolean; readonly copies?: readonly SceneCopy[]; readonly elsewhere?: Elsewhere }
/** `swap` shows the kept copy `copy` as the scene (what was shown is kept in its place); `seen` says the person knows of the copies. */
export type SwapArgs = Scope & { readonly copy: string };

/** Why a stored scene is neither shown nor changed: this build doesn't read it (the store is synced, and a newer MOSS may have written it). */
export const UNREADABLE = "This version of MOSS can't read this scene, so nothing is shown or changed. It is still kept: MOSS has to be updated on this environment to open it.";

export type ApplyArgs = Scope & { readonly op: Op };
export type ApplyResult =
  | { readonly ok: true; readonly doc: SceneDoc; readonly id?: string; readonly note?: string }
  | { readonly ok: false; readonly error: string };

/** host -> panel: the scene changed (the whole document: it is at most MAX_DOC_BYTES). */
export interface ChangedMessage { readonly scope: Scope; readonly doc: SceneDoc; /** With a scene taken over from another environment, or two kept. */ readonly moreCopies?: boolean; readonly copies?: readonly SceneCopy[] }

/** Both chunked streams (a picture, a file) go through calls of at most 64 KiB, 20 a second per plugin; a piece is at
 *  most CHUNK_B64 characters of base64 (a multiple of 4, so each piece decodes alone and the host just appends). The
 *  panel sends at most 10 pieces a second, leaving the rest of the 20 for edits. */
export const CHUNK_B64 = 48 * 1024;
/** A whole snapshot, as PNG bytes, at most; a bigger picture is drawn again at half the size until it fits. */
export const MAX_SNAPSHOT_BYTES = 2 * 1024 * 1024;
/** A file the panel may write in ONE `files.write` call (the call carries 1.5 MB serialized, bytes as base64);
 *  bigger goes through `exportData`. */
export const DIRECT_WRITE_MAX_BYTES = 1024 * 1024;
/** The largest scene file the panel will produce, by either road. */
export const MAX_EXPORT_BYTES = 256 * 1024 * 1024;

/** host -> panel: draw the view to a PNG and send it back in pieces. `focus` is a node (id) to frame; the whole scene
 *  when absent. */
export interface SnapshotRequest {
  readonly id: string;
  readonly scope: Scope;
  readonly width?: number;
  readonly height?: number;
  readonly focus?: string;
}
/** panel -> host, `host.call("snapshotDone", …)`: pieces `seq` 0, 1, 2… of the PNG's base64, each at most CHUNK_B64
 *  characters, the final one with `last: true`; or `{ id, error }` once, when no picture could be made (no view, no
 *  GPU). The whole picture is at most MAX_SNAPSHOT_BYTES. */
export type SnapshotDone =
  | { readonly id: string; readonly seq: number; readonly last: boolean; readonly png: string }
  | { readonly id: string; readonly error: string };

/** host -> panel: write the scene out as a file in `format` (a MODEL_FORMATS ext with `exports`) at `path` (a tree path,
 *  or a `grant:` token). The panel answers with `exportDone`; a file past DIRECT_WRITE_MAX_BYTES reaches the file
 *  through `exportData` first. */
export interface ExportRequest {
  readonly id: string;
  readonly scope: Scope;
  readonly format: string;
  readonly path: string;
}
/** panel -> host, `host.call("exportData", …)`: piece `seq` (from 0) of a file's bytes as base64, for the host to write at
 *  `path` (the host half writes any path or token the plugin holds, with no size cap of a page's). Pieces come in order, one
 *  call after the other; the host appends them and, on `last`, writes the file and answers `{ ok, bytes }` or
 *  `{ ok: false, error }`. A piece that is out of order is refused (`ok: false`) and the file dropped. */
export interface ExportChunk {
  readonly id: string;
  readonly path: string;
  readonly seq: number;
  readonly last: boolean;
  readonly data: string;
}
export type ExportData = { readonly ok: true; readonly bytes?: number } | { readonly ok: false; readonly error: string };
/** panel -> host, `host.call("exportDone", …)`: the answer to an `ExportRequest`. */
export interface ExportDone {
  readonly id: string;
  readonly ok: boolean;
  readonly error?: string;
  readonly bytes?: number;
}

/** panel -> host, `host.call("modelInfo", …)`, after each model load (and a failed one, with `error`): what the model has,
 *  in the model's own units and its own space (before the node's transform), for the bot to place it by. The names lists
 *  are cut to fit one call. */
export interface ModelInfo {
  readonly scope: Scope;
  readonly path: string;
  readonly bounds?: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] };
  readonly nodeNames: readonly string[];
  readonly boneNames: readonly string[];
  readonly triangles: number;
  readonly error?: string;
}

/** host -> panel: change one node's mesh in the open panel (the bot's `scene_decimate` and `scene_paint`). The panel does it
 *  as the person's own buttons do (one undo step each) and answers with `meshOpDone`; the edit stays in the panel, unsaved,
 *  until the person saves it as a new file (or the bot exports the scene). `node` is a node id the host resolved. */
export type MeshOpRequest = {
  readonly id: string;
  readonly scope: Scope;
  readonly node: string;
} & (
  | { readonly op: "decimate"; readonly ratio: number }
  | { readonly op: "paint"; readonly color: string }
  // The bot's scene_rig, scene_pose and scene_pose_reset (host/pose-tools.ts): points are world metres, the effectors are
  // leftHand, rightHand, leftFoot, rightFoot, head and hips. The panel saves a pose to the scene with `setPose`.
  | { readonly op: "rig" }
  | {
    readonly op: "pose";
    readonly targets?: Readonly<Record<string, readonly [number, number, number]>>;
    readonly pins?: Readonly<Record<string, boolean>>;
    readonly balance?: boolean;
    readonly settle?: boolean;
  }
  | { readonly op: "poseReset" }
);
/** panel -> host, `host.call("meshOpDone", …)`: the answer to a `MeshOpRequest`: what happened in a sentence, or why not. */
export type MeshOpDone = { readonly id: string; readonly ok: true; readonly note: string } | { readonly id: string; readonly ok: false; readonly error: string };

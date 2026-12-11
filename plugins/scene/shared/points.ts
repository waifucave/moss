// The names this plugin and the 3D files plugin share. The two are separate top-level plugins and meet only through points
// (spec §5.4), so neither names the other's code:
//   `scene.models`        declared here (host.declares): the files plugin fills it with an entry whose `read` handler answers
//                         `{ path, offset?, length? }` with a file's bytes as a stream. The panel reads model files through it,
//                         so this plugin holds no file capability.
//   `scene.toolbar`       a UI spot the panel declares and draws in its bar (props `{ scope, formats, exports }`): the files plugin
//                         puts its Open and Save buttons there, and says what the person opened with a point message.
//   `scene-files.scenes`  declared by the files plugin: this plugin fills it with an entry whose `exportScene` and `addModel`
//                         handlers (host/index.ts) give the files plugin the scene as file bytes and put a model into a scene.
export const MODELS_POINT = "scene.models";
export const TOOLBAR_SPOT = "scene.toolbar";
/** The only plugin whose entry in `scene.models` the panel trusts with files (the one that holds the file capability). */
export const FILES_PLUGIN = "scene-files";
export const SCENES_POINT = "scene-files.scenes";

/** One file the person picked in the toolbar: a `grant:` token only the files plugin can read, and its name. */
export interface OpenedModel { token: string; name: string }
/** The files plugin's point message to the panel: models the person opened or dropped, for one scene. */
export interface OpenedMessage { scope: { session: string } | { bot: string }; models: OpenedModel[]; refused?: string }

/** One piece of an edited mesh the panel hands the files plugin's `saveMesh` (`scene.models`): the glb's bytes as base64, in order,
 *  the last marked; `path` is the model's path in the file tree when it has one. The answer to the last names the new file. */
export interface SaveMeshPiece { id: string; seq: number; last: boolean; data: string; path?: string | null }
export type SaveMeshAnswer = { ok: true; path?: string; bytes?: number } | { ok: false; error: string };

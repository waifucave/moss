// A rigged model written as a new glb next to the original by the 3D files plugin (this plugin holds no file access), as the
// mesh editor's Save does; the scene node is then pointed at it.
import { Group, type Object3D } from "three";
import { FILES_PLUGIN, MODELS_POINT, type SaveMeshAnswer } from "../../shared/points";
import { chunkBytes, sendPaced } from "../chunks";
import { exportObject } from "../export";
import { S } from "../strings";

export interface SavePoints {
  entries(point: string): Promise<{ pluginId: string; entryId: string }[]>;
  call<R = unknown>(point: string, entry: { pluginId: string; entryId: string }, field: string, args?: unknown): Promise<R>;
}

/** Writes `object` (not in the scene) as a glb beside `from` (a model's path, or null) and says where. */
export async function saveRigged(points: SavePoints, object: Object3D, from: string | null): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
  const holder = new Group();
  holder.add(object);
  const bytes = await exportObject(holder, "glb");
  const entry = (await points.entries(MODELS_POINT)).find((e) => e.pluginId === FILES_PLUGIN);
  if (entry === undefined) return { ok: false, error: S.noFilesPlugin };
  const id = `rig-${Date.now().toString(36)}`;
  let answer: SaveMeshAnswer | undefined;
  const sent = await sendPaced(chunkBytes(bytes), async (data, seq, last) => {
    const r = await points.call<SaveMeshAnswer>(MODELS_POINT, { pluginId: entry.pluginId, entryId: entry.entryId }, "saveMesh", { id, seq, last, data, path: from });
    if (!r.ok) throw new Error(r.error);
    if (last) answer = r;
  });
  if (!sent.ok) return { ok: false, error: sent.error };
  if (answer?.ok !== true || answer.path === undefined) return { ok: false, error: S.saveFailed };
  return { ok: true, path: answer.path };
}

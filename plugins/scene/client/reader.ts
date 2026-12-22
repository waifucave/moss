// Model files for the panel, through the point `scene.models` (shared/points.ts): the 3D files plugin's entry streams a file's
// bytes, a piece at a time, and this reads them into the shape model-load.ts takes (`ReadApi`). This plugin holds no file access.
import { FILES_PLUGIN, MODELS_POINT } from "../shared/points";
import type { ReadApi } from "./model-load";
import { S } from "./strings";

/** What this needs of the plugin API's `points`. */
export interface PointsLike {
  entries(point: string): Promise<{ pluginId: string; entryId: string }[]>;
  stream(point: string, entry: { pluginId: string; entryId: string }, field: string, args?: unknown): Promise<ReadableStream<Uint8Array>>;
}

export function pointsReader(points: PointsLike): ReadApi {
  // One stream at a time (a plugin may hold 8 open, and several models can be loading together).
  let queue: Promise<unknown> = Promise.resolve();
  const one = <T,>(job: () => Promise<T>): Promise<T> => {
    const run = queue.then(job, job);
    queue = run.catch(() => undefined);
    return run;
  };
  return {
    readBytes: (path, o) => one(async () => {
      const entry = (await points.entries(MODELS_POINT)).find((e) => e.pluginId === FILES_PLUGIN);
      if (entry === undefined) throw new Error(S.noFilesPlugin);
      const stream = await points.stream(MODELS_POINT, { pluginId: entry.pluginId, entryId: entry.entryId }, "read", { path, offset: o?.offset ?? 0, ...(o?.length === undefined ? {} : { length: o.length }) });
      const reader = stream.getReader();
      const pieces: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        pieces.push(value);
        total += value.length;
      }
      const out = new Uint8Array(total);
      let at = 0;
      for (const p of pieces) { out.set(p, at); at += p.length; }
      return out;
    }),
  };
}

import { describe, expect, test } from "bun:test";
import { pointsReader, type PointsLike } from "../client/reader";
import { readFileBytes } from "../client/model-load";

const streamOf = (...parts: Uint8Array[]) => new ReadableStream<Uint8Array>({ start(c) { for (const p of parts) c.enqueue(p); c.close(); } });

describe("reading model files through the files plugin's point", () => {
  test("a read asks the point's entry for the path and the range, and joins the pieces", async () => {
    const asked: unknown[] = [];
    const points: PointsLike = {
      entries: async (point) => (point === "scene.models" ? [{ pluginId: "scene-files", entryId: "files" }] : []),
      stream: async (point, entry, field, args) => { asked.push([point, entry, field, args]); return streamOf(new Uint8Array([1, 2]), new Uint8Array([3])); },
    };
    const bytes = await readFileBytes(pointsReader(points), "home/Mac/a.glb");
    expect([...bytes]).toEqual([1, 2, 3]);
    expect(asked).toEqual([["scene.models", { pluginId: "scene-files", entryId: "files" }, "read", { path: "home/Mac/a.glb", offset: 0, length: 1048576 }]]);
  });

  test("with no files plugin it says so; a failed stream is the read's failure", async () => {
    await expect(pointsReader({ entries: async () => [], stream: async () => streamOf() }).readBytes("a.glb")).rejects.toThrow(/3D files plugin/);
    const failing: PointsLike = { entries: async () => [{ pluginId: "scene-files", entryId: "files" }], stream: async () => { throw new Error("not found"); } };
    await expect(pointsReader(failing).readBytes("a.glb")).rejects.toThrow(/not found/);
  });

  test("an entry another plugin filled is ignored: only the files plugin's is asked", async () => {
    const asked: unknown[] = [];
    const points: PointsLike = {
      entries: async () => [{ pluginId: "other", entryId: "x" }, { pluginId: "scene-files", entryId: "files" }],
      stream: async (_p, entry) => { asked.push(entry); return streamOf(new Uint8Array([7])); },
    };
    expect([...await pointsReader(points).readBytes("a.glb")]).toEqual([7]);
    expect(asked).toEqual([{ pluginId: "scene-files", entryId: "files" }]);
    const onlyOther: PointsLike = { entries: async () => [{ pluginId: "other", entryId: "x" }], stream: async () => { throw new Error("must not be asked"); } };
    await expect(pointsReader(onlyOther).readBytes("a.glb")).rejects.toThrow(/3D files plugin/);
  });
});

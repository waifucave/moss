import { describe, expect, test } from "bun:test";
import { Group, Mesh, BoxGeometry, MeshStandardMaterial } from "three";
import { CHUNK_B64, DIRECT_WRITE_MAX_BYTES, MAX_EXPORT_BYTES, type ExportChunk } from "../shared/contract";
import { MODEL_FORMATS } from "../shared/formats";
import { chunkBase64, chunkBytes, sendPaced, toBase64 } from "../client/chunks";
import { EXPORT_FORMATS, exportObject } from "../client/export";
import { describeModel } from "../client/model-info";
import { ModelError, PARSERS, parseModel, readFileBytes, sniffFormat } from "../client/model-load";
import { writeOut } from "../client/write-out";

const bytes = (n: number, fill = 7): Uint8Array => new Uint8Array(n).fill(fill);
const text = (s: string) => new TextEncoder().encode(s);
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

const OBJ = "o tri\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n";
const STL = "solid t\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid t\n";

describe("model loading", () => {
  test("every model type has a parser, and an unknown type is refused with a sentence", async () => {
    for (const f of MODEL_FORMATS) expect(typeof PARSERS[f.ext]).toBe("function");
    await expect(parseModel("home/Mac/readme.md", text("hello"))).rejects.toThrow(ModelError);
    await expect(parseModel("home/Mac/readme.md", text("hello"))).rejects.toThrow(/isn't a 3D model/);
  });

  test("obj and stl parse into meshes, by extension and, with no extension (a picked file), by their first bytes", async () => {
    const obj = await parseModel("home/Mac/t.obj", text(OBJ));
    expect(describeModel(obj).triangles).toBe(1);
    const stl = await parseModel("grant:abc", text(STL));
    expect(describeModel(stl).triangles).toBe(1);
    expect(describeModel(await parseModel("grant:def", text(OBJ))).triangles).toBe(1);
  });

  test("a parser's failure becomes a ModelError with its words", async () => {
    await expect(parseModel("home/Mac/x.glb", text("not a glb"))).rejects.toThrow(ModelError);
  });

  test("sniffing: glb, ply, fbx, zip, json, ascii and binary stl, obj; nothing for noise", () => {
    expect(sniffFormat(text("glTF....."))!.ext).toBe("glb");
    expect(sniffFormat(text("ply\nformat ascii 1.0"))!.ext).toBe("ply");
    expect(sniffFormat(text("Kaydara FBX Binary"))!.ext).toBe("fbx");
    expect(sniffFormat(text("PK\u0003\u0004rest"))!.ext).toBe("usdz");
    expect(sniffFormat(text(' {"asset":{}}'))!.ext).toBe("gltf");
    expect(sniffFormat(text("solid x"))!.ext).toBe("stl");
    const bin = new Uint8Array(84 + 50 * 2);
    new DataView(bin.buffer).setUint32(80, 2, true);
    expect(sniffFormat(bin)!.ext).toBe("stl");
    expect(sniffFormat(text("v 0 0 0\n"))!.ext).toBe("obj");
    expect(sniffFormat(text("\u0001\u0002\u0003 noise"))).toBeUndefined();
  });

  test("a file is read a piece at a time and put together; a file over the limit is refused before reading", async () => {
    const whole = Uint8Array.from({ length: 2_500_000 }, (_, i) => i % 251);
    const calls: { offset?: number; length?: number }[] = [];
    const files = {
      stat: async () => ({ size: whole.length }),
      readBytes: async (_p: string, o?: { offset?: number; length?: number }) => { calls.push(o ?? {}); return whole.slice(o!.offset!, o!.offset! + o!.length!); },
    };
    const got = await readFileBytes(files, "home/Mac/big.glb");
    expect(got.length).toBe(whole.length);
    expect(got[2_000_001]).toBe(whole[2_000_001]!);
    expect(calls.map((c) => c.offset)).toEqual([0, 1048576, 2097152]);
    expect(calls.every((c) => c.length === 1048576)).toBe(true);
    await expect(readFileBytes(files, "x", 1000)).rejects.toThrow(/at most/);
    expect(calls).toHaveLength(3);
    // No size known: it reads until a short piece.
    const small = await readFileBytes({ readBytes: async (_p, o) => whole.slice(o!.offset!, Math.min(o!.offset! + o!.length!, 1500)) }, "x");
    expect(small.length).toBe(1500);
  });
});

describe("model info", () => {
  test("bounds, triangles, node and bone names", () => {
    const g = new Group();
    const m = new Mesh(new BoxGeometry(2, 2, 2), new MeshStandardMaterial());
    m.name = "Cube";
    m.position.set(1, 0, 0);
    g.add(m);
    const info = describeModel(g);
    expect(info.triangles).toBe(12);
    expect(info.bounds).toEqual({ min: [0, -1, -1], max: [2, 1, 1] });
    expect(info.nodeNames).toEqual(["Cube"]);
    expect(info.boneNames).toEqual([]);
  });

  test("names are counted in bytes: a model of Japanese names still fits a call", () => {
    const g = new Group();
    for (let i = 0; i < 4000; i++) { const c = new Group(); c.name = `ボーン_${i}_腕${"あ".repeat(10)}`; g.add(c); }
    const info = describeModel(g);
    expect(new TextEncoder().encode(JSON.stringify({ path: "p", scope: { session: "s" }, ...info })).length).toBeLessThan(48 * 1024);
    expect(info.nodeNames.length).toBeGreaterThan(100);
    expect(info.nodeNames.length).toBeLessThan(4000);
  });

  test("a huge list of names is cut to fit a call", () => {
    const g = new Group();
    for (let i = 0; i < 5000; i++) { const c = new Group(); c.name = `bone_number_${i}_with_a_long_name`; g.add(c); }
    const info = describeModel(g);
    expect(JSON.stringify(info).length).toBeLessThan(40 * 1024);
    expect(info.nodeNames.length).toBeLessThan(5000);
  });
});

describe("export", () => {
  const scene = () => {
    const g = new Group();
    g.add(new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial()));
    return g;
  };
  test("every exportable format is one the table says, and vrm and fbx are not", () => {
    expect(EXPORT_FORMATS.map((f) => f.ext)).toEqual(["glb", "gltf", "obj", "stl", "ply", "usdz"]);
  });
  test("obj and stl write the mesh; an unknown format is refused", async () => {
    const obj = new TextDecoder().decode(await exportObject(scene(), "obj"));
    expect(obj).toMatch(/^v /m);
    const stl = await exportObject(scene(), "stl");
    expect(stl.length).toBe(84 + 50 * 12);
    await expect(exportObject(scene(), "fbx")).rejects.toThrow(/can't be saved as \.fbx/);
  });
});

describe("pieces", () => {
  test("base64 pieces are at most the size, multiples of 4, and decode to the bytes when joined", () => {
    const data = Uint8Array.from({ length: 200_000 }, (_, i) => i % 256);
    const pieces = chunkBytes(data);
    expect(pieces.length).toBe(Math.ceil((Math.ceil(200_000 / 3) * 4) / CHUNK_B64));
    expect(pieces.every((p) => p.length <= CHUNK_B64 && p.length % 4 === 0 || p === pieces.at(-1))).toBe(true);
    const back = pieces.map(fromB64).reduce((a, b) => { const o = new Uint8Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; }, new Uint8Array(0));
    expect(back).toEqual(data);
    expect(toBase64(text("hi"))).toBe(btoa("hi"));
    expect(chunkBase64("")).toEqual([""]);
    expect(() => chunkBase64("abcd", 3)).toThrow();
  });

  test("paced sending goes in order, marks the last, and stops at the first failure", async () => {
    const seen: [string, number, boolean][] = [];
    expect(await sendPaced(["a", "b", "c"], async (p, s, l) => void seen.push([p, s, l]), 1000)).toEqual({ ok: true });
    expect(seen).toEqual([["a", 0, false], ["b", 1, false], ["c", 2, true]]);
    const failed: string[] = [];
    const r = await sendPaced(["a", "b", "c"], async (p) => { failed.push(p); if (p === "b") throw new Error("no room"); }, 1000);
    expect(r).toEqual({ ok: false, error: "no room" });
    expect(failed).toEqual(["a", "b"]);
  });
});

describe("writing a file out", () => {
  const deps = () => {
    const writes: { path: string; n: number }[] = [];
    const chunks: ExportChunk[] = [];
    return {
      writes, chunks,
      deps: {
        write: async (path: string, data: Uint8Array) => void writes.push({ path, n: data.length }),
        exportData: async (c: ExportChunk) => { chunks.push(c); return { ok: true as const }; },
      },
    };
  };

  test("a file that fits one call is written directly", async () => {
    const d = deps();
    expect(await writeOut(d.deps, "e1", "grant:x", bytes(DIRECT_WRITE_MAX_BYTES))).toEqual({ ok: true, bytes: DIRECT_WRITE_MAX_BYTES });
    expect(d.writes).toEqual([{ path: "grant:x", n: DIRECT_WRITE_MAX_BYTES }]);
    expect(d.chunks).toHaveLength(0);
  });

  test("viaHost sends even a small file to the host half, never a direct write", async () => {
    const d = deps();
    expect(await writeOut(d.deps, "e9", "home/Mac/o.stl", bytes(10), 1000, true)).toEqual({ ok: true, bytes: 10 });
    expect(d.writes).toHaveLength(0);
    expect(d.chunks).toHaveLength(1);
    expect(d.chunks[0]).toMatchObject({ seq: 0, last: true, path: "home/Mac/o.stl" });
  });

  test("a bigger file goes to the host in order, each piece carrying the path, the last marked", async () => {
    const d = deps();
    const n = DIRECT_WRITE_MAX_BYTES + 5;
    expect(await writeOut(d.deps, "e2", "home/Mac/out.glb", bytes(n), 100_000)).toEqual({ ok: true, bytes: n });
    expect(d.writes).toHaveLength(0);
    expect(d.chunks.map((c) => c.seq)).toEqual(d.chunks.map((_, i) => i));
    expect(d.chunks.every((c) => c.id === "e2" && c.path === "home/Mac/out.glb" && c.data.length <= CHUNK_B64)).toBe(true);
    expect(d.chunks.map((c) => c.last)).toEqual(d.chunks.map((_, i) => i === d.chunks.length - 1));
    const total = d.chunks.map((c) => fromB64(c.data).length).reduce((a, b) => a + b, 0);
    expect(total).toBe(n);
  });

  test("a refusal from the host stops the pieces and is the answer; a failed write says why; past the limit is refused", async () => {
    const sent: number[] = [];
    const r = await writeOut({ write: async () => {}, exportData: async (c) => { sent.push(c.seq); return c.seq === 1 ? { ok: false as const, error: "out of order" } : { ok: true as const }; } }, "e3", "p", bytes(DIRECT_WRITE_MAX_BYTES + 1), 100_000);
    expect(r).toEqual({ ok: false, error: "out of order" });
    expect(sent).toEqual([0, 1]);
    expect(await writeOut({ write: async () => { throw new Error("read-only folder"); }, exportData: async () => ({ ok: true }) }, "e4", "p", bytes(10))).toEqual({ ok: false, error: "read-only folder" });
    const huge = { length: MAX_EXPORT_BYTES + 1 } as Uint8Array;
    const big = await writeOut(deps().deps, "e5", "p", huge);
    expect(big.ok).toBe(false);
  });
});

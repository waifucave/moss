// THE MEASUREMENT ROW for the 3D panel's sculpt and decimate: the CPU part only (no renderer, no GPU), on a mesh of at
// least 200,000 triangles. It prints grep-able lines and asserts only that the work ran; a row over 16 ms per stroke is the
// trigger for moving that step to wasm (see the plugin's notes), not a failure here.
//   ROW sculpt_stroke_ms=<n> tris=<n>      one brush stamp (Sculptor.strokeFromRay), averaged over STROKES stamps
//   ROW decimate_ms=<n> tris=<n>           meshOps.decimate (what the panel and scene_decimate call) keeping 50%, unwelded input
import { describe, expect, test } from "bun:test";
import { IcosahedronGeometry, type BufferGeometry, Mesh, MeshStandardMaterial, PerspectiveCamera, Ray, Vector3 } from "three";
import { meshOps } from "../shared/mesh-ops";
import { Sculptor } from "three/examples/jsm/misc/Sculptor.js";

const STROKES = 30;
const triCount = (g: BufferGeometry): number => (g.index !== null ? g.index.count : g.attributes.position!.count) / 3;

describe("sculpt rows", () => {
  /** Averages `STROKES` stamps of one tool on a fresh 200k mesh; `detail` 0 freezes the topology, the panel's default remeshes. */
  function stampMs(tool: Parameters<Sculptor["setTool"]>[0], detail: number, radius: number): { ms: number; hits: number; tris: number } {
    const mesh = new Mesh(new IcosahedronGeometry(1, 99), new MeshStandardMaterial()); // 20 * 100^2 = 200,000 triangles
    const sculptor = new Sculptor(mesh, new PerspectiveCamera());
    sculptor.setTool(tool).setStrength(0.5).setDetail(detail);
    const tris = triCount(sculptor.getGeometry());
    const origin = new Vector3(0, 0, 4);
    sculptor.strokeFromRay(new Ray(origin, new Vector3(0, 0, -1)), radius); // warm-up, not counted
    const t0 = performance.now();
    let hits = 0;
    for (let i = 0; i < STROKES; i++) {
      const a = (i / STROKES) * Math.PI * 2;
      const dir = new Vector3(Math.cos(a) * 0.15, Math.sin(a) * 0.15, -1).normalize();
      if (sculptor.strokeFromRay(new Ray(origin, dir), radius)) hits++;
    }
    sculptor.endStroke();
    return { ms: (performance.now() - t0) / STROKES, hits, tris };
  }

  test("a stroke step on a 200k-triangle mesh", () => {
    // The panel's own settings: clay, topology adapting (detail 0.75), a brush about a fifth of the model wide.
    const live = stampMs("clay", 0.75, 0.2);
    console.log(`ROW sculpt_stroke_ms=${live.ms.toFixed(2)} tris=${live.tris}`);
    const frozen = stampMs("clay", 0, 0.2);
    console.log(`ROW sculpt_stroke_frozen_ms=${frozen.ms.toFixed(2)} tris=${frozen.tris}`);
    const smooth = stampMs("smooth", 0.75, 0.2);
    console.log(`ROW sculpt_stroke_smooth_ms=${smooth.ms.toFixed(2)} tris=${smooth.tris}`);
    expect(live.hits).toBe(STROKES);
    expect(frozen.hits).toBe(STROKES);
    expect(live.tris).toBeGreaterThanOrEqual(200_000);
  });

  test("the panel's decimate (meshOps.decimate) keeping 50%, on an unwelded mesh like an imported glb", async () => {
    // The same function the panel's button and the bot's scene_decimate call. IcosahedronGeometry is not indexed: its
    // vertices are not shared, as in an imported model, so the call welds them first, and that is in the time.
    const geo = new IcosahedronGeometry(1, 99);
    const before = triCount(geo);
    const t0 = performance.now();
    const out = await meshOps.decimate(geo, 0.5);
    const ms = performance.now() - t0;
    console.log(`ROW decimate_ms=${ms.toFixed(0)} tris=${before} (meshOps.decimate, keep 0.5, unwelded input)`);
    expect(triCount(out)).toBeLessThan(before);
  }, 600_000);
});

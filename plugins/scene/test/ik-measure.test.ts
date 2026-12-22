// THE MEASUREMENT ROWS for posing and rigging: the CPU part only (no renderer). They print grep-able lines and assert only that the
// work ran; a row over 16 ms is the trigger for moving that step to Rust (the controller's call), not a failure here.
//   ROW ik_solve_ms=<n> bones=<n>      one full-body solve with balance on a skeleton of about 60 bones (fingers included), averaged
//   ROW rig_ms=<n> tris=<n>            fitting the skeleton and the skin weights of a 50,000-triangle mannequin, once
import { describe, expect, test } from "bun:test";
import { restPose, solve, type V3 } from "../shared/ik";
import { rigMesh } from "../shared/rig";
import { humanoid60, lcg, mannequin } from "./figures";

const RUNS = 50;

describe("pose and rig rows", () => {
  test("a full-body solve with balance at about 60 bones", () => {
    const sk = humanoid60();
    const rnd = lcg(3);
    const inputs = Array.from({ length: RUNS + 5 }, () => {
      const p = (cx: number, cy: number, cz: number, s: number): V3 => [cx + (rnd() - 0.5) * s, cy + (rnd() - 0.5) * s, cz + (rnd() - 0.5) * s];
      return { targets: { leftHand: p(0.4, 1.2, 0.3, 0.6), rightHand: p(-0.4, 1.2, 0.3, 0.6), head: p(0, 1.5, 0.1, 0.2), leftFoot: p(0.12, 0.08, 0.05, 0.1), rightFoot: p(-0.12, 0.08, -0.05, 0.1) }, balance: true };
    });
    const rest = restPose(sk);
    for (let i = 0; i < 5; i++) solve(sk, rest, inputs[i]!);
    const t0 = performance.now();
    let residual = 0;
    for (let i = 5; i < inputs.length; i++) residual += solve(sk, rest, inputs[i]!).residual.leftHand ?? 0;
    const ms = (performance.now() - t0) / RUNS;
    console.log(`ROW ik_solve_ms=${ms.toFixed(3)} bones=${sk.bones.length}`);
    expect(sk.bones.length).toBeGreaterThanOrEqual(55);
    expect(Number.isFinite(residual)).toBe(true);
  });

  test("rigging a 50k-triangle mannequin", () => {
    const mesh = mannequin(50_000);
    const g = mesh.geometry;
    const tris = (g.index !== null ? g.index.count : g.getAttribute("position").count) / 3;
    const t0 = performance.now();
    const r = rigMesh(mesh);
    const ms = performance.now() - t0;
    console.log(`ROW rig_ms=${ms.toFixed(0)} tris=${Math.round(tris)}`);
    expect(tris).toBeGreaterThanOrEqual(45_000);
    expect(r.ok).toBe(true);
  }, 120_000);
});

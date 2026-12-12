// The bot's rigging and posing tools (host/pose-tools.ts): they resolve the node, ask the open panel and report its answer; with no
// panel open they say so, as the mesh tools do. They are on the server's list, contained, and in its instructions.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Scope } from "../shared/contract";
import type { MeshDeps } from "../host/mesh-tools";
import { NO_PANEL_POSE, POSE_TOOLS } from "../host/pose-tools";
import { runSceneTool, SCENE_TOOLS, type ToolDeps } from "../host/tools";
import { fakeScenes } from "./host-fakes";

const scope: Scope = { session: "s1" };
const root = join(import.meta.dir, "..");

function setup(given: Awaited<ReturnType<MeshDeps["meshOp"]>> | null = { ok: true, note: "Posed: left hand 0.4 cm from its target." }) {
  const answer = given ?? undefined;
  const f = fakeScenes();
  const asked: unknown[] = [];
  const deps: ToolDeps = {
    scopeOfCall: async () => scope,
    read: (s) => f.scenes.read(s),
    apply: (s, op) => f.scenes.apply(s, op),
    modelInfo: () => undefined,
    snapshot: async () => undefined,
    meshOp: async (_s, op) => { asked.push(op); return answer; },
  };
  const run = async (name: string, args: unknown) => {
    const r = await runSceneTool(name, args, deps);
    return { text: r.content.map((c) => (c.type === "text" ? c.text : `<${c.type}>`)).join("\n"), error: r.isError === true };
  };
  const model = () => f.scenes.apply(scope, { op: "add", name: "Alpha", kind: { type: "model", path: "home/Mac/alpha.vrm" } });
  return { ...f, run, asked, model };
}

describe("the pose tools", () => {
  test("three tools with closed schemas, not read-only, served with the scene server's", () => {
    expect(POSE_TOOLS.map((t) => t.name)).toEqual(["scene_rig", "scene_pose", "scene_pose_reset"]);
    for (const t of POSE_TOOLS) {
      expect(t.inputSchema.additionalProperties).toBe(false);
      expect(t.annotations.readOnlyHint).toBe(false);
      expect(SCENE_TOOLS).toContain(t);
    }
  });

  test("scene_pose resolves the node by name and asks the panel with its targets, pins, balance and settle", async () => {
    const t = setup();
    await t.model();
    const r = await t.run("scene_pose", { node: "Alpha", targets: { leftHand: [0.3, 1.1, 0.4] }, pins: { leftFoot: true, rightFoot: true }, balance: true });
    expect(r).toEqual({ error: false, text: 'n1 "Alpha": Posed: left hand 0.4 cm from its target.' });
    expect(t.asked).toEqual([{ op: "pose", node: "n1", targets: { leftHand: [0.3, 1.1, 0.4] }, pins: { leftFoot: true, rightFoot: true }, balance: true }]);
    await t.run("scene_pose", { node: "n1", settle: true });
    expect(t.asked[1]).toEqual({ op: "pose", node: "n1", settle: true });
  });

  test("scene_rig and scene_pose_reset ask the panel for their node", async () => {
    const t = setup({ ok: true, note: "Rigged." });
    await t.model();
    expect((await t.run("scene_rig", { node: "n1" })).text).toBe('n1 "Alpha": Rigged.');
    expect((await t.run("scene_pose_reset", { node: "Alpha" })).error).toBe(false);
    expect(t.asked).toEqual([{ op: "rig", node: "n1" }, { op: "poseReset", node: "n1" }]);
  });

  test("no panel open: the honest sentence, and nothing was changed", async () => {
    const t = setup(null);
    await t.model();
    const before = await t.scenes.read(scope);
    for (const [name, args] of [["scene_pose", { node: "n1", targets: { head: [0, 1.5, 0.2] } }], ["scene_rig", { node: "n1" }], ["scene_pose_reset", { node: "n1" }]] as const) {
      expect(await t.run(name, args)).toEqual({ error: true, text: NO_PANEL_POSE });
    }
    expect(NO_PANEL_POSE).toContain("Open the 3D panel");
    expect(await t.scenes.read(scope)).toEqual(before);
  });

  test("refusals that say what to change: no node, a group, an unknown effector, a bad point, nothing asked, an extra argument", async () => {
    const t = setup();
    await t.model();
    await t.run("scene_add", { kind: "group", name: "G" });
    expect((await t.run("scene_pose", { node: "zzz", targets: { head: [0, 1, 0] } })).text).toBe('no node "zzz" in the scene.');
    expect((await t.run("scene_pose", { node: "G", targets: { head: [0, 1, 0] } })).text).toMatch(/n2 is a group/);
    expect((await t.run("scene_pose", { node: "n1", targets: { tail: [0, 1, 0] } })).text).toMatch(/tail/);
    expect((await t.run("scene_pose", { node: "n1", targets: { head: [0, 1] } })).text).toMatch(/head/);
    expect((await t.run("scene_pose", { node: "n1" })).text).toMatch(/targets|settle|balance/);
    expect((await t.run("scene_rig", { node: "n1", extra: 1 })).text).toMatch(/it has no extra argument/);
    expect(t.asked).toEqual([]);
  });

  test("the panel's own refusal reaches the bot", async () => {
    const t = setup({ ok: false, error: "this model has no humanoid skeleton (no bones named for the hips, arms and legs)" });
    await t.model();
    const r = await t.run("scene_pose", { node: "n1", targets: { head: [0, 1.5, 0] } });
    expect(r).toEqual({ error: true, text: "The panel couldn't do it: this model has no humanoid skeleton (no bones named for the hips, arms and legs)." });
  });

  test("the manifest's contained list and the server's instructions name every tool", () => {
    const manifest = JSON.parse(readFileSync(join(root, "moss.json"), "utf8"));
    const instructions = readFileSync(join(root, "host", "instructions.md"), "utf8");
    for (const t of POSE_TOOLS) {
      expect(manifest.contributes.mcpServers.scene.contained).toContain(t.name);
      expect(instructions).toContain(t.name);
    }
  });
});

// The Pose bar (client/pose/PoseBar.tsx) under happy-dom, over a figure of plain nodes named by role (as the alpha figure's VRM is
// made) and a mannequin mesh: its pins, Balance, Settle, Reset and Rig, and what it sends to the scene. And the panel's answer to the
// bot's pose request when it has no 3D view.
import { runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Group, Object3D } from "three";
import { ScenePanel } from "../client";
import { SceneGraph } from "../client/graph";
import { PoseBar, type PoseCtx } from "../client/pose/PoseBar";
import { P } from "../client/pose/strings";
import { EVENT_MESH_OP } from "../shared/contract";
import { emptyDoc, type SceneNode } from "../shared/doc";
import { applyOp } from "../shared/ops";
import { JOINTS, mannequin } from "./figures";

afterEach(cleanup);
const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 5))));

/** The figure as plain nodes named by role, each placed in its parent's space. */
function figure(): Object3D {
  const root = new Group();
  const made = new Map<string, Object3D>();
  for (const [name, parent, at] of JOINTS) {
    const o = new Object3D();
    o.name = name;
    const p = parent === null ? undefined : made.get(parent)!;
    const base = parent === null ? [0, 0, 0] : JOINTS.find((j) => j[0] === parent)![2];
    o.position.set(at[0] - base[0]!, at[1] - base[1]!, at[2] - base[2]!);
    (p ?? root).add(o);
    made.set(name, o);
  }
  return root;
}
const modelNode: SceneNode = { id: "n1", name: "Alpha", parent: null, kind: { type: "model", path: "home/Mac/alpha.vrm" }, position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], visible: true };

function bar(object: Object3D | undefined, node: SceneNode | undefined = modelNode) {
  const sent: unknown[] = [];
  const said: (string | null)[] = [];
  let rigs = 0;
  const ctx: PoseCtx = {
    node, object,
    send: async (op) => { sent.push(op); return undefined; },
    say: (m) => void said.push(m),
    rig: async () => void rigs++,
  };
  render(<PoseBar ctx={ctx} />);
  return { sent, said, rigs: () => rigs };
}

describe("the Pose bar", () => {
  test("a pin for each of the hands, the feet, the head and the hips, which toggle; Balance toggles; no Rig on a skeleton", async () => {
    bar(figure());
    for (const name of Object.values(P.effectors)) {
      const pin = screen.getByRole("button", { name: P.pin(name) });
      const was = pin.getAttribute("aria-pressed");
      fireEvent.click(pin);
      await flush();
      expect(pin.getAttribute("aria-pressed")).toBe(was === "true" ? "false" : "true");
    }
    const balance = screen.getByRole("button", { name: P.balance });
    const before = balance.getAttribute("aria-pressed");
    fireEvent.click(balance);
    await flush();
    expect(balance.getAttribute("aria-pressed")).not.toBe(before);
    expect(screen.queryByRole("button", { name: P.rig })).toBeNull();
  });

  test("Settle poses the figure and writes the pose to the scene once; Reset takes it off", async () => {
    const t = bar(figure());
    fireEvent.click(screen.getByRole("button", { name: P.settle }));
    await flush();
    expect(t.sent).toHaveLength(1);
    const op = t.sent[0] as { op: string; ref: string; pose: { bones: Record<string, number[]> } };
    expect(op.op).toBe("setPose");
    expect(op.ref).toBe("n1");
    expect(Object.keys(op.pose.bones).length).toBeGreaterThan(0);
    // The operation is one the scene takes.
    const added = applyOp(emptyDoc(), { op: "add", name: "Alpha", kind: { type: "model", path: "home/Mac/alpha.vrm" } });
    if ("error" in added) throw new Error(added.error);
    expect("error" in applyOp(added.doc, op)).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: P.reset }));
    await flush();
    expect(t.sent[1]).toEqual({ op: "setPose", ref: "n1", pose: null });
  });

  test("an unrigged mesh offers Rig (and no pins); a group says there is nothing to pose", async () => {
    const t = bar(mannequin());
    fireEvent.click(screen.getByRole("button", { name: P.rig }));
    await flush();
    expect(t.rigs()).toBe(1);
    expect(screen.queryByRole("button", { name: P.pin(P.effectors.leftHand) })).toBeNull();
    cleanup();
    bar(new Group(), { ...modelNode, kind: { type: "group" } });
    expect(screen.getByText(/nothing to pose|no humanoid|no skeleton/i)).toBeDefined();
  });
});

describe("the panel and the bot's pose requests", () => {
  test("with no 3D view the panel answers a pose request with why, and changes nothing", async () => {
    let doc = emptyDoc();
    const a = applyOp(doc, { op: "add", name: "Alpha", kind: { type: "model", path: "home/Mac/alpha.vrm" } });
    if ("error" in a) throw new Error(a.error);
    doc = a.doc;
    const calls: { name: string; args: any }[] = [];
    const listeners = new Map<string, (d: unknown) => void>();
    const api = {
      host: {
        call: async (name: string, args: any) => { calls.push({ name, args }); return name === "get" ? { doc } : undefined; },
        on: (event: string, l: (d: unknown) => void) => { listeners.set(event, l); return () => void listeners.delete(event); },
      },
      points: { entries: async () => [], onMessage: () => () => {}, send: async () => {} },
      shell: { openPanel: async () => {} },
    };
    render(<TestLayer runtime={runtimeWith({ api: () => api, context: {} })}><ScenePanel props={{ app: "moss", session: "s1" }} /></TestLayer>);
    await flush();
    await act(async () => void listeners.get(EVENT_MESH_OP)?.({ id: "r1", scope: { session: "s1" }, node: "n1", op: "pose", targets: { head: [0, 1.5, 0.2] } }));
    await flush();
    const done = calls.find((c) => c.name === "meshOpDone");
    expect(done?.args).toMatchObject({ id: "r1", ok: false });
    expect(String(done?.args.error)).toMatch(/3D view/);
    expect(calls.some((c) => c.name === "apply")).toBe(false);
  });
});

describe("the graph while a pose handle is held", () => {
  test("a document change mid-drag doesn't put the dragged figure's pose back; after release the document's pose returns", async () => {
    const graph = new SceneGraph({ loadModel: async () => figure(), changed: () => {} });
    const base = { v: 1 as const, next: 2, nodes: [modelNode] };
    graph.apply({ ...base, rev: 1 });
    await flush();
    const model = graph.modelOf("n1")!;
    expect(model).toBeDefined();
    const arm = model.getObjectByName("leftUpperArm")!;
    graph.holdPose("n1");
    arm.rotation.z = 1;
    graph.apply({ ...base, rev: 2, nodes: [{ ...modelNode, name: "Renamed" }] });
    expect(arm.rotation.z).toBeCloseTo(1, 6);
    graph.holdPose(undefined);
    graph.apply({ ...base, rev: 3, nodes: [{ ...modelNode, name: "Renamed" }] });
    expect(arm.rotation.z).toBeCloseTo(0, 6);
    graph.dispose();
  });
});

describe("a held pose handle when the Pose bar goes away", () => {
  test("the bar unmounting while a handle is held lets go of the hold, so the document's pose applies to the figure again", () => {
    const calls: boolean[] = [];
    const ctx: PoseCtx = { node: modelNode, object: figure(), send: async () => undefined, say: () => {}, rig: async () => {}, holding: (on) => void calls.push(on) };
    const { unmount } = render(<PoseBar ctx={ctx} />);
    unmount();
    expect(calls.at(-1)).toBe(false);
  });
});

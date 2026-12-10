import { runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { ScenePanel } from "../client";
import { ModelPreview, previewDoc } from "../client/ModelPreview";
import { emptyDoc, type SceneDoc } from "../shared/doc";
import { applyOp } from "../shared/ops";

afterEach(cleanup);
const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 5))));
/** Every status line on screen (a loading line may be there beside a note: a slow runner shows both). */
const notes = () => screen.getAllByRole("status").map((e) => e.textContent).join(" | ");
const OBJ = "o tri\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n";

/** A fake of the plugin API's `host`, `files` and `shell`: the host half is the real `applyOp` over one document. */
function fakes(start: SceneDoc = emptyDoc()) {
  let doc = start;
  const calls: { name: string; args: any }[] = [];
  const listeners = new Map<string, (d: unknown) => void>();
  const written: { path: string; n: number }[] = [];
  const opened: string[] = [];
  let picks: unknown = { cancelled: true };
  let drop: ((g: any[], refused?: string) => void) | undefined;
  const api = {
    host: {
      call: async (name: string, args: any) => {
        calls.push({ name, args });
        if (name === "get") return { doc };
        if (name === "apply") {
          const r = applyOp(doc, args.op);
          if ("error" in r) return { ok: false, error: r.error };
          doc = r.doc;
          return { ok: true, doc, ...(r.id !== undefined ? { id: r.id } : {}) };
        }
        if (name === "exportData") return { ok: true };
        return undefined;
      },
      on: (event: string, listener: (d: unknown) => void) => { listeners.set(event, listener); return () => void listeners.delete(event); },
    },
    files: {
      stat: async (p: string) => (p === "home/Mac/t.obj" ? { size: OBJ.length } : null),
      readBytes: async (p: string, o?: { offset?: number; length?: number }) => (p === "home/Mac/t.obj" || p.startsWith("grant:") ? new TextEncoder().encode(OBJ).slice(o?.offset ?? 0, (o?.offset ?? 0) + (o?.length ?? OBJ.length)) : new Uint8Array(0)),
      write: async (path: string, data: Uint8Array) => void written.push({ path, n: data.length }),
      pickOpen: async () => picks,
      pickSave: async () => picks,
      onDrop: (l: (g: any[], refused?: string) => void) => { drop = l; return () => { drop = undefined; }; },
    },
    shell: { openPanel: async (v: string) => void opened.push(v) },
  };
  return {
    api, calls, written, opened,
    setPicks: (p: unknown) => { picks = p; },
    emit: (event: string, data: unknown) => act(async () => void listeners.get(event)?.(data)),
    drop: (g: any[], refused?: string) => act(async () => void drop?.(g, refused)),
    get doc() { return doc; },
    ops: () => calls.filter((c) => c.name === "apply").map((c) => c.args.op),
  };
}

function mount(f: ReturnType<typeof fakes>, props: { session?: string; bot?: string } = { session: "s1" }, context: { session?: string } = {}) {
  const runtime = runtimeWith({ api: () => f.api, context });
  return render(<TestLayer runtime={runtime}><ScenePanel props={{ app: "moss", ...props }} /></TestLayer>);
}

describe("the 3D panel", () => {
  test("with no session or bot it says to open a session and calls nothing", async () => {
    const f = fakes();
    mount(f, {});
    await flush();
    expect(screen.getByText(/Open a session/)).toBeTruthy();
    expect(f.calls).toHaveLength(0);
  });

  test("it asks the host for its session's scene and draws the list; without a GPU it says so and the list still works", async () => {
    const first = applyOp(emptyDoc(), { op: "add", name: "crate", kind: { type: "primitive", shape: "box" } });
    if ("error" in first) throw new Error(first.error);
    const f = fakes(first.doc);
    mount(f);
    await flush();
    expect(f.calls[0]).toEqual({ name: "get", args: { session: "s1" } });
    expect(screen.getByRole("tree")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Select crate" })).toBeTruthy();
    expect(screen.getByText(/needs graphics acceleration/)).toBeTruthy();
  });

  test("a bot's own panel uses the bot's scope", async () => {
    const f = fakes();
    mount(f, { bot: "b9" });
    await flush();
    expect(f.calls[0]).toEqual({ name: "get", args: { bot: "b9" } });
  });

  test("Add sends an add operation and selects what it made; the tree and the fields follow", async () => {
    const f = fakes();
    mount(f);
    await flush();
    fireEvent.change(screen.getByLabelText("Add"), { target: { value: "sphere" } });
    await flush();
    expect(f.ops()).toEqual([{ op: "add", kind: { type: "primitive", shape: "sphere" } }]);
    expect(screen.getByRole("button", { name: "Select sphere" })).toBeTruthy();
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("sphere");
    fireEvent.change(screen.getByLabelText("Add"), { target: { value: "group" } });
    await flush();
    expect(f.ops().at(-1)).toEqual({ op: "add", kind: { type: "group" } });
  });

  test("fields send operations: name, position, rotation, scale, visibility, material, and the tree's hide and remove", async () => {
    const f = fakes();
    mount(f);
    await flush();
    fireEvent.change(screen.getByLabelText("Add"), { target: { value: "box" } });
    await flush();
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "table" } });
    fireEvent.change(screen.getByLabelText("Position Y"), { target: { value: "2.5" } });
    fireEvent.change(screen.getByLabelText("Rotation (degrees) Z"), { target: { value: "45" } });
    fireEvent.change(screen.getByLabelText("Scale X"), { target: { value: "3" } });
    fireEvent.click(screen.getByLabelText("Visible"));
    fireEvent.change(screen.getByLabelText("Colour"), { target: { value: "#ff0000" } });
    fireEvent.change(screen.getByLabelText("Roughness"), { target: { value: "0.2" } });
    await flush();
    expect(f.ops().slice(1)).toEqual([
      { op: "rename", ref: "n1", name: "table" },
      { op: "transform", ref: "n1", position: [0, 2.5, 0] },
      { op: "transform", ref: "n1", rotation: [0, 0, 45] },
      { op: "transform", ref: "n1", scale: [3, 1, 1] },
      { op: "setVisible", ref: "n1", visible: false },
      { op: "setMaterial", ref: "n1", material: { color: "#ff0000" } },
      { op: "setMaterial", ref: "n1", material: { roughness: 0.2 } },
    ]);
    expect(f.doc.nodes[0]).toMatchObject({ name: "table", position: [0, 2.5, 0], rotation: [0, 0, 45], visible: false, material: { color: "#ff0000", roughness: 0.2 } });
    fireEvent.click(screen.getByRole("button", { name: "Show table" }));
    await flush();
    expect(f.ops().at(-1)).toEqual({ op: "setVisible", ref: "n1", visible: true });
    fireEvent.click(screen.getByRole("button", { name: "Remove table" }));
    await flush();
    expect(f.ops().at(-1)).toEqual({ op: "remove", ref: "n1" });
    expect(f.doc.nodes).toHaveLength(0);
  });

  test("a refusal from the host is shown, and a number that isn't one is put back", async () => {
    const f = fakes();
    mount(f);
    await flush();
    fireEvent.change(screen.getByLabelText("Add"), { target: { value: "box" } });
    await flush();
    fireEvent.change(screen.getByLabelText("Scale Y"), { target: { value: "0" } });
    await flush();
    expect(notes()).toMatch(/scale must stay between/);
    const before = f.ops().length;
    fireEvent.change(screen.getByLabelText("Position X"), { target: { value: "abc" } });
    await flush();
    expect(f.ops()).toHaveLength(before);
  });

  test("a change from the host (a bot's edit) redraws the panel; an older or another scene's does not", async () => {
    const f = fakes();
    mount(f);
    await flush();
    const added = applyOp(emptyDoc(), { op: "add", name: "lamp", kind: { type: "group" } });
    if ("error" in added) throw new Error(added.error);
    await f.emit("scene-changed", { scope: { session: "other" }, doc: added.doc });
    expect(screen.queryByRole("button", { name: "Select lamp" })).toBeNull();
    await f.emit("scene-changed", { scope: { session: "s1" }, doc: added.doc });
    expect(screen.getByRole("button", { name: "Select lamp" })).toBeTruthy();
    await f.emit("scene-changed", { scope: { session: "s1" }, doc: emptyDoc() });
    expect(screen.getByRole("button", { name: "Select lamp" })).toBeTruthy();
  });

  test("Open model adds each picked model file by its token; a file that isn't a model is refused; a drop does the same", async () => {
    const f = fakes();
    mount(f);
    await flush();
    f.setPicks({ grants: [{ token: "grant:aaa", name: "robot.glb", kind: "file", access: "read" }, { token: "grant:bbb", name: "notes.txt", kind: "file", access: "read" }] });
    fireEvent.click(screen.getByRole("button", { name: "Open model…" }));
    await flush();
    expect(f.ops()).toEqual([{ op: "add", name: "robot", kind: { type: "model", path: "grant:aaa" } }]);
    expect(notes()).toMatch(/notes\.txt isn't a 3D model/);
    await f.drop([{ token: "grant:ccc", name: "chair.STL", kind: "file", access: "read" }]);
    await flush();
    expect(f.ops().at(-1)).toEqual({ op: "add", name: "chair", kind: { type: "model", path: "grant:ccc" } });
  });

  test("a model in the scene is read through the files API and reported to the host with what it has", async () => {
    const start = applyOp(emptyDoc(), { op: "add", kind: { type: "model", path: "home/Mac/t.obj" } });
    if ("error" in start) throw new Error(start.error);
    const f = fakes(start.doc);
    mount(f);
    await flush();
    await flush();
    const info = f.calls.find((c) => c.name === "modelInfo")!.args;
    expect(info).toMatchObject({ scope: { session: "s1" }, path: "home/Mac/t.obj", triangles: 1 });
    expect(info.error).toBeUndefined();
    expect(info.bounds).toEqual({ min: [0, 0, 0], max: [1, 1, 0] });
  });

  test("a model that can't be read is reported with its error, and the person is told", async () => {
    const start = applyOp(emptyDoc(), { op: "add", kind: { type: "model", path: "home/Mac/missing.obj" } });
    if ("error" in start) throw new Error(start.error);
    const f = fakes(start.doc);
    mount(f);
    await flush();
    await flush();
    const info = f.calls.find((c) => c.name === "modelInfo")!.args;
    expect(typeof info.error).toBe("string");
    expect(notes()).toMatch(/Couldn't load missing\.obj/);
  });

  test("Save as writes the scene to the picked file; cancelling writes nothing", async () => {
    const start = applyOp(emptyDoc(), { op: "add", kind: { type: "primitive", shape: "box" } });
    if ("error" in start) throw new Error(start.error);
    const f = fakes(start.doc);
    mount(f);
    await flush();
    fireEvent.change(screen.getByLabelText("Save as"), { target: { value: "stl" } });
    await flush();
    expect(f.written).toHaveLength(0);
    f.setPicks({ grants: [{ token: "grant:out", name: "scene.stl", kind: "file", access: "write" }] });
    fireEvent.change(screen.getByLabelText("Save as"), { target: { value: "stl" } });
    await flush();
    await flush();
    expect(f.written).toEqual([{ path: "grant:out", n: 84 + 50 * 12 }]);
    expect(notes()).toContain("Saved scene.stl.");
  });

  test("the host's snapshot request is answered with an error when there is no view; its export request is written and answered", async () => {
    const start = applyOp(emptyDoc(), { op: "add", kind: { type: "primitive", shape: "box" } });
    if ("error" in start) throw new Error(start.error);
    const f = fakes(start.doc);
    mount(f);
    await flush();
    await f.emit("scene-snapshot", { id: "p1", scope: { session: "s1" } });
    await flush();
    expect(f.calls.find((c) => c.name === "snapshotDone")!.args).toMatchObject({ id: "p1", error: expect.stringMatching(/graphics acceleration/) });
    await f.emit("scene-export", { id: "x1", scope: { session: "s1" }, format: "stl", path: "home/Mac/out.stl" });
    await flush();
    await flush();
    // The host's request is always bot-initiated: its bytes go to the host half, never a direct write.
    expect(f.written).toEqual([]);
    const piece = f.calls.find((c) => c.name === "exportData")!.args;
    expect(piece).toMatchObject({ id: "x1", path: "home/Mac/out.stl", seq: 0, last: true });
    expect(atob(piece.data).length).toBe(684);
    expect(f.calls.find((c) => c.name === "exportDone")!.args).toEqual({ id: "x1", ok: true, bytes: 684 });
    await f.emit("scene-export", { id: "x2", scope: { session: "s1" }, format: "fbx", path: "home/Mac/out.fbx" });
    await flush();
    expect(f.calls.filter((c) => c.name === "exportDone").at(-1)!.args).toMatchObject({ id: "x2", ok: false, error: expect.stringMatching(/can't be saved/) });
    await f.emit("scene-snapshot", { id: "other", scope: { session: "zzz" } });
    expect(f.calls.filter((c) => c.name === "snapshotDone")).toHaveLength(1);
  });

  test("Clear scene removes everything", async () => {
    const start = applyOp(emptyDoc(), { op: "add", kind: { type: "group" } });
    if ("error" in start) throw new Error(start.error);
    const f = fakes(start.doc);
    mount(f);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Clear scene" }));
    await flush();
    expect(f.ops()).toEqual([{ op: "clear" }]);
    expect(within(screen.getByRole("tree")).queryAllByRole("treeitem")).toHaveLength(0);
  });
});

describe("the model preview", () => {
  const preview = (f: ReturnType<typeof fakes>, context: { session?: string }) =>
    render(<TestLayer runtime={runtimeWith({ api: () => f.api, context })}><ModelPreview props={{ path: "home/Mac/t.obj", mediaType: "model/obj" }} /></TestLayer>);

  test("its one-node document names the file", () => {
    expect(previewDoc("home/Mac/props/chair.glb").nodes[0]).toMatchObject({ name: "chair", kind: { type: "model", path: "home/Mac/props/chair.glb" } });
  });

  test("Open in 3D adds the model to the session's scene and opens the panel", async () => {
    const f = fakes();
    preview(f, { session: "s7" });
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Open in 3D" }));
    await flush();
    expect(f.calls.find((c) => c.name === "apply")!.args).toEqual({ session: "s7", op: { op: "add", name: "t", kind: { type: "model", path: "home/Mac/t.obj" } } });
    expect(f.opened).toEqual(["scene"]);
    expect(notes()).toMatch(/Added to the 3D scene/);
  });

  test("with no session it says so and adds nothing", async () => {
    const f = fakes();
    preview(f, {});
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Open in 3D" }));
    await flush();
    expect(f.calls.filter((c) => c.name === "apply")).toHaveLength(0);
    expect(screen.getByText(/Open a session/)).toBeTruthy();
  });
});

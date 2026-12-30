import { bridgeCalls, runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { ScenePanel } from "../client";
import { ModelPreview, previewDoc } from "../client/ModelPreview";
import { Editors } from "../client/sculpt/editors";
import { UNREADABLE } from "../shared/contract";
import { emptyDoc, type SceneDoc } from "../shared/doc";
import { applyOp } from "../shared/ops";

afterEach(cleanup);
const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 5))));
/** Every status line on screen (a loading line may be there beside a note: a slow runner shows both). */
const notes = () => screen.getAllByRole("status").map((e) => e.textContent).join(" | ");
/** The status lines' text, or "" while there is none. */
const notesNow = () => (screen.queryAllByRole("status").length > 0 ? notes() : "");
/** Flushes until `found` gives something, for at most `ms`: a model load or an export imports its three.js reader or
 *  writer on first use, which a loaded runner can take longer than a flush or two to do. Rows that wait get SLOW. */
async function waitFor<T>(found: () => T | undefined | false, ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = found();
    if (v !== undefined && v !== false) return v;
    if (Date.now() > end) throw new Error(`not within ${ms} ms`);
    await flush();
  }
}
const SLOW = 30_000;
const OBJ = "o tri\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n";

/** A fake of the plugin API's `host`, `points` (the 3D files plugin's `scene.models`, which streams the files) and `shell`: the host half is the real `applyOp` over one document. */
function fakes(start: SceneDoc = emptyDoc()) {
  let doc = start;
  const calls: { name: string; args: any }[] = [];
  const listeners = new Map<string, (d: unknown) => void>();
  const opened: string[] = [];
  const heard = new Set<(m: { from: string; value: unknown }) => void>();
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
    points: {
      entries: async (point: string) => (point === "scene.models" ? [{ pluginId: "scene-files", entryId: "files", value: {} }] : []),
      stream: async (_point: string, _entry: unknown, _field: string, a: { path: string; offset?: number; length?: number }) => {
        if (!(a.path === "home/Mac/t.obj" || a.path.startsWith("grant:"))) throw new Error("not found");
        const bytes = new TextEncoder().encode(OBJ).slice(a.offset ?? 0, (a.offset ?? 0) + (a.length ?? OBJ.length));
        return new ReadableStream<Uint8Array>({ start(c) { if (bytes.length > 0) c.enqueue(bytes); c.close(); } });
      },
      onMessage: (_point: string, l: (m: { from: string; value: unknown }) => void) => { heard.add(l); return () => void heard.delete(l); },
      send: async () => {},
    },
    shell: { openPanel: async (v: string) => void opened.push(v) },
  };
  return {
    api, calls, opened,
    /** The files plugin's toolbar message to the panel (a point message on `scene.toolbar`). */
    toolbar: (value: unknown) => act(async () => void [...heard].forEach((l) => l({ from: "scene-files", value }))),
    emit: (event: string, data: unknown) => act(async () => void listeners.get(event)?.(data)),
    get doc() { return doc; },
    ops: () => calls.filter((c) => c.name === "apply").map((c) => c.args.op),
  };
}

function mount(f: ReturnType<typeof fakes>, props: { session?: string; bot?: string } = { session: "s1" }, context: { session?: string } = {}) {
  const runtime = runtimeWith({ api: () => f.api, context });
  return render(<TestLayer runtime={runtime}><ScenePanel props={{ app: "moss", ...props }} /></TestLayer>);
}

const scene = (...ops: unknown[]): SceneDoc => ops.reduce<SceneDoc>((doc, op) => {
  const r = applyOp(doc, op);
  if ("error" in r) throw new Error(r.error);
  return r.doc;
}, emptyDoc());

describe("a scene as a file", () => {
  const exported = async (f: ReturnType<typeof fakes>, id: string) => {
    await f.emit("scene-export", { id, scope: { session: "s1" }, format: "stl", path: "scene.stl" });
    await waitFor(() => f.calls.find((c) => c.name === "exportDone" && c.args.id === id));
    return f.calls.find((c) => c.name === "exportDone" && c.args.id === id)!.args;
  };

  test("a model that couldn't be loaded is named and no file is sent without it; hidden, the rest is saved", async () => {
    const f = fakes(scene({ op: "add", name: "crate", kind: { type: "primitive", shape: "box" } }, { op: "add", name: "椅子 🪑", kind: { type: "model", path: "home/Mac/gone.obj" } }));
    mount(f);
    await waitFor(() => /Couldn't load/.test(notesNow()));
    expect(await exported(f, "x1")).toEqual({ id: "x1", ok: false, error: "椅子 🪑 couldn't be loaded, so the file would be without it. Hide or remove it to save the rest." });
    expect(f.calls.some((c) => c.name === "exportData")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Hide 椅子 🪑" }));
    await flush();
    expect(await exported(f, "x2")).toMatchObject({ id: "x2", ok: true });
  }, SLOW);

  test("a model still loading is waited for, and is in the file", async () => {
    const f = fakes(scene({ op: "add", name: "tri", kind: { type: "model", path: "home/Mac/t.obj" } }));
    mount(f);
    // Asked at once, before the model's file was read: 84 bytes and 50 for its one triangle.
    expect(await exported(f, "x1")).toEqual({ id: "x1", ok: true, bytes: 134 });
  }, SLOW);

  test("a first read that failed keeps no export back once a change went through", async () => {
    const f = fakes(), call = f.api.host.call;
    f.api.host.call = async (name: string, args: unknown) => { if (name === "get") throw new Error("no answer"); return call(name, args); };
    mount(f);
    await flush();
    expect(await exported(f, "x1")).toEqual({ id: "x1", ok: false, error: "The 3D plugin didn't answer." });
    fireEvent.change(screen.getByLabelText("Add"), { target: { value: "box" } });
    await flush();
    expect(await exported(f, "x2")).toEqual({ id: "x2", ok: true, bytes: 684 });
  }, SLOW);

  test("an empty scene says there is nothing to save", async () => {
    const f = fakes();
    mount(f);
    await flush();
    expect(await exported(f, "x1")).toEqual({ id: "x1", ok: false, error: "The scene is empty, so there is nothing to save." });
  });
});

describe("the 3D panel", () => {
  test("a scene this build can't read is said, not shown as an empty one", async () => {
    const f = fakes();
    const call = f.api.host.call;
    f.api.host.call = async (name: string, args: unknown) => { if (name === "get") throw new Error(UNREADABLE); return call(name, args); };
    mount(f);
    await flush();
    expect(notes()).toContain("can't read this scene");
  });

  test("what a remove or a clear took away comes back with Undo, offered until the next change", async () => {
    const f = fakes();
    mount(f);
    await flush();
    const add = async (shape: string) => { fireEvent.change(screen.getByLabelText("Add"), { target: { value: shape } }); await flush(); };
    const press = async (name: string) => { fireEvent.click(screen.getByRole("button", { name })); await flush(); };
    await add("box");
    await add("cone");
    const two = f.doc.nodes;
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    await press("Clear scene");
    expect([f.doc.nodes, notes().includes("Removed 2 items.")]).toEqual([[], true]);
    await press("Undo");
    expect([f.doc.nodes, screen.queryByRole("button", { name: "Undo" })]).toEqual([two, null]);
    await press("Remove box");
    expect(notes()).toContain("Removed box.");
    await add("sphere");
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  test("what a bot removed is said and comes back too; a scene that changed since is left as it is", async () => {
    const first = applyOp(emptyDoc(), { op: "add", name: "crate", kind: { type: "primitive", shape: "box" } });
    if ("error" in first) throw new Error(first.error);
    const f = fakes(first.doc);
    mount(f);
    await flush();
    await f.api.host.call("apply", { op: { op: "clear" } });
    await f.emit("scene-changed", { scope: { session: "s1" }, doc: f.doc });
    expect(notes()).toContain("Removed crate.");
    await f.api.host.call("apply", { op: { op: "add", kind: { type: "group" } } });
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await flush();
    expect([f.doc.nodes.map((n) => n.name), notes().includes("changed since")]).toEqual([["group"], true]);
  });

  test("two versions kept: a line says from where and when; the other is shown on a press, and stays to be chosen after OK", async () => {
    const f = fakes(), call = f.api.host.call, asked: string[] = [];
    const other = { id: "0a1b2c3d", by: "Laptop", at: Date.UTC(2026, 11, 3, 12) };
    f.api.host.call = (async (name: string, args: unknown) => {
      if (name === "get") return { doc: f.doc, copies: [other] };
      if (name === "swap" || name === "seen") { asked.push(name); return name === "swap" ? { ok: true, doc: { ...f.doc, rev: 9 } } : undefined; }
      return call(name, args);
    }) as never;
    mount(f);
    await flush();
    expect(notes()).toContain("The later one is shown; the one from Laptop (Dec 3, 2026");
    fireEvent.click(screen.getByRole("button", { name: "OK" }));
    await flush();
    expect([asked, screen.queryByRole("button", { name: "OK" })]).toEqual([["seen"], null]);
    fireEvent.change(screen.getByLabelText("Kept copies"), { target: { value: other.id } });
    await flush();
    expect(asked).toEqual(["seen", "swap"]);
  });

  test("the list reaches an older page and removal is confirmed for just the chosen copy", async () => {
    const f = fakes(), original = f.api.host.call;
    const item = (n: number) => ({ id: n.toString(16).padStart(8, "0"), by: "Desk " + n, at: 1000, seen: true });
    const removed: string[] = [];
    f.api.host.call = (async (name: string, args: { start?: number; copy: string }) => {
      if (name === "get") return { doc: f.doc, copies: Array.from({ length: 20 }, (_, i) => item(i)), moreCopies: true };
      if (name === "copyPage") return { copies: [item(args.start!)], moreCopies: false };
      if (name === "removeCopy") { removed.push(args.copy); return { ok: true, doc: f.doc }; }
      return original(name, args);
    }) as never;
    mount(f);
    await flush();
    fireEvent.click(screen.getByText("Show more copies"));
    await flush();
    expect(screen.getByRole("option", { name: /Desk 20/ })).toBeTruthy();
    fireEvent.click(screen.getByText("Remove a kept copy"));
    // It keeps its place, greyed, before the question's two answers: a second press there answers nothing.
    const remove = screen.getAllByRole<HTMLButtonElement>("button", { name: "Remove" }).at(-1)!;
    fireEvent.click(remove);
    fireEvent.click(remove);
    expect([removed, remove.disabled, remove.nextElementSibling?.textContent]).toEqual([[], true, "Remove this copy"]);
    fireEvent.click(screen.getByText("Remove this copy"));
    await flush();
    expect(removed).toEqual([item(20).id]);
    expect(screen.queryByRole("option", { name: /Desk 20/ })).toBeNull();
    expect(screen.getByRole("option", { name: /Desk 19/ })).toBeTruthy();
  });

  test("a scene that hasn't come here says on which environment it is, and never looks empty without a word", async () => {
    const f = fakes(), call = f.api.host.call;
    f.api.host.call = (async (name: string, args: unknown) => (name === "get" ? { doc: f.doc, elsewhere: { by: "Laptop", at: Date.UTC(2026, 11, 3, 12) } } : call(name, args))) as never;
    mount(f);
    await flush();
    expect(notes()).toContain("This scene is on Laptop (changed Dec 3, 2026");
    // It arrives: the line goes, and nothing counts as removed.
    const made = applyOp(emptyDoc(), { op: "add", name: "crate", kind: { type: "primitive", shape: "box" } });
    if ("error" in made) throw new Error(made.error);
    await f.emit("scene-changed", { scope: { session: "s1" }, doc: made.doc, copies: [] });
    expect([notesNow().includes("Laptop"), screen.getByRole("button", { name: "Select crate" }) !== null]).toEqual([false, true]);
  });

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
    expect(screen.getByRole("tree").querySelector('[data-moss-icon="cube"]')).not.toBeNull();
    for (const [button, icon] of [["Move", "move"], ["Rotate", "rotate"], ["Scale", "scale"], ["Fit to view", "fit"]] as const) {
      expect(screen.getByRole("button", { name: button }).querySelector("svg")?.getAttribute("data-moss-icon")).toBe(icon);
    }
    expect(screen.getByText(/needs graphics acceleration/)).toBeTruthy();
  });

  test("a successful WebGL probe followed by renderer failure leaves a message in both views", async () => {
    const original = HTMLCanvasElement.prototype.getContext;
    let probes = 0;
    try {
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string) {
        if (this.isConnected || kind !== "webgl2") return null;
        probes++;
        return { getExtension: () => null };
      } as typeof original;
      const f = fakes();
      mount(f);
      render(<TestLayer runtime={runtimeWith({ api: () => f.api, context: { session: "s1" } })}><ModelPreview props={{ path: "home/Mac/t.obj", mediaType: "model/obj" }} /></TestLayer>);
      await flush();
      expect(probes).toBeGreaterThanOrEqual(2);
      expect(screen.getAllByText(/needs graphics acceleration/)).toHaveLength(2);
      expect(document.querySelector(".moss-scene canvas")).toBeNull();
      expect(screen.getByRole("tree")).toBeTruthy();
    } finally {
      HTMLCanvasElement.prototype.getContext = original;
    }
  });

  test("while a mesh has strokes that aren't saved the panel holds unsaved work, and lets go once there are none", async () => {
    const own = Object.getOwnPropertyDescriptor(Editors.prototype, "unsaved")!;
    let unsaved = true;
    try {
      Object.defineProperty(Editors.prototype, "unsaved", { configurable: true, get: () => unsaved });
      const f = fakes();
      mount(f);
      await flush();
      expect(bridgeCalls("holdAwake").at(-1)?.args).toEqual([true]);
      unsaved = false;
      fireEvent.change(screen.getByLabelText("Add"), { target: { value: "box" } });
      await flush();
      expect(bridgeCalls("holdAwake").at(-1)?.args).toEqual([false]);
    } finally {
      Object.defineProperty(Editors.prototype, "unsaved", own);
    }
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
    const show = screen.getByRole("button", { name: "Show table" });
    expect(show.querySelector("svg")?.getAttribute("data-moss-icon")).toBe("eye-off");
    fireEvent.click(show);
    await flush();
    expect(f.ops().at(-1)).toEqual({ op: "setVisible", ref: "n1", visible: true });
    expect(screen.getByRole("button", { name: "Hide table" }).querySelector("svg")?.getAttribute("data-moss-icon")).toBe("eye");
    const remove = screen.getByRole("button", { name: "Remove table" });
    expect(remove.querySelector("svg")?.getAttribute("data-moss-icon")).toBe("close");
    fireEvent.click(remove);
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

  test("what the files plugin's buttons open is added by token; a file that isn't a model is refused; another scene's message is ignored", async () => {
    const f = fakes();
    mount(f);
    await flush();
    await f.toolbar({ scope: { session: "s1" }, models: [{ token: "grant:aaa", name: "robot.glb" }, { token: "grant:bbb", name: "notes.txt" }] });
    await flush();
    expect(f.ops()).toEqual([{ op: "add", name: "robot", kind: { type: "model", path: "grant:aaa" } }]);
    expect(notes()).toMatch(/notes\.txt isn't a 3D model/);
    await f.toolbar({ scope: { session: "s1" }, models: [{ token: "grant:ccc", name: "chair.STL" }] });
    await flush();
    expect(f.ops().at(-1)).toEqual({ op: "add", name: "chair", kind: { type: "model", path: "grant:ccc" } });
    const before = f.ops().length;
    await f.toolbar({ scope: { session: "other" }, models: [{ token: "grant:ddd", name: "x.glb" }] });
    await flush();
    expect(f.ops()).toHaveLength(before);
    await f.toolbar({ scope: { session: "s1" }, models: [], refused: "That isn't something it can open." });
    await flush();
    expect(notes()).toMatch(/That isn't something/);
  });

  test("a model in the scene is read through the files plugin's point and reported to the host with what it has", async () => {
    const start = applyOp(emptyDoc(), { op: "add", kind: { type: "model", path: "home/Mac/t.obj" } });
    if ("error" in start) throw new Error(start.error);
    const f = fakes(start.doc);
    mount(f);
    const info = (await waitFor(() => f.calls.find((c) => c.name === "modelInfo"))).args;
    expect(info).toMatchObject({ scope: { session: "s1" }, path: "home/Mac/t.obj", triangles: 1 });
    expect(info.error).toBeUndefined();
    expect(info.bounds).toEqual({ min: [0, 0, 0], max: [1, 1, 0] });
  }, SLOW);

  test("a model that can't be read is reported with its error, and the person is told", async () => {
    const start = applyOp(emptyDoc(), { op: "add", kind: { type: "model", path: "home/Mac/missing.obj" } });
    if ("error" in start) throw new Error(start.error);
    const f = fakes(start.doc);
    mount(f);
    const info = (await waitFor(() => f.calls.find((c) => c.name === "modelInfo"))).args;
    expect(typeof info.error).toBe("string");
    await waitFor(() => /Couldn't load missing\.obj/.test(notesNow()));
    expect(notes()).toMatch(/Couldn't load missing\.obj/);
  }, SLOW);

  test("the host's snapshot request is answered with an error when there is no view; its export request is answered with the bytes sent to the host", async () => {
    const start = applyOp(emptyDoc(), { op: "add", kind: { type: "primitive", shape: "box" } });
    if ("error" in start) throw new Error(start.error);
    const f = fakes(start.doc);
    mount(f);
    await flush();
    await f.emit("scene-snapshot", { id: "p1", scope: { session: "s1" } });
    expect((await waitFor(() => f.calls.find((c) => c.name === "snapshotDone"))).args).toMatchObject({ id: "p1", error: expect.stringMatching(/graphics acceleration/) });
    await f.emit("scene-export", { id: "x1", scope: { session: "s1" }, format: "stl", path: "home/Mac/out.stl" });
    // The export ends with exportDone whatever happens; its pieces go before it.
    await waitFor(() => f.calls.find((c) => c.name === "exportDone" && c.args.id === "x1"));
    // The host's request is always bot-initiated: its bytes go to the host half, never a direct write.
    const piece = f.calls.find((c) => c.name === "exportData")!.args;
    expect(piece).toMatchObject({ id: "x1", path: "home/Mac/out.stl", seq: 0, last: true });
    expect(atob(piece.data).length).toBe(684);
    expect(f.calls.find((c) => c.name === "exportDone")!.args).toEqual({ id: "x1", ok: true, bytes: 684 });
    await f.emit("scene-export", { id: "x2", scope: { session: "s1" }, format: "fbx", path: "home/Mac/out.fbx" });
    await waitFor(() => f.calls.find((c) => c.name === "exportDone" && c.args.id === "x2"));
    expect(f.calls.filter((c) => c.name === "exportDone").at(-1)!.args).toMatchObject({ id: "x2", ok: false, error: expect.stringMatching(/can't be saved/) });
    await f.emit("scene-snapshot", { id: "other", scope: { session: "zzz" } });
    await flush();
    expect(f.calls.filter((c) => c.name === "snapshotDone")).toHaveLength(1);
  }, SLOW);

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

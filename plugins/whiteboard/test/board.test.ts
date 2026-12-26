import { describe, expect, test } from "bun:test";
import { validateManifest } from "@waifucave/moss-plugin-sdk";
import { fakeFiles } from "@waifucave/moss-plugin-sdk/ui/testing";
import { disk } from "../../creative/test/world";
import { align, board, change, center, edge, emptyBoard, group, make, move, overlap, remove, stroke } from "../shared/board";
import { drawings, svg } from "../shared/drawing";
import { bytesOf, decode, picture } from "../shared/files";
import { runTool, save, TOOLS } from "../host/tools";
import manifest from "../moss.json";
import * as client from "../client";

test("the manifest names the panel, Library editors, viewer, Files action and read tools", () => {
  expect(validateManifest(JSON.stringify(manifest), { folderName: "whiteboard" }).issues.filter(i => i.severity === "error")).toEqual([]);
  for (const { component } of manifest.contributes.ui) expect(typeof client[component as keyof typeof client]).toBe("function");
  expect(TOOLS.filter(t => t.annotations?.readOnlyHint).map(t => t.name)).toEqual(manifest.contributes.mcpServers.whiteboard.readOnly);
});

describe("a board", () => {
  const b = change(emptyBoard(), { diagram: ["Draft -> Read -> Post", "Read -> Revise -> Draft"] });
  test("a shared step has a single object and moving it moves both ends to the new edges", () => {
    expect(b.items.length).toBe(4);
    expect(b.arrows.length).toBe(4);
    const [a, second] = b.items;
    const shifted = move(b, [second!.id], 412, 0);
    const tip = edge(shifted.items[1]!, center(a!));
    expect(drawings(shifted)[0]?.parts[0]?.attrs).toMatchObject({ x2: tip.x, y2: tip.y });
    expect(remove(b, [second!.id]).arrows.length).toBe(1);
    expect(b.arrows.length).toBe(4);
  });
  test("a diagram and an unplaced note leave earlier objects clear, as does a grid", () => {
    const next = change(b, { diagram: ["Look -> Go"], add: [{ kind: "note", text: "One" }] });
    for (const i of next.items) for (const j of next.items) if (i !== j) expect(overlap(i, j)).toBe(false);
    const all = next.items.map(i => i.id);
    const grid = align(next, all, "grid");
    for (const i of grid.items) for (const j of grid.items) if (i !== j) expect(overlap(i, j)).toBe(false);
    expect(new Set(align(next, all, "left").items.map(i => i.x)).size).toBe(1);
  });
  test("a group and a frame move the objects they hold", () => {
    const ids = b.items.slice(0, 2).map(i => i.id);
    expect(move(group(b, ids, true), [ids[0]!], 33, 72).items[1]!.x).toBe(33);
    const frame = make("frame", { x: 80, y: 40 });
    const moved = move({ ...b, items: [...b.items, frame] }, [frame.id], 200, 150);
    expect(moved.items[0]?.x).toBe(200);
    expect(moved.items[2]?.y).toBe(b.items[2]!.y);
  });
  test("a pen, picture and label are self contained in SVG", () => {
    const image = picture(Uint8Array.from([137, 80, 78, 71]));
    const out = svg(change(emptyBoard(), { add: [stroke([{ x: -330, y: 42 }, { x: -150, y: 90 }]), { kind: "image", image }, { kind: "text", text: "A & <B>" }] }));
    expect(out).toContain("-330,42 -150,90");
    expect(out).toContain("A &amp; &lt;B&gt;");
    expect(out).toContain(image);
  });
  test("an invalid file, duplicate id or missing endpoint is refused", () => {
    expect(() => board({})).toThrow();
    expect(() => change(b, { add: [{ id: b.items[0]!.id, kind: "rect" }] })).toThrow();
    expect(() => change(b, { connect: [{ from: "a", to: "other" }] })).toThrow();
  });
});

test("without a panel the tools create, inspect, arrange, export and reopen a project file", async () => {
  const path = "work/Steps.whiteboard";
  const d = disk({});
  const ctx = { files: fakeFiles({ ...d, writePiece: (...a) => d.writePiece(...a) }), current: async () => { throw new Error("no panel"); } };
  await runTool(ctx, "WhiteboardEdit", { path, diagram: ["A -> B"], add: [{ id: "c", kind: "note", text: "Review" }] });
  await runTool(ctx, "WhiteboardEdit", { path, update: [{ id: "c", text: "Done" }] });
  const doc = board(decode(d.store.get(path)!));
  expect(doc.items[0]?.text).toBe("Done");
  expect(doc.arrows.length).toBe(1);
  const read = await runTool(ctx, "WhiteboardRead", { path, picture: true });
  expect(read.content[0]).toMatchObject({ type: "text", text: expect.stringContaining("Done") });
  expect(read.content[1]?.type).toBe("image");
  await runTool(ctx, "WhiteboardExport", { path, output: "work/Steps.png" });
  expect([...d.store.get("work/Steps.png")!.slice(0, 4)]).toEqual([137, 80, 78, 71]);
  await runTool(ctx, "WhiteboardExport", { path, output: "work/Steps.svg" });
  expect(new TextDecoder().decode(d.store.get("work/Steps.svg"))).toContain(">Done</text>");
  expect(board(decode(d.store.get(path)!))).toEqual(doc);
  await expect(save(ctx.files, path, bytesOf(emptyBoard()), "old")).rejects.toThrow("changed");
  await expect(runTool(ctx, "WhiteboardExport", { path, output: "work/Steps.png" })).rejects.toThrow("new file");
  d.full = true;
  await expect(runTool(ctx, "WhiteboardEdit", { path, remove: ["c"] })).rejects.toThrow("full");
  expect(board(decode(d.store.get(path)!))).toEqual(doc);
});

import { afterEach, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { acceptChannels, type Channel } from "@waifucave/moss-plugin-sdk";
import { fakeApi, fakeFiles, fakeStreams, runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { useState } from "react";
import { disk } from "../../creative/test/world";
import { WhiteboardEdit, WhiteboardPanel } from "../client";
import { fittedCamera } from "../client/surface";
import { board, emptyBoard, make } from "../shared/board";
import { bytesOf, CHANNEL, decode } from "../shared/files";
import { runTool } from "../host/tools";

afterEach(cleanup);
test("the full diagram fits on opening in the narrow panel and never grows beyond 100% in the wide panel", () => {
  const items = [make("rect", { x: -254, y: -104 }), make("ellipse", { x: 254, y: -104 })];
  for (const width of [320, 593, 1187]) {
    const view = fittedCamera(items, width, 904);
    expect(view.x - 335 * view.z).toBeGreaterThan(0);
    expect(view.x + 335 * view.z).toBeLessThan(width);
    expect(view.z).toBe(width === 1187 ? 1 : width / 726);
  }
  expect(fittedCamera([items[0]!], 593, 904).z).toBe(1);
  expect(fittedCamera([], 593, 904).z).toBe(1);
});
const button = (name: string) => screen.getByRole("button", { name });
const press = (name: string) => fireEvent.click(button(name));
const key = (key: string, opts = {}) => fireEvent.keyDown(screen.getByRole("application"), { key, ...opts });
function note(text: string) {
  press("Note");
  key("Enter");
  const field = screen.getByRole("textbox", { name: "Label" });
  fireEvent.change(field, { target: { value: text } });
  fireEvent.keyDown(field, { key: "Enter" });
}

test("a session edit and a person's note share the panel's undo and redo history", async () => {
  const streams = fakeStreams();
  let ch!: Channel;
  const accept = acceptChannels({ streams: streams.host }, CHANNEL, c => { ch = c; });
  const files = fakeFiles({});
  const api = fakeApi({ pluginId: "whiteboard", streams: streams.frame(), host: { call: async () => ({}) as never, on: () => () => {} }, files });
  render(<TestLayer pluginId="whiteboard" runtime={runtimeWith({ api: () => api })}><WhiteboardPanel props={{ session: "one" }} /></TestLayer>);
  await act(() => settle());
  expect(ch.meta.session).toBe("one");
  note("Order paper");
  expect(button("Order paper")).toBeTruthy();
  expect(screen.getByLabelText("Unsaved changes")).toBeTruthy();
  const ctx = { files, current: async () => ch };
  await act(async () => { await runTool(ctx, "WhiteboardEdit", { diagram: ["Print -> Bind"] }); });
  expect(button("Bind")).toBeTruthy();
  press("Undo");
  expect(screen.queryByText("Bind")).toBeNull();
  expect(button("Order paper")).toBeTruthy();
  press("Redo");
  expect(button("Bind")).toBeTruthy();
  press("Select"); key("a", { ctrlKey: true }); press("Group");
  key("ArrowRight", { shiftKey: true });
  const after = board(decode((await ch.request({ op: "read" })).bytes!));
  expect(after.items[0]?.x).toBe(-67);
  expect(new Set(after.items.map(i => i.group)).size).toBe(1);
  press("Delete");
  expect(document.querySelectorAll("[data-object]").length).toBe(0);
  key("z", { metaKey: true });
  expect(document.querySelectorAll("[data-object]").length).toBe(4);
  accept();
});

test("Library save asks for a name once, writes there and leaves a changed file alone", async () => {
  const d = disk({});
  const path = "art/Plan.whiteboard";
  const api = fakeApi({ pluginId: "whiteboard", files: fakeFiles(d) });
  const asks: string[] = [];
  function Editor() {
    const [place, set] = useState<{ ask: number; path: string }>();
    return <WhiteboardEdit props={{ id: "new", extension: "whiteboard", place, onPlace: (_, ask, ext) => {
      asks.push(ext); set({ ask, path });
    } }} />;
  }
  render(<TestLayer pluginId="whiteboard" runtime={runtimeWith({ api: () => api })}><Editor /></TestLayer>);
  note("Keep");
  await act(async () => { press("Save"); await settle(); });
  expect(asks).toEqual(["whiteboard"]);
  expect(board(decode(d.store.get(path)!)).items[0]?.text).toBe("Keep");
  expect(screen.queryByLabelText("Unsaved changes")).toBeNull();
  d.store.set(path, bytesOf(emptyBoard()));
  note("Other");
  await act(async () => { key("s", { ctrlKey: true }); await settle(); });
  expect(screen.getByText(/file has changed/)).toBeTruthy();
  expect(screen.getByLabelText("Unsaved changes")).toBeTruthy();
  expect(board(decode(d.store.get(path)!)).items).toEqual([]);
  expect(asks).toHaveLength(1);
});

const gone = () => screen.queryByRole("alertdialog");
const texts = (bytes: Uint8Array | undefined) => bytes === undefined ? undefined : board(decode(bytes)).items.map(i => i.text);

test("a library file deleted before its save: that is said, the changes stay, and they are saved as a new one", async () => {
  const d = disk({ "art/Plan.whiteboard": bytesOf(emptyBoard()) }), asks: string[] = [];
  const api = fakeApi({ pluginId: "whiteboard", files: fakeFiles(d) });
  function Editor() {
    const [place, set] = useState<{ ask: number; path: string }>();
    return <WhiteboardEdit props={{ id: "p", extension: "whiteboard", path: "art/Plan.whiteboard", place, onPlace: (_, ask, ext) => { asks.push(ext); set({ ask, path: "art/Plan 2.whiteboard" }); } }} />;
  }
  render(<TestLayer pluginId="whiteboard" runtime={runtimeWith({ api: () => api })}><Editor /></TestLayer>);
  await act(() => settle());
  note("Bind");
  d.store.delete("art/Plan.whiteboard");
  await act(async () => { press("Save"); await settle(); });
  expect([gone()?.getAttribute("aria-label"), d.store.size, asks]).toEqual(["Plan.whiteboard isn't where it was: it was moved or deleted. Your changes are still here.", 0, []]);
  expect(document.body.textContent).not.toContain("not found");
  press("Cancel");
  expect([gone(), button("Bind") !== null, screen.getByLabelText("Unsaved changes") !== null]).toEqual([null, true, true]);
  await act(async () => { press("Save"); await settle(); });
  await act(async () => { press("Save as a new file"); await settle(); });
  expect([gone(), asks, [...d.store.keys()], texts(d.store.get("art/Plan 2.whiteboard")), screen.queryByLabelText("Unsaved changes")]).toEqual([null, ["whiteboard"], ["art/Plan 2.whiteboard"], ["Bind"], null]);
  // It is that file from then on.
  note("Print");
  await act(async () => { press("Save"); await settle(); });
  expect([asks.length, texts(d.store.get("art/Plan 2.whiteboard"))]).toEqual([1, ["Bind", "Print"]]);
});

test("the same in a session's panel: the person picks where the new file goes, and a pick that is closed leaves everything as it was", async () => {
  const d = disk({ "art/Plan.whiteboard": bytesOf(emptyBoard()) }), names: (string | undefined)[] = [];
  let to: string | undefined;
  const files = fakeFiles({ ...d, pickOpen: async () => ({ grants: [{ token: "art/Plan.whiteboard", name: "Plan.whiteboard", access: "write" }] }), pickSave: async (o: { suggestedName?: string }) => { names.push(o.suggestedName); return to === undefined ? { cancelled: true } : { grants: [{ token: to, name: to.slice(4), access: "write" }] }; } } as never);
  const api = fakeApi({ pluginId: "whiteboard", files, host: { call: async () => ({}) as never, on: () => () => {} } });
  render(<TestLayer pluginId="whiteboard" runtime={runtimeWith({ api: () => api })}><WhiteboardPanel props={{ session: "one" }} /></TestLayer>);
  await act(() => settle());
  fireEvent.click(document.querySelector("[data-quiet-file]")!);
  await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: "Open" })); await settle(); });
  note("Bind");
  d.store.delete("art/Plan.whiteboard");
  await act(async () => { press("Save"); await settle(); });
  await act(async () => { press("Save as a new file"); await settle(); });
  expect([names, d.store.size, screen.getByLabelText("Unsaved changes") !== null]).toEqual([["Plan.whiteboard"], 0, true]);
  to = "art/New.whiteboard";
  await act(async () => { press("Save"); await settle(); });
  await act(async () => { press("Save as a new file"); await settle(); });
  expect([gone(), texts(d.store.get(to)), screen.queryByLabelText("Unsaved changes")]).toEqual([null, ["Bind"], null]);
});

import { afterEach, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { acceptChannels, type Channel } from "@waifucave/moss-plugin-sdk";
import { fakeApi, fakeFiles, fakeStreams, runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { useState } from "react";
import { disk } from "../../creative/test/world";
import { WhiteboardEdit, WhiteboardPanel } from "../client";
import { board, emptyBoard } from "../shared/board";
import { bytesOf, CHANNEL, decode } from "../shared/files";
import { runTool } from "../host/tools";

afterEach(cleanup);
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

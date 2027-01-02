// A whiteboard that stops with changes in it: they are there again in its tab, and offered where the same file is opened next (plugins/office/client/kept.ts).
import { afterEach, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bridgeCalls, fakeApi, fakeFiles, fakeStreams, runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { disk } from "../../creative/test/world";
import { done } from "./done";
import { WhiteboardEdit, WhiteboardPanel } from "../client";
import * as host from "../host";
import { board, make } from "../shared/board";
import { bytesOf, decode } from "../shared/files";

const homes: string[] = [];
afterEach(() => { cleanup(); host.stop(); for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); });

function world(files: Record<string, Uint8Array> = {}) {
  const dataFolder = mkdtempSync(join(tmpdir(), "moss-board-")), d = disk(files), sdk = fakeFiles(d), streams = fakeStreams();
  homes.push(dataFolder);
  host.start({ streams: streams.host, files: sdk, storage: { dataFolder } } as never);
  const api = () => fakeApi({ pluginId: "whiteboard", streams: streams.frame(), host: { call: async (m: string, a: unknown) => (host.ui as Record<string, (a: unknown) => unknown>)[m]!(a) as never, on: () => () => {} }, files: sdk });
  const show = async (part: React.ReactNode) => {
    const own = api();
    const r = render(<TestLayer pluginId="whiteboard" runtime={runtimeWith({ api: () => own })}>{part}</TestLayer>);
    await act(() => settle());
    return r;
  };
  return { d, dataFolder, show, copies: () => { try { return readdirSync(join(dataFolder, "kept")).length; } catch { return 0; } } };
}
const panel = (props: Record<string, unknown> = {}) => <WhiteboardPanel props={{ session: "one", tab: "one/whiteboard", privateChat: false, ...props }} />;
const root = () => document.querySelector<HTMLElement>("[data-whiteboard]")!;
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
function note(text: string) {
  press("Note");
  fireEvent.keyDown(screen.getByRole("application"), { key: "Enter" });
  const field = screen.getByRole("textbox", { name: "Label" });
  fireEvent.change(field, { target: { value: text } });
  fireEvent.keyDown(field, { key: "Enter" });
}
const kept = async () => { for (let i = 0; i < 80 && root().dataset.kept !== "current"; i++) await act(() => Bun.sleep(100)); expect(root().dataset.kept).toBe("current"); };
/** The work comes back, and a question about it comes, over a few answers of the other half. */
const until = async (is: () => unknown) => { for (let i = 0; i < 200 && !is(); i++) await act(() => Bun.sleep(10)); };
const answer = async (what: "keep" | "discard") => { await act(async () => { fireEvent.click(document.querySelector(`[data-kept-${what}]`)!); await settle(); }); await until(() => !document.querySelector("[data-kept-offer]")); };

test("the page stops: its tab has the work back by itself, the hold says that a copy is there, and Save lets it go", async () => {
  const w = world({ "art/Plan.whiteboard": bytesOf({ ...board({ version: 1, items: [], arrows: [] }), items: [make("rect", { x: 0, y: 0 })] }) });
  const first = await w.show(panel());
  note("Order paper");
  // Before its first copy the hold says that there will be one: the page is told when it is closed with its changes.
  expect(bridgeCalls("holdAwake").at(-1)!.args).toEqual([true, { kept: "older" }]);
  await kept();
  expect(bridgeCalls("holdAwake").at(-1)!.args).toEqual([true, { kept: true }]);
  first.unmount();
  await w.show(panel());
  await until(() => screen.queryByRole("button", { name: "Order paper" }) && screen.queryByText(/are back/));
  expect(screen.getByRole("button", { name: "Order paper" })).toBeTruthy();
  expect(screen.getByLabelText("Unsaved changes")).toBeTruthy();
  expect(screen.getByText(/^Your changes from .* are back\. They aren't saved yet\.$/)).toBeTruthy();
  press("Undo");
  expect(w.copies()).toBe(1);
}, 20_000);

test("the same file opened elsewhere asks: Discard leaves it as it is, Keep has the changes, and nothing but Save writes the file", async () => {
  const path = "art/Plan.whiteboard", file = bytesOf({ version: 1, items: [], arrows: [] });
  const w = world({ [path]: file });
  const edit = (id: string) => <WhiteboardEdit props={{ id, extension: "whiteboard", path }} />;
  const first = await w.show(edit("a"));
  note("Bind");
  await kept();
  first.unmount();
  const second = await w.show(edit("b"));
  const asks = () => screen.queryByRole("alertdialog");
  await until(asks);
  expect(asks()?.getAttribute("aria-label")).toMatch(/^Plan\.whiteboard has changes from .* that weren't saved\.$/);
  expect(screen.queryByText("Bind")).toBeNull();
  // It takes no key: a person who types as it comes presses nothing.
  expect(asks()!.contains(document.activeElement)).toBe(false);
  await answer("keep");
  expect(asks()).toBeNull();
  expect(screen.getByRole("button", { name: "Bind" })).toBeTruthy();
  expect(w.d.store.get(path)).toEqual(file);
  second.unmount();
  const third = await w.show(edit("c"));
  await until(asks);
  await answer("discard");
  expect(screen.queryByText("Bind")).toBeNull();
  await until(() => w.copies() === 0);
  expect(w.copies()).toBe(0);
  third.unmount();
  await w.show(edit("d"));
  expect(asks()).toBeNull();
  note("Again");
  await kept();
  press("Save");
  await done();
  expect(board(decode(w.d.store.get(path)!)).items[0]?.text).toBe("Again");
  await until(() => w.copies() === 0);
  expect(w.copies()).toBe(0);
}, 30_000);

test("a tab put away with its changes leaves no copy, and lets go of its hold", async () => {
  const w = world();
  let close!: (on: boolean) => void;
  function Tab() { const [closing, set] = useState(false); close = set; return panel({ closing }); }
  const r = await w.show(<Tab />);
  note("Away");
  await kept();
  expect(w.copies()).toBe(1);
  act(() => close(true));
  await until(() => w.copies() === 0);
  expect(w.copies()).toBe(0);
  expect(bridgeCalls("holdAwake").at(-1)!.args).toEqual([false]);
  r.unmount();
  await w.show(panel());
  expect(screen.queryByText("Away")).toBeNull();
}, 20_000);

test("a private chat's whiteboard writes no copy to the disk, and has its work back while the chat is open", async () => {
  const w = world(), r = await w.show(panel({ privateChat: true }));
  note("Secret");
  await kept();
  expect(w.copies()).toBe(0);
  r.unmount();
  await w.show(panel({ privateChat: true }));
  await until(() => screen.queryByRole("button", { name: "Secret" }));
  expect(screen.getByRole("button", { name: "Secret" })).toBeTruthy();
  expect(w.copies()).toBe(0);
}, 20_000);

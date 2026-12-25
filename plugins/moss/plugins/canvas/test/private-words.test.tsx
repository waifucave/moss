// Words written for a private chat stay as private as they were when the person looks at a new session's page and comes back.
import { afterEach, expect, test } from "bun:test";
import { fakeApi, fakeCore, runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NewSessionStart } from "../client/entry";

// (What a page still had to tell the app is told before the next row's app is there.)
afterEach(() => { cleanup(); shown = undefined; dispatchEvent(new Event("blur")); sessionStorage.clear(); });

let shown: ReturnType<typeof render> | undefined;
/** The page as a new chat's or as a new session's: the same one, as the window turns from one to the other. */
async function page(chat: boolean, runtime = runtimeWith({ api: () => fakeApi(), core: () => fakeCore({}) })) {
  const ui = <TestLayer runtime={runtime} pluginId="moss/canvas" entry="new" spot="main" spotKey="new"><NewSessionStart props={{ params: chat ? { chat: "1" } : {} }} /></TestLayer>;
  if (shown === undefined) shown = render(ui); else shown.rerender(ui);
  await act(() => settle(20));
}
const box = () => screen.getByRole("textbox") as HTMLTextAreaElement;
const write = (value: string) => fireEvent.change(box(), { target: { value } });
const on = () => screen.getByRole("button", { name: "Private" }).getAttribute("aria-pressed") === "true";

test("Private stays on with its words, also over a look at a new session's page; with nothing written it is off there", async () => {
  const runtime = runtimeWith({ api: () => fakeApi(), core: () => fakeCore({}) });
  await page(true, runtime);
  fireEvent.click(screen.getByRole("button", { name: "Private" }));
  write("A present for Sam");
  await page(false, runtime);
  expect(box().value).toBe("A present for Sam");
  await page(true, runtime);
  expect([box().value, on()]).toEqual(["A present for Sam", true]);
  write("");
  expect(on()).toBe(true);
  await page(false, runtime);
  await page(true, runtime);
  expect(on()).toBe(false);
});

test("switched on after something was typed, nothing of it is kept for the next window, neither the words nor the file", async () => {
  const boxes: Record<string, { words: string; files: readonly string[] }> = { new: { words: "A present", files: ["f1"] } };
  const kept = {
    here: () => ({ boxes: Object.fromEntries(Object.entries(boxes).map(([k, v]) => [k, { words: v.words }])) }),
    keep: (what: { window: unknown } | { box: string; words: string; files: readonly string[] }) => { if ("box" in what) boxes[what.box] = { words: what.words, files: what.files }; },
    files: () => (boxes["new"]!.files.length > 0 ? [{ id: "f1", file: { name: "list.txt", data: new Uint8Array([97]) } }] : []),
  };
  const runtime = () => runtimeWith({ api: () => fakeApi(), core: () => fakeCore({}), kept } as never);
  const first = runtime();
  await page(true, first);
  expect([box().value, screen.queryByText("list.txt") !== null]).toEqual(["A present", true]);
  fireEvent.click(screen.getByRole("button", { name: "Private" }));
  await act(() => settle(20));
  expect(boxes["new"]).toEqual({ words: "", files: [] });
  write("A present for Sam");
  await act(() => settle(1_000));
  expect(JSON.stringify(boxes)).not.toContain("present");
  // The window is closed and opened.
  cleanup(); shown = undefined; dispatchEvent(new Event("pagehide")); sessionStorage.clear();
  await page(true, runtime());
  expect([box().value, screen.queryByText("list.txt"), on()]).toEqual(["", null, false]);
});

// Words written for a private chat stay as private as they were when the person looks at a new session's page and comes back.
import { afterEach, expect, test } from "bun:test";
import { fakeApi, fakeCore, runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NewSessionStart } from "../client/entry";

afterEach(() => { cleanup(); shown = undefined; sessionStorage.clear(); });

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

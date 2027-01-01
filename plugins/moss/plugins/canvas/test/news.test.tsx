// "What's new" on the new session page: only when the app says an update has something to show, until the person has looked.
import { afterEach, expect, test } from "bun:test";
import { fakeApi, fakeCore, runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NewSessionStart } from "../client/entry";

afterEach(() => cleanup());

async function page(news: Record<string, () => unknown>) {
  const core = fakeCore(news);
  render(<TestLayer runtime={runtimeWith({ api: () => fakeApi(), core: () => core })} pluginId="moss/canvas" entry="new" spot="main" spotKey="new"><NewSessionStart props={{}} /></TestLayer>);
  await act(() => settle(20));
  return { link: () => screen.queryByRole("button", { name: "What\u2019s new" }), opened: () => core.calls.filter((c) => c.method === "app.openNews").length };
}

test("nothing shows with no release behind the version that runs, or an app that can't say", async () => {
  expect((await page({ "app.news": () => ({ any: false }) })).link()).toBeNull();
  cleanup();
  expect((await page({})).link()).toBeNull();
});

test("after an update it stands there until its page was opened", async () => {
  let opens = false;
  const p = await page({ "app.news": () => ({ any: true }), "app.openNews": () => { if (!opens) throw new Error("no browser"); return { opened: true }; } });
  fireEvent.click(p.link()!);
  await act(() => settle(20));
  expect(p.link()).not.toBeNull();
  expect(screen.getByText("What’s new couldn’t open.")).toBeTruthy();
  opens = true;
  fireEvent.click(p.link()!);
  await act(() => settle(20));
  expect(screen.queryByText("What’s new couldn’t open.")).toBeNull();
  expect([p.opened(), p.link()]).toEqual([2, null]);
});

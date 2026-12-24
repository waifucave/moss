// "What's new" on the new session page: after an update only, until the person has looked.
import { afterEach, expect, mock, test } from "bun:test";
import { fakeApi, fakeCore, runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NEWS_SETTING, useNews } from "../client/news";
import { NewSessionPage } from "../client/NewSessionPage";
import { startSource } from "../client/start";

afterEach(() => cleanup());

async function page(kept: string | undefined, current: unknown, opens = true) {
  const api = fakeApi({ settings: kept === undefined ? {} : { [NEWS_SETTING]: kept } });
  const core = fakeCore({ "update.status": () => ({ current, channel: "stable", ready: false, idle: true, busy: [] }) });
  const openLink = mock(async (_url: string) => opens);
  const source = startSource((method, params) => Promise.resolve(core.call(method, params)));
  function Page() {
    const news = useNews((method, params) => Promise.resolve(core.call(method, params)), openLink, true);
    return <NewSessionPage source={source} draft="" onDraft={() => undefined} onStarted={() => undefined} onSend={async () => undefined} onNews={news} />;
  }
  render(<TestLayer runtime={runtimeWith({ api: () => api, core: () => core })} pluginId="moss/canvas" entry="new" spot="main" spotKey="new"><Page /></TestLayer>);
  await act(() => Bun.sleep(20));
  return { news: () => screen.queryByRole("button", { name: "What\u2019s new" }), kept: () => api.stored.get(NEWS_SETTING), opened: () => openLink.mock.calls.map((c) => c[0]) };
}

test("the first start only notes the version, and the same one says nothing", async () => {
  const first = await page(undefined, "1.4.0");
  expect([first.news(), first.kept()]).toEqual([null, "1.4.0"]);
  cleanup();
  expect((await page("1.4.0", "1.4.0")).news()).toBeNull();
  cleanup();
  const odd = await page("1.4.0", "../else");
  expect([odd.news(), odd.kept()]).toEqual([null, "1.4.0"]);
});

test("after an update it stands there, and leads to that version's release notes once", async () => {
  const p = await page("1.4.0", "1.5.0");
  expect(p.kept()).toBe("1.4.0");
  fireEvent.click(p.news()!);
  await act(() => Bun.sleep(20));
  expect([p.opened(), p.news(), p.kept()]).toEqual([["https://github.com/waifucave/moss/releases/tag/v1.5.0"], null, "1.5.0"]);
});

test("a link that didn't open leaves it there", async () => {
  const p = await page("1.4.0", "1.5.0", false);
  fireEvent.click(p.news()!);
  await act(() => Bun.sleep(20));
  expect([p.news() === null, p.kept()]).toEqual([false, "1.4.0"]);
});

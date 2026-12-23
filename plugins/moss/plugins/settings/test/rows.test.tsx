// The settings as rows of the window's search and the composer's menu (SettingsRows.tsx).
import { fakeApi, fakeCore, runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import type { WindowAction } from "@waifucave/moss-plugin-sdk/choice-menu";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { SettingsEntry } from "../client/entry";
import { SECTIONS } from "../client/SettingsModal";
import { S } from "../client/strings";

afterEach(cleanup);

const mount = async (o: { appearance?: string; refuse?: boolean } = {}) => {
  let rows: WindowAction[] = [];
  const routes: unknown[] = [], sets: unknown[] = [];
  const core = fakeCore({
    "settings.list": () => ({ computers: [
      { computer: "Laptop", entries: [{ id: "computer.level", title: "Laptop's level", change: "yes", value: "ask" }] },
      { computer: "Studio", self: true, entries: [
        { id: "computer.level", title: "Studio's level", change: "confirm", value: "ask-risky", choices: [{ value: "ask-risky", title: "Ask before risky actions" }] },
        { id: "bot.alpha.model", title: "Alpha's model", change: "yes", value: "x" },
      ] },
    ] }),
    "ui.settings": () => ({ picks: [], lists: [], language: "en-US", ...(o.appearance === undefined ? {} : { appearance: o.appearance }) }),
    "ui.set": (p) => { sets.push(p); if (o.refuse) throw new Error("refused"); return { applied: true }; },
  });
  const runtime = runtimeWith({ api: () => fakeApi(), core: () => core, spot: (name) => (name === "settings.section" ? { shape: "list" } : undefined), entries: [], component: () => undefined });
  render(<TestLayer runtime={runtime}><SettingsEntry props={{ route: "settings", params: {}, navigate: (r) => routes.push(r), onActions: (a) => { rows = a; } }} /></TestLayer>);
  await act(() => settle(20));
  return { rows: () => rows, routes, sets };
};

test("nothing shows; each page is a row, and each setting of this environment that has a page here", async () => {
  const { rows, routes } = await mount();
  expect(document.querySelector(".cl-settings")).toBeNull();
  const settings = rows().filter((r) => r.setting === true);
  expect(settings.slice(0, SECTIONS.length).map((r) => r.title)).toEqual(SECTIONS.map((s) => S.section[s]));
  const own = settings.slice(SECTIONS.length);
  expect(own.map((r) => [r.title, r.value])).toEqual([["Studio's level", "Ask before risky actions"]]);
  own[0]!.run();
  expect(routes).toEqual([{ route: "settings", params: { section: expect.any(String), item: "computer.level" } }]);
});

test("the look is switched inside the press, and the row then offers the way back", async () => {
  const { rows, sets } = await mount({ appearance: "light" });
  const look = () => rows().find((r) => r.id === "look")!;
  expect(look().title).toBe("Switch to dark");
  act(() => look().run());
  expect(sets).toEqual([{ patch: { appearance: "dark" } }]);
  await act(() => settle(5));
  expect(look().title).toBe("Switch to light");
});

test("a look that wasn't kept is shown as it is", async () => {
  const { rows } = await mount({ appearance: "dark", refuse: true });
  const look = () => rows().find((r) => r.id === "look")!;
  act(() => look().run());
  await act(() => settle(20));
  expect(look().title).toBe("Switch to light");
});

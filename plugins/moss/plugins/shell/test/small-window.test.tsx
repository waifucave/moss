// The small window while an agent works with the person's screen (`small`), as the shell draws it: the session's name, Stop and the way back to the window's
// size over the conversation and its box; the sidebar's list, the tabs and the panel's signs aren't there, and come back as they were.
import { type TestEntry as UiEntry, catalogSpot, fakeApi, fakeApprovals, fakeCore, settle, runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import type { SessionView } from "@waifucave/moss-plugin-sdk";
import type { SessionWindowAsk } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { Spot } from "@waifucave/moss-plugin-sdk/ui";
import { afterEach, expect, test } from "bun:test";
import { useEffect } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { EntryComponent } from "../client/local";
import { AgentTab } from "../client/Tabs";
import { Shell } from "../client/Shell";

afterEach(cleanup);
afterEach(() => sessionStorage.clear());

const stub = (label: string): EntryComponent => () => <div data-stub={label} />;
/** A message box with a turn that can be stopped while `running`: it hands the window its Stop, as the real one does (composer/test/entry.test.tsx). */
const box = (running: boolean, stopped: () => void): EntryComponent => ({ props }) => {
  const { onStop } = props as { onStop?: (stop: (() => void) | undefined) => void };
  useEffect(() => { if (running) onStop?.(stopped); return () => onStop?.(undefined); }, [onStop]);
  return <div data-stub="composer" />;
};
const COMPONENTS: Record<string, EntryComponent> = { Shell: Shell as EntryComponent, AgentTab: AgentTab as EntryComponent, Sidebar: stub("sidebar"), Conversation: stub("conversation") };
const entry = (pluginId: string, spot: string, component: string, key?: string): UiEntry => ({ pluginId, id: `${spot}${key ?? ""}`, spot, component, ...(key === undefined ? {} : { key }) }) as UiEntry;
const ENTRIES = [entry("moss/shell", "app.root", "Shell"), entry("moss/shell", "main", "AgentTab", "agent"), entry("moss/sidebar", "sidebar", "Sidebar"), entry("moss/conversation", "conversation", "Conversation"), entry("moss/composer", "composer", "Composer")];

async function mount(status: SessionView["status"], small = true) {
  const sessions: SessionView[] = [{ id: "code-1", kind: "coding", computer: "Studio", root: "home/Studio/projects/moss", title: "The invitation", status, startedAt: 1, updatedAt: 1 }];
  const asks: SessionWindowAsk[] = [], calls: unknown[] = [];
  const api = fakeApi({ sessions: { list: async () => sessions, get: async () => sessions[0]!, watch: () => () => undefined, history: async () => ({ events: [], hasMore: false }) } } as never);
  // The window's own part may ask the engine for no Stop: the message box has it.
  const core = fakeCore();
  const Box = box(status !== "idle", () => { calls.push("the box's Stop"); });
  const runtime = runtimeWith({ spot: catalogSpot, entries: ENTRIES, component: (_p: string, name: string) => (name === "Composer" ? Box : COMPONENTS[name]), api: () => api, core: () => core, approvals: fakeApprovals(), sessionKind: () => "coding" } as never);
  const tree = (on: boolean) => <TestLayer runtime={runtime}><Spot name="app.root" props={{ start: { route: { route: "agent", params: { session: "code-1" } } }, small: on, onWindow: (a: SessionWindowAsk) => asks.push(a) }} /></TestLayer>;
  const r = render(tree(small));
  await act(() => settle(20));
  return { asks, calls, size: async (on: boolean) => { r.rerender(tree(on)); await act(() => settle(20)); } };
}
const shown = (selector: string) => document.querySelector(selector) !== null;

test("small, the window has the session's name, the conversation and its box, and neither the list, the tabs nor the panel's signs", async () => {
  await mount("prompting");
  expect(document.querySelector(".cl-window__title-text")?.textContent).toBe("The invitation");
  expect([shown('[data-stub="conversation"]'), shown('[data-stub="composer"]')]).toEqual([true, true]);
  expect([shown(".cl-window__sidebar"), shown(".cl-tabs"), shown(".cl-panel-toggles"), shown(".cl-window__reveal")]).toEqual([false, false, false, false]);
});

test("its Stop is the message box's own, and is there only while the box has one", async () => {
  const { calls } = await mount("prompting");
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  expect(calls).toEqual(["the box's Stop"]);
  cleanup();
  await mount("idle");
  expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
});

test("one press asks the app for the window's own size", async () => {
  const { asks } = await mount("prompting");
  fireEvent.click(screen.getByRole("button", { name: "Make the window large again" }));
  expect(asks.filter((a) => a.op !== "title")).toEqual([{ op: "enlarge" }]);
});

test("large again, the list, the tabs and the panel's signs are back, with the conversation never drawn anew", async () => {
  const { size } = await mount("prompting", false);
  const talk = document.querySelector('[data-stub="conversation"]');
  await size(true);
  await size(false);
  expect([shown(".cl-window__sidebar"), shown(".cl-tabs"), shown(".cl-panel-toggles")]).toEqual([true, true, true]);
  expect(document.querySelector('[data-stub="conversation"]')).toBe(talk);
});

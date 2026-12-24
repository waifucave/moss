// A terminal the agent opened stands in the conversation as one quiet line, which leads to the tab while it is there.
import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ConversationView } from "../client/ConversationView";
import { project } from "../client/project";
import { buildTimeline } from "../client/timeline";
import type { ConversationItem } from "../client/types";

afterEach(() => cleanup());
const T = 1_700_000_000_000;
const call = { type: "tool_call", seq: 1, ts: T, callId: "c1", name: "mcp__moss_0123456789abcdef__Terminal", argsJson: JSON.stringify({ do: "open", title: "Dev server", command: "bun run dev" }) };
const answer = (extra: object = {}) => ({ type: "tool_result", seq: 2, ts: T, callId: "c1", output: "tab_1_abc is open beside the conversation, running.", isError: false, display: { kind: "terminal", label: "Opened a terminal", value: "Dev server" }, ...extra });
const itemsOf = (events: object[]) => project(events as never).items as ConversationItem[];

test("an opened terminal is a line of its own; one that was refused, or a tab only read, is a step as any", () => {
  const kinds = (events: object[]) => buildTimeline(itemsOf(events), T).filter((u) => u.type !== "day").map(({ key: _key, ...u }) => u);
  expect(kinds([call, answer()])).toEqual([{ type: "terminal", title: "Dev server", tab: "tab_1_abc" }] as never);
  expect(kinds([call, answer({ isError: true, output: "The terminal was refused.", display: undefined })]).map((u) => u.type)).toEqual(["tools"]);
  expect(kinds([call, answer({ output: "\"shop\", open", display: undefined })]).map((u) => u.type)).toEqual(["tools"]);
});

test("a press brings its tab to the front while it is there; once it is closed the line only says what was", () => {
  const opened: string[] = [], items = itemsOf([call, answer()]);
  const view = (terminals: string[]) => <ConversationView bot={{ id: "a", name: "MOSS Code" }} session="s" items={items} now={T} terminals={terminals} onOpenTerminal={(tab) => opened.push(tab)} />;
  const { rerender } = render(view(["tab_1_abc"]));
  fireEvent.click(screen.getByRole("button", { name: "Opened a terminal: Dev server" }));
  expect(opened).toEqual(["tab_1_abc"]);
  rerender(view([]));
  const line = screen.getByRole("button", { name: "Opened a terminal: Dev server" }) as HTMLButtonElement;
  expect(line.disabled).toBe(true);
});

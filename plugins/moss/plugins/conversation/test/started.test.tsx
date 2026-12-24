// A session a project's main agent starts stands in the conversation as a row of its own; a project's welcome stands at its beginning.
import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ConversationView } from "../client/ConversationView";
import { project } from "../client/project";
import { buildTimeline, shortened } from "../client/timeline";
import type { ConversationItem } from "../client/types";

afterEach(() => cleanup());
const T = 1_700_000_000_000;
const call = { type: "tool_call", seq: 1, ts: T, callId: "c1", name: "mcp__moss__ProjectCreate", argsJson: JSON.stringify({ role: "Read the shop", brief: "Read every page." }) };
const answer = (output: string, isError = false) => ({ type: "tool_result", seq: 2, ts: T, callId: "c1", output, isError });
const itemsOf = (events: object[]) => project(events as never).items as ConversationItem[];

test("a started session is a row of its own, with its id once it is there; a start that failed is a step as any", () => {
  const kinds = (events: object[]) => buildTimeline(itemsOf(events), T).filter((u) => u.type !== "day").map(({ key: _key, ...u }) => u);
  expect(kinds([call])).toEqual([{ type: "session", title: "Read the shop" }] as never);
  expect(kinds([call, answer(JSON.stringify({ member: "agent_1", role: "Read the shop" }))])).toEqual([{ type: "session", title: "Read the shop", session: "agent_1" }] as never);
  const codex = { ...call, name: "Tool: moss_0123456789abcdef/ProjectCreate", argsJson: JSON.stringify({ invocation: { arguments: { role: "Read the shop" } } }) };
  expect(kinds([codex])).toEqual([{ type: "session", title: "Read the shop" }] as never);
  expect(kinds([call, answer("No project here.", true)]).map((u) => u.type)).toEqual(["tools"]);
});

test("in the short view it stays, as the answers do", () => {
  const read = [{ ...call, seq: 3, callId: "c2", name: "Read", argsJson: "{}" }, { ...answer("text"), seq: 4, callId: "c2" }];
  const units = shortened(buildTimeline(itemsOf([call, answer(JSON.stringify({ member: "agent_1" })), ...read]), T));
  expect(units.map((u) => u.type).filter((t) => t !== "day")).toEqual(["work", "session"]);
});

test("the row says its name and what it does now, and a press opens it", () => {
  const opened: string[] = [], items = itemsOf([call, answer(JSON.stringify({ member: "agent_1" }))]);
  const view = (state: "working" | "needs" | "still") => <ConversationView bot={{ id: "a", name: "MOSS Code" }} session="store" items={items} now={T} members={{ agent_1: { title: "The shop's pages", state } }} onOpenAgent={(id) => opened.push(id)} />;
  const { rerender } = render(view("needs"));
  const row = screen.getByRole("button", { name: /The shop's pages/ });
  expect(row.textContent).toContain("Needs you");
  fireEvent.click(row);
  expect(opened).toEqual(["agent_1"]);
  rerender(view("still"));
  expect(screen.getByRole("button", { name: /The shop's pages/ }).textContent).toBe("The shop's pages");
});

test("what stands at the beginning takes the place of the empty line, and stays above what is said", () => {
  const at = (items: ConversationItem[]) => <ConversationView bot={{ id: "a", name: "MOSS Code" }} session="store" items={items} now={T} opening={() => <p>Welcome to the shop</p>} />;
  const { rerender } = render(at([]));
  expect(screen.queryByText(/This is the start/)).toBeNull();
  expect(screen.getByText("Welcome to the shop")).toBeDefined();
  rerender(at([{ id: "u1", kind: "user", at: T, text: "Begin" } as ConversationItem]));
  expect(screen.getByText("Welcome to the shop").compareDocumentPosition(screen.getByText("Begin")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

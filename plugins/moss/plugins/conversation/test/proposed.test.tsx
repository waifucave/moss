// A session the agent proposes stands in the conversation as a card the person starts or sets aside; decided, the same place says what became of it.
import { afterEach, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ConversationView } from "../client/ConversationView";
import { placeOf } from "../client/messages/ProposedSession";
import { project } from "../client/project";
import { buildTimeline, shortened } from "../client/timeline";
import type { ConversationItem } from "../client/types";

afterEach(() => cleanup());
const T = 1_700_000_000_000;
const offered = { type: "session_proposal", seq: 5, ts: T, proposal: "p1", state: "open", title: "Tests for the checkout", task: "Write the tests.\nLeave the rest.", backend: "moss-code", root: "home/Studio/work/shop", worktree: true };
const became = (state: string, more: object = {}) => ({ type: "session_proposal", seq: 9, ts: T, proposal: "p1", state, title: "Tests for the checkout", ...more });
const itemsOf = (events: object[]) => project(events as never).items as ConversationItem[];
const show = (events: object[], more: object = {}) => <ConversationView bot={{ id: "a", name: "MOSS Code" }} session="s_1" items={itemsOf(events)} now={T} {...more} />;

test("one card where it was proposed, whatever became of it since; a page that has only its end shows that", () => {
  expect(itemsOf([offered])).toMatchObject([{ kind: "proposal", id: "pp1", state: "open", task: "Write the tests.\nLeave the rest.", worktree: true }]);
  expect(itemsOf([offered, became("started", { session: "s_2" })])).toMatchObject([{ kind: "proposal", state: "started", session: "s_2", task: "Write the tests.\nLeave the rest." }]);
  expect(itemsOf([became("dismissed")])).toMatchObject([{ kind: "proposal", state: "dismissed" }]);
  expect(shortened(buildTimeline(itemsOf([{ type: "tool_call", seq: 1, ts: T, callId: "c1", name: "Read", argsJson: "{}" }, offered]), T)).filter((u) => u.type !== "day").map((u) => u.type)).toEqual(["work", "message"]);
});

test("the card has the name, the whole task and where; Start is pressed once, and a start that fails says why and can be pressed again", async () => {
  const presses: [string, boolean][] = [];
  let fail: ((err: Error) => void) | undefined;
  const onAnswerProposal = (p: string, start: boolean) => { presses.push([p, start]); return new Promise<void>((_, no) => { fail = no; }); };
  const { rerender } = render(show([offered], { onAnswerProposal }));
  const card = screen.getByRole("region", { name: "Tests for the checkout" });
  expect(card.textContent).toContain("Write the tests.\nLeave the rest.");
  expect(card.textContent).toContain("shop on Studio, in a worktree of its own");
  fireEvent.click(screen.getByRole("button", { name: "Start" }));
  expect((screen.getByRole("button", { name: "Starting" }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "Not now" }) as HTMLButtonElement).disabled).toBe(true);
  await act(async () => fail!(new Error("Studio can't be reached now.")));
  expect(screen.getByRole("alert").textContent).toBe("Studio can't be reached now.");
  fireEvent.click(screen.getByRole("button", { name: "Not now" }));
  expect(presses).toEqual([["p1", true], ["p1", false]]);
  rerender(show([offered, became("dismissed")], { onAnswerProposal }));
  expect(screen.getByText("Not started: Tests for the checkout")).toBeDefined();
  expect(screen.queryByRole("button", { name: "Start" })).toBeNull();
});

test("started, it is the session it became, and a press opens that; where nothing can be answered the card only shows", () => {
  const opened: string[] = [];
  const { rerender } = render(show([offered, became("started", { session: "s_2" })], { members: { s_2: { title: "Checkout tests", state: "working" } }, onOpenAgent: (id: string) => opened.push(id) }));
  fireEvent.click(screen.getByRole("button", { name: /Checkout tests/ }));
  expect(opened).toEqual(["s_2"]);
  rerender(show([offered]));
  expect(screen.queryByRole("button", { name: "Start" })).toBeNull();
  expect(screen.getByText("Tests for the checkout")).toBeDefined();
});

test("a session the agent started itself is a row of its own too, with its id once it is there", () => {
  const call = { type: "tool_call", seq: 1, ts: T, callId: "c1", name: "mcp__moss_0123456789abcdef__Sessions", argsJson: JSON.stringify({ do: "start", task: "Count the lamps.\nAll of them." }) };
  const units = (events: object[]) => buildTimeline(itemsOf(events), T).filter((u) => u.type !== "day").map(({ key: _key, ...u }) => u);
  expect(units([call])).toEqual([{ type: "session", title: "Count the lamps." }] as never);
  expect(units([call, { type: "tool_result", seq: 2, ts: T, callId: "c1", output: "Session agent_9 works on it now. The user sees it.", isError: false }])).toEqual([{ type: "session", title: "Count the lamps.", session: "agent_9" }] as never);
  expect(units([call, { type: "tool_result", seq: 2, ts: T, callId: "c1", output: "Declined.", isError: true }]).map((u) => u.type)).toEqual(["tools"]);
  expect(units([{ ...call, argsJson: JSON.stringify({ do: "list" }) }]).map((u) => u.type)).toEqual(["tools"]);
});

test("a start reads as an attempt until the tool confirms the new session", () => {
  const call = { type: "tool_call", seq: 1, ts: T, callId: "c1", name: "mcp__Sessions", argsJson: JSON.stringify({ do: "start", task: "Count the lamps." }) };
  const result = (output: string, isError = true) => ({ type: "tool_result", seq: 2, ts: T, callId: "c1", output, isError });
  const { rerender } = render(show([call]));
  expect(screen.getByText("Starting a session")).toBeDefined();
  for (const output of ["Sessions is not loaded.", "Declined.", "The environment is offline."]) {
    rerender(show([call, result(output)]));
    expect(screen.getByText("Couldn't start a session")).toBeDefined();
    expect(screen.queryByText("Started a session")).toBeNull();
  }
  rerender(show([call, result("No confirmation.", false)]));
  expect(screen.getByText("Tried to start a session")).toBeDefined();
  rerender(show([call, { type: "turn_completed", seq: 2, ts: T, stopReason: "aborted" }]));
  expect(screen.getByText("Tried to start a session (1 stopped)")).toBeDefined();
  expect(screen.queryByText("Starting a session")).toBeNull();
  rerender(show([call, result("Session agent_9 is there, but your task didn't reach it: busy.")]));
  expect(screen.getByText("Couldn't send the task to the new session")).toBeDefined();
  rerender(show([call, result("Session agent_9 works on it now.", false)]));
  expect(screen.getByText("Started a session")).toBeDefined();
});

test("where it works, in the person's words", () => {
  expect(placeOf("home/Studio/work/shop")).toEqual({ folder: "shop", environment: "Studio" });
  expect(placeOf("home/Studio")).toEqual({ folder: "Studio", environment: "Studio" });
});

test("what the new session knows is said: the card's foot for both ways, the row of one that knows this conversation", () => {
  const { rerender } = render(show([offered]));
  expect(screen.getByRole("region", { name: "Tests for the checkout" }).textContent).toContain("Knows only its task");
  rerender(show([{ ...offered, conversation: true }]));
  expect(screen.getByRole("region", { name: "Tests for the checkout" }).textContent).toContain("Knows this conversation");
  rerender(show([{ ...offered, conversation: true }, became("started", { session: "s_2" })]));
  expect(screen.getByText("Started a session that knows this conversation")).toBeDefined();
  const call = (input: object) => ({ type: "tool_call", seq: 1, ts: T, callId: "c1", name: "mcp__moss__Sessions", argsJson: JSON.stringify({ do: "start", task: "Count the lamps.", ...input }) });
  const done = { type: "tool_result", seq: 2, ts: T, callId: "c1", output: "Session agent_9 works on it now, and knows this conversation up to here. The user sees it.", isError: false };
  rerender(show([call({ begin_with: "conversation" }), done]));
  expect(screen.getByText("Started a session that knows this conversation")).toBeDefined();
  rerender(show([call({}), done]));
  expect(screen.getByText("Started a session")).toBeDefined();
});

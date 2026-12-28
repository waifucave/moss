// How much of its work a coding session's conversation shows: short, standard, every step.
import { settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { ConversationView, type ConversationViewProps } from "../client/ConversationView";
import { buildTimeline, shortened, withEdits, type Unit } from "../client/timeline";
import type { ConversationItem, TranscriptView } from "../client/types";
import { BOT, DEVICE, FORMAT, NOW, at, bot, note, thinking, tool, user } from "../gallery/fixtures";
import { mockRuntime } from "../gallery/mock-runtime";

afterEach(cleanup);

const TURN: ConversationItem[] = [
  user(at(0, 9, 0), "Fix the cart"),
  bot(at(0, 9, 1), "Let me look."),
  tool(at(0, 9, 2), { name: "Read", detail: "cart.ts", output: "one line" }),
  thinking(at(0, 9, 3), { text: "The count is off by one.", title: "Finding the count" }),
  tool(at(0, 9, 4), { name: "Edit", detail: "cart.ts", output: "Edited.", edits: [{ path: "cart.ts", added: 2, removed: 1 }] }),
  bot(at(0, 9, 5), "Now the tests."),
  tool(at(0, 9, 6), { name: "Bash", detail: "bun test", output: "3 pass" }),
  note(at(0, 9, 7), "The model was changed"),
  bot(at(0, 9, 8), "Fixed, and the tests pass."),
];

describe("the short view's rows", () => {
  const kinds = (units: readonly Unit[]) => units.flatMap((u) => (u.type === "day" ? [] : [u.type === "message" ? (u.item.kind === "bot" || u.item.kind === "user" ? (u.item as { text: string }).text : u.item.kind) : u.type]));
  const short = (items: ConversationItem[]) => shortened(withEdits(buildTimeline(items, NOW, FORMAT), false));

  test("per turn one line for the work, then the answer; what stands on its own stays; the line holds the rest in order", () => {
    const units = short(TURN);
    expect(kinds(units)).toEqual(["Fix the cart", "work", "note", "Fixed, and the tests pass."]);
    const work = units.find((u) => u.type === "work")!;
    expect(work.type === "work" && [work.calls.length, kinds(work.units)]).toEqual([3, ["Let me look.", "tools", "thinking", "tools", "edits", "Now the tests.", "tools"]]);
  });

  test("while it works the latest words stay, under the line, whose place doesn't change; a turn with no steps is its answer", () => {
    expect(kinds(short(TURN.slice(0, 3)))).toEqual(["Fix the cart", "work", "Let me look."]);
    expect(kinds(short(TURN.slice(0, 6)))).toEqual(["Fix the cart", "work", "Now the tests."]);
    const key = (items: ConversationItem[]) => short(items).find((u) => u.type === "work")!.key;
    expect(key(TURN.slice(0, 3))).toBe(key(TURN));
    expect(kinds(short([user(at(0, 9, 0), "Hi"), thinking(at(0, 9, 1), { text: "hm" }), bot(at(0, 9, 2), "Hello.")]))).toEqual(["Hi", "Hello."]);
  });

  test("every row of the usual view is in the short one once, folded or not", () => {
    const usual = withEdits(buildTimeline([...TURN, ...TURN.map((i) => ({ ...i, id: `${i.id}-2` }))], NOW, FORMAT), false);
    const flat = shortened(usual).flatMap((u) => (u.type === "work" ? u.units : [u])).map((u) => u.key);
    expect(flat.toSorted()).toEqual(usual.map((u) => u.key).toSorted());
  });
});

describe("the three views", () => {
  const runtime = mockRuntime({});
  const view = (show: TranscriptView | undefined, props: Partial<ConversationViewProps> = {}) => (
    <TestLayer runtime={runtime}><ConversationView bot={BOT} now={NOW} device={DEVICE} format={FORMAT} items={TURN} showEdits {...(show ? { show } : {})} {...props} /></TestLayer>
  );
  const text = () => document.querySelector(".cl-conv__column")!.textContent!;

  test("short: the folded turn names the commands even with a reply between them", async () => {
    render(view("short", { items: [
      user(at(0, 9, 0), "Check the cart"),
      tool(at(0, 9, 1), { name: "Bash", command: "git diff cart.ts", output: "No changes" }),
      bot(at(0, 9, 2), "Now the tests."),
      tool(at(0, 9, 3), { name: "Bash", command: "bun test cart", about: "Test the cart", output: "3 pass" }),
      bot(at(0, 9, 4), "The tests pass."),
    ] }));
    await act(() => settle());
    expect(document.querySelector(".cl-conv-tools__sentence")?.textContent).toBe("Ran 2 commands · Test the cart · git diff");
    expect(text()).not.toContain("Now the tests.");
  });

  test("short: a press on the line opens the turn as it is usually shown, another folds it", async () => {
    render(view("short"));
    await act(() => settle());
    expect(text()).not.toContain("Now the tests.");
    const line = document.querySelector<HTMLElement>(".cl-conv-tools__summary")!;
    expect(line.textContent).toBe("Read a file, edited a file, ran a command+2−1");
    expect(line.getAttribute("aria-description")).toBe("cart.ts");
    expect(line.title).toContain("cart.ts");
    fireEvent.click(line);
    expect(text()).toContain("Now the tests.");
    expect(document.querySelectorAll(".cl-conv-edits")).toHaveLength(1);
    fireEvent.click(line);
    expect(text()).not.toContain("Now the tests.");
  });

  test("short, while it works: the line and, opened, its rows grow with the work, and the answer takes the last words' place", async () => {
    const live = (n: number) => view("short", { items: TURN.slice(0, n), turn: { running: true } as never });
    const { rerender } = render(live(3));
    await act(() => settle());
    const line = () => document.querySelector<HTMLElement>(".cl-conv-tools__summary")!;
    expect(line().textContent).toBe("Read cart.tscart.ts1 line");
    fireEvent.click(line());
    rerender(live(7));
    expect(line().textContent).toContain("Read a file, edited a file, ran a command");
    expect(line().getAttribute("aria-expanded")).toBe("true");
    expect(text()).toContain("Now the tests.");
    rerender(view("short"));
    expect(text()).toContain("Fixed, and the tests pass.");
  });

  test("every step: runs, their calls and thoughts stand open, and each can be folded; back in the usual view they are closed", async () => {
    const { rerender } = render(view("all"));
    await act(() => settle());
    for (const said of ["Edited.", "The count is off by one.", "3 pass"]) expect(text()).toContain(said);
    const runs = [...document.querySelectorAll<HTMLElement>(".cl-conv-tools__summary")];
    expect(runs.map((r) => r.getAttribute("aria-expanded"))).toEqual(["true", "true", "true"]);
    fireEvent.click(runs[2]!);
    expect(text()).not.toContain("3 pass");
    fireEvent.click(document.querySelector(".cl-conv-thinking__toggle")!);
    expect(text()).not.toContain("The count is off by one.");
    rerender(view(undefined));
    expect([...document.querySelectorAll(".cl-conv-tools__summary")].map((r) => r.getAttribute("aria-expanded"))).toEqual(["false", "false", "false"]);
    rerender(view("all"));
    expect(text()).toContain("3 pass");
  });
});

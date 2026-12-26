// A step its agent gave no words for: a short label where the raw command would stand, asked for by the rows in sight alone.
import { TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { LABEL_AFTER, LABEL_AGAIN } from "@waifucave/moss-plugin-sdk/work-labels";
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { ConversationView } from "../client/ConversationView";
import { useStepLabels } from "../client/work-labels";
import type { ConversationItem } from "../client/types";
import { BOT, DEVICE, FORMAT, NOW, at, bot, tool } from "../gallery/fixtures";
import { mockRuntime } from "../gallery/mock-runtime";

const after = LABEL_AFTER.ms, again = LABEL_AGAIN.ms;
afterEach(() => { cleanup(); LABEL_AFTER.ms = after; LABEL_AGAIN.ms = again; });
/** In short steps: what is set within one `act` is drawn at its end. */
const wait = async (ms: number) => { for (let i = 0; i < ms; i += 10) await act(async () => { await Bun.sleep(10); }); };

const RAW = "cd packages/shop && bun install --frozen-lockfile && bun test src/orders";
const raw = (id: string, more: object = {}) => tool(at(0, 1, 0), { callId: id, name: "Bash", command: RAW, detail: RAW, output: "ok", ...more });

function draw(items: ConversationItem[], answers: (p: { of: string[]; make?: true }) => { labels: { of: string; label: string }[]; making: string[] }) {
  LABEL_AFTER.ms = 20;
  LABEL_AGAIN.ms = [10, 10];
  const asked: { of: string[]; make?: true }[] = [];
  const core = { call: async (_: string, p: any) => { asked.push({ of: p.of, ...(p.make ? { make: true as const } : {}) }); return answers(p); }, on: () => () => undefined };
  const View = () => <ConversationView bot={BOT} session="s_code" now={NOW} device={DEVICE} format={FORMAT} items={items} stepLabels={useStepLabels(core, "s_code")} />;
  const { container } = render(<TestLayer runtime={mockRuntime({ cards: {} })}><View /></TestLayer>);
  return { asked, container, lines: () => [...container.querySelectorAll(".cl-conv-tools__sentence")].map((e) => e.textContent) };
}

describe("a step with no words of its agent's", () => {
  test("a folded run names what it did beside the count, without printing arguments or asking the model for another title", async () => {
    const w = draw([raw("a", { about: "Check the orders" }), raw("b", { about: "Check the orders" }), raw("c", { command: "git diff -- orders" })], () => ({ labels: [], making: [] }));
    await wait(60);
    expect(w.lines()).toEqual(["Check the orders · git diff · Ran 3 commands"]);
    expect(w.asked).toEqual([]);
    fireEvent.click(w.container.querySelector(".cl-conv-tools__summary")!);
    expect(w.lines()).toEqual(["Ran 3 commands"]);
    expect(w.container.querySelectorAll(".cl-conv-call")).toHaveLength(3);
  });

  test("reads as before until its label is there, and the opened row still has the command", async () => {
    let made = false;
    const w = draw([raw("c1")], (p) => { if (p.make) { setTimeout(() => { made = true; }, 5); return { labels: [], making: p.of }; } return made ? { labels: [{ of: "call:c1", label: "Run the order tests" }], making: [] } : { labels: [], making: [] }; });
    expect(w.lines()).toEqual(["Ran a command"]);
    await wait(80);
    expect(w.lines()).toEqual(["Run the order tests"]);
    expect(w.asked).toEqual([{ of: ["call:c1"] }, { of: ["call:c1"], make: true }, { of: ["call:c1"] }]);
    fireEvent.click(w.container.querySelector(".cl-conv-tools__summary")!);
    expect(w.container.querySelector(".cl-conv-tools__calls")!.textContent).toContain("bun test src/orders");
  });

  test("where none can be made the plain text stays, and it isn't asked for again", async () => {
    const w = draw([raw("c1")], () => ({ labels: [], making: [] }));
    await wait(80);
    expect([w.lines(), w.asked.length]).toEqual([["Ran a command"], 2]);
  });

  test("one kept already is there with no wait and none is made; a described or short command and a run that is counted ask for nothing", async () => {
    const kept = draw([raw("c1")], () => ({ labels: [{ of: "call:c1", label: "Run the order tests" }], making: [] }));
    await wait(60);
    expect([kept.lines(), kept.asked]).toEqual([["Run the order tests"], [{ of: ["call:c1"] }]]);
    cleanup();
    const none = draw([raw("c1", { about: "Run the tests" }), bot(at(0, 1, 1), "Next."), raw("c2", { command: "git status", detail: "git status" }), bot(at(0, 1, 2), "Then both."), raw("c3"), raw("c4")], () => ({ labels: [], making: [] }));
    await wait(60);
    expect(none.asked).toEqual([]);
    // Opened, each of its steps is a line of its own.
    fireEvent.click([...none.container.querySelectorAll(".cl-conv-tools__summary")].at(-1)!);
    await wait(5);
    expect(none.asked).toEqual([{ of: ["call:c3", "call:c4"] }]);
  });
});

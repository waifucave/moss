// What a person picked on a bot's question stays while they look at another bot or page, for as long as the question waits (BotQuestionCard.tsx).
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { QuestionState } from "../src/shared/view";

// React is loaded once there is a page: loaded before, it takes no typing in any file that runs after this one.
GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });
const { act, cleanup, render } = await import("@testing-library/react");
const { answersWith, BotQuestionCard } = await import("../src/window/conversation/BotQuestionCard");

const asks = (over: Partial<QuestionState> = {}): QuestionState => ({
  callId: "call_1", state: "pending",
  questions: [
    { question: "Where should it run?", options: [{ label: "Here" }, { label: "In the cloud" }] },
    { question: "Which parts first?", multiSelect: true, options: [{ label: "Search" }, { label: "Orders" }] },
  ], ...over,
} as QuestionState);
async function open(question: QuestionState, answer: (a: Record<string, string>) => Promise<unknown> = async () => undefined, bot = "juniper") {
  cleanup();
  await act(async () => { render(<BotQuestionCard question={question} bot={bot} name="Juniper" answer={answer} skip={async () => {}} />); });
}
const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.querySelector("bdi")?.textContent === label || b.firstChild?.textContent === label)!;
const press = (label: string) => act(async () => button(label).click());
const picks = () => [...document.querySelectorAll(".ask__option")].filter((b) => (b.getAttribute("aria-checked") ?? b.getAttribute("aria-pressed")) === "true").map((b) => b.querySelector("bdi")!.textContent);

afterEach(async () => { await open(asks({ state: "withdrawn" })); cleanup(); });

describe("the picks on a bot's question that waits", () => {
  test("two bots with the same name and call number keep separate answers", async () => {
    await open(asks());
    await press("Here");
    const other = asks();
    await open(other, undefined, "kite");
    expect(picks()).toEqual([]);
    await press("In the cloud");
    expect(answersWith(other, "next", "kite")["Where should it run?"]).toBe("In the cloud");
    await open(asks());
    expect(picks()).toEqual(["Here"]);
    expect(answersWith(asks(), "next", "juniper")["Where should it run?"]).toBe("Here");
    await open(asks({ state: "answered" }), undefined, "kite");
    await open(asks());
    expect(picks()).toEqual(["Here"]);
  });

  test("another bot opened and back: the picks stand, and the answer holds them all", async () => {
    const said: Record<string, string>[] = [];
    await open(asks());
    await press("In the cloud");
    await press("Search");
    await open(asks({ callId: "call_2" }));
    expect(picks()).toEqual([]);
    await open(asks(), async (a) => void said.push(a));
    expect(picks()).toEqual(["In the cloud", "Search"]);
    // Own words in the message box answer only what has no answer yet.
    expect(answersWith(asks(), "the footer", "juniper")).toEqual({ "Where should it run?": "In the cloud", "Which parts first?": "the footer" });
    await press("Done");
    expect(said).toEqual([{ "Where should it run?": "In the cloud", "Which parts first?": "Search" }]);
    await open(asks());
    expect(picks()).toEqual([]);
  });

  test("a question that is over leaves nothing", async () => {
    await open(asks());
    await press("Here");
    await open(asks({ state: "withdrawn" }));
    await open(asks());
    expect(picks()).toEqual([]);
    expect(answersWith(asks(), "later", "juniper")).toEqual({ "Where should it run?": "later", "Which parts first?": "later" });
  });
});

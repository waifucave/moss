// What a person picked on a bot's question stays while they look at another bot or page, for as long as the question waits (BotQuestionCard.tsx).
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { answersWith, BotQuestionCard } from "../src/window/conversation/BotQuestionCard";
import type { QuestionState } from "../src/shared/view";

const asks = (over: Partial<QuestionState> = {}): QuestionState => ({
  callId: "call_1", state: "pending",
  questions: [
    { question: "Where should it run?", options: [{ label: "Here" }, { label: "In the cloud" }] },
    { question: "Which parts first?", multiSelect: true, options: [{ label: "Search" }, { label: "Orders" }] },
  ], ...over,
} as QuestionState);
let root: Root | undefined;
const leave = async () => { await act(async () => root?.unmount()); root = undefined; document.body.innerHTML = ""; };
async function open(question: QuestionState, answer: (a: Record<string, string>) => Promise<unknown> = async () => undefined) {
  await leave();
  const at = document.createElement("div");
  document.body.append(at);
  root = createRoot(at);
  await act(async () => root!.render(<BotQuestionCard question={question} name="Juniper" answer={answer} />));
}
const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.querySelector("bdi")?.textContent === label || b.firstChild?.textContent === label)!;
const press = (label: string) => act(async () => button(label).click());
const picks = () => [...document.querySelectorAll(".ask__option")].filter((b) => (b.getAttribute("aria-checked") ?? b.getAttribute("aria-pressed")) === "true").map((b) => b.querySelector("bdi")!.textContent);

afterEach(async () => { await open(asks({ state: "withdrawn" })); await leave(); });
afterAll(async () => { await GlobalRegistrator.unregister(); });

describe("the picks on a bot's question that waits", () => {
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
    expect(answersWith(asks(), "the footer")).toEqual({ "Where should it run?": "In the cloud", "Which parts first?": "the footer" });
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
    expect(answersWith(asks(), "later")).toEqual({ "Where should it run?": "later", "Which parts first?": "later" });
  });
});

// A talk that is open, over the box: what it says in each phase and what a press does; and the wave in the box.
import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Composer } from "../client/Composer";
import type { ComposerTalkNow } from "../client/types";

afterEach(cleanup);

function setup(now?: Partial<ComposerTalkNow>, wave = true) {
  const does = { onEnd: mock(() => undefined), onMicrophone: mock((_on: boolean) => undefined), onHush: mock(() => undefined), onAway: mock(() => undefined), onSettings: mock(() => undefined) };
  render(
    <Composer
      botName="Fix the tabs" value="" onChange={() => undefined} onSend={() => undefined} mic={<button type="button">Dictate</button>}
      {...(wave ? { wave: <button type="button">Wave</button> } : {})} {...(now !== undefined ? { talk: { since: 0, now: 134_000, ...does, ...now } } : {})}
    />,
  );
  return does;
}
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

test("each phase says itself, with the newest words and the time; End ends it", () => {
  for (const [phase, word] of [["starting", "Starting"], ["listening", "Listening"], ["thinking", "Thinking"], ["speaking", "Speaking"]] as const) {
    const does = setup({ phase, words: { who: "person", text: "Run the tests" } });
    for (const said of [word, "Run the tests", "2:14"]) expect(screen.getByText(said)).toBeDefined();
    press("End");
    expect(does.onEnd).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Wave")).toBeDefined();
    // The strip has the microphone; the voice can be stopped while it speaks.
    expect(screen.queryByText("Dictate")).toBeNull();
    expect(screen.queryByRole("button", { name: "Stop speaking" }) !== null).toBe(phase === "speaking");
    cleanup();
  }
});

test("the microphone goes off and on, and the voice stops", () => {
  const on = setup({ phase: "speaking" });
  press("Microphone off");
  press("Stop speaking");
  expect(on.onMicrophone.mock.calls).toEqual([[false]]);
  expect(on.onHush).toHaveBeenCalledTimes(1);
  cleanup();
  const off = setup({ phase: "listening", muted: true });
  expect(screen.getByText("Microphone off")).toBeDefined();
  press("Microphone on");
  expect(off.onMicrophone.mock.calls).toEqual([[true]]);
});

test("without a word from the voice plugin it still stands and ends", () => {
  const does = setup({});
  expect(screen.getByText("Talking")).toBeDefined();
  press("End");
  expect(does.onEnd).toHaveBeenCalledTimes(1);
});

test("in another session it says with whom and leads there; it ends from here too", () => {
  const onGo = mock(() => undefined);
  const does = setup({ phase: "listening", with: { name: "Relay retries", onGo }, words: { who: "person", text: "Not shown here" } });
  expect(screen.queryByText("Not shown here")).toBeNull();
  press("Relay retries");
  press("End");
  expect([onGo.mock.calls.length, does.onEnd.mock.calls.length]).toEqual([1, 1]);
});

test("ended by itself it says why and leads to Settings; ended, what it cost; both can be put away, and the microphone is back", () => {
  const failed = setup({ phase: "over", why: "Fish Audio didn't take your key." });
  expect(screen.getByText("Fish Audio didn't take your key.")).toBeDefined();
  expect(screen.getByText("Dictate")).toBeDefined();
  press("Open Settings");
  press("Dismiss");
  expect([failed.onSettings.mock.calls.length, failed.onAway.mock.calls.length]).toEqual([1, 1]);
  cleanup();
  setup({ phase: "over", costUsd: 0.12 });
  expect(screen.getByText("Estimated cost: $0.12")).toBeDefined();
  expect(screen.queryByRole("button", { name: "Open Settings" })).toBeNull();
});

test("moved here, it says from where until there are words; refused, what it says stands beside the other's name", () => {
  setup({ phase: "starting", movedFrom: "Relay retries" });
  expect(screen.getByText("Moved here from \u201cRelay retries\u201d")).toBeDefined();
  cleanup();
  setup({ phase: "listening", movedFrom: "Relay retries", words: { who: "person", text: "Go on" } });
  expect(screen.queryByText(/Moved here/)).toBeNull();
  cleanup();
  setup({ with: { name: "Relay retries" }, why: "This session runs on Laptop." });
  expect([screen.getByText("Relay retries"), screen.getByText("This session runs on Laptop.")]).toHaveLength(2);
});

test("while a talk is open the line stands right over the box: no messages to write next between them", () => {
  const next = { messages: ["Add a test"], onPick: () => undefined };
  const box = (talk?: ComposerTalkNow) => render(<Composer botName="Fix the tabs" value="" onChange={() => undefined} onSend={() => undefined} next={next} {...(talk !== undefined ? { talk } : {})} />);
  box();
  expect(screen.getByText("Add a test")).toBeDefined();
  cleanup();
  box({ since: 0, phase: "listening" });
  expect(screen.queryByText("Add a test")).toBeNull();
  cleanup();
  box({ since: 0, phase: "over", costUsd: 0.12 });
  expect(screen.getByText("Add a test")).toBeDefined();
});

test("the wave stands beside the microphone, and alone while a talk has it", () => {
  setup();
  expect([screen.getByText("Wave"), screen.getByText("Dictate")]).toHaveLength(2);
  cleanup();
  setup(undefined, false);
  expect(screen.queryByText("Wave")).toBeNull();
  expect(screen.getByText("Dictate")).toBeDefined();
});

// Stop comes with a turn and goes with it, at the microphone's left: the microphone, last in the row, stays where it is.
test("an answer that ends under a touched microphone keeps Stop's room empty until it is left, so the microphone stays put", () => {
  const box = (running: boolean) => <Composer botName="Fix the tabs" value="" onChange={() => undefined} onSend={() => undefined} onStop={() => undefined} running={running} mic={<button type="button">Dictate</button>} />;
  const names = () => screen.getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent).filter((n) => n === "Stop" || n === "Dictate");
  const room = () => document.querySelector(".cl-composer__stop-room") !== null && document.querySelector(".cl-composer__stop") === null;
  const mic = () => screen.getByRole("button", { name: "Dictate" });
  const shown = render(box(true));
  // Untouched: Stop's place is given up at once.
  expect(names()).toEqual(["Dictate", "Stop"]);
  shown.rerender(box(false));
  expect([names(), room()]).toEqual([["Dictate"], false]);
  // Under the pointer: the room stays, with nothing in it to press or to hear, until the pointer leaves.
  shown.rerender(box(true));
  fireEvent.pointerEnter(mic());
  shown.rerender(box(false));
  expect([names(), room()]).toEqual([["Dictate"], true]);
  fireEvent.pointerLeave(mic());
  expect(room()).toBe(false);
  // Held by a key, or a finger: for as long as it is pressed.
  for (const [press, release] of [[() => fireEvent.keyDown(mic(), { key: " " }), () => fireEvent.keyUp(mic(), { key: " " })], [() => fireEvent.pointerDown(mic()), () => fireEvent.pointerUp(window)]] as const) {
    shown.rerender(box(true));
    press();
    shown.rerender(box(false));
    expect(room()).toBe(true);
    release();
    expect(room()).toBe(false);
  }
  // A pointer that arrives when nothing runs finds no room.
  fireEvent.pointerEnter(mic());
  expect(room()).toBe(false);
});

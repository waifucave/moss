import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { EMPTY_STRINGS, setWindowStrings } from "@waifucave/moss-plugin-sdk/ui";
import { TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { ConversationView, workingText } from "../client/ConversationView";
import { project, type CoreEvent } from "../client/project";
import { BOT, DEVICE, FORMAT, NOW } from "../gallery/fixtures";
import { mockRuntime } from "../gallery/mock-runtime";
import ja from "../locales/ja.json" with { type: "json" };

afterEach(() => { cleanup(); setWindowStrings(EMPTY_STRINGS); });

const start = { type: "turn_started", ts: NOW - 143_000 };
const lost = { type: "continuity_warning", warning: "connection_problem", text: "Connection lost." };
const retry = { type: "provider_retry", attempt: 3, maxRetries: 8, retryDelayMs: 2000, status: null, message: "private retry text" };
const compacted = { type: "continuity_warning", warning: "compacted", preTokens: 317_842 };
const failed = { type: "bg_task_exited", title: "Check the parcel list", failed: true };
const done = { type: "bg_task_exited", title: "Count the crates", failed: false };
const coding = { coding: true };
function draw(events: CoreEvent[], running = 0) {
  const { items, turn } = project(events, coding);
  return render(<TestLayer runtime={mockRuntime({ cards: {} })}>
    <ConversationView bot={BOT} session="s_code" now={NOW} device={DEVICE} format={FORMAT} items={items} turn={turn}
      onTryAgain={async () => {}} background={{ agents: 0, commands: running }} turnTokens={500} />
  </TestLayer>).container;
}

test("one connection disclosure across retries and replay, with details and Try again inside on a final failure", () => {
  const error = { type: "agent_error", code: "network", message: "The service could not be reached." };
  const end = { type: "turn_completed", stopReason: "error" };
  const live = draw([start, lost, retry, { ...retry, attempt: 4 }, error, end]);
  const button = live.querySelector('[data-kind="connection"] button')!;
  expect(button.getAttribute("aria-label")).toBe("Connection problem");
  expect(button.getAttribute("aria-expanded")).toBe("false");
  expect(live.querySelectorAll(".cl-conv-folded")).toHaveLength(1);
  expect(live.querySelector(".cl-conv-note")).toBeNull();
  fireEvent.click(button);
  expect(live.querySelector(".cl-conv-folded__body")?.textContent).toContain(error.message);
  expect(live.querySelector(".cl-conv-note__retry")?.textContent).toBe("Try again");
  expect(live.textContent).not.toContain(retry.message);
  expect(project([start, lost, error, end], coding).items).toEqual(project([start, lost, retry, error, end], coding).items);
  expect(project([start, end, error], coding).items[0]).toMatchObject({ variant: "connection", text: error.message, retry: true });
  expect(project([start, error, end]).items[0]).toMatchObject({ tone: "error" });
  expect(project([start, lost, { type: "assistant_message", text: "Ready." }, { ...end, stopReason: "end_turn" }], coding).items).toHaveLength(2);
});

test("finished tasks share one row, only failed is red, every name is in the open list and a stop is not a success", () => {
  const view = draw([done, failed, { ...done, title: "Weigh the pears" }]);
  const row = view.querySelector('[data-kind="finished-tasks"]')!;
  expect(row.querySelector(".cl-conv-folded__title")?.textContent).toBe("Check the parcel list failed, 2 tasks completed");
  expect(row.querySelector(".cl-conv-event-line__failed")?.textContent).toBe("failed");
  expect(row.querySelector("button")?.getAttribute("aria-label")).toBe("Check the parcel list failed, 2 tasks completed");
  fireEvent.click(row.querySelector("button")!);
  expect(row.querySelectorAll("li")).toHaveLength(3);
  expect(row.textContent).toContain(done.title);
  expect(draw([failed, failed, done, done, { ...done, killed: true }]).querySelector(".cl-conv-folded__title")?.textContent).toBe("2 tasks failed, 2 tasks completed, 1 task stopped");
  expect(project([done, compacted, failed], coding).items).toHaveLength(3);
  expect(project([failed, done, compacted, lost]).items).toHaveLength(0);
});

test("the host's task report opens with its own ending, and a plugin with the same task id keeps its own source", () => {
  const report = { type: "note", from: { kind: "core" }, taskId: "a", text: "Two labels were missing." };
  const view = draw([{ ...failed, taskId: "a" }, report, done, { ...report, from: { kind: "plugin", pluginId: "fruit" }, text: "A reminder." }]);
  expect(view.querySelectorAll('[data-kind="finished-tasks"]')).toHaveLength(1);
  expect(view.querySelector('.cl-conv-note[data-from="plugin"]')?.textContent).toContain("fruit");
  expect(view.textContent).not.toContain(report.text);
  fireEvent.click(view.querySelector('[data-kind="finished-tasks"] button')!);
  expect(view.querySelector("li")?.textContent).toContain(report.text);
  expect(project([report], coding).items[0]).toMatchObject({ text: report.text });
  const interrupted = project([start, lost, done, { type: "turn_completed", stopReason: "error" }], coding);
  expect(interrupted.items[0]).toMatchObject({ variant: "connection", retry: true });
});

test("Code keeps the animated mark and turn clock through a retry, including when a step was running", () => {
  const view = draw([start, { type: "tool_call", callId: "a", name: "Read" }, { ...retry, status: 503 }]);
  const line = view.querySelector('.cl-conv-working[data-phase="retrying"]')!;
  expect(line.querySelector(".cl-conv-dots")).toBeTruthy();
  expect(line.querySelector(".cl-conv-working__text")?.textContent).toBe("Request failed · Retrying (3/8)");
  expect(line.querySelector(".cl-conv-elapsed")?.textContent).toBe("2m 23s");
  expect(view.querySelector('[data-kind="connection"]')).toBeNull();
  expect(project([start, retry], coding).items[0]).toMatchObject({ variant: "connection" });
  expect(workingText(project([start, retry]).turn, "MOSS", undefined)).toContain("Can't reach");
});

test("compaction is a plain measured line with ongoing time and tasks below, and never guesses missing counts", () => {
  const view = draw([{ ...start, ts: NOW - 9_000 }, compacted], 7);
  const line = view.querySelector('[data-kind="compacted"]')!;
  expect(line.textContent).toBe("Compacted session · from 317.8K tokens");
  expect(line.querySelector("button, .cl-conv-chevron")).toBeNull();
  expect(view.querySelector(".cl-conv-working .cl-conv-elapsed")?.textContent).toBe("9s");
  expect(view.querySelector(".cl-conv-working__beside")?.textContent).toBe("7 tasks running");
  expect(view.querySelector(".cl-conv-working__tokens")).toBeNull();
  for (const preTokens of [undefined, 0, NaN, -1, 0.5, "12", 1e30]) {
    expect(project([{ ...compacted, preTokens }], coding).items[0]).toMatchObject({ text: "Compacted session" });
  }
  expect(project([{ ...compacted, preTokens: 325 }], coding).items[0]).toMatchObject({ text: "Compacted session · from 325 tokens" });
});

test("all four lines and both disclosures use the Japanese window language", () => {
  setWindowStrings(ja);
  const view = draw([start, compacted, lost, failed, done, { ...done, title: "Weigh the pears" }, retry]);
  expect(view.textContent).toContain("セッションを圧縮しました · 圧縮前は317.8Kトークン");
  expect(view.textContent).toContain("接続の問題");
  expect(view.textContent).toContain("失敗、タスク2件が完了");
  expect(view.textContent).toContain("リクエストに失敗 · 再試行中（3/8）");
  fireEvent.click(view.querySelector('[data-kind="connection"] button')!);
  expect(view.textContent).toContain("応答がなかったため");
});

test("where a moved session's things are, and a connection's end, are said in the window's language, line by line", () => {
  const core = { kind: "core" }, note = (label: string, text: string, from: object = core) => ({ type: "note", from, label, text });
  const moved = note("Moved to Laptop", "Its folder is now /w/app, on the branch fix/one.\nThese stayed on Studio:\n- /big/data.bin");
  const said = (e: CoreEvent) => (project([e], coding).items[0] as { text: string }).text;
  expect(said(moved)).toBe("Moved to Laptop: Its folder is now /w/app, on the branch fix/one.\nThese stayed on Studio:\n- /big/data.bin");
  setWindowStrings(ja);
  expect(said(moved)).toBe("Laptopへ移動しました: フォルダは/w/app（ブランチ fix/one）になりました。\nStudioに残したもの：\n- /big/data.bin");
  expect(said(note("Connected", "Notes"))).toBe("接続しました: Notes");
  expect(said(note("Finish setup", "Open Settings › Plugins › Google in MOSS. Sign in on Studio."))).toBe("設定を完了してください: MOSSの「設定」→「プラグイン」→「Google」を開いてください。サインインはStudioで行います。");
  // What an agent or a plugin says stays as it was written.
  expect(said(note("Background task completed", "Connected"))).toBe("Background task completed: Connected");
  expect(said(note("Connected", "Notes", { kind: "plugin", pluginId: "pack" }))).toBe("Connected: Notes");
});

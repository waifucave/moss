import { FRESH_MS } from "@waifucave/moss-plugin-sdk/answers";
import { bridgeCalls, sealedTextOf, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { afterEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { WHOLE_MS } from "../client/card-whole";
import { NOTE_SETTLES_MS } from "../client/messages/CardAnswers";
import { wordsAlone } from "../client/messages/UserMessage";
import { ConversationView, workingText, type ConversationViewProps } from "../client/ConversationView";
import { QuestionMessage } from "../client/messages/QuestionMessage";
import { thinkingLabel } from "../client/messages/ThinkingRow";
import { MAX_OUTPUT_LINES, outputPreview } from "../client/messages/ToolRun";
import { formatTokens } from "../client/format";
import { project } from "../client/project";
import { buildTimeline } from "../client/timeline";
import type { ConversationItem } from "../client/types";
import {
  APPROVAL_PENDING,
  APPROVAL_PENDING_CARD,
  LONG_CARD,
  APPROVAL_STATES,
  ATTACHMENTS,
  BOT,
  CONFIRM_CARD,
  DEVICE,
  DEVICES,
  ELICITATION_CARD,
  EVENTS,
  FORMAT,
  INTERRUPT,
  NOTES,
  NOW,
  OTHER_CARDS,
  ACCESS_CARDS,
  AGENT_CARD,
  APP_ACCESS,
  APP_CARD,
  AGENT_EDIT,
  QUESTION_FREE,
  QUESTION_MULTI,
  QUESTION_SINGLE,
  SEALED_CARDS,
  TOOLS,
  TOOLS_OPEN,
  approval,
  at,
  bot,
  note,
  question,
  thinking,
  tool,
  longConversation,
  user,
} from "../gallery/fixtures";
import { mockRuntime } from "../gallery/mock-runtime";

afterEach(cleanup);

function renderView(props: Partial<ConversationViewProps> & { items: readonly ConversationItem[] }, runtime = mockRuntime({ cards: SEALED_CARDS })) {
  const view = (p: typeof props) => (
    <TestLayer runtime={runtime}>
      <ConversationView bot={BOT} now={NOW} device={DEVICE} format={FORMAT} {...p} />
    </TestLayer>
  );
  const result = render(view(props));
  return { ...result, rerenderWith: (p: typeof props) => result.rerender(view(p)) };
}

/** The view, once the layer answered (the pending cards, their sealed frames). */
async function renderSettled(props: Partial<ConversationViewProps> & { items: readonly ConversationItem[] }, waiting?: readonly ConversationItem[]) {
  // The core's pending cards: those the items show waiting (or `waiting`'s, for a view that will show them).
  const pending = (waiting ?? props.items).flatMap((i) => (i.kind === "approval" && (i.state === undefined || i.state === "pending") ? [i.cardId] : []));
  const r = renderView(props, mockRuntime({ cards: SEALED_CARDS, access: ACCESS_CARDS, pending }));
  await act(() => settle(6));
  return { ...r, rerenderWith: async (p: typeof props) => { r.rerenderWith(p); await act(() => settle(6)); } };
}

/** A sealed card's frames as the app places them: its fields by name, its buttons by option, and the words each shows. */
const sealedCardIn = (container: ParentNode, id: string) => container.querySelector(`[data-moss-card="${id}"]`) as HTMLElement | null;
const framesOf = (el: ParentNode, kind: "field" | "button") => [...el.querySelectorAll(`iframe[data-moss-sealed^="${kind}:"]`)].map((f) => (f as HTMLElement).dataset.mossSealed!.slice(kind.length + 1));
const sealedWords = (el: ParentNode) => [...el.querySelectorAll("iframe[data-moss-sealed]")].map((f) => sealedTextOf(f) ?? "").join(" | ");

const units = (container: HTMLElement) => [...container.querySelectorAll(".cl-conv__unit")].map((u) => (u as HTMLElement).dataset.unit);

/** The link (an anchor) or blocked-link span that holds `text`, found by what it is, not by how deep its words sit (they are wrapped in a <bdi>). */
function linkNamed(root: HTMLElement, text: string): HTMLElement {
  return within(root).getByText(text).closest("a, [data-blocked]") as HTMLElement;
}

describe("the view", () => {
  test("an empty conversation says so", () => {
    renderView({ items: [] });
    expect(screen.getByText("This is the start of your conversation with Alpha.")).toBeTruthy();
    expect(screen.getByRole("log", { name: "Conversation with Alpha" })).toBeTruthy();
  });

  test("a session of another environment that can't be reached now says where its conversation is", () => {
    renderView({ items: [], environment: "Laptop", notHere: true });
    expect(screen.getByText("This conversation is on Laptop, which can't be reached now. It shows here once Laptop is back.")).toBeTruthy();
    expect(screen.queryByText("This is the start of your conversation with Alpha.")).toBeNull();
  });

  test("a transcript not read yet draws no empty state: nothing until the host says it has read it", () => {
    const { rerenderWith } = renderView({ items: [], loaded: false });
    expect(screen.queryByText("This is the start of your conversation with Alpha.")).toBeNull();
    expect(screen.getByRole("log", { name: "Conversation with Alpha" })).toBeTruthy();
    rerenderWith({ items: [], loaded: true });
    expect(screen.getByText("This is the start of your conversation with Alpha.")).toBeTruthy();
  });

  test("every message kind draws, in order, with day dividers", () => {
    const items: ConversationItem[] = [
      user(at(-1, 9, 0), "hi"),
      bot(at(-1, 9, 0), "hello"),
      ...NOTES.slice(2, 3),
      ...APPROVAL_STATES.slice(0, 1),
      QUESTION_SINGLE,
      tool(at(0, 17, 0), { name: "Bash" }),
      thinking(at(0, 17, 1), { title: "Planning" }),
      EVENTS.find((e) => e.kind === "agent-report")!,
      EVENTS.find((e) => e.kind === "task-notification")!,
    ];
    const { container } = renderView({ items });
    expect(units(container)).toEqual([
      "user", "bot", "note", "approval", "question", "tools", "thinking", "agent-report", "task-notification",
    ]);
    expect([...container.querySelectorAll(".cl-conv-day")].map((d) => d.textContent)).toEqual(["Yesterday", "Today"]);
  });

  test("the turn's status line reads the phase, and steps aside for a live answer or thinking row", () => {
    const idle = buildTimeline([user(at(0, 1, 0), "x")], NOW, FORMAT);
    expect(workingText(undefined, "Alpha", idle.at(-1))).toBeUndefined();
    expect(workingText({ running: true }, "Alpha", idle.at(-1))).toBe("Alpha is thinking");
    expect(workingText({ running: true, phase: "working" }, "Alpha", idle.at(-1))).toBe("Alpha is working");
    expect(workingText({ running: true, phase: "waiting" }, "Alpha", idle.at(-1))).toBe("Alpha is waiting for you");
    expect(workingText({ running: true, phase: "loading" }, "Alpha", idle.at(-1))).toBe("Loading the local model");
    expect(workingText({ running: true, phase: "compacting" }, "Alpha", idle.at(-1))).toBe("Compacting the conversation");
    expect(workingText({ running: true, phase: "retrying", retry: { attempt: 3, maxRetries: 10 } }, "Alpha", idle.at(-1))).toBe(
      "Provider busy, retrying (3 of 10)",
    );
    const streaming = buildTimeline([bot(at(0, 1, 0), "par", { streaming: true })], NOW, FORMAT);
    expect(workingText({ running: true }, "Alpha", streaming.at(-1))).toBeUndefined();
    const live = buildTimeline([thinking(at(0, 1, 0), { live: true })], NOW, FORMAT);
    expect(workingText({ running: true }, "Alpha", live.at(-1))).toBeUndefined();
    expect(workingText({ running: true, phase: "compacting" }, "Alpha", live.at(-1))).toBe("Compacting the conversation");

    renderView({ items: [user(at(0, 1, 0), "x")], turn: { running: true, phase: "working" } });
    expect(screen.getByRole("status").textContent).toContain("Alpha is working");
  });

  test("a script expands to its actions, including their results, and missing parents leave a visible row", () => {
    const child = { type: "tool_call", callId: "read", name: "Read", parentCallId: "script", ts: NOW };
    const result = { type: "tool_result", callId: "read", output: "file contents", ts: NOW };
    expect(project([child, result]).items).toHaveLength(1);
    const { items } = project([{ type: "tool_call", name: "Script", callId: "script", ts: NOW }, child, result]);
    expect(items).toHaveLength(1);
    const { container } = renderView({ items });
    expect(container.querySelector(".cl-conv-tools__sentence")?.textContent).toBe("Script · Read a file");
    expect(container.querySelector(".cl-conv-call")).toBeNull();
    fireEvent.click(container.querySelector(".cl-conv-tools__summary")!);
    expect(container.querySelector(".cl-conv-call .cl-conv-call")?.getAttribute("data-status")).toBe("succeeded");
    expect(container.querySelector(".cl-conv-call__children .cl-conv-call__name")?.textContent).toBe("Read a file");
    // Each step opens in its place: its result is drawn once it is asked for.
    expect(container.querySelector(".cl-conv-call .cl-conv-call .cl-conv-result__range")).toBeNull();
    fireEvent.click(container.querySelector(".cl-conv-call__children .cl-conv-call__toggle")!);
    expect(container.querySelector(".cl-conv-call .cl-conv-call .cl-conv-result__range")?.textContent).toBe("Line 1");
  });

  test("an agent sent into the background: its call has the words it was sent off with, its steps stand under it, and a step after the turn's end starts no turn", () => {
    const sent = { type: "tool_call", callId: "a", name: "Agent", argsJson: JSON.stringify({ description: "Write the plan", prompt: "Write it." }), ts: NOW };
    const away = { type: "tool_result", callId: "a", output: JSON.stringify({ status: "async_launched", agentId: "x", description: "Write the plan" }), ts: NOW };
    const over = { type: "turn_completed", usage: { inputTokens: 1, outputTokens: 1 }, ts: NOW };
    const step = [{ type: "tool_call", callId: "w", name: "Write", argsJson: JSON.stringify({ file_path: "/x/plan.md" }), parentCallId: "a", ts: NOW }, { type: "tool_result", callId: "w", output: "ok", ts: NOW }];
    // Waited for: the turn runs while it works.
    expect(project([sent, step[0]!]).turn?.running).toBe(true);
    const { items, turn } = project([sent, away, over, ...step]);
    expect([items.filter((i) => i.kind === "tool").length, turn?.running ?? false]).toEqual([1, false]);
    const { container } = renderView({ items });
    expect(container.querySelector(".cl-conv-tools__summary")?.textContent).toMatch(/Started an agent.*Write the plan/);
    fireEvent.click(container.querySelector(".cl-conv-tools__summary")!);
    expect(container.querySelector(".cl-conv-call__children")?.textContent).toContain("plan.md");
    expect(container.querySelector("[data-result=agent]")?.textContent).toBe("Write the planIn the background");
  });

  test("a pinned card leaves one waiting announcement without a second visible working row", async () => {
    const { container } = await renderSettled({ items: APPROVAL_PENDING, waitingStatus: true, turn: { running: true, phase: "waiting" } });
    expect(container.querySelector(".cl-conv__stack")).toBeTruthy();
    expect(container.querySelector(".cl-conv-working")).toBeNull();
    expect(container.querySelector(".cl-conv__announce")?.textContent).toBe("Alpha is waiting for you");
  });

  test("while a card waits under its step there is one running line, the step's; with no step over it the view says who waits", async () => {
    const turn = { running: true, phase: "waiting" as const };
    const { container, unmount } = await renderSettled({ items: APPROVAL_PENDING, turn });
    expect(screen.getByText("Pushing the rewritten history to the main branch")).toBeTruthy();
    expect(container.querySelector(".cl-conv-working")).toBeNull();
    unmount();
    const alone = await renderSettled({ items: [approval(at(0, 1, 0), { cardId: APPROVAL_PENDING_CARD })], turn });
    expect(alone.container.querySelector(".cl-conv-working")?.textContent).toBe("Alpha is waiting for you");
  });

  test("under a question that waits a line says it needs the person, with what still runs; the step that asked it has no row of its own", async () => {
    const asked = { id: "q-ask", kind: "question" as const, at: at(0, 1, 2), callId: "ask", state: "pending" as const, questions: [{ question: "Which one?", options: [{ label: "This" }, { label: "That" }], multiSelect: false }] };
    const items = [user(at(0, 1, 0), "Ask me"), tool(at(0, 1, 1), { callId: "ask", name: "AskUserQuestion", status: "running" }), asked];
    const { container } = await renderSettled({ items, waitingStatus: true, turn: { running: true, phase: "waiting" }, background: { agents: 1, commands: 2 }, onAnswerQuestion: () => undefined });
    expect(container.querySelector(".cl-conv-needs")?.textContent).toBe("Needs your input");
    expect(container.querySelector(".cl-conv-working__beside")?.textContent).toBe("3 tasks running");
    expect(container.querySelector(".cl-conv-tools")).toBeNull();
    // One choice of one question: a press answers, so the card has no empty row under it.
    expect(container.querySelector(".cl-conv-ask__foot")).toBeNull();
  });

  test("a question that was answered is its card alone: the step that asked it has a row only beside other steps, when it failed, or where no card came", () => {
    const ask = (id: string, status: "succeeded" | "failed") => tool(at(0, 1, 1), { callId: id, name: "AskUserQuestion", status });
    const card = { id: "q-ask", kind: "question" as const, at: at(0, 1, 2), callId: "ask", state: "answered" as const, answers: { "Which one?": "This" }, questions: [{ question: "Which one?", options: [{ label: "This" }, { label: "That" }], multiSelect: false }] };
    const rows = (...items: Parameters<typeof renderView>[0]["items"] & object) => {
      cleanup();
      return renderView({ items: [user(at(0, 1, 0), "Ask me"), ...items] }).container.querySelectorAll(".cl-conv-tools").length;
    };
    expect(rows(ask("ask", "succeeded"), card)).toBe(0);
    expect(document.querySelector(".cl-conv-answered")).toBeTruthy();
    expect(rows(ask("ask", "succeeded"), tool(at(0, 1, 1), { callId: "b", name: "Bash", status: "succeeded" }), card)).toBe(1);
    expect(rows(ask("ask", "failed"), card)).toBe(1);
    expect(rows(ask("other", "succeeded"), card)).toBe(1);
  });

  test("Show earlier calls the host", () => {
    const onLoadEarlier = mock(() => undefined);
    renderView({ items: [user(at(0, 1, 0), "x")], hasEarlier: true, onLoadEarlier });
    fireEvent.click(screen.getByRole("button", { name: "Show earlier messages" }));
    expect(onLoadEarlier).toHaveBeenCalledTimes(1);
  });

  test("a reader who scrolled up keeps their place and gets one round button to the end; a follower is kept at the bottom", () => {
    const items = [user(at(0, 1, 0), "one")];
    const { container, rerenderWith } = renderView({ items });
    const viewport = container.querySelector(".cl-conv__viewport") as HTMLElement;
    let scrollTop = 0;
    Object.defineProperty(viewport, "scrollHeight", { configurable: true, get: () => 2000 });
    Object.defineProperty(viewport, "clientHeight", { configurable: true, get: () => 400 });
    Object.defineProperty(viewport, "scrollTop", { configurable: true, get: () => scrollTop, set: (v: number) => { scrollTop = Math.min(v, 1600); } });

    // Following: new output scrolls to the bottom.
    rerenderWith({ items: [...items, bot(at(0, 1, 1), "two")] });
    expect(scrollTop).toBe(1600);

    // The reader scrolls up: new output leaves them there, and the button takes them back and goes away.
    scrollTop = 200;
    fireEvent.scroll(viewport);
    rerenderWith({ items: [...items, bot(at(0, 1, 1), "two"), bot(at(0, 1, 2), "three")] });
    expect(scrollTop).toBe(200);
    fireEvent.click(screen.getByRole("button", { name: "Jump to latest" }));
    expect(scrollTop).toBe(1600);
    expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
    expect(document.activeElement).toBe(viewport);

    // A little way up it isn't offered yet: from 100 on. (Scrolling alone offers it in the window's own conversation.)
    container.className = "cl-agent-tab";
    container.dataset.place = "main";
    for (const [up, there] of [[300, true], [60, false], [99, false], [100, true], [70, false]] as const) {
      scrollTop = 1600 - up;
      fireEvent.scroll(viewport);
      expect([up, screen.queryByRole("button", { name: "Jump to latest" }) !== null]).toEqual([up, there]);
    }

    // While the session works the button carries the running dots instead of the arrow.
    scrollTop = 200;
    fireEvent.scroll(viewport);
    rerenderWith({ items: [...items, bot(at(0, 1, 1), "two"), bot(at(0, 1, 2), "three")], turn: { running: true, phase: "working" } });
    expect(screen.getByRole("button", { name: "Jump to latest" }).querySelector(".cl-conv-dots")).not.toBeNull();
  });
});

describe("the person sends while they read further up", () => {
  const items = [user(at(0, 1, 0), "one"), bot(at(0, 1, 1), "two")];
  function up(props: Partial<ConversationViewProps>) {
    const { container, rerenderWith } = renderView({ items: items.slice(0, 1), session: "s_alpha", ...props });
    const viewport = container.querySelector(".cl-conv__viewport") as HTMLElement;
    const m = { top: 0 };
    Object.defineProperty(viewport, "scrollHeight", { configurable: true, get: () => 2000 });
    Object.defineProperty(viewport, "clientHeight", { configurable: true, get: () => 400 });
    Object.defineProperty(viewport, "scrollTop", { configurable: true, get: () => m.top, set: (v: number) => { m.top = Math.min(v, 1600); } });
    rerenderWith({ items, session: "s_alpha", ...props });
    m.top = 200;
    fireEvent.scroll(viewport);
    return { m, viewport, rerenderWith };
  }

  test("the view goes to their message at the end and follows from there; the way back down goes", () => {
    const { m, rerenderWith } = up({ sent: 1 });
    rerenderWith({ items: [...items, bot(at(0, 1, 2), "three")], session: "s_alpha", sent: 1 });
    expect(m.top).toBe(200);
    expect(screen.queryByRole("button", { name: "Jump to latest" })).not.toBeNull();
    rerenderWith({ items: [...items, bot(at(0, 1, 2), "three"), user(at(0, 1, 3), "mine")], session: "s_alpha", sent: 4 });
    expect(m.top).toBe(1600);
    expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
  });

  test("one that waits over the box counts as it is sent; when the agent takes it later, a reader stays where they are", () => {
    const { m, viewport, rerenderWith } = up({ sent: 1 });
    rerenderWith({ items, session: "s_alpha", sent: 4 });
    expect(m.top).toBe(1600);
    m.top = 200;
    fireEvent.scroll(viewport);
    rerenderWith({ items: [...items, user(at(0, 1, 3), "mine")], session: "s_alpha", sent: 4 });
    expect(m.top).toBe(200);
  });

  test("what the first page holds, or another session's, was sent before: no one is moved", () => {
    const { m, rerenderWith } = up({ sent: 0, loaded: false });
    rerenderWith({ items: [...items, user(at(0, 1, 3), "old")], session: "s_alpha", sent: 4, loaded: true });
    expect(m.top).toBe(200);
    rerenderWith({ items: [...items, user(at(0, 1, 3), "old")], session: "s_luna", sent: 9, loaded: true });
    expect(m.top).toBe(200);
  });
});

describe("user and bot messages", () => {
  test("attachments draw as thumbnails and chips; the meta says a late arrival, never the device a message came from", () => {
    const { container } = renderView({ items: [...ATTACHMENTS, ...DEVICES] });
    expect(container.querySelectorAll(".cl-conv-user__thumb").length).toBe(2);
    const chips = [...container.querySelectorAll(".cl-conv-user__bubble .cl-conv-user__chip")].map((c) => c.textContent);
    expect(chips).toEqual(["sketch-a.png", "sketch-b.png", "notes.md"]);
    expect(screen.getByText("arrived late")).toBeTruthy();
    expect([...container.querySelectorAll(".cl-conv-user__meta")].filter((m) => /from /.test(m.textContent ?? ""))).toEqual([]);
  });

  test("Markdown shows raw HTML as text, drops unsafe links and hands links to the host", () => {
    const onOpenLink = mock((_url: string) => undefined);
    const { container } = renderView({
      items: [bot(at(0, 1, 0), "<img src=x onerror=alert(1)> **bold** [safe](https://example.com) [bad](javascript:alert(1)) ![pic](https://example.com/p.png)")],
      onOpenLink,
    });
    const md = container.querySelector(".cl-conv-md") as HTMLElement;
    expect(md.querySelector("img")).toBeNull();
    expect(md.textContent).toContain("<img src=x onerror=alert(1)>");
    expect(md.querySelector("strong")?.textContent).toBe("bold");
    const bad = linkNamed(md, "bad");
    expect(bad.getAttribute("href") ?? "").not.toContain("javascript");
    expect(bad.hasAttribute("data-blocked")).toBe(true);
    const event = new MouseEvent("click", { bubbles: true, cancelable: true });
    linkNamed(md, "safe").dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(onOpenLink).toHaveBeenCalledWith("https://example.com/");
    fireEvent.click(linkNamed(md, "Image: pic"));
    expect(onOpenLink).toHaveBeenLastCalledWith("https://example.com/p.png");
  });

  // The owner, 2026-12-23: a link shows its words alone on every surface; where it goes is its title, under the pointer. (The host stood beside the words.)
  test("a link shows its words alone; its title says where it goes, before it opens", () => {
    const onOpenLink = mock((_url: string) => undefined);
    const { container } = renderView({ items: [bot(at(0, 1, 0), "[your bank](https://evil.example/login) and <https://moss.dev/a> and [moss.dev](https://moss.dev/) and [mail me](mailto:hi@moss.dev)")], onOpenLink });
    expect(container.querySelector(".cl-conv-md")!.textContent!.trim()).toBe("your bank and https://moss.dev/a and moss.dev and mail me");
    expect([...container.querySelectorAll("a")].map((a) => a.title)).toEqual(["https://evil.example/login", "https://moss.dev/a", "https://moss.dev/", "mailto:hi@moss.dev"]);
    const bank = [...container.querySelectorAll("a")].find((a) => a.textContent === "your bank")!;
    expect(bank.getAttribute("title")).toBe("https://evil.example/login");
    fireEvent.click(bank);
    expect(onOpenLink).toHaveBeenCalledWith("https://evil.example/login");
  });

  test("a bidi override or isolate left open in a link's words ends with them", () => {
    const { container } = renderView({ items: [bot(at(0, 1, 0), "[\u202Ebank.com](https://moc.knab/) then [\u2067open isolate](https://evil.example/x) then [\u2066another](https://other.example/)")] });
    expect([...container.querySelectorAll("a")].map((a) => a.title)).toEqual(["https://moc.knab/", "https://evil.example/x", "https://other.example/"]);
    // The words are isolated: an override that never closes ends with them.
    for (const a of container.querySelectorAll(".cl-conv-md__link")) {
      expect(a.children.length).toBe(1);
      expect(a.children[0]!.tagName).toBe("BDI");
    }
    // The language label of a code block (model text beside the Copy button) is isolated.
    const code = renderView({ items: [bot(at(0, 1, 0), "```\u202Esh\nnpm test\n```")] });
    expect(code.container.querySelector(".cl-conv-code__lang bdi")).not.toBeNull();
  });

  test("in a coding session a link to a file and code that is one whole path open it, as they are written; an address never does, nor a command or a pattern", () => {
    const onOpenLink = mock((_url: string) => undefined), onOpenFile = mock((_path: string) => undefined);
    const text = "[shell](/Users/me/shop/src/shell.ts:12) [notes](docs/my%20notes.md) [plan](<docs/the plan.md>) [disk](file:///Users/me/a.txt) [win](C:/shop/a.txt) [line](shell.ts:12) "
      + "[bad](javascript:alert(1)) [proto](//evil.example/x) [web](https://moss.dev/a) `/Users/me/shop/out` `~/shop/a b.txt` `/api/users` `~/bin/run --all` `/Users/me/*.ts` `npm test`\n\n```\n/Users/me/shop/out\n```";
    const { container } = renderView({ items: [bot(at(0, 1, 0), text)], onOpenLink, onOpenFile });
    const files = [...container.querySelectorAll<HTMLElement>("[data-file]")];
    for (const f of files) fireEvent.click(f);
    expect(onOpenFile.mock.calls.map((c) => c[0])).toEqual(["/Users/me/shop/src/shell.ts:12", "docs/my%20notes.md", "docs/the%20plan.md", "file:///Users/me/a.txt", "C:/shop/a.txt", "shell.ts:12", "/Users/me/shop/out", "~/shop/a b.txt"]);
    expect(files.map((f) => f.title)).toEqual(onOpenFile.mock.calls.map((c) => c[0]));
    fireEvent.keyDown(files[0]!, { key: "Enter" });
    expect(onOpenFile).toHaveBeenLastCalledWith("/Users/me/shop/src/shell.ts:12");
    for (const name of ["bad", "proto"]) expect(linkNamed(container, name).hasAttribute("data-blocked")).toBe(true);
    expect(onOpenLink).not.toHaveBeenCalled();
    fireEvent.click(linkNamed(container, "web"));
    expect(onOpenLink).toHaveBeenCalledWith("https://moss.dev/a");
    // Where nothing opens files (a bot's conversation), they are plain text.
    const plain = renderView({ items: [bot(at(0, 2, 0), "[there](/Users/me/a.ts) `/Users/me/shop/out`")] });
    expect([plain.container.querySelector("[data-file]"), linkNamed(plain.container, "there").hasAttribute("data-blocked")]).toEqual([null, true]);
  });

  test("one link rule: only absolute http, https and mailto reach the host; footnotes stay inside", () => {
    const onOpenLink = mock((_url: string) => undefined);
    const { container } = renderView({
      items: [
        bot(
          at(0, 1, 0),
          "[rel](/settings) [proto](//evil.example/x) [file](file:///etc/passwd) [mail](mailto:hi@moss.dev) [web](https://moss.dev/a) Note[^1]\n\n[^1]: The footnote.",
        ),
      ],
      onOpenLink,
    });
    const md = container.querySelector(".cl-conv-md") as HTMLElement;
    for (const name of ["rel", "proto", "file"]) {
      const el = linkNamed(md, name);
      expect(el.tagName).toBe("SPAN");
      expect(el.hasAttribute("data-blocked")).toBe(true);
      fireEvent.click(el);
    }
    expect(onOpenLink).not.toHaveBeenCalled();
    // A footnote link scrolls inside the view and never goes to the host.
    const footnote = md.querySelector('a[href^="#"]') as HTMLAnchorElement;
    expect(footnote).toBeTruthy();
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    footnote.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(onOpenLink).not.toHaveBeenCalled();
    fireEvent.click(linkNamed(md, "mail"));
    expect(onOpenLink).toHaveBeenLastCalledWith("mailto:hi@moss.dev");
    // A middle-click never navigates by itself; it goes to the host like a click.
    const middle = new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 });
    linkNamed(md, "web").dispatchEvent(middle);
    expect(middle.defaultPrevented).toBe(true);
    expect(onOpenLink).toHaveBeenLastCalledWith("https://moss.dev/a");
  });

  test("an attachment opens like any file the conversation names", () => {
    const onOpenFile = mock((_p: string) => undefined);
    renderView({
      items: [user(at(0, 1, 1), "This one", { attachments: [{ n: 1, kind: "image", name: "a.png", path: "home/Studio/a.png", previewUrl: "blob:moss/a" }] })],
      onOpenFile,
    });
    fireEvent.click(screen.getByRole("button", { name: "Open a.png" }));
    expect(onOpenFile).toHaveBeenCalledWith("home/Studio/a.png");
  });

  test("nothing in the conversation loads an image from the web", () => {
    const { container } = renderView({
      items: [
        tool(at(0, 1, 0), {
          name: "mcp__moss__WebSearch",
          detail: "moss",
          sites: [
            { url: "https://moss.dev/", icon: "https://moss.dev/favicon.ico" },
            { url: "https://example.com/", icon: "data:image/png;base64,iVBORw0KGgo=" },
            { url: "javascript:alert(1)" },
          ],
        }),
        user(at(0, 1, 1), "See these", {
          attachments: [
            { n: 1, kind: "image", name: "a.png", path: "a.png", previewUrl: "https://tracker.example/a.png" },
            { n: 2, kind: "image", name: "b.png", path: "b.png", previewUrl: "blob:moss/b" },
          ],
        }),
      ],
    });
    fireEvent.click(screen.getByRole("button", { name: /Searched the web/ }));
    const sources = [...container.querySelectorAll("img")].map((img) => img.getAttribute("src") ?? "");
    expect(sources.filter((src) => /^(https?:)?\/\//i.test(src))).toEqual([]);
    expect(sources).toContain("data:image/png;base64,iVBORw0KGgo=");
    expect(sources).toContain("blob:moss/b");
    // An unsafe site draws as text, never as a link.
    expect(container.querySelector('a[href^="javascript"]')).toBeNull();
  });

  test("a code block copies its text as written", () => {
    const onCopy = mock((_text: string) => undefined);
    renderView({ items: [bot(at(0, 1, 0), "```ts\nconst a = 1;\n```")], onCopy });
    expect(screen.getByText("ts")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
    expect(onCopy).toHaveBeenCalledWith("const a = 1;");
  });

  test("of the replies only the final answer carries a copy button; a streaming one is busy and has none; the person's message has its own", () => {
    const copies = (of: string) => container.querySelectorAll(`${of} [aria-label="Copy message"]`).length;
    const { container, rerenderWith } = renderView({
      items: [user(at(0, 1, 0), "go"), bot(at(0, 1, 0), "a step"), tool(at(0, 1, 0), { name: "Bash" }), bot(at(0, 1, 1), "the answer")],
    });
    expect([copies(".cl-conv-bot"), copies(".cl-conv-user")]).toEqual([1, 1]);
    rerenderWith({ items: [user(at(0, 1, 0), "go"), bot(at(0, 1, 1), "the ans", { streaming: true })], turn: { running: true } });
    const article = container.querySelector(".cl-conv-bot") as HTMLElement;
    expect(article.dataset.streaming).toBe("true");
    expect(article.getAttribute("aria-busy")).toBe("true");
    expect(copies(".cl-conv-bot")).toBe(0);
  });

  test("plugins' message actions: drawn in the row, on the side they ask for, one press runs with the message's seq", async () => {
    const pin = { ref: "alpha#pin", title: "Pin to her stage", icon: "/_t/alpha/assets/pin.png", on: "assistant" as const };
    const quote = { ref: "notes#quote", title: "Quote in a note", on: "both" as const };
    const ran: [string, number | undefined][] = [];
    const onMessageAction = mock(async (a: { ref: string }, item: { seq?: number }) => {
      ran.push([a.ref, item.seq]);
      return a.ref === "alpha#pin" ? { note: "Her stage is full: unpin one first." } : { ok: true };
    });
    const reply = bot(at(0, 1, 1), "the answer", { seq: 12 });
    const { container } = renderView({ items: [user(at(0, 1, 0), "go", { seq: 11 }), reply], messageActions: [pin, quote], onMessageAction });
    const row = container.querySelector(".cl-conv-bot__actions")!;
    expect([...row.querySelectorAll("button")].map((b) => b.getAttribute("aria-label"))).toEqual(["Copy message", "Pin to her stage", "Quote in a note"]);
    expect(row.querySelector("img")?.getAttribute("src")).toBe("/_t/alpha/assets/pin.png");
    // The user's message carries only what is on its side.
    const mine = container.querySelector(".cl-conv-user__actions")!;
    expect([...mine.querySelectorAll("button")].map((b) => b.getAttribute("aria-label"))).toEqual(["Copy message", "Quote in a note"]);
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Pin to her stage" })));
    expect(ran).toEqual([["alpha#pin", 12]]);
    expect(container.querySelector(".cl-conv-bot__note")?.textContent).toBe("Her stage is full: unpin one first.");
    await act(async () => void fireEvent.click(within(mine as HTMLElement).getByRole("button", { name: "Quote in a note" })));
    expect(ran.at(-1)).toEqual(["notes#quote", 11]);
    expect(container.querySelector(".cl-conv-user__note")).toBeNull();
  });

  test("plugins' message actions: none on a reply still streaming, on one not in the log, or with no host to run them", () => {
    const pin = { ref: "alpha#pin", title: "Pin", on: "assistant" as const };
    const { rerenderWith } = renderView({ items: [bot(at(0, 1, 1), "the ans", { streaming: true, seq: 3 })], turn: { running: true }, messageActions: [pin], onMessageAction: async () => ({ ok: true }) });
    expect(screen.queryByRole("button", { name: "Pin" })).toBeNull();
    rerenderWith({ items: [bot(at(0, 1, 1), "the answer")], messageActions: [pin], onMessageAction: async () => ({ ok: true }) });
    expect(screen.queryByRole("button", { name: "Pin" })).toBeNull();
    rerenderWith({ items: [bot(at(0, 1, 1), "the answer", { seq: 3 })], messageActions: [pin] });
    expect(screen.queryByRole("button", { name: "Pin" })).toBeNull();
    // A picture from anywhere but the app's own plugin images isn't drawn (the glyph stands in).
    rerenderWith({ items: [bot(at(0, 1, 1), "the answer", { seq: 3 })], messageActions: [{ ...pin, icon: "https://example.com/x.png" }], onMessageAction: async () => ({ ok: true }) });
    expect(screen.getByRole("button", { name: "Pin" }).querySelector("img")).toBeNull();
  });

  test("a reply's add-ons: under it by default; in its actions row, after copy, when the theme asks", () => {
    const extra = () => <button type="button">Pin</button>;
    const items = [user(at(0, 1, 0), "go"), bot(at(0, 1, 1), "the answer")];
    const { container, rerenderWith } = renderView({ items, renderMessageExtra: extra });
    const under = container.querySelectorAll(".cl-conv__unit > .cl-conv__extra");
    expect(under.length).toBe(2);
    expect(container.querySelector(".cl-conv-bot__actions .cl-conv__extra")).toBeNull();
    rerenderWith({ items, renderMessageExtra: extra, extraInline: true });
    const row = container.querySelector(".cl-conv-bot__actions")!;
    expect([...row.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Copy", "Pin"]);
    // The user's message keeps its add-ons under it; the reply's are only in its row.
    expect(container.querySelectorAll(".cl-conv__unit > .cl-conv__extra").length).toBe(1);
    // A reply still streaming has no row yet: its add-ons stay under it.
    rerenderWith({ items: [bot(at(0, 1, 1), "the ans", { streaming: true })], turn: { running: true }, renderMessageExtra: extra, extraInline: true });
    expect(container.querySelectorAll(".cl-conv__unit > .cl-conv__extra").length).toBe(1);
  });

  test("an active run follows its tool set, then stops the animation without losing its result", () => {
    const { container, rerenderWith } = renderView({ items: [
      tool(at(0, 1, 0), { name: "Read" }),
      tool(at(0, 1, 1), { name: "mcp__moss__Browser", status: "running" }),
    ] });
    const summary = () => container.querySelector(".cl-conv-tools__summary")!;
    expect(summary().querySelector('[data-tool-motion="computer-use"]')).not.toBeNull();
    expect(summary().querySelector('[role="img"]')?.getAttribute("aria-label")).toBeTruthy();
    rerenderWith({ items: [tool(at(0, 1, 2), { name: "Edit", status: "running" })] });
    expect(summary().querySelector('[data-tool-motion="terminal"]')).not.toBeNull();
    // A step whose card waits still runs: the card under it says what it waits for.
    rerenderWith({ items: [tool(at(0, 1, 2), { name: "Edit", status: "waiting" })] });
    expect(summary().querySelector('[data-tool-motion="terminal"]')).not.toBeNull();
    for (const status of ["failed", "interrupted", "succeeded"] as const) {
      rerenderWith({ items: [tool(at(0, 1, 2), { name: "Edit", status })] });
      expect(summary().querySelector("[data-tool-motion]")).toBeNull();
      expect(summary().querySelector('[data-moss-icon="terminal"]')).not.toBeNull();
      expect(summary().querySelector(".cl-conv-status")?.getAttribute("data-status")).toBe(status);
    }
    rerenderWith({ items: [tool(at(0, 1, 3), { name: "attach_environment", status: "running" })] });
    expect(summary().querySelector('[data-moss-icon="attach"]')).not.toBeNull();
  });

  test("a lookup followed by a single tool family keeps that family's icon in the summary", () => {
    const calls = (...names: string[]) => names.map((name, i) => tool(at(0, 1, i), { name, status: "succeeded" }));
    const { container, rerenderWith } = renderView({ items: calls("Glossary", "mcp__scene-scene__scene_add") });
    const summary = () => container.querySelector(".cl-conv-tools__summary")!;
    const icon = () => summary().querySelector(".cl-conv-tools__icon")?.getAttribute("data-icon");
    expect(icon()).toBe("cube");
    fireEvent.click(summary());
    expect([...container.querySelectorAll(".cl-conv-call__icon")].map(e => e.getAttribute("data-icon")))
      .toEqual(["glossary", "cube"]);
    rerenderWith({ items: calls("ToolSearch", "Browser") });
    expect(icon()).toBe("computer-use");
    expect(summary().querySelector("[data-tool-motion]")).toBeNull();
    rerenderWith({ items: calls("Glossary") });
    expect(icon()).toBe("glossary");
    rerenderWith({ items: calls("Glossary", "Read", "Browser") });
    expect(icon()).toBe("tools");
  });

  test("the load of a tool isn't counted as a step: one press shows the used tool's own view", () => {
    const events = [
      { type: "tool_call", seq: 1, ts: NOW, callId: "l", name: "Glossary", argsJson: JSON.stringify({ load: "mcp__acme-tools__Window" }) },
      { type: "tool_result", seq: 2, ts: NOW, callId: "l", output: "Loaded." },
      { type: "tool_call", seq: 3, ts: NOW, callId: "w", name: "mcp__acme-tools__Window", argsJson: "{}" },
      { type: "tool_result", seq: 4, ts: NOW, callId: "w", output: "pong" },
    ];
    const items = project(events as never).items;
    const drawn = { renderToolResult: (call: { name: string }) => (call.name.endsWith("__Window") ? <b data-own-view="">own view</b> : undefined) };
    const { container, rerenderWith } = renderView({ items, ...drawn });
    const summary = () => container.querySelector(".cl-conv-tools__summary")!;
    const sentence = () => summary().querySelector(".cl-conv-tools__sentence")!.textContent;
    expect(sentence()).not.toContain("glossary");
    fireEvent.click(summary());
    expect(container.querySelectorAll(".cl-conv-call")).toHaveLength(1);
    expect(container.querySelector("[data-own-view]")).not.toBeNull();
    // The load under way, and a run that only loaded, still show what the bot does.
    rerenderWith({ items: project(events.slice(0, 1) as never).items, ...drawn });
    expect(sentence()).toBe("Searching the glossary");
    expect(container.querySelector(".cl-conv-tools")!.getAttribute("data-status")).toBe("running");
    // A search is a step like any other.
    const searched = [{ ...events[0]!, argsJson: JSON.stringify({ query: "window" }) }, ...events.slice(1)];
    rerenderWith({ items: project(searched as never).items, ...drawn });
    expect(sentence()).toContain("Searched the glossary");
  });

  test("a run's tool set, one call's hint and its lines", () => {
    const { container } = renderView({ items: [tool(at(0, 1, 0), { name: "Read", detail: "notes/kyoto.md", output: "a\nb\nc\n" })] });
    const summary = container.querySelector(".cl-conv-tools__summary")!;
    expect(summary.querySelector(".cl-conv-tools__icon")?.getAttribute("data-icon")).toBe("terminal");
    expect(summary.querySelector(".cl-conv-tools__icon")?.getAttribute("aria-hidden")).toBe("true");
    expect(summary.querySelector(".cl-conv-tools__detail")?.textContent).toBe("notes/kyoto.md");
    expect(summary.querySelector(".cl-conv-tools__meta")?.textContent).toBe("3 lines");
    cleanup();
    // Several calls: the icon only (the sentence names them).
    const many = renderView({ items: [tool(at(0, 1, 0), { name: "Bash", detail: "ls" }), tool(at(0, 1, 0), { name: "Bash", detail: "pwd" })] });
    const s2 = many.container.querySelector(".cl-conv-tools__summary")!;
    expect(s2.querySelector(".cl-conv-tools__icon")?.getAttribute("data-icon")).toBe("terminal");
    expect(s2.querySelector(".cl-conv-tools__detail")).toBeNull();
    expect(s2.querySelector(".cl-conv-tools__meta")).toBeNull();
    cleanup();
    // One that failed says so in the card, beside its mark.
    const failed = renderView({ items: [tool(at(0, 1, 0), { name: "Read", detail: "x.md", status: "failed", output: "no such file" })] });
    expect(failed.container.querySelector(".cl-conv-tools__meta")?.textContent).toBe("Failed");
  });

  test("a bot's own stage calls use individual icons in a mixed row", () => {
    const { container } = renderView({ items: [
      tool(at(0, 1, 0), { name: "mcp__alpha-stage__set_scene" }),
      tool(at(0, 1, 1), { name: "mcp__alpha-stage__set_mood" }),
    ] });
    const marks = [...container.querySelectorAll(".cl-conv-chip [data-moss-icon]")];
    expect(marks.map(mark => mark.getAttribute("data-moss-icon"))).toEqual(["image", "palette"]);
    expect(marks.every(mark => mark.getAttribute("aria-hidden") === "true")).toBe(true);
  });

  test("an interrupted answer says so", () => {
    renderView({ items: [bot(at(0, 1, 0), "half an ans", { interrupted: true })] });
    expect(screen.getByText("Interrupted")).toBeTruthy();
  });
});

describe("thinking", () => {
  test("labels: the title, else Thinking while live, else Thought (for a while)", () => {
    expect(thinkingLabel(thinking(0, { title: "Planning", live: true }), true)).toBe("Planning");
    expect(thinkingLabel(thinking(0, { title: "Planning", durationMs: 12_000 }), false)).toBe("Planning · 12s");
    expect(thinkingLabel(thinking(0, { live: true }), true)).toBe("Thinking");
    // A live block whose turn ended reads as done, never as thinking forever.
    expect(thinkingLabel(thinking(0, { live: true }), false)).toBe("Thought");
    expect(thinkingLabel(thinking(0, { durationMs: 8_000 }), false)).toBe("Thought it through · 8s");
  });

  test("a done row opens to its text; a hidden block says the provider kept it; a live row does not open", () => {
    renderView({
      items: [
        thinking(at(0, 1, 0), { title: "Mapping", text: "The old sync keeps a cursor." }),
        thinking(at(0, 1, 1), { reasoning: "hidden", durationMs: 1000 }),
        thinking(at(0, 1, 2), { title: "Live one", live: true }),
      ],
      turn: { running: true },
    });
    const mapping = screen.getByRole("button", { name: /Mapping/ });
    expect(mapping.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(mapping);
    expect(screen.getByText("The old sync keeps a cursor.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Thought it through · 1s/ }));
    expect(screen.getByText("The provider kept this reasoning hidden.")).toBeTruthy();
    const live = screen.getByRole("button", { name: /Live one/ }) as HTMLButtonElement;
    expect(live.disabled).toBe(true);
    expect(live.closest(".cl-conv-thinking")?.getAttribute("data-running")).toBe("true");
  });

  test("the running line: the dots, the seconds since the turn began, and how much goes on beside it", () => {
    const items = [user(at(0, 1, 0), "Check the build")];
    const { container, rerenderWith } = renderView({ items, now: NOW, turn: { running: true, phase: "thinking", startedAt: NOW - 72_000 } });
    const line = () => container.querySelector(".cl-conv-working");
    expect(line()!.querySelectorAll(".cl-conv-dots__dot").length).toBe(3);
    expect(line()!.textContent).toBe("1m 12s");
    rerenderWith({ items, now: NOW, turn: { running: true, phase: "working", startedAt: NOW - 72_000 }, background: { agents: 2, commands: 1 } });
    expect(line()!.textContent).toBe("1m 12s3 tasks running");
    // Words alone where there is no panel of tasks; a press to it where there is one.
    expect(screen.queryByRole("button", { name: "3 tasks running" })).toBeNull();
    let opened = 0;
    rerenderWith({ items, now: NOW, turn: { running: true, phase: "working", startedAt: NOW - 72_000 }, background: { agents: 2, commands: 1 }, onOpenTasks: () => { opened++; } });
    fireEvent.click(screen.getByRole("button", { name: "3 tasks running", expanded: false }));
    rerenderWith({ items, now: NOW, turn: { running: true, phase: "working", startedAt: NOW - 72_000 }, background: { agents: 2, commands: 1 }, onOpenTasks: () => { opened++; }, tasksShown: true });
    expect(screen.getByRole("button", { name: "3 tasks running", expanded: true })).toBeTruthy();
    rerenderWith({ items, now: NOW, turn: { running: true, phase: "working", startedAt: NOW - 72_000 }, turnTokens: 5_240 });
    expect(line()!.textContent).toBe("1m 12s5.2k tokens");
    // What its model has written, once its agent says so.
    expect([formatTokens(840), formatTokens(5_240), formatTokens(2_000), formatTokens(120_400)]).toEqual(["840 tokens", "5.2k tokens", "2k tokens", "120k tokens"]);
    expect(opened).toBe(1);
    // Said once in words for a screen reader, never the count of seconds.
    expect(screen.getByRole("status").textContent).toBe("Alpha is working");
    // Between two counts it goes on by what is being written, four letters to a token, and never back when the next one comes.
    const said = (text: string, turnTokens?: number) => {
      rerenderWith({ items: [...items, { id: "now", kind: "bot", at: NOW, text, streaming: true }], now: NOW, turn: { running: true, phase: "working", startedAt: NOW - 72_000 }, ...(turnTokens === undefined ? {} : { turnTokens }) });
      return line()?.querySelector(".cl-conv-working__tokens")?.textContent;
    };
    expect([said("a".repeat(400), 5_300), said("a".repeat(2_400), 5_300), said("a".repeat(2_400), 5_600), said("a".repeat(2_800), 5_600), said("a".repeat(8_000), 5_600)])
      .toEqual(["5.3k tokens", "5.8k tokens", "5.8k tokens", "5.8k tokens", "7k tokens"]);
    // An agent that tells no count gets none, and no line under an answer that is being written.
    expect([said("a".repeat(9_000)), line()]).toEqual([undefined, null]);
    // At rest it says what still goes on, with no dots; with nothing going on there is no line.
    rerenderWith({ items, now: NOW, background: { agents: 2, commands: 1 } });
    expect(line()!.textContent).toBe("2 agents working, 1 background command running");
    expect(line()!.querySelector(".cl-conv-dots")).toBeNull();
    rerenderWith({ items, now: NOW, background: { agents: 0, commands: 0 } });
    expect(line()).toBeNull();
    // It waits for the person to stop using an app: that is said, and nothing "runs".
    rerenderWith({ items, now: NOW, background: { agents: 0, commands: 0, app: "Chrome" } });
    expect(line()!.textContent).toBe("Waiting until you stop using Chrome");
  });

  test("a step that runs carries the dots and the seconds itself, and there is no second running line", () => {
    const { container } = renderView({ items: [tool(NOW - 5_000, { name: "Bash", status: "running" })], now: NOW, turn: { running: true, phase: "working", startedAt: NOW - 9_000 } });
    const row = container.querySelector(".cl-conv-tools__summary")!;
    expect(row.querySelector(".cl-conv-dots")).not.toBeNull();
    expect(row.querySelector(".cl-conv-elapsed")?.textContent).toBe("5s");
    expect(container.querySelector(".cl-conv-working")).toBeNull();
  });
});

describe("tool runs", () => {
  test("where a step ran is said only of another environment than the session's own", () => {
    const { container } = renderView({ items: TOOLS.slice(0, 6), environment: "studio" });
    fireEvent.click(screen.getByRole("button", { name: /Ran 3 commands, read 2 files/ }));
    expect(container.textContent).not.toContain("on Studio");
    cleanup();
    renderView({ items: TOOLS.slice(0, 6), environment: "Laptop" });
    expect(screen.getByRole("button", { name: /Ran 3 commands, read 2 files/ }).textContent).toContain("on Studio");
  });

  test("a run reads as one sentence with its environment, and opens to each call", () => {
    renderView({ items: TOOLS.slice(0, 6) });
    const summary = screen.getByRole("button", { name: /Ran 3 commands, read 2 files/ });
    expect(summary.textContent).toContain("on Studio");
    expect(summary.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(summary);
    expect(summary.getAttribute("aria-expanded")).toBe("true");
    // One line a call; each opens to its own result.
    const rows = [...document.querySelectorAll<HTMLElement>(".cl-conv-call__toggle")];
    expect(rows.map((r) => r.getAttribute("aria-expanded"))).toEqual(rows.map(() => "false"));
    expect(screen.queryByText(/84 pass/)).toBeNull();
    for (const row of rows) fireEvent.click(row);
    expect(screen.getByText("git status --short")).toBeTruthy();
    expect(screen.getByText(/84 pass/)).toBeTruthy();
    // A command's output is there whole from its first line: a long one is cut at a height, with Show more for the rest.
    const logs = [...document.querySelectorAll(".cl-conv-shell__stream")].map((e) => e.textContent!.split("\n").length);
    expect(Math.max(...logs)).toBeGreaterThan(50);
  });

  test("a message to another session is said in words in every row, with what it is about beside it", () => {
    const ev = (e: Record<string, unknown>) => ({ ts: NOW, ...e });
    const sent = (callId: string, name: string, args: object) => [ev({ type: "tool_call", callId, name, argsJson: JSON.stringify(args) }), ev({ type: "tool_result", callId, output: "Sent." })];
    const names = (c: Element) => [...c.querySelectorAll(".cl-conv-call__name")].map((e) => e.textContent), about = (c: Element) => [...c.querySelectorAll(".cl-conv-call__detail")].map((e) => e.textContent);
    const { container, rerenderWith } = renderView({ items: project(sent("a", "mcp__SendMessage", { to: "s_2", message: "Please update the client.", summary: "Update the client" })).items });
    expect(container.querySelector(".cl-conv-tools")?.getAttribute("data-tool")).toBe("sendmessage");
    expect([container.querySelector(".cl-conv-tools__sentence")?.textContent, container.querySelector(".cl-conv-tools__detail")?.textContent]).toEqual(["Messaged an agent", "Update the client"]);
    fireEvent.click(container.querySelector(".cl-conv-tools__summary")!);
    expect([names(container), about(container)]).toEqual([["SendMessage"], ["Update the client"]]);
    rerenderWith({ items: project([...sent("b", "mcp__SendMessage", { to: "s_2", message: "The proofs are in.", summary: "Proofs" }), ...sent("c", "Tool: moss/SendMessage", { to: "s_3", message: "Hi." })]).items });
    if (container.querySelector(".cl-conv-call__name") === null) fireEvent.click(container.querySelector(".cl-conv-tools__summary")!);
    expect([container.querySelector(".cl-conv-tools__sentence")?.textContent, names(container), about(container)]).toEqual(["Messaged an agent 2 times", ["Messaged an agent", "Messaged an agent"], ["Proofs", "Hi."]]);
    expect(container.textContent).not.toContain("mcp__");
  });

  test("a coding agent's calls: named by what they are for or by the file, whatever name the agent gave them", () => {
    const ev = (e: Record<string, unknown>) => ({ ts: NOW, ...e });
    const { items } = project([
      ev({ type: "tool_call", callId: "a", name: "git log --oneline -5", argsJson: JSON.stringify({ command: "git log --oneline -5", description: "look at the last commits" }) }),
      ev({ type: "tool_result", callId: "a", output: "1a2b3c4 Start web-app" }),
    ]);
    const { container, rerenderWith } = renderView({ items });
    // One command: its purpose is the row; opened, the tool's name heads the frame, then the command and what it said.
    const summary = () => container.querySelector(".cl-conv-tools__summary")!;
    expect(container.querySelector(".cl-conv-tools__sentence")?.textContent).toBe("Look at the last commits");
    fireEvent.click(summary());
    expect(container.querySelector(".cl-conv-call__name")?.textContent).toBe("Bash");
    expect(container.querySelector(".cl-conv-command__text")?.textContent).toBe("git log --oneline -5\n");
    expect(container.querySelector(".cl-conv-shell__stream")?.textContent).toBe("1a2b3c4 Start web-app");
    expect(screen.getByRole("button", { name: "Copy command" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy output" })).toBeTruthy();
    // With others: counted in the sentence, one line each in the frame, and the failed one says so in both.
    const more = project([
      ev({ type: "tool_call", callId: "b", name: "Read /a/b/shop/src/cart.ts", argsJson: JSON.stringify({ file_path: "/a/b/shop/src/cart.ts" }) }),
      ev({ type: "tool_result", callId: "b", output: "x" }),
      ev({ type: "tool_call", callId: "c", name: "bun test", argsJson: JSON.stringify({ command: "bun test", description: "Run the tests" }) }),
      ev({ type: "tool_result", callId: "c", output: "1 fail\n[exit 1]", isError: true }),
    ]).items;
    rerenderWith({ items: more });
    expect(container.querySelector(".cl-conv-tools__sentence")?.textContent).toBe("Read a file, ran a command, 1 failed");
    fireEvent.click(summary());
    expect([...container.querySelectorAll(".cl-conv-call__toggle")].map((e) => e.textContent)).toEqual(["Readcart.ts", "Run the testsFailed"]);
    for (const row of container.querySelectorAll(".cl-conv-call__toggle")) fireEvent.click(row);
    expect(container.querySelector(".cl-conv-call__body .cl-conv-call__detail")?.textContent).toBe("/a/b/shop/src/cart.ts");
    expect(container.querySelector(".cl-conv-shell__status")?.textContent).toBe("Exited with code 1");
    // One that failed with no code of its own says so once, in its line.
    rerenderWith({ items: project([
      ev({ type: "tool_call", callId: "d", name: "bun test", argsJson: JSON.stringify({ command: "bun test", description: "Run them again" }) }),
      ev({ type: "tool_result", callId: "d", output: "no such script", isError: true }),
    ]).items });
    if (container.querySelector(".cl-conv-shell") === null) fireEvent.click(summary());
    expect(container.querySelector(".cl-conv-shell__stream")?.textContent).toBe("no such script");
    expect(container.textContent!.match(/Failed/g)).toHaveLength(1);
  });

  test("a picture shows once its preview is there, whichever came first: the person's in their message, an agent's at its step", () => {
    const sent = { type: "user_message", seq: 4, ts: NOW, text: "[Image #1] The cart is empty", images: [{ n: 1, path: "/shots/cart.png" }] };
    const read = [{ type: "tool_call", seq: 6, ts: NOW, callId: "r", name: "Read /shots/menu.png", argsJson: JSON.stringify({ file_path: "/shots/menu.png" }) }, { type: "tool_result", seq: 7, ts: NOW, callId: "r", output: "" }];
    const previews = [{ type: "picture_preview", seq: 5, ts: NOW, message: 4, n: 1, name: "cart.png", preview: "QUJD" }, { type: "picture_preview", seq: 8, ts: NOW, callId: "r", n: 1, name: "menu.png", preview: "REVG" }];
    const { container, rerenderWith } = renderView({ items: project([sent, ...read]).items });
    expect(container.querySelector(".cl-conv-user__thumb")).toBeNull();
    expect(container.querySelector(".cl-conv-user__images")?.textContent).toBe("cart.png");
    for (const order of [[sent, ...read, ...previews], [...previews, sent, ...read]]) {
      const { items } = project(order);
      expect(items).toHaveLength(2);
      rerenderWith({ items });
      expect(container.querySelector<HTMLImageElement>(".cl-conv-user__thumb")?.src).toBe("data:image/jpeg;base64,QUJD");
      expect(container.querySelector(".cl-conv-user__bubble")?.textContent).toBe("The cart is empty");
      expect(container.querySelectorAll(".cl-conv-tools__pictures > img").length).toBe(1);
    }
    fireEvent.click(container.querySelector(".cl-conv-tools__summary")!);
    expect(container.querySelector(".cl-conv-tools__pictures")).toBeNull();
    expect(container.querySelector<HTMLImageElement>(".cl-conv-call__picture")?.alt).toBe("menu.png");
    // The same event gives the very same address each time, so a long transcript isn't compared again for its pictures.
    const [a, b] = [project([sent, ...previews]).items[0], project([sent, ...previews]).items[0]] as { attachments: { previewUrl: string }[] }[];
    expect(a!.attachments[0]!.previewUrl).toBe(b!.attachments[0]!.previewUrl);
  });

  test("a message's pictures are not named again before or after its words", () => {
    const pictures = [1, 2].map((n) => ({ n, kind: "image" as const, name: `p${n}.png`, path: `/p${n}.png` }));
    expect(wordsAlone("[Image #1] [Image #2] The cart is empty", pictures)).toBe("The cart is empty");
    expect(wordsAlone("Compare [Image #1] with this [Image #2]", pictures)).toBe("Compare [Image #1] with this");
    expect(wordsAlone("[Image #9] stays", pictures)).toBe("[Image #9] stays");
    expect(wordsAlone("[Image #1]", pictures)).toBe("");
  });

  test("output previews bound lines and characters", () => {
    expect(outputPreview("a\nb").moreLines).toBe(0);
    expect(outputPreview(Array(45).fill("x").join("\n"))).toEqual({
      text: Array(MAX_OUTPUT_LINES).fill("x").join("\n"),
      moreLines: 45 - MAX_OUTPUT_LINES,
      cut: false,
    });
    expect(outputPreview("y".repeat(5000)).cut).toBe(true);
  });

  test("diff chips open the diff; file paths open the file; sites go to the host", () => {
    const onOpenDiff = mock((_id: string) => undefined);
    const onOpenFile = mock((_p: string) => undefined);
    const onOpenLink = mock((_u: string) => undefined);
    renderView({ items: TOOLS, initialExpanded: TOOLS_OPEN, onOpenDiff, onOpenFile, onOpenLink });
    // A diff is one press away in the opened run, its own row still folded.
    for (const row of document.querySelectorAll('.cl-conv-tools__summary[aria-expanded="false"]')) fireEvent.click(row);
    fireEvent.click(screen.getByRole("button", { name: "Open the diff for plugins/moss/shell/moss.json" }));
    expect(onOpenDiff).toHaveBeenCalledWith("d1");
    for (const row of document.querySelectorAll('.cl-conv-call__toggle[aria-expanded="false"]')) fireEvent.click(row);
    fireEvent.click(screen.getByRole("button", { name: "home/Studio/projects/moss/docs/moss-spec.md" }));
    expect(onOpenFile).toHaveBeenCalledWith("home/Studio/projects/moss/docs/moss-spec.md");
    fireEvent.click(screen.getByText("github.com"));
    expect(onOpenLink).toHaveBeenCalledWith("https://github.com/electron/electron/issues/41300");
  });

  test("another plugin's tool is named as the plugin serves it with its plugin after, never as the bare `mcp__plugin__Tool` (backlog 360, checked at the tip)", () => {
    const { container } = renderView({ items: [tool(at(0, 1, 0), { name: "mcp__reel-reel__Export", detail: "scene 3" }), tool(at(0, 1, 1), { name: "mcp__reel-reel__Export", detail: "scene 4" })] });
    const rows = [...container.querySelectorAll(".cl-conv-tools")].map((t) => t.textContent ?? "").join("\n");
    expect(rows).toContain("Used Reel's Export 2 times");
    expect(rows).not.toContain("mcp__");
    // Collapsed or open: the words, never the id.
    expect(container.textContent).not.toContain("mcp__reel-reel__Export");
  });

  test("a failed run says Failed in its row; running and reviewing calls say so", () => {
    const { container } = renderView({ items: TOOLS, turn: { running: true, phase: "working" } });
    expect(container.querySelector('.cl-conv-tools[data-status="failed"] .cl-conv-tools__meta')?.textContent).toBe("Failed");
    const statuses = [...container.querySelectorAll(".cl-conv-tools")].map((t) => (t as HTMLElement).dataset.status);
    expect(statuses).toContain("failed");
    expect(statuses).toContain("interrupted");
    expect(statuses.at(-1)).toBe("running");
    expect(screen.getByText("Safety check")).toBeTruthy();
    expect(screen.getByText("Running a command")).toBeTruthy();
  });

  test("a plugin can draw a tool's result (an MCP Apps page draws nothing until the app serves them)", () => {
    const appCall = TOOLS.find((i) => i.kind === "tool" && i.call.app)!;
    const blender = TOOLS.find((i) => i.kind === "tool" && i.call.name === "mcp__blender__Render")!;
    const { container } = renderView({
      items: TOOLS,
      initialExpanded: TOOLS_OPEN,
      renderToolResult: (c) => (c.name === "mcp__blender__Render" ? <span>custom render view</span> : undefined),
    });
    expect(appCall).toBeTruthy();
    expect(container).toBeTruthy();
    expect(screen.getByText("custom render view")).toBeTruthy();
    // The custom view replaces that call's default output.
    expect(screen.queryByText("home/Laptop/renders/pill-preview.png")).toBeNull();
    expect(blender).toBeTruthy();
  });
});

describe("approvals", () => {
  test("a card whose environment can't be reached says so over its answers, before anyone presses; with it back the card says nothing of it", async () => {
    const words = async (away: boolean) => {
      const { container, unmount } = await renderSettled({ items: APPROVAL_PENDING.map((i) => (i.kind === "approval" && away ? { ...i, away: "Laptop" } : i)) });
      const card = sealedCardIn(container, APPROVAL_PENDING_CARD)!, line = card.querySelector(".cl-conv-approval__away"), answers = card.querySelector('[data-kind="deny"], [data-kind="approve"]') ?? card.querySelector(".cl-conv-approval__card")!.lastElementChild!;
      const got = [line?.textContent, line === null ? undefined : (line.compareDocumentPosition(answers) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0, framesOf(card, "button")];
      unmount();
      return got;
    };
    expect(await words(true)).toEqual(["Laptop can't be reached now. You can answer once it is back.", true, ["deny", "allow_once"]]);
    expect(await words(false)).toEqual([undefined, undefined, ["deny", "allow_once"]]);
  });

  test("a pending card places every sealed field it has, Deny and Allow once; what else can be allowed is one press away, in the arrow's menu", async () => {
    const { container } = await renderSettled({ items: APPROVAL_PENDING });
    const card = sealedCardIn(container, APPROVAL_PENDING_CARD)!;
    expect(card).toBeTruthy();
    // This card has no warning of its own, so none is drawn (the next test but one has one).
    // One question for its title, what the agent says the step is for, why it is asked, and what is run. Never the call's raw input (`detail`): no card shows raw JSON.
    expect([...card.querySelectorAll("[data-slot]")].map((f) => (f as HTMLElement).dataset.slot).sort()).toEqual(
      ["step", "reason", "risk", "preview"].sort(),
    );
    expect(card.querySelector('[data-slot="detail"]')).toBeNull();
    expect(framesOf(card, "field")).toEqual(["summary", "step", "reason", "preview"]);
    expect(framesOf(card, "button")).toEqual(["deny", "allow_once"]);
    // That it waits is said by the card and the step over it; a card that is denied in time says when (below).
    expect(sealedWords(card)).not.toContain("Waits for your answer");
    // Nothing is cut, so "Show everything" isn't beside the buttons; the menu has it, under the other ways to say yes, each a sealed row.
    expect(card.querySelector(".cl-conv-approval__show-all")).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Other ways to allow" })); await settle(6); });
    const menu = document.querySelector(".cl-answers__menu")!;
    expect([...menu.querySelectorAll("iframe[data-moss-sealed]")].map((f) => sealedTextOf(f))).toEqual(["Always allow", "Allow and switch to Edits allowed"]);
    expect(decodeURIComponent(menu.querySelector("iframe")!.getAttribute("src")!)).toContain("Always: Alpha may run exactly this command on Studio, in any folder");
    expect(menu.querySelector(".cl-answers__choice")!.textContent).toBe("Show everything");
    await act(async () => { fireEvent.keyDown(window, { key: "Escape" }); await settle(2); });
    expect(document.querySelector(".cl-answers__menu")).toBeNull();
    // The view adds no deadline words of its own: the core's sealed field says when.
    expect(screen.queryByText(/Denied in/)).toBeNull();
    // The call it holds still goes on: the card says what it waits for.
    expect(screen.getByText("Pushing the rewritten history to the main branch")).toBeTruthy();
  });

  test("a coding agent's card reads as a tool card: its question, its preview, and the rest behind one control", async () => {
    const { container } = await renderSettled({ items: AGENT_EDIT });
    const card = sealedCardIn(container, AGENT_CARD)!;
    expect(card).toBeTruthy();
    // The same fields a bot's tool card places: the line and the preview, never the agent's rows or files until asked for.
    expect(framesOf(card, "field")).toEqual(["summary", "preview"]);
    expect(framesOf(card, "button")).toEqual(["deny", "allow_once"]);
    expect(card.querySelector('[data-slot="source"]')).toBeNull();
    expect(card.querySelector('[data-slot="paths"]')).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Other ways to allow" })); await settle(6); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Show everything" })); await settle(6); });
    const opened = sealedCardIn(container, AGENT_CARD)!;
    expect(framesOf(opened, "field")).toEqual(["summary", "preview", "source", "what", "paths", "computer"]);
    // Never the call's raw input, open or shut.
    expect(opened.querySelector('[data-slot="detail"]')).toBeNull();
    expect(screen.getByRole("button", { name: "Show less" }).getAttribute("aria-expanded")).toBe("true");
  });

  test("cards about an app stay whole beside other waiting cards, two at most, and take no large card's room", async () => {
    const unitsOf = (el: HTMLElement) => [...el.querySelectorAll(".cl-conv__stack > .cl-conv__unit")].map((u) => [u.hasAttribute("data-keeps"), u.hasAttribute("data-small")]);
    const countOf = (el: HTMLElement) => el.querySelector(".cl-conv__stack")?.getAttribute("data-count");
    const one = APP_ACCESS.find((i) => i.kind === "approval")!, large = APPROVAL_PENDING.find((i) => i.kind === "approval")!;
    const app = (n: number) => ({ ...one, id: `app-${n}`, cardId: APP_CARD });
    const mixed = await renderSettled({ items: [large, app(1), app(2)] });
    expect(unitsOf(mixed.container)).toEqual([[true, false], [true, true], [true, true]]);
    expect(countOf(mixed.container)).toBe("1");
    mixed.unmount();
    const many = await renderSettled({ items: [app(1), app(2), app(3), app(4)] });
    expect(unitsOf(many.container)).toEqual([[true, true], [true, true], [true, false], [false, false]]);
    expect(countOf(many.container)).toBe("2");
  });

  test("a card about an app is small: its one line and Always allow; the other answers come with More options, in the engine's order", async () => {
    const { container } = await renderSettled({ items: APP_ACCESS });
    const card = () => sealedCardIn(container, APP_CARD)!;
    expect(framesOf(card(), "field")).toEqual(["summary"]);
    expect(framesOf(card(), "button")).toEqual(["always"]);
    expect(sealedWords(card())).toContain("Allow Alpha to use Notebook?");
    expect(sealedWords(card())).toContain("Always allow counts for all bots and agents.");
    const more = screen.getByRole("button", { name: "More options" });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    await act(async () => { fireEvent.click(more); await settle(6); });
    expect(framesOf(card(), "button")).toEqual(["always", "session", "once", "refuse"]);
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(container.textContent).not.toContain("Show everything this approves");
  });

  test("a plugin's confirm and a sign-in link have no such control", async () => {
    const { container } = await renderSettled({ items: OTHER_CARDS });
    expect(container.querySelector(".cl-conv-approval__show-all")).toBeNull();
  });

  test("with no options known, it places the card's first deny and first approve", async () => {
    const { container } = await renderSettled({ items: [approval(at(0, 1, 0), { cardId: "card-routine" })] });
    expect(framesOf(container, "button")).toEqual(["deny", "approve"]);
  });

  test("the key asks the app to press the first card's button, never while words or files stand in the message box; a note goes to the app as it is written", async () => {
    const { container } = await renderSettled({ items: APPROVAL_PENDING });
    const card = sealedCardIn(container, APPROVAL_PENDING_CARD)!;
    expect(card.querySelector("[data-answer-key]")).not.toBeNull();
    const mac = /mac/i.test(navigator.platform);
    // The person's own press: the hook takes no event a page made.
    const press = (from: Element = document.body) => {
      const e = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...(mac ? { metaKey: true } : { ctrlKey: true }) });
      Object.defineProperty(e, "isTrusted", { value: true });
      from.dispatchEvent(e);
    };
    card.querySelector<HTMLElement>("[data-answer-key]")!.getClientRects = () => [new DOMRect(0, 0, 10, 10)] as unknown as DOMRectList;
    press();
    expect(bridgeCalls("cardKey")).toHaveLength(0);
    await new Promise((r) => setTimeout(r, FRESH_MS + 20));
    press();
    expect(bridgeCalls("cardKey").map((c) => c.args)).toEqual([[APPROVAL_PENDING_CARD]]);
    fireEvent.keyDown(document.body, { key: "Enter" });
    const composer = document.body.appendChild(Object.assign(document.createElement("div"), { className: "cl-composer" }));
    const box = composer.appendChild(document.createElement("textarea"));
    box.value = "later";
    box.focus();
    press(box);
    expect(bridgeCalls("cardKey")).toHaveLength(1);
    box.value = "";
    press(box);
    expect(bridgeCalls("cardKey")).toHaveLength(2);
    // A file or a picture alone is a message to send too: the key is the box's.
    composer.appendChild(Object.assign(document.createElement("ul"), { className: "cl-composer__attachments" }));
    press(box);
    expect(bridgeCalls("cardKey")).toHaveLength(2);
    composer.remove();
    fireEvent.click(screen.getByRole("button", { name: "Add note" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Note for the agent" }), { target: { value: "Use the test branch" } });
    expect(bridgeCalls("cardNote").map((c) => c.args)).toEqual([[APPROVAL_PENDING_CARD, "Use the test branch"]]);
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "Note for the agent" }), { target: { value: "" } });
  });

  test("the cursor is in the note at once and a press beside it in that moment leaves it there; a press on another field, or later, takes it", async () => {
    await renderSettled({ items: APPROVAL_PENDING });
    fireEvent.click(screen.getByRole("button", { name: "Add note" }));
    const note = screen.getByRole("textbox", { name: "Note for the agent" });
    expect(document.activeElement === note).toBe(true);
    const press = async (to: HTMLElement) => { act(() => to.focus()); await act(() => settle(2)); };
    // The conversation itself takes the focus of a press on nothing in it.
    const beside = note.closest<HTMLElement>(".cl-conv__viewport")!;
    await press(beside);
    expect(document.activeElement === note).toBe(true);
    act(() => note.blur());
    await act(() => settle(2));
    expect(document.activeElement === note).toBe(true);
    const box = document.body.appendChild(document.createElement("textarea"));
    await press(box);
    expect(document.activeElement === box).toBe(true);
    box.remove();
    act(() => note.focus());
    await act(() => new Promise((r) => setTimeout(r, NOTE_SETTLES_MS + 20)));
    await press(beside);
    expect(document.activeElement === beside).toBe(true);
  });

  test("a note the app didn't take says so under it at once, and no more once it has it", async () => {
    let takes: () => boolean = () => true;
    renderView({ items: APPROVAL_PENDING }, mockRuntime({ cards: SEALED_CARDS, access: ACCESS_CARDS, pending: [APPROVAL_PENDING_CARD] }, { cardNote: () => takes() }));
    await act(() => settle(6));
    fireEvent.click(screen.getByRole("button", { name: "Add note" }));
    const write = async (value: string) => { fireEvent.change(screen.getByRole("textbox", { name: "Note for the agent" }), { target: { value } }); await act(() => settle(4)); };
    for (const no of [() => false, () => { throw new Error("not a card this part shows"); }]) {
      takes = no;
      await write("Use the test branch");
      expect(screen.getByRole("alert").textContent).toBe("This note can't go with your answer. Write it in the message box instead.");
      takes = () => true;
      await write("Use the test branch, please");
      expect(screen.queryByRole("alert")).toBeNull();
    }
    await write("");
  });

  test("a command that isn't in sight as a whole always brings \"Show everything\" beside the answers, also when only the words over it push it out", async () => {
    // The words' box and what is in it, as tall as each case says (this DOM lays nothing out).
    const own = Element.prototype.getBoundingClientRect, place = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "getBoundingClientRect"), high = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight")!;
    let room = 0, rows: Record<string, [top: number, height: number]> = {};
    // On HTMLElement, where another file of the run may have left its own.
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.classList.contains("cl-conv-approval__body")) return new DOMRect(0, 100, 448, room);
      const at = this.parentElement?.classList.contains("cl-conv-approval__body") ? rows[this.getAttribute("data-slot") ?? ""] : undefined;
      return at === undefined ? own.call(this) : new DOMRect(0, 100 + at[0], 448, at[1]);
    };
    Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get() { return (this as Element).classList.contains("cl-conv-approval__body") ? room : 0; } });
    try {
      const link = async (r: number, at: typeof rows) => {
        room = r; rows = at;
        const { container, unmount } = await renderSettled({ items: APPROVAL_PENDING });
        const shown = sealedCardIn(container, APPROVAL_PENDING_CARD)!.querySelector(".cl-conv-approval__show-all")?.textContent;
        unmount();
        return shown;
      };
      expect(await link(105, { step: [0, 19], reason: [27, 39], preview: [74, 31] })).toBeUndefined();
      // The reason over it pushes the command's last part out.
      expect(await link(88, { step: [0, 19], reason: [27, 39], preview: [74, 31] })).toBe("Show everything");
      // The command alone is taller than the box.
      expect(await link(60, { preview: [0, 120], step: [128, 19], reason: [155, 39] })).toBe("Show everything");
      // The command is whole; a warning isn't.
      expect(await link(60, { preview: [0, 31], risk: [39, 39], step: [86, 19] })).toBe("Show everything");
      // Both are; only the words that say why have to be scrolled to.
      expect(await link(80, { preview: [0, 31], risk: [39, 39], reason: [86, 39] })).toBeUndefined();
    } finally {
      if (place) Object.defineProperty(HTMLElement.prototype, "getBoundingClientRect", place); else delete (HTMLElement.prototype as { getBoundingClientRect?: unknown }).getBoundingClientRect;
      Object.defineProperty(HTMLElement.prototype, "clientHeight", high);
    }
  });

  test("a turn whose provider can't be reached says so, until the provider answers", async () => {
    const turn = (attempt: number) => ({ running: true, phase: "retrying" as const, startedAt: 1_000, retry: { attempt, maxRetries: 10, status: null, forMs: 60 } });
    const { container, rerenderWith } = await renderSettled({ items: [user(at(0, 1, 0), "Is the shop reachable")], turn: turn(3) });
    const line = () => container.querySelector(".cl-conv-working")!.textContent;
    expect(line()).toContain("Can't reach the provider, trying again (3 of 10)");
    await act(async () => { await new Promise((r) => setTimeout(r, 120)); });
    expect(line()).not.toContain("trying again");
    await rerenderWith({ items: [user(at(0, 1, 0), "Is the shop reachable")], turn: turn(4) });
    expect(line()).toContain("trying again (4 of 10)");
  });

  test("a card answered with a press in it leaves the keyboard with the conversation, not with nobody", async () => {
    const { container, rerenderWith } = await renderSettled({ items: APPROVAL_PENDING });
    const frame = container.querySelector<HTMLIFrameElement>("iframe[data-moss-sealed]")!;
    frame.focus();
    expect(document.activeElement).toBe(frame);
    const taken: unknown[] = [];
    const focus = document.body.focus;
    document.body.focus = function (o) { taken.push(o); focus.call(this, o); };
    try {
      await rerenderWith({ items: [user(at(0, 1, 0), "go on")] });
      expect(taken).toEqual([{ preventScroll: true }]);
      expect(document.activeElement).toBe(document.body);
    } finally { document.body.focus = focus; document.body.removeAttribute("tabindex"); }
  });

  test("a card is seen once it is whole: held back until its last frame is in, then for good; one that never gets there is shown after a moment", async () => {
    const { container, unmount } = await renderSettled({ items: APPROVAL_PENDING });
    const card = () => container.querySelector<HTMLElement>('.cl-conv-approval[data-state="pending"]')!;
    const frames = () => [...card().querySelectorAll<HTMLIFrameElement>("iframe[data-moss-sealed]")];
    const place = (f: HTMLIFrameElement) => act(async () => { fireEvent.load(f); window.dispatchEvent(new MessageEvent("message", { source: f.contentWindow, data: { mossSealedSize: { width: 90, height: 30 } } })); await settle(1); });
    expect(frames().length).toBeGreaterThan(2);
    expect(card().hasAttribute("data-arriving")).toBe(true);
    for (const f of frames().slice(0, -1)) await place(f);
    expect(card().hasAttribute("data-arriving")).toBe(true);
    await place(frames().at(-1)!);
    expect(card().hasAttribute("data-arriving")).toBe(false);
    unmount();
    const again = await renderSettled({ items: APPROVAL_PENDING });
    const late = () => again.container.querySelector<HTMLElement>('.cl-conv-approval[data-state="pending"]')!;
    expect(late().hasAttribute("data-arriving")).toBe(true);
    await act(async () => { await new Promise((r) => setTimeout(r, WHOLE_MS + 100)); });
    expect(late().hasAttribute("data-arriving")).toBe(false);
  });

  test("a frame that never says how tall its words are brings the link too: nobody knows that the command is whole", async () => {
    const { container } = await renderSettled({ items: APPROVAL_PENDING });
    const card = sealedCardIn(container, APPROVAL_PENDING_CARD)!, frame = card.querySelector('[data-moss-sealed="field:preview"]') as HTMLIFrameElement;
    expect(card.querySelector(".cl-conv-approval__show-all")).toBeNull();
    fireEvent.load(frame);
    await act(async () => { await new Promise((r) => setTimeout(r, 1300)); });
    expect(frame.getAttribute("data-moss-sealed-state")).toBe("loaded fallback");
    expect(card.querySelector(".cl-conv-approval__show-all")?.textContent).toBe("Show everything");
    // It says so late: the words are whole after all.
    await act(async () => { window.dispatchEvent(new MessageEvent("message", { source: frame.contentWindow, data: { mossSealedSize: { height: 59 } } })); await settle(2); });
    expect(card.querySelector(".cl-conv-approval__show-all")).toBeNull();
  });

  test("a card's warning is in plain sight, never behind the control", async () => {
    const { container } = await renderSettled({ items: [approval(at(0, 1, 0), { cardId: LONG_CARD })] });
    const card = sealedCardIn(container, LONG_CARD)!;
    expect(card.querySelector('.cl-conv-approval__more')).toBeNull();
    expect(sealedWords(card.querySelector('[data-slot="risk"]')!)).toContain("Deletes files in two folders");
  });

  test("a card from a turn the user did not start places the core's own deadline", async () => {
    const { container } = await renderSettled({ items: APPROVAL_STATES });
    expect(sealedWords(sealedCardIn(container, "card-routine")!)).toContain("Denied at 4:32 PM unless you answer");
  });

  test("a plugin's confirm names the plugin through sealed fields; a sign-in link seals its host", async () => {
    const { container } = await renderSettled({ items: OTHER_CARDS });
    const confirm = sealedCardIn(container, CONFIRM_CARD)!;
    const source = confirm.querySelector('[data-slot="source"]')!;
    expect(sealedWords(source)).toContain("tarot-panel");
    const link = sealedCardIn(container, ELICITATION_CARD)!;
    expect(sealedWords(link.querySelector('[data-slot="host"]')!)).toContain("linear.app");
    expect(framesOf(link, "button")).toEqual(["decline", "open_link"]);
    // No kind of card places the call's raw input.
    expect(container.querySelector('[data-slot="detail"]')).toBeNull();
  });

  test("resolved cards say how they ended and where, and why a card was withdrawn", async () => {
    await renderSettled({ items: APPROVAL_STATES });
    expect(screen.getByText("Approved on iPhone")).toBeTruthy();
    expect(screen.getByText("Denied on Studio")).toBeTruthy();
    expect(screen.getByText("Denied: no answer in time")).toBeTruthy();
    expect(screen.getByText("Withdrawn when the turn ended")).toBeTruthy();
    expect(screen.getByText("Cancelled: its session stopped")).toBeTruthy();
    cleanup();
    await renderSettled({ items: INTERRUPT });
    expect(screen.getByText("Withdrawn when you interrupted")).toBeTruthy();
  });
});

/** MOSS's own card, which its window draws in the bots' conversations. */
const renderBots = (p: Parameters<typeof renderView>[0]) => renderView({ ...p, renderers: { question: QuestionMessage } });

describe("questions, as MOSS draws them", () => {
  test("an override left open in the model's words cannot reach the app's words beside them (header chip, options, question, closed and answered heads)", async () => {
    const RLO = "\u202E";
    const q = {
      question: `${RLO}Which one?`, header: `${RLO}Model`, multiSelect: false,
      options: [{ label: `${RLO}Use opus`, description: `${RLO}A Claude model` }],
    };
    const pending = renderBots({ items: [question(at(0, 1, 0), { questions: [q] })] });
    const card = pending.container.querySelector("[data-kind=question]")!;
    expect(card.querySelector(".cl-conv-question__chip bdi")).not.toBeNull();
    expect(card.querySelector(".cl-conv-question__option-label bdi")).not.toBeNull();
    expect(card.querySelector(".cl-conv-question__option-description bdi")).not.toBeNull();
    expect(card.querySelector(".cl-conv-question__text")!.getAttribute("dir")).toBe("auto");
    cleanup();
    const closed = renderBots({ items: [question(at(0, 1, 0), { questions: [q], state: "withdrawn" })] });
    expect(closed.container.querySelector(".cl-conv-question__head span[dir=auto] bdi")).not.toBeNull();
    cleanup();
    const done = renderBots({ items: [question(at(0, 1, 0), { questions: [q], state: "answered", answers: { [q.question]: `${RLO}Use opus` } })] });
    expect(done.container.querySelector(".cl-conv-question__answers dt[dir=auto] bdi")).not.toBeNull();
    expect(done.container.querySelector(".cl-conv-question__answers dd[dir=auto] bdi")).not.toBeNull();
  });

  test("a tool row's model text (its hint and result words) sits in an isolated run beside the app's phrase", () => {
    const { container } = renderView({ items: [tool(at(0, 1, 0), { name: "Bash", detail: "\u202Eecho hi", output: "\u202Efine" })] });
    expect(container.querySelector(".cl-conv-tools__detail bdi, .cl-conv-tools__sentence")).not.toBeNull();
    for (const el of container.querySelectorAll(".cl-conv-tools__detail, .cl-conv-tools__meta")) expect(el.querySelector("bdi")).not.toBeNull();
  });

  test("two questions with the same words share the wire's one slot, and neither answer is lost to the other", () => {
    const onAnswerQuestion = mock((_id: string, _a: unknown) => undefined);
    const same = { question: "Which one?", multiSelect: false, options: [{ label: "A" }, { label: "B" }] };
    const item = question(at(0, 1, 0), { questions: [same, same] });
    const { container } = renderBots({ items: [item], onAnswerQuestion });
    const fields = [...container.querySelectorAll(".cl-conv-question__field")];
    fireEvent.click(fields[0]!.querySelectorAll("input[type=radio]")[0]!);
    fireEvent.click(fields[1]!.querySelectorAll("input[type=radio]")[1]!);
    fireEvent.click(screen.getByRole("button", { name: "Send answer" }));
    expect(onAnswerQuestion).toHaveBeenCalledWith(item.callId, { answers: { "Which one?": "A; B" } });
  });

  test("one choice: pick, send, and the answer is keyed by the question", () => {
    const onAnswerQuestion = mock((_id: string, _a: unknown) => undefined);
    renderBots({ items: [QUESTION_SINGLE], onAnswerQuestion });
    const send = screen.getByRole("button", { name: "Send answer" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: /^SQLite/ }));
    expect(send.disabled).toBe(false);
    fireEvent.click(send);
    expect(onAnswerQuestion).toHaveBeenCalledWith(QUESTION_SINGLE.callId, { answers: { "Which database should the hub use?": "SQLite" } });
    // Sent once: the card does not send twice.
    expect(send.disabled).toBe(true);
  });

  test("an answer that didn't go through gives the card back, with a note", async () => {
    let fail: (e: Error) => void = () => undefined;
    const onAnswerQuestion = mock((_id: string, _a: unknown) => new Promise<void>((_, reject) => (fail = reject)));
    renderBots({ items: [QUESTION_SINGLE], onAnswerQuestion });
    fireEvent.click(screen.getByRole("radio", { name: /^SQLite/ }));
    const send = screen.getByRole("button", { name: "Send answer" }) as HTMLButtonElement;
    fireEvent.click(send);
    expect(send.disabled).toBe(true);
    await act(async () => {
      fail(new Error("offline"));
      await Promise.resolve();
    });
    expect(screen.getByRole("alert").textContent).toBe("Your answer didn't go through. Try again.");
    expect(send.disabled).toBe(false);
  });

  test("typed text wins over a single choice; several choices join with the typed text", () => {
    const onAnswerQuestion = mock((_id: string, _a: unknown) => undefined);
    renderBots({ items: [QUESTION_MULTI], onAnswerQuestion });
    expect(screen.getByText("Computers")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Studio"));
    fireEvent.click(screen.getByLabelText(/Cloud environment/));
    const [first, second] = screen.getAllByRole("textbox") as HTMLInputElement[];
    fireEvent.change(first!, { target: { value: "the old NAS" } });
    fireEvent.click(screen.getByLabelText("2:00"));
    fireEvent.change(second!, { target: { value: "3:30" } });
    fireEvent.click(screen.getByRole("button", { name: "Send answer" }));
    expect(onAnswerQuestion).toHaveBeenCalledWith(QUESTION_MULTI.callId, {
      answers: { "Which environments should run the nightly backup?": "Studio, Cloud environment, the old NAS", "When should it run?": "3:30" },
    });
  });

  test("a free-text question sends on Enter, and says when the bot goes on without it", () => {
    const onAnswerQuestion = mock((_id: string, _a: unknown) => undefined);
    renderBots({ items: [QUESTION_FREE], onAnswerQuestion });
    expect(screen.getByText("Alpha goes on without an answer in 8 minutes")).toBeTruthy();
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "Juniper" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onAnswerQuestion).toHaveBeenCalledWith(QUESTION_FREE.callId, { answers: { "What should I call the new bot?": "Juniper" } });
  });

  test("answered and expired questions draw closed", () => {
    renderView({
      items: [
        { ...QUESTION_SINGLE, id: "q-a", state: "answered", answers: { "Which database should the hub use?": "Postgres" }, answeredOn: "iPhone" },
        { ...QUESTION_FREE, id: "q-e", state: "expired" },
      ],
    });
    expect(screen.getByRole("region", { name: "You answered on iPhone" })).toBeTruthy();
    expect(screen.getByText("Postgres")).toBeTruthy();
    expect(screen.getByText("No answer in time; Alpha went on without it.")).toBeTruthy();
    expect(document.querySelector(".cl-conv-answered :is(button, input, textarea)")).toBeNull();
  });
});

describe("a coding agent's finished plan", () => {
  const PLAN = question(at(0, 1, 0), { questions: [{ question: "Start with this plan?", multiSelect: false, options: [{ label: "Start" }, { label: "Keep planning" }], plan: "1. **Move** the colours." }] });
  const press = (name: RegExp) => act(async () => void fireEvent.click(screen.getByRole("button", { name })));

  test("it stands whole, and Start is one press that counts once; the level it goes on with is named and can be changed", async () => {
    const said: unknown[] = [], levels: string[] = [];
    renderView({ items: [PLAN], planThen: "ask-risky", onAnswerPlan: async (...a: unknown[]) => void said.push(a), onPlanLevel: async (l: string) => void levels.push(l) });
    expect(document.querySelector(".cl-conv-plan .cl-conv-md strong")!.textContent).toBe("Move");
    await press(/goes on with: Ask if risky/);
    await act(async () => void fireEvent.click(screen.getByRole("menuitemradio", { name: /edits allowed/ })));
    expect(levels).toEqual(["accept-edits"]);
    await press(/^Start/);
    await press(/^Start/);
    expect(said).toEqual([[PLAN.callId, true, undefined]]);
  });

  test("a level the engine doesn't take is said on the card; one left as it was at the app's question says nothing", async () => {
    let why = "Fully automatic wasn't confirmed: nothing changed";
    renderView({ items: [PLAN], planThen: "ask-risky", onAnswerPlan: async () => {}, onPlanLevel: async () => { throw new Error(why); } });
    const pick = async () => { await press(/goes on with: Ask if risky/); await act(async () => void fireEvent.click(screen.getByRole("menuitemradio", { name: /edits allowed/ }))); };
    await pick();
    expect(screen.queryByRole("alert")).toBeNull();
    why = "session.planThen: The session has ended.";
    await pick();
    expect(screen.getByRole("alert").textContent).toBe("The session has ended.");
  });

  test("words go along with Keep planning and are never lost to Start; one that didn't go through can be pressed again", async () => {
    const said: unknown[] = [];
    renderView({ items: [PLAN], onAnswerPlan: async (...a: unknown[]) => { said.push(a); throw new Error("no"); } });
    fireEvent.change(screen.getByRole("textbox"), { target: { value: " Smaller steps. " } });
    expect((screen.getByRole("button", { name: /^Start/ }) as HTMLButtonElement).disabled).toBe(true);
    await press(/^Keep planning/);
    expect(said).toEqual([[PLAN.callId, false, "Smaller steps."]]);
    expect(screen.getByRole("alert").textContent).toContain("didn't go through");
    expect((screen.getByRole("button", { name: /^Keep planning/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  test("the words stand while the person looks at another session, and go once they are sent", async () => {
    const show = (session: string, more: object = {}) => { cleanup(); renderView({ items: [PLAN], session, onAnswerPlan: async () => undefined, ...more }); return screen.getByRole("textbox") as HTMLTextAreaElement; };
    fireEvent.change(show("s-plan"), { target: { value: "Smaller steps." } });
    expect(show("s-other").value).toBe("");
    expect(show("s-plan").value).toBe("Smaller steps.");
    await press(/^Keep planning/);
    expect(show("s-plan").value).toBe("");
  });

  test("once it is over it says what came of it, with no buttons", () => {
    for (const [answers, words] of [["Start", "Started"], ["Keep planning", "Kept planning"], ["Smaller steps.", "Smaller steps."], [undefined, "Not started"]] as const) {
      cleanup();
      renderView({ items: [{ ...PLAN, ...(answers === undefined ? { state: "withdrawn" as const } : { state: "answered" as const, answers: { "Start with this plan?": answers } }) }] });
      expect(document.querySelector(".cl-conv-answered__row")!.textContent).toBe(words);
      expect(screen.queryByRole("button", { name: /^(Start|Keep planning)/ })).toBeNull();
    }
  });
});

describe("a coding agent's question", () => {
  const card = () => document.querySelector(".cl-conv-ask") as HTMLElement;
  const opt = (name: RegExp) => screen.getByRole("button", { name });
  const deploy = { question: "Where should it run?", multiSelect: false, options: [{ label: "On this computer (Recommended)", description: "Nothing to set up" }, { label: "In the cloud", description: "Keeps going while you sleep" }] };
  const parts = { question: "Which parts first?", multiSelect: true, options: [{ label: "Search" }, { label: "Orders" }] };

  test("one question of one choice: a press answers it at once, and only once", () => {
    const onAnswerQuestion = mock((_id: string, _a: unknown) => undefined);
    renderView({ items: [QUESTION_SINGLE], onAnswerQuestion });
    expect(screen.queryByText(/ of /)).toBeNull();
    expect(screen.queryByRole("button", { name: /^Send/ })).toBeNull();
    fireEvent.click(opt(/^SQLite/));
    expect(onAnswerQuestion).toHaveBeenCalledWith(QUESTION_SINGLE.callId, { answers: { "Which database should the hub use?": "SQLite" } });
    fireEvent.click(opt(/^SQLite/));
    expect(onAnswerQuestion).toHaveBeenCalledTimes(1);
  });

  test("the option the agent would take wears a tag, and is sent as the agent wrote it; its letter picks it", () => {
    const onAnswerQuestion = mock((_id: string, _a: unknown) => undefined);
    renderView({ items: [question(at(0, 1, 0), { questions: [deploy] })], onAnswerQuestion });
    expect(card().querySelector(".cl-conv-ask__label bdi")!.textContent).toBe("On this computer");
    expect(card().querySelectorAll(".cl-conv-ask__tag").length).toBe(1);
    expect([...card().querySelectorAll(".cl-conv-ask__letter")].map((e) => e.textContent)).toEqual(["A", "B", "C"]);
    fireEvent.keyDown(opt(/In the cloud/), { key: "a" });
    expect(onAnswerQuestion.mock.calls[0]![1]).toEqual({ answers: { "Where should it run?": "On this computer (Recommended)" } });
  });

  test("several questions stand one at a time; the last answer sends them all, and a missed one is asked first", () => {
    const onAnswerQuestion = mock((_id: string, _a: unknown) => undefined);
    renderView({ items: [question(at(0, 1, 0), { questions: [deploy, parts] })], onAnswerQuestion });
    expect(screen.getByText("1 of 2")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "The next question" }));
    expect(screen.getByText("0 selected")).toBeTruthy();
    const send = () => screen.getByRole("button", { name: /^(Send all|Next)$/ }) as HTMLButtonElement;
    expect(send().disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: "Search" }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "the footer" } });
    expect(screen.getByText("2 selected")).toBeTruthy();
    expect(send().firstChild!.textContent).toBe("Next");
    fireEvent.click(send());
    expect(screen.getByText("1 of 2")).toBeTruthy();
    expect(onAnswerQuestion).not.toHaveBeenCalled();
    fireEvent.click(opt(/In the cloud/));
    expect(onAnswerQuestion.mock.calls[0]![1]).toEqual({ answers: { "Where should it run?": "In the cloud", "Which parts first?": "Search, the footer" } });
  });

  test("the person's own words answer too: Enter or the arrow beside them", () => {
    const onAnswerQuestion = mock((_id: string, _a: unknown) => undefined);
    renderView({ items: [question(at(0, 1, 0), { questions: [deploy] })], onAnswerQuestion });
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "a box in the attic" } });
    // A letter typed there is a letter.
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "a" });
    expect(onAnswerQuestion).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Send answer" }));
    expect(onAnswerQuestion.mock.calls[0]![1]).toEqual({ answers: { "Where should it run?": "a box in the attic" } });
  });

  test("the own answer takes several lines: Shift and Enter begin a new one; a microphone puts its words where the cursor is", () => {
    const onAnswerQuestion = mock((_id: string, _a: unknown) => undefined);
    renderView({ items: [question(at(0, 1, 0), { questions: [deploy] })], onAnswerQuestion, mic: (insert) => <button type="button" aria-label="Dictate" onClick={() => insert("in the attic")} /> });
    const field = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(field, { target: { value: "a box" } });
    fireEvent.keyDown(field, { key: "Enter", shiftKey: true });
    expect(onAnswerQuestion).not.toHaveBeenCalled();
    field.setSelectionRange(5, 5);
    fireEvent.click(screen.getByRole("button", { name: "Dictate" }));
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("a box in the attic");
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    expect(onAnswerQuestion.mock.calls[0]![1]).toEqual({ answers: { "Where should it run?": "a box in the attic" } });
  });

  test("Skip leaves the question on show without an answer: the others are sent alone, and with none answered the agent is told of the skip", () => {
    const onAnswerQuestion = mock((_id: string, _a: unknown) => undefined), onSkipQuestion = mock((_id: string) => undefined);
    const ask = () => renderView({ items: [question(at(0, 1, 0), { questions: [deploy, { ...deploy, question: "And the copy?" }] })], onAnswerQuestion, onSkipQuestion });
    const skip = () => fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    ask();
    skip();
    expect(screen.getByText("2 of 2")).toBeTruthy();
    fireEvent.click(opt(/In the cloud/));
    expect([onAnswerQuestion.mock.calls[0]![1], onSkipQuestion.mock.calls.length]).toEqual([{ answers: { "And the copy?": "In the cloud" } }, 0]);
    cleanup();
    ask();
    skip();
    skip();
    expect([onAnswerQuestion.mock.calls.length, onSkipQuestion.mock.calls.length]).toEqual([1, 1]);
  });

  test("another session opened and back: the picks, the own words, the skipped one and the question on show stay while it waits", async () => {
    const onAnswerQuestion = mock((_id: string, _a: unknown) => Promise.resolve());
    const asks = question(at(0, 1, 0), { questions: [deploy, parts, { ...deploy, question: "And the copy?" }] });
    const show = (session: string, more: object = {}) => { cleanup(); renderView({ items: [asks], session, onAnswerQuestion, onSkipQuestion: () => undefined, ...more }); };
    show("s-kept");
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Search" }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "the footer" } });
    // The same call in another session is another question.
    show("s-other");
    expect(screen.getByText("1 of 3")).toBeTruthy();
    show("s-kept");
    expect(screen.getByText("2 of 3")).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Search" }).getAttribute("aria-checked")).toBe("true");
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("the footer");
    fireEvent.click(screen.getByRole("button", { name: /^Next$/ }));
    await act(async () => void fireEvent.click(opt(/In the cloud/)));
    expect(onAnswerQuestion.mock.calls[0]![1]).toEqual({ answers: { "Which parts first?": "Search, the footer", "And the copy?": "In the cloud" } });
    // Answered: nothing of it is left.
    show("s-kept");
    expect(screen.getByText("1 of 3")).toBeTruthy();
    // Withdrawn while it is on show: nothing is left either.
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "in the attic" } });
    show("s-kept", { items: [{ ...asks, state: "withdrawn" }] });
    show("s-kept");
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("");
  });

  test("answered in part, the card in the transcript says which question was skipped", () => {
    renderView({ items: [question(at(0, 1, 0), { questions: [deploy, { ...deploy, question: "And the copy?" }], state: "answered", answers: { "And the copy?": "In the cloud" } })] });
    expect(rows()).toEqual([["Where should it run?", ["Skipped"]], ["And the copy?", ["In the cloud"]]]);
    // Only what was given has a tick.
    expect([...document.querySelectorAll(".cl-conv-answered__row")].map((e) => e.querySelector("svg") !== null)).toEqual([false, true]);
  });

  /** Each question of the card that is over, with its rows. */
  const rows = () => [...document.querySelectorAll(".cl-conv-answered__one")].map((e) => [e.querySelector("dt")!.textContent, [...e.querySelectorAll("dd")].map((d) => d.textContent)]);
  const over = (o: Partial<Parameters<typeof question>[1]>) => { cleanup(); renderView({ items: [question(at(0, 1, 0), { questions: [deploy, parts], ...o })] }); return rows(); };

  test("answered, the card is the question and what was given: no heading, no choice left aside, no tag", () => {
    expect(over({ questions: [deploy], state: "answered", answers: { "Where should it run?": "On this computer (Recommended)" } })).toEqual([["Where should it run?", ["On this computer"]]]);
    expect(document.querySelector(".cl-conv-answered")!.textContent).toBe("Where should it run?On this computer");
  });

  test("several choices are a row each, the person's own words after them", () => {
    expect(over({ questions: [parts], state: "answered", answers: { "Which parts first?": "Orders, Search, the footer, and its links" } })).toEqual([["Which parts first?", ["Search, Orders, the footer, and its links"]]]);
    // Own words that begin as a choice does are theirs.
    expect(over({ questions: [parts], state: "answered", answers: { "Which parts first?": "Search and Orders" } })).toEqual([["Which parts first?", ["Search and Orders"]]]);
  });

  test("own words are shown as they were written", () => {
    expect(over({ questions: [deploy], state: "answered", answers: { "Where should it run?": "in the attic\nbehind the boxes" } })).toEqual([["Where should it run?", ["in the attic\nbehind the boxes"]]]);
  });

  test("without an answer the card says why, once", () => {
    expect(over({ state: "skipped" })).toEqual([["Where should it run?", []], ["Which parts first?", ["Skipped"]]]);
    expect(over({ state: "withdrawn", withdrawnBy: "interrupt" })).toEqual([["Where should it run?", []], ["Which parts first?", ["Withdrawn when you interrupted"]]]);
    expect(document.querySelector(".cl-conv-answered svg")).toBeNull();
  });

  test("an answer that didn't go through gives the card back, with a note; Skip is there as before", async () => {
    let fail: (e: Error) => void = () => undefined;
    const onSkipQuestion = mock((_id: string) => undefined);
    renderView({ items: [QUESTION_SINGLE], onAnswerQuestion: () => new Promise<void>((_, reject) => (fail = reject)), onSkipQuestion });
    fireEvent.click(opt(/^SQLite/));
    expect((opt(/^SQLite/) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { fail(new Error("offline")); await Promise.resolve(); });
    expect(screen.getByRole("alert").textContent).toBe("Your answer didn't go through. Try again.");
    expect((opt(/^SQLite/) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    expect(onSkipQuestion).toHaveBeenCalledWith(QUESTION_SINGLE.callId);
  });
});

describe("events and notes", () => {
  test("agents open their tab and transcript", () => {
    const onOpenAgent = mock((_id: string) => undefined);
    const onOpenFile = mock((_p: string) => undefined);
    renderView({ items: EVENTS, onOpenAgent, onOpenFile });
    expect(screen.getByRole("button", { name: "Message from agent OpenCode" })).toBeTruthy();
    for (const row of document.querySelectorAll(".cl-conv-folded__toggle")) fireEvent.click(row);
    expect(screen.getByRole("button", { name: /^Agent finished OpenCode took \d+ (min|h)/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Agent stopped making progress Codex" })).toBeTruthy();
    expect(screen.getByText("Background command finished")).toBeTruthy();
    expect(screen.getByText("Background command failed")).toBeTruthy();
    // The name alone leads to the agent; the row folds.
    fireEvent.click(screen.getAllByRole("button", { name: "Open OpenCode" })[0]!);
    expect(onOpenAgent).toHaveBeenCalledWith("agent-pill");
    fireEvent.click(screen.getAllByRole("button", { name: "Open transcript" })[0]!);
    expect(onOpenFile).toHaveBeenCalledWith("bots/alpha/agents/agent-pill.jsonl");
  });

  test("a bot reply that writes up a routine carries the quiet way to open its run, with no other text", () => {
    const onOpenThread = mock((_id: string) => undefined);
    renderView({
      items: [
        { id: "b1", kind: "bot", at: 1, text: "Rain at 3 today.", threadId: "side-9" },
      ],
      onOpenThread,
    });
    expect(screen.getByText("Rain at 3 today.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open run" }));
    expect(onOpenThread).toHaveBeenCalledWith("side-9");
  });

  test("a session this one started says it is nested; its name goes there, the row unfolds what it said", () => {
    const onOpenAgent = mock((_id: string) => undefined);
    const from = { kind: "session" as const, id: "s_design", name: "Design session" };
    const { container, rerenderWith } = renderView({ items: [{ id: "r1", kind: "agent-report", at: NOW, from: { ...from, nested: true }, text: "The mockup is ready.", folded: false }], onOpenAgent });
    fireEvent.click(screen.getByRole("button", { name: "Open Design session" }));
    expect([onOpenAgent.mock.calls, container.textContent!.includes("The mockup is ready.")]).toEqual([[["s_design"]], false]);
    fireEvent.click(screen.getByRole("button", { name: "Message from nested session Design session" }));
    expect(container.textContent).toContain("The mockup is ready.");
    rerenderWith({ items: [{ id: "r2", kind: "agent-report", at: NOW, from, text: "x", folded: false }] });
    expect(screen.getByRole("button", { name: "Message from session Design session" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Open Design session" })).toBeNull();
  });

  test("a report is one folded row; opened, a long one shows its first part and Show more", () => {
    const { container } = renderView({ items: EVENTS });
    const long = [...EVENTS].find((e) => e.kind === "task-notification" && e.status === "completed" && e.report !== undefined)!;
    expect(container.querySelector(".cl-conv-folded__body")).toBeNull();
    // happy-dom lays nothing out: the opened body is 600 tall.
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", { configurable: true, get: () => 600 });
    try {
      fireEvent.click(container.querySelector(`[data-key="${long.id}"] .cl-conv-folded__toggle`)!);
    } finally {
      delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight;
    }
    const more = screen.getByRole("button", { name: "Show more" });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(more);
    expect(screen.getByRole("button", { name: "Show less" }).getAttribute("aria-expanded")).toBe("true");
  });

  test("messages from other sessions and plugins name their sender, never the user", () => {
    const { container } = renderView({ items: EVENTS });
    const titles = [...container.querySelectorAll(".cl-conv-folded__toggle")].map((t) => t.getAttribute("aria-label"));
    expect(titles).toEqual(expect.arrayContaining(["Message from agent OpenCode", "Message from bot Luna", "Message from plugin Tarot panel"]));
    for (const row of container.querySelectorAll(".cl-conv-folded__toggle")) fireEvent.click(row);
    expect(screen.getByText(/joined the turn/)).toBeTruthy();
    // A plugin's message (conversation.post, an MCP Apps page's ui/message) says it is a plugin's and
    // is never a user bubble.
    const fromPlugin = container.querySelector('[data-kind="agent-report"][data-from="plugin"]') as HTMLElement;
    expect(fromPlugin.textContent).toContain("plugin tarot-panel");
    // lane B's plugin_message: plain text, as a plugin's note is, and it says when an app page sent it.
    expect(fromPlugin.querySelector(".cl-conv-md")).toBeNull();
    expect(fromPlugin.textContent).toContain("from its app page");
    expect(fromPlugin.closest(".cl-conv-user")).toBeNull();
    for (const bubble of container.querySelectorAll(".cl-conv-user")) expect(bubble.textContent).not.toContain("pinned");
  });

  test("Shorten chat asks for compaction once and leaves the stored prompt alone", async () => {
    const calls: unknown[] = [];
    const { container } = renderView({ items: [{ kind: "note", id: "n-history", at: at(0, 1, 0), text: "History", tone: "error", shorten: true, failureDetail: "tool_result" }],
      onTryAgain: async (action) => { calls.push(action); } });
    expect(container.querySelector(".cl-conv-note__text")?.textContent).toBe("History");
    expect(container.querySelector("details")?.open).toBe(false);
    expect(container.querySelector("details")?.textContent).toContain("tool_result");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Shorten chat" })); });
    expect(calls).toEqual(["shorten"]);
    expect(screen.queryByRole("button", { name: "Shorten chat" })).toBeNull();
    expect(screen.getByText("Chat shortened. Send a message to continue.")).toBeTruthy();
  });

  test("Try again: a button on the latest failed turn's note, one click calls the host once, a refusal shows its reason, and none without the host's callback", async () => {
    const failed = { kind: "note", id: "n-fail", at: at(0, 1, 0), text: "The turn ended with an error.", tone: "error", retry: true } as const;
    const calls: number[] = [];
    const { container } = renderView({ items: [failed], onTryAgain: () => { calls.push(1); return Promise.resolve({ sent: true }); } });
    const button = screen.getByRole("button", { name: "Try again" });
    expect(container.querySelector(".cl-conv-note")?.contains(button)).toBe(true);
    await act(async () => { fireEvent.click(button); });
    expect(calls).toEqual([1]);
    cleanup();
    renderView({ items: [failed], onTryAgain: () => Promise.reject(new Error("a turn is running")) });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Try again" })); });
    expect(screen.getByRole("alert").textContent).toBe("a turn is running");
    cleanup();
    renderView({ items: [failed] });
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    cleanup();
    renderView({ items: [{ ...failed, retry: undefined } as never], onTryAgain: () => Promise.resolve() });
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  test("notes are plain text and name a plugin's or a hook's source", () => {
    const { container } = renderView({ items: NOTES });
    expect(screen.getByRole("separator", { name: "Alpha summarized the conversation up to here" })).toBeTruthy();
    const sources = [...container.querySelectorAll(".cl-conv-note__source")].map((n) => n.textContent);
    expect(sources).toEqual(["Tarot panel (plugin tarot-panel)", "Hook from lint-guard", "Story mode (plugin story-mode)"]);
    // A plugin's divider can copy the core's words, but never its look: it names who drew it.
    const plugin = container.querySelector('.cl-conv-divider[data-from="plugin"]') as HTMLElement;
    expect(plugin.getAttribute("aria-label")).toBe("Story mode (plugin story-mode): Alpha summarized the conversation up to here");
    // Names the plugin chose sit in <bdi>, so bidi controls in them can't reorder the label.
    expect([...plugin.querySelectorAll("bdi")].map((b) => b.textContent)).toEqual(["Story mode", "story-mode"]);
    expect(container.querySelector('.cl-conv-note[data-tone="error"]')).toBeTruthy();
    cleanup();
    const plain = renderView({ items: [{ kind: "note", id: "n-md", at: at(0, 1, 0), text: "**not bold**", from: { kind: "plugin", id: "p", name: "P" } }] });
    const text = plain.container.querySelector(".cl-conv-note__text") as HTMLElement;
    expect(text.textContent).toBe("P (plugin p): **not bold**");
    expect(text.querySelector("strong")).toBeNull();
  });
});

describe("spots", () => {
  test("a renderer replaces one message kind, and extras draw under every message", () => {
    function Speech({ item }: { item: { text: string } }): ReactNode {
      return <div>speech: {item.text}</div>;
    }
    renderView({
      items: [user(at(0, 1, 0), "hi"), bot(at(0, 1, 0), "hello")],
      renderers: { bot: Speech },
      renderMessageExtra: (item) => <span>extra for {item.kind}</span>,
    });
    expect(screen.getByText("speech: hello")).toBeTruthy();
    expect(screen.getByText("extra for user")).toBeTruthy();
    expect(screen.getByText("extra for bot")).toBeTruthy();
  });

  test("expanding a run survives new items arriving", () => {
    const items = TOOLS.slice(0, 3);
    const { rerenderWith } = renderView({ items });
    fireEvent.click(screen.getByRole("button", { name: /Ran 2 commands/ }));
    act(() => rerenderWith({ items: [...items, bot(at(0, 15, 0), "more")] }));
    expect(screen.getByRole("button", { name: /Ran 2 commands/ }).getAttribute("aria-expanded")).toBe("true");
  });
});

describe("the conversation.message spot", () => {
  test("each entry gets lane B's props: { bot, session, item, ctx }; under tool, item is the run", () => {
    const seen: string[] = [];
    renderView({
      session: "s_alpha",
      items: [note(at(0, 1, 0), "A note"), tool(at(0, 1, 1), { name: "Bash", detail: "ls" }), tool(at(0, 1, 1), { name: "Read", detail: "a.md" })],
      renderers: {
        note: ({ bot, session, item, ctx }) => {
          seen.push(`note ${bot.id}/${bot.name} ${session} ${item.kind} ${typeof ctx.actions}`);
          return null;
        },
        tool: ({ bot, session, item }) => {
          seen.push(`tool ${bot.id} ${session} ${item.kind} ${item.calls.map((c) => c.name).join("+")}`);
          return null;
        },
      },
    });
    expect(seen).toEqual(["note alpha/Alpha s_alpha note object", "tool alpha s_alpha tool Bash+Read"]);
  });
});


describe("a long transcript's cost per streamed word", () => {
  test("a streamed word draws the streaming row again, not the rows that didn't change", () => {
    const drawn = new Map<string, number>();
    const count = (id: string) => drawn.set(id, (drawn.get(id) ?? 0) + 1);
    const User = ({ item }: { item: { id: string; text: string } }) => { count(item.id); return <p>{item.text}</p>; };
    const Bot = ({ item }: { item: { id: string; text: string } }) => { count(item.id); return <p>{item.text}</p>; };
    const history: ConversationItem[] = [];
    for (let i = 0; i < 40; i++) {
      history.push(user(at(0, 1, i * 2), `question ${i}`));
      history.push(bot(at(0, 1, i * 2 + 1), `answer ${i}`));
    }
    const streaming = (text: string) => ({ ...bot(at(0, 2, 0), text), id: "streaming", streaming: true }) as ConversationItem;
    // The host projects the transcript again for each word: every item a new object with the same data.
    const fresh = (items: ConversationItem[]) => items.map((i) => structuredClone(i));
    const renderers = { user: User as never, bot: Bot as never };
    const { rerenderWith } = renderView({ items: [...history, streaming("Hel")], renderers, onCopy: () => undefined });
    drawn.clear();
    rerenderWith({ items: [...fresh(history), streaming("Hello")], renderers, onCopy: () => undefined });
    rerenderWith({ items: [...fresh(history), streaming("Hello th")], renderers, onCopy: () => undefined });
    expect(drawn.get("streaming")).toBe(2);
    expect([...drawn.keys()].filter((k) => k !== "streaming")).toEqual([]);
  });
});

describe("following the bottom around a waiting card", () => {
  function scrolled(container: HTMLElement) {
    const viewport = container.querySelector(".cl-conv__viewport") as HTMLElement;
    const m = { top: 0 };
    Object.defineProperty(viewport, "scrollHeight", { configurable: true, get: () => 2000 });
    Object.defineProperty(viewport, "clientHeight", { configurable: true, get: () => 400 });
    Object.defineProperty(viewport, "scrollTop", { configurable: true, get: () => m.top, set: (v: number) => { m.top = Math.min(v, 1600); } });
    return { viewport, m };
  }
  const before = APPROVAL_PENDING.filter((i) => i.kind !== "approval");
  const answered = APPROVAL_PENDING.map((i) => (i.kind === "approval" ? { ...i, state: "approved" as const } : i));
  const original = HTMLElement.prototype.scrollIntoView;

  test("a card taller than the view leaves the view above the bottom; answered, a reader who didn't move follows again", () => {
    HTMLElement.prototype.scrollIntoView = function () {};
    try {
      const { container, rerenderWith } = renderView({ items: before });
      const { viewport, m } = scrolled(container);
      rerenderWith({ items: [...before] });
      m.top = 1600;
      fireEvent.scroll(viewport);
      // The card shows its buttons: the view stops above the bottom (the browser's scroll, reported as one).
      rerenderWith({ items: APPROVAL_PENDING });
      m.top = 1300;
      fireEvent.scroll(viewport);
      // Answered (a press in its sealed frame, never in the view): the view goes back to the bottom and follows.
      rerenderWith({ items: answered });
      expect(m.top).toBe(1600);
      rerenderWith({ items: [...answered, bot(at(0, 16, 5), "And done.")] });
      expect(m.top).toBe(1600);
      expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
    } finally {
      HTMLElement.prototype.scrollIntoView = original;
    }
  });

  const intoView = HTMLElement.prototype.scrollIntoView;
  test("a view at rest at its end stays there when the message box grows, however it came to rest there; while rows still find their height it doesn't", async () => {
    const original = globalThis.ResizeObserver;
    const told: (() => void)[] = [];
    globalThis.ResizeObserver = class {
      constructor(private readonly cb: () => void) {}
      observe(el: Element) { if (el.classList.contains("cl-conv__viewport")) told.push(this.cb); }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    HTMLElement.prototype.scrollIntoView = function () {};
    try {
      for (const [quiet, shorter] of [[true, false], [true, true], [false, false]] as const) {
        told.length = 0;
        const items = [{ ...user(at(0, 1, 0), "one"), seq: 1 }, bot(at(0, 1, 1), "two")] as ConversationItem[];
        const { container, rerenderWith, unmount } = renderView({ items });
        const { viewport, m } = scrolled(container);
        rerenderWith({ items, goTo: { seq: 1, ask: 1 } });
        // Not at the end yet as it was looked at; it comes to stand there without a word (the box beside it got smaller).
        m.top = 1000;
        // (The message gone to is held in its place for a second.)
        await act(() => new Promise((r) => setTimeout(r, 1_050)));
        // The column's height and the view's: the box takes its room from either.
        let height = 2000, view = 400;
        Object.defineProperty(viewport, "scrollHeight", { configurable: true, get: () => height });
        Object.defineProperty(viewport, "clientHeight", { configurable: true, get: () => view });
        Object.defineProperty(viewport, "scrollTop", { configurable: true, get: () => m.top, set: (v: number) => { m.top = Math.min(v, height - view); } });
        for (const tell of told) tell();
        m.top = 1600;
        if (quiet) await new Promise((r) => setTimeout(r, 450));
        if (shorter) view = 270; else height = 2130;
        for (const tell of told) tell();
        expect(m.top).toBe(quiet ? 1730 : 1600);
        // One who reads further up isn't taken to the end by what comes in above them.
        m.top = 900;
        fireEvent.scroll(viewport);
        await new Promise((r) => setTimeout(r, 450));
        height = 6130;
        for (const tell of told) tell();
        expect(m.top).toBe(900);
        unmount();
      }
    } finally { globalThis.ResizeObserver = original; HTMLElement.prototype.scrollIntoView = intoView; }
  }, 20_000);

  test("opened at a message a search found, a view that comes to rest at its end follows it again; one that rests further up doesn't", async () => {
    HTMLElement.prototype.scrollIntoView = function () {};
    try {
      for (const [stands, ends] of [[1600, 1600], [700, 700]] as const) {
        const items = [{ ...user(at(0, 1, 0), "one"), seq: 1 }, bot(at(0, 1, 1), "two")] as ConversationItem[];
        const { container, rerenderWith, unmount } = renderView({ items });
        const { viewport, m } = scrolled(container);
        rerenderWith({ items, goTo: { seq: 1, ask: 1 } });
        m.top = stands;
        // (The message gone to is held in its place for a second.)
        await act(() => new Promise((r) => setTimeout(r, 1_050)));
        // What is sent next is drawn below: 200 points more.
        Object.defineProperty(viewport, "scrollHeight", { configurable: true, get: () => 2200 });
        Object.defineProperty(viewport, "scrollTop", { configurable: true, get: () => m.top, set: (v: number) => { m.top = Math.min(v, 1800); } });
        rerenderWith({ items: [...items, user(at(0, 1, 2), "What is on these pictures")], goTo: { seq: 1, ask: 1 } });
        expect(m.top).toBe(stands === 1600 ? 1800 : ends);
        unmount();
      }
    } finally { HTMLElement.prototype.scrollIntoView = original; }
  });

  test("the message box growing over the view (pictures put in it) keeps the end in sight for who was there, so what they send next is seen", () => {
    const original = globalThis.ResizeObserver;
    // As the browser's: what is watched by its content alone isn't told of a padding that grew, and the box's height is the column's padding.
    const told: (() => void)[] = [];
    globalThis.ResizeObserver = class {
      constructor(private readonly cb: () => void) {}
      observe(el: Element, o?: ResizeObserverOptions) { if (el.classList.contains("cl-conv__column") && o?.box === "border-box") told.push(this.cb); }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    try {
      const items = [user(at(0, 1, 0), "one"), bot(at(0, 1, 1), "two")];
      const { container, rerenderWith } = renderView({ items });
      const { viewport, m } = scrolled(container);
      rerenderWith({ items: [...items, bot(at(0, 1, 2), "three")] });
      expect(m.top).toBe(1600);
      Object.defineProperty(viewport, "scrollHeight", { configurable: true, get: () => 2150 });
      Object.defineProperty(viewport, "scrollTop", { configurable: true, get: () => m.top, set: (v: number) => { m.top = Math.min(v, 1750); } });
      for (const tell of told) tell();
      expect(m.top).toBe(1750);
      // One who reads further up isn't moved by it.
      m.top = 300;
      fireEvent.scroll(viewport);
      for (const tell of told) tell();
      expect(m.top).toBe(300);
    } finally { globalThis.ResizeObserver = original; }
  });

  test("content growing under a view pinned to the bottom (a row drawn at its real size, the window narrowing) keeps it following; the reader scrolling up doesn't", () => {
    const items = [user(at(0, 1, 0), "one"), bot(at(0, 1, 1), "two")];
    const { container, rerenderWith } = renderView({ items });
    const { viewport, m } = scrolled(container);
    rerenderWith({ items: [...items, bot(at(0, 1, 2), "three")] });
    expect(m.top).toBe(1600);
    // The content grew below the view after it pinned itself (scrollHeight 2000 → 2600): the scroll the browser reports
    // leaves it 600 px above the bottom, at the place it pinned, so it still follows the next output.
    Object.defineProperty(viewport, "scrollHeight", { configurable: true, get: () => 2600 });
    Object.defineProperty(viewport, "scrollTop", { configurable: true, get: () => m.top, set: (v: number) => { m.top = Math.min(v, 2200); } });
    fireEvent.scroll(viewport);
    rerenderWith({ items: [...items, bot(at(0, 1, 2), "three"), bot(at(0, 1, 3), "four")] });
    expect(m.top).toBe(2200);
    expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
    // The reader scrolls up from there: they keep their place.
    m.top = 1500;
    fireEvent.scroll(viewport);
    rerenderWith({ items: [...items, bot(at(0, 1, 2), "three"), bot(at(0, 1, 3), "four"), bot(at(0, 1, 4), "five")] });
    expect(m.top).toBe(1500);
  });

  test("a reader who scrolled while the card waited keeps their place after it is answered", () => {
    HTMLElement.prototype.scrollIntoView = function () {};
    try {
      const { container, rerenderWith } = renderView({ items: before });
      const { viewport, m } = scrolled(container);
      m.top = 1600;
      fireEvent.scroll(viewport);
      rerenderWith({ items: APPROVAL_PENDING });
      fireEvent.wheel(viewport);
      m.top = 900;
      fireEvent.scroll(viewport);
      rerenderWith({ items: answered });
      expect(m.top).toBe(900);
    } finally {
      HTMLElement.prototype.scrollIntoView = original;
    }
  });

  test("a reader who wasn't following when the card came isn't moved when it is answered", () => {
    HTMLElement.prototype.scrollIntoView = function () {};
    try {
      const { container, rerenderWith } = renderView({ items: before });
      const { viewport, m } = scrolled(container);
      // Following at first: new output puts it at the bottom; then the reader scrolls up.
      rerenderWith({ items: [...before, bot(at(0, 16, 1), "One more.")] });
      expect(m.top).toBe(1600);
      m.top = 300;
      fireEvent.scroll(viewport);
      rerenderWith({ items: APPROVAL_PENDING });
      rerenderWith({ items: answered });
      expect(m.top).toBe(300);
    } finally {
      HTMLElement.prototype.scrollIntoView = original;
    }
  });
});

describe("the window's title bar over the view (spec §5.5: a covered card counts as hidden)", () => {
  test("a pending card is marked as waiting; an answered one is not", () => {
    const { container, rerenderWith } = renderView({ items: APPROVAL_PENDING });
    const unit = container.querySelector<HTMLElement>('.cl-conv__unit[data-unit="approval"]')!;
    expect(unit.hasAttribute("data-pending")).toBe(true);
    const answered = APPROVAL_PENDING.map((i) => (i.kind === "approval" ? { ...i, state: "approved" as const } : i));
    rerenderWith({ items: answered });
    expect(container.querySelector('.cl-conv__unit[data-unit="approval"]')?.hasAttribute("data-pending")).toBe(false);
  });

  test("waiting cards are one stack, in order and drawn once; the oldest keeps its words when the room is short, and the transcript holds none of them", async () => {
    const second = approval(at(0, 16, 4), { cardId: "card-second" });
    const third = approval(at(0, 16, 5), { cardId: "card-third" });
    const { container } = await renderSettled({ items: [...APPROVAL_PENDING, second, third] });
    const stack = container.querySelector<HTMLElement>(".cl-conv__stack")!;
    expect(stack.getAttribute("data-count")).toBe("3");
    const units = [...stack.querySelectorAll<HTMLElement>(":scope > .cl-conv__unit")];
    expect(units.map((u) => u.hasAttribute("data-keeps"))).toEqual([true, false, false]);
    expect(units.every((u) => u.hasAttribute("data-pending"))).toBe(true);
    expect(units.every((u) => u.querySelector(".cl-conv-approval__buttons > [data-open-card]:first-child") !== null)).toBe(true);
    // It stands after the transcript, at the conversation's end.
    expect(stack.previousElementSibling?.classList.contains("cl-conv__column")).toBe(true);
    expect(stack.nextElementSibling).toBeNull();
    // Never drawn twice: no waiting card in the transcript's column.
    expect(container.querySelectorAll(".cl-conv__column .cl-conv__unit[data-pending]")).toHaveLength(0);
  });

  test("a card that starts waiting is brought into view, to the nearest edge", async () => {
    const calls: { el: Element; arg: unknown }[] = [];
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement, arg?: boolean | ScrollIntoViewOptions) {
      calls.push({ el: this, arg });
    };
    try {
      const before = APPROVAL_PENDING.filter((i) => i.kind !== "approval");
      const { container, rerenderWith } = await renderSettled({ items: before }, APPROVAL_PENDING);
      expect(calls).toHaveLength(0);
      await rerenderWith({ items: APPROVAL_PENDING });
      // The card at once (its buttons come with its sealed frames as they size themselves: the next test).
      expect(calls[0]!.el).toBe(container.querySelector('.cl-conv__unit[data-pending]')!);
      expect(calls[0]!.arg).toEqual({ block: "nearest" });
      const after = calls.length;
      // The same card again is no news: no second jump.
      await rerenderWith({ items: [...APPROVAL_PENDING, bot(at(0, 16, 3), "Waiting for your OK.")] });
      expect(calls).toHaveLength(after);
    } finally {
      HTMLElement.prototype.scrollIntoView = original;
    }
  });

  test("a waiting card that grows (its sealed frames sizing themselves) is brought into view again, its buttons included, at most once a frame", async () => {
    const calls: Element[] = [];
    const original = HTMLElement.prototype.scrollIntoView;
    const originalRO = globalThis.ResizeObserver;
    const originalRaf = globalThis.requestAnimationFrame;
    const originalCancel = globalThis.cancelAnimationFrame;
    let frames: FrameRequestCallback[] = [];
    globalThis.requestAnimationFrame = ((fn: FrameRequestCallback) => frames.push(fn)) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = (() => { frames = []; }) as typeof cancelAnimationFrame;
    const nextFrame = () => { const due = frames; frames = []; for (const fn of due) fn(0); };
    const observers: { cb: ResizeObserverCallback; targets: Element[] }[] = [];
    class FakeRO {
      targets: Element[] = [];
      constructor(public cb: ResizeObserverCallback) { observers.push(this); }
      observe(t: Element) { this.targets.push(t); }
      unobserve() {}
      disconnect() { this.targets = []; }
    }
    globalThis.ResizeObserver = FakeRO as unknown as typeof ResizeObserver;
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      calls.push(this);
    };
    const grow = (unit: Element, height: number) => {
      for (const o of observers) if (o.targets.includes(unit)) o.cb([{ target: unit, contentRect: { height } } as unknown as ResizeObserverEntry], o as unknown as ResizeObserver);
    };
    try {
      const { container, rerenderWith } = await renderSettled({ items: APPROVAL_PENDING });
      const unit = container.querySelector('.cl-conv__unit[data-pending]')!;
      const first = calls.length;
      const toUnit = () => calls.slice(first).filter((el) => el === unit).length;
      const toButtons = () => calls.slice(first).filter((el) => el.classList.contains("cl-conv-approval__buttons")).length;
      // Its frames sizing themselves one after another in one frame: brought into view once, at the frame (each time is a
      // layout of the whole view), never once per growth.
      grow(unit, 120);
      grow(unit, 200);
      grow(unit, 320);
      expect(toUnit()).toBe(0);
      nextFrame();
      expect(toUnit()).toBe(1);
      expect(toButtons()).toBe(1);
      grow(unit, 400);
      nextFrame();
      expect(toUnit()).toBe(2);
      expect(toButtons()).toBe(2);
      // Shrinking or the same size is no reason to move the reader.
      grow(unit, 400);
      grow(unit, 300);
      nextFrame();
      expect(toUnit()).toBe(2);
      // Answered, it is no longer watched, and a frame still due does nothing.
      grow(unit, 500);
      await rerenderWith({ items: APPROVAL_PENDING.map((i) => (i.kind === "approval" ? { ...i, state: "approved" as const } : i)) });
      grow(unit, 600);
      nextFrame();
      expect(toUnit()).toBe(2);
    } finally {
      HTMLElement.prototype.scrollIntoView = original;
      globalThis.ResizeObserver = originalRO;
      globalThis.requestAnimationFrame = originalRaf;
      globalThis.cancelAnimationFrame = originalCancel;
    }
  });
});

describe("reply files", () => {
  const FILES: ConversationItem[] = [
    bot(at(0, 14, 0), "here you go", {
      seq: 41,
      files: [
        { n: 1, name: "cat.png", kind: "picture", state: "ok", previewUrl: "data:image/jpeg;base64,QUJD", path: "home/Studio/cat.png", seq: 41 },
        { n: 2, name: "report.pdf", kind: "file", state: "ok", path: "home/Studio/report.pdf", seq: 41 },
      ],
    }),
    { kind: "files", id: "f42", at: at(0, 14, 1), seq: 42, caption: "the build", files: [{ n: 1, name: "app.dmg", kind: "file", state: "ok", path: "home/Studio/app.dmg", seq: 42 }] },
  ];

  test("a picture draws inline and a file as a chip; a click opens by entry", async () => {
    const onReplyFile = mock(async (_seq: number, _n: number, _action: string) => ({ exists: true }));
    const r = await renderSettled({ items: FILES, onReplyFile });
    const img = r.container.querySelector("img.cl-conv-reply__img") as HTMLImageElement | null;
    expect(img?.getAttribute("src")).toBe("data:image/jpeg;base64,QUJD");
    expect(img?.getAttribute("alt")).toBe("cat.png");
    fireEvent.click(within(r.container).getByText("report.pdf").closest("button")!);
    expect(onReplyFile).toHaveBeenCalledWith(41, 2, "open");
    fireEvent.click(within(r.container).getByText("app.dmg").closest("button")!);
    expect(onReplyFile).toHaveBeenCalledWith(42, 1, "open");
    expect(within(r.container).getByText("the build")).toBeTruthy();
  });

  test("a file the host says is gone shows its name greyed with not found", async () => {
    const onReplyFile = mock(async (_seq: number, n: number, action: string) => (action === "stat" && n === 2 ? { exists: false } : { exists: true }));
    const r = await renderSettled({ items: FILES, onReplyFile });
    await act(() => settle(2));
    const chip = within(r.container).getByText("report.pdf").closest("button") as HTMLButtonElement;
    expect(chip.dataset.gone).toBe("");
    expect(chip.textContent).toContain("not found");
    expect((chip as HTMLButtonElement).disabled).toBe(true);
  });
});

test("turns follow the log, preview without moving, jump by row and leave pending cards clear", () => {
  const onPin = mock(async (_seq: number | readonly number[], _on: boolean) => undefined);
  const items = longConversation(4).map((item, i) => (item.kind === "bot" ? { ...item, seq: i } : item));
  const first = items.findIndex((i) => i.kind === "bot"), second = items.findIndex((i, n) => n > first && i.kind === "user");
  const last = items.findLastIndex((i, n) => n < second && i.kind === "bot");
  const props = { items, session: "turn-test", navigateTurns: true, onPin };
  const { container, rerenderWith } = renderView(props);
  const log = screen.getByRole("log");
  expect(container.querySelector(".cl-turns")).toBeNull();
  Object.defineProperties(log, {
    scrollHeight: { configurable: true, value: 1600 },
    clientHeight: { configurable: true, value: 400 },
    clientWidth: { configurable: true, value: 800 },
  });
  const rows = [...log.querySelectorAll<HTMLElement>('[data-unit="user"]')];
  rows.forEach((row, i) => { row.getBoundingClientRect = () => ({ top: i * 400 - log.scrollTop } as DOMRect); });
  log.scrollTop = 410;
  fireEvent.scroll(log);
  const ticks = [...container.querySelectorAll<HTMLButtonElement>(".cl-turns__tick")];
  expect(ticks.length).toBe(4);
  expect(ticks[1]!.getAttribute("aria-current")).toBe("location");
  // They show near their edge, and while the person scrolls: not at rest, nor as an answer grows.
  const shown = () => container.querySelector(".cl-turns")!.hasAttribute("data-awake");
  const box = container.querySelector<HTMLElement>(".cl-conv")!;
  expect(shown()).toBe(false);
  fireEvent.pointerMove(box, { clientX: 300 });
  expect(shown()).toBe(false);
  fireEvent.pointerMove(box, { clientX: 20 });
  expect(shown()).toBe(true);
  fireEvent.pointerLeave(box);
  expect(shown()).toBe(false);
  fireEvent.wheel(log);
  fireEvent.scroll(log);
  expect(shown()).toBe(true);
  fireEvent.mouseEnter(ticks[0]!);
  expect(container.querySelector(".cl-turns__answer")?.textContent).toContain("Step 1 is done");
  expect(log.scrollTop).toBe(410);
  // A turn's mark is its answer's pin.
  fireEvent.click(container.querySelector(".cl-turns__mark")!);
  expect(onPin.mock.calls).toEqual([[last, true]]);
  rerenderWith({ ...props, pinned: new Set([last]) });
  expect(ticks[0]!.getAttribute("aria-label")).toContain("pinned");
  fireEvent.click(container.querySelector(".cl-turns__mark")!);
  expect(onPin.mock.calls.at(-1)).toEqual([last, false]);
  // Two pinned answers of one turn go by one press.
  const more = items.toSpliced(last + 1, 0, { ...items[last]!, id: "more", seq: 900 } as never);
  rerenderWith({ ...props, items: more, pinned: new Set([last, 900]) });
  fireEvent.click(container.querySelector(".cl-turns__mark")!);
  expect(onPin.mock.calls.at(-1) as unknown).toEqual([[last, 900], false]);
  rerenderWith(props);
  rows[0]!.scrollIntoView = mock(() => {});
  fireEvent.click(ticks[0]!);
  expect(rows[0]!.scrollIntoView).toHaveBeenCalledTimes(1);
  act(() => ticks[0]!.focus());
  ticks[3]!.scrollIntoView = mock(() => {});
  fireEvent.keyDown(ticks[0]!, { key: "End" });
  expect(document.activeElement).toBe(ticks[3]!);
  fireEvent.keyDown(ticks[3]!, { key: "Escape" });
  expect(container.querySelector(".cl-turns__preview")).toBeNull();
  rerenderWith({ ...props, items: [...props.items, ...APPROVAL_PENDING] });
  expect(container.querySelector(".cl-turns")).toBeNull();
});

test("a finished answer has a pin: pressed it says so by itself, and a refusal stands under the answer in the engine's words", async () => {
  const items = [{ id: "u1", kind: "user", at: NOW, text: "Which?" }, { id: "b1", kind: "bot", at: NOW, text: "Oak.", seq: 7 }] as never;
  const onPin = mock(async (_seq: number | readonly number[], _on: boolean): Promise<unknown> => { throw new Error("This session has 50 pinned answers already. Take one off first."); });
  const { rerenderWith } = renderView({ items, onPin });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Pin" })); });
  expect(onPin.mock.calls).toEqual([[7, true]]);
  expect(document.querySelector(".cl-conv-bot__note")?.textContent).toContain("Take one off first.");
  rerenderWith({ items, onPin, pinned: new Set([7]) });
  expect(screen.getByRole("button", { name: "Unpin" }).getAttribute("aria-pressed")).toBe("true");
  cleanup();
  renderView({ items });
  expect(screen.queryByRole("button", { name: "Pin" })).toBeNull();
});

// A message's delivery as the conversation shows it (lead L10's M6 fields, read as unknown): the queued mark on every kind of
// message event and how it clears, "Not delivered" with its reason, the refused agent start's line, and a start card's rows.
import { sealedTextOf, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, render, screen } from "@testing-library/react";
import { ConversationView } from "../client/ConversationView";
import { project, type CoreEvent } from "../client/project";
import type { ConversationItem } from "../client/types";
import { approval, at, BOT, DEVICE, FORMAT, NO_INTERNET, NO_INTERNET_CARD, NOW, SEALED_CARDS } from "../gallery/fixtures";
import { mockRuntime } from "../gallery/mock-runtime";
import { STOPPED_BEFORE_RUN_WHY } from "../client/types";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

afterEach(cleanup);

const T = 1_781_270_000_000;
/** One event of each kind that becomes a message, queued, with its own seq. */
const MESSAGES: { type: string; extra: CoreEvent }[] = [
  { type: "user_message", extra: { text: "Also check the logs", device: "dev_studio" } },
  { type: "bot_message", extra: { from: "luna", fromSession: "s_luna", text: "The deploy finished." } },
  { type: "session_message", extra: { fromSession: "s_other", text: "A word from another session." } },
  { type: "agent_message", extra: { agent: "a_1", text: "Half way." } },
  { type: "agent_finished", extra: { agent: "a_1", backend: "codex", stopReason: "end_turn", text: "Done.", transcript: "bots/alpha/agents/a_1" } },
  { type: "note", extra: { from: { kind: "core" }, label: "Servers", text: "Two servers were added." } },
  { type: "plugin_message", extra: { from: { kind: "plugin", pluginId: "blender" }, text: "Render the next frame." } },
];
const ev = (type: string, seq: number, extra: CoreEvent = {}): CoreEvent => ({ type, seq, sessionId: "s_alpha", ts: T + seq * 1000, ...extra });
const queued = (m: { type: string; extra: CoreEvent }, seq: number): CoreEvent => ev(m.type, seq, { ...m.extra, disposition: "queued" });
const deliveryOf = (events: CoreEvent[], seq: number) => (project(events).items.find((i) => i.id.endsWith(String(seq))) as { delivery?: unknown } | undefined)?.delivery;

describe("a queued message", () => {
  for (const m of MESSAGES) {
    test(`${m.type} carries the Queued mark, and a turn that starts with it clears it`, () => {
      const first = [ev("turn_started", 1), queued(m, 2)];
      expect(deliveryOf(first, 2)).toEqual({ state: "queued" });
      expect(deliveryOf([...first, ev("turn_completed", 3, { stopReason: "end_turn" }), ev("turn_started", 4, { messages: [2] })], 2)).toBeUndefined();
    });

    test(`${m.type}: a message_delivery taken clears it`, () => {
      const first = [queued(m, 2)];
      expect(deliveryOf(first, 2)).toEqual({ state: "queued" });
      expect(deliveryOf([...first, ev("message_delivery", 3, { messages: [2], state: "taken" })], 2)).toBeUndefined();
    });
  }

  test("a start that says its request is told apart clears it all the same, and the word that it went out changes nothing here", () => {
    const begun = [queued(MESSAGES[0]!, 2), ev("turn_started", 3, { messages: [2], tellsSent: true })];
    expect(deliveryOf(begun, 2)).toBeUndefined();
    expect(project([...begun, ev("message_delivery", 4, { messages: [2], state: "taken" })]).items).toEqual(project(begun).items);
  });

  test("other dispositions and a log written before the field carry no mark", () => {
    for (const disposition of ["turn", "folded", "interrupted", "note", undefined]) {
      expect(deliveryOf([ev("user_message", 2, { text: "hi", ...(disposition ? { disposition } : {}) })], 2)).toBeUndefined();
    }
  });

  test("a turn that names other messages leaves it queued; one that names it with others clears only it", () => {
    const events = [queued(MESSAGES[0]!, 2), queued(MESSAGES[5]!, 3)];
    expect(deliveryOf([...events, ev("turn_started", 4, { messages: [9] })], 2)).toEqual({ state: "queued" });
    const both = [...events, ev("turn_started", 4, { messages: [2] })];
    expect(deliveryOf(both, 2)).toBeUndefined();
    expect(deliveryOf(both, 3)).toEqual({ state: "queued" });
  });

  test("put back in line (waiting) it is queued again", () => {
    const events = [queued(MESSAGES[0]!, 2), ev("turn_started", 3, { messages: [2] }), ev("message_delivery", 4, { messages: [2], state: "waiting" })];
    expect(deliveryOf(events, 2)).toEqual({ state: "queued" });
  });

  test("an unknown shape in messages is skipped, never thrown on", () => {
    const events = [queued(MESSAGES[0]!, 2), ev("turn_started", 3, { messages: "2" }), ev("message_delivery", 4, { messages: [null, "x", { seq: 2 }], state: "taken" })];
    expect(deliveryOf(events, 2)).toBeUndefined();
  });
});

describe("where the person's waiting messages stand over the box", () => {
  const words = (events: CoreEvent[]) => project(events, { waitingAbove: true }).items.map((i) => (i as { text?: string }).text);
  const said = ev("assistant_message", 3, { text: "Still at it." });

  test("the person's last message is counted from the moment it is sent, over the box or not; nobody else's is", () => {
    expect(project([said]).sent).toBe(0);
    const sent = [ev("user_message", 1, { text: "one" }), said, queued(MESSAGES[0]!, 4)];
    expect(project(sent, { waitingAbove: true }).sent).toBe(4);
    expect(project([...sent, ...MESSAGES.slice(1).map((m, n) => ev(m.type, 5 + n, m.extra))], { waitingAbove: true }).sent).toBe(4);
  });
  const waits = queued(MESSAGES[0]!, 2);

  test("the conversation has one only once a turn takes it, and then where that was", () => {
    expect(words([waits, said])).toEqual(["Still at it."]);
    expect(words([waits, said, ev("turn_started", 4, { messages: [2] })])).toEqual(["Still at it.", "Also check the logs"]);
    expect(words([waits, said, ev("message_delivery", 4, { messages: [2], state: "taken" })])).toEqual(["Still at it.", "Also check the logs"]);
  });

  test("one another session sent keeps its place and its mark", () => {
    expect(words([queued(MESSAGES[2]!, 2), said])).toEqual(["A word from another session.", "Still at it."]);
  });
});

test("a message the person took back leaves the conversation", () => {
  const events = [queued(MESSAGES[0]!, 2), ev("message_delivery", 3, { messages: [2], state: "not_delivered", why: "you took it back", takenBack: true })];
  expect(project(events).items).toEqual([]);
});

test("a bot's message is corrected in its place, and one it took back leaves with its files", () => {
  const events = [
    ev("assistant_message", 2, { text: "It leaves at 9:14." }), ev("reply_files", 3, { files: [{ n: 1, name: "plan.pdf", kind: "file", state: "ok", written: "/x/plan.pdf" }] }),
    ev("assistant_message", 4, { text: "From platform 3." }), ev("message_changed", 5, { message: "m2-aaaaa", of: 2, text: "It leaves at 9:40." }),
  ];
  const words = (more: CoreEvent[]) => project([...events, ...more]).items.map((x) => (x.kind === "bot" ? x.text : x.kind === "files" ? x.files[0]!.name : x.kind));
  expect(words([])).toEqual(["It leaves at 9:40.", "plan.pdf", "From platform 3."]);
  expect(words([ev("message_delivery", 6, { messages: [2, 3], message: "m2-aaaaa", state: "not_delivered", takenBack: true })])).toEqual(["From platform 3."]);
});

describe("not delivered", () => {
  test("a message_delivery with not_delivered marks the named message with its reason", () => {
    const events = [queued(MESSAGES[1]!, 2), ev("message_delivery", 3, { messages: [2], state: "not_delivered", why: "its turn failed" })];
    expect(deliveryOf(events, 2)).toEqual({ state: "not_delivered", why: "its turn failed" });
  });

  test("without a reason it still says so", () => {
    expect(deliveryOf([queued(MESSAGES[0]!, 2), ev("message_delivery", 3, { messages: [2], state: "not_delivered" })], 2)).toEqual({ state: "not_delivered" });
  });

  test("the reason is one line, cut to 500 characters", () => {
    const why = `a\n${"b".repeat(600)}`;
    const d = deliveryOf([queued(MESSAGES[0]!, 2), ev("message_delivery", 3, { messages: [2], state: "not_delivered", why })], 2) as { why: string };
    expect(d.why.includes("\n")).toBe(false);
    expect(d.why.length).toBe(500);
  });
});

describe("the refused agent start", () => {
  test("is a note: the backend, then the reason", () => {
    const { items } = project([ev("agent_start_refused", 5, { backend: "codex", reason: "The tool was refused: the person declined it." })]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "note", text: "Codex wasn't started: The tool was refused: the person declined it." });
  });

  test("names the backend by its registry name when the host knows it", () => {
    const { items } = project([ev("agent_start_refused", 5, { backend: "codex", reason: "No." })], { backend: () => "OpenAI Codex" });
    expect(items[0]).toMatchObject({ text: "OpenAI Codex wasn't started: No." });
  });

  test("one with no backend or no reason draws nothing", () => {
    expect(project([ev("agent_start_refused", 5, { backend: "codex" }), ev("agent_start_refused", 6, { reason: "x" })]).items).toEqual([]);
  });
});

function view(items: readonly ConversationItem[], cards = {}, pending: string[] = []) {
  return render(
    <TestLayer runtime={mockRuntime({ cards, pending })}>
      <ConversationView bot={BOT} now={NOW} device={DEVICE} format={FORMAT} items={items} />
    </TestLayer>,
  );
}

describe("what shows", () => {
  test("every kind of queued message shows a muted Queued mark; a cleared one shows none", () => {
    const events = MESSAGES.map((m, i) => queued(m, 2 + i));
    const { items } = project(events);
    const { container } = view(items);
    expect(container.querySelectorAll('[data-delivery="queued"]')).toHaveLength(MESSAGES.length);
    expect(screen.getAllByText("Queued")).toHaveLength(MESSAGES.length);
    cleanup();
    const cleared = project([...events, ev("turn_started", 20, { messages: MESSAGES.map((_, i) => 2 + i) })]);
    expect(view(cleared.items).container.querySelector("[data-delivery]")).toBeNull();
  });

  test("Not delivered shows with the reason, the danger tone on the words alone", () => {
    const { items } = project([queued(MESSAGES[0]!, 2), ev("message_delivery", 3, { messages: [2], state: "not_delivered", why: "its turn failed" })]);
    const { container } = view(items);
    const mark = container.querySelector('[data-delivery="not_delivered"]')!;
    expect(mark.textContent).toBe("Not delivered: its turn failed");
    expect(mark.querySelector(".cl-conv-delivery__word")?.textContent).toBe("Not delivered");
    expect(container.querySelector('[data-delivery="queued"]')).toBeNull();
  });

  test("a message the person stopped before it ran reads Not run, muted, and never Not delivered", () => {
    const { items } = project([queued(MESSAGES[0]!, 2), ev("message_delivery", 3, { messages: [2], state: "not_delivered", why: STOPPED_BEFORE_RUN_WHY })]);
    const { container } = view(items);
    const mark = container.querySelector("[data-delivery]")!;
    expect(mark.textContent).toBe("Not run: you pressed Stop before it ran");
    expect(mark.getAttribute("data-delivery")).toBe("not_run");
    expect(mark.querySelector(".cl-conv-delivery__word")).toBeNull();
    expect(container.textContent).not.toContain("Not delivered");
  });

  test("any other reason still reads Not delivered with it", () => {
    const { items } = project([queued(MESSAGES[0]!, 2), ev("message_delivery", 3, { messages: [2], state: "not_delivered", why: "you pressed Stop" })]);
    const { container } = view(items);
    expect(container.querySelector("[data-delivery]")!.textContent).toBe("Not delivered: you pressed Stop");
  });

  test("the refused start reads as one line", () => {
    const { items } = project([ev("agent_start_refused", 5, { backend: "codex", reason: "The person declined it." })]);
    view(items);
    expect(screen.getByText("Codex wasn't started: The person declined it.")).toBeTruthy();
  });
});

describe("the manager's start card", () => {
  const START = "card-start";
  const CARDS = {
    [START]: {
      title: "Start Codex without a sandbox?",
      what: "This agent has no sandbox MOSS can count on here.",
      source: "Agent's name Codex · Started by You · Folder ~/work/site",
      detail: "Why no sandbox · Agent codex · Version 1.2 · Program /usr/local/bin/codex",
      computer: "Studio",
    },
  };
  const items = [approval(at(0, 16, 3), { cardId: START, cardKind: "change", computer: "Studio", options: [{ id: "approve", kind: "approve" }, { id: "deny", kind: "deny" }] })];
  const fieldsOf = (el: ParentNode) => [...el.querySelectorAll('iframe[data-moss-sealed^="field:"]')].map((f) => (f as HTMLElement).dataset.mossSealed!.slice(6));

  test("places its title and source rows first, and the detail only behind Show everything", async () => {
    const { container } = view(items, CARDS, [START]);
    await act(() => settle(6));
    const card = container.querySelector(`[data-moss-card="${START}"]`) as HTMLElement;
    // The kind's own fields, in order (a field the card lacks draws nothing); no detail until asked.
    expect(fieldsOf(card).slice(0, 3)).toEqual(["title", "source", "what"]);
    expect(fieldsOf(card)).not.toContain("detail");
    expect(card.querySelector('[data-slot="detail"]')).toBeNull();
    const toggle = screen.getByRole("button", { name: "Show everything this approves" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await act(async () => { toggle.click(); await settle(6); });
    const opened = container.querySelector(`[data-moss-card="${START}"]`) as HTMLElement;
    expect(fieldsOf(opened).slice(0, 3)).toEqual(["title", "source", "what"]);
    expect(fieldsOf(opened).filter((f) => f === "detail")).toEqual(["detail"]);
    expect(fieldsOf(opened).indexOf("detail")).toBeGreaterThan(fieldsOf(opened).indexOf("source"));
    expect(sealedTextOf(opened.querySelector('[data-slot="detail"] iframe')!)).toContain("Program /usr/local/bin/codex");
    expect(screen.getByRole("button", { name: "Show less" }).getAttribute("aria-expanded")).toBe("true");
  });

  test("the detail is clamped to a bounded number of lines and no other kind places it", async () => {
    const { container } = view([...items, approval(at(0, 16, 4), { cardId: "card-tool", cardKind: "tool", options: [{ id: "approve", kind: "approve" }, { id: "deny", kind: "deny" }] }), approval(at(0, 16, 5), { cardId: "card-confirm", cardKind: "confirm", pluginId: "tarot-panel" })],
      { ...CARDS, "card-tool": { title: "Run", summary: "Alpha wants to run a command", detail: '{"command":"ls"}' }, "card-confirm": { title: "A plugin asks", detail: "rows" } }, [START, "card-tool", "card-confirm"]);
    await act(() => settle(6));
    for (const b of screen.getAllByRole("button", { name: "Show everything this approves" })) await act(async () => { b.click(); await settle(6); });
    expect(container.querySelectorAll('[data-slot="detail"]')).toHaveLength(1);
    expect(container.querySelector(`[data-moss-card="${START}"] [data-slot="detail"]`)).not.toBeNull();
  });
});

describe("the no-internet card", () => {
  test("is its title, one sentence, Wait and Allow: nothing to open", async () => {
    const { container } = view(NO_INTERNET, { [NO_INTERNET_CARD]: SEALED_CARDS[NO_INTERNET_CARD]! }, [NO_INTERNET_CARD]);
    await act(() => settle(6));
    const card = container.querySelector(`[data-moss-card="${NO_INTERNET_CARD}"]`) as HTMLElement;
    expect(sealedTextOf(card.querySelector('[data-slot="what"] iframe')!)).toBe("LFM3-VL 2B answers until the connection is back.");
    expect(screen.queryByRole("button", { name: "Show everything this approves" })).toBeNull();
    expect([...card.querySelectorAll('iframe[data-moss-sealed^="button:"]')].map((f) => (f as HTMLElement).dataset.mossSealed)).toEqual(["button:wait", "button:allow"]);
  });
});

describe("the stop-before-run reason", () => {
  test("is the protocol's constant of the same name", async () => {
    const path = resolve(import.meta.dir, "../../../../../packages/protocol/src/sessions.ts");
    const mod: { STOPPED_BEFORE_RUN_WHY?: unknown } = existsSync(path) ? await import(path) : {};
    if (typeof mod.STOPPED_BEFORE_RUN_WHY !== "string") {
      console.log("skipped: packages/protocol has no STOPPED_BEFORE_RUN_WHY yet (lead L10's M18 is not on this tree)");
      return;
    }
    expect(STOPPED_BEFORE_RUN_WHY).toBe(mod.STOPPED_BEFORE_RUN_WHY);
  });
});

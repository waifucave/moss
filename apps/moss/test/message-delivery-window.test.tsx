// The window draws a message's delivery: a muted Queued mark on the person's bubble, a report and a note while a message waits for
// the next turn, "Not delivered" with its reason when it was dropped, and the same message coming again changes it in place.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { onCaughtError } from "../../../packages/app-release/src/reply-log";
import type { BotRow, ConversationPage, Message, MossBridge, Warning } from "../src/shared/view";

GlobalRegistrator.register();
const noop = new Proxy({}, { get: () => () => undefined });
(HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () => noop;
// (The stand-in browser has no popovers, which the menu of a held message stands in.)
(HTMLElement.prototype as { showPopover?: () => void }).showPopover ??= () => {};
afterAll(async () => { await GlobalRegistrator.unregister(); });

const { act, render, cleanup, fireEvent } = await import("@testing-library/react");
const { createElement: h } = await import("react");
const { Conversation } = await import("../src/window/conversation/Conversation");
const { Bell } = await import("../src/window/Bell");
const { breakMarkdown } = await import("../../../plugins/moss/plugins/conversation/test/throw-markdown");

afterEach(() => cleanup());

function bridgeFor(page: ConversationPage, live: { fn?: (b: string, m: Message) => void }): MossBridge {
  const fns = new Set<(b: string, m: Message) => void>();
  live.fn = (b, m) => { for (const f of fns) f(b, m); };
  return {
    conversation: async () => page, onMessage: (fn: (b: string, m: Message) => void) => { fns.add(fn); return () => { fns.delete(fn); }; },
    markRead: () => {}, cardFrame: async () => undefined, onCardHeight: () => () => {}, releaseAttachments: () => {}, openLink: async () => true, onCardSaid: () => () => {},
  } as unknown as MossBridge;
}
const bot: BotRow = { id: "kite", name: "Kite", mood: "idle", unread: false };
const settle = () => act(async () => { await new Promise((res) => setTimeout(res, 30)); });

describe("what a bot can't say itself", () => {
  const warn = (seq: number, warning: Warning, text: string): Message => ({ id: `s:${seq}`, seq, at: seq, from: "note", text, warning });
  const cards = () => [...document.querySelectorAll<HTMLElement>("[data-warning]")].map((c) => [c.dataset.warning, c.textContent]);

  test("each kind is a card, orange, and red for a model that has ended; of each kind only the newest; any message takes them away", async () => {
    const live: { fn?: (b: string, m: Message) => void } = {};
    window.moss = bridgeFor({ bot: "kite", hasMore: false, messages: [
      { id: "s:1", seq: 1, at: 1, from: "user", text: "On time?" },
      warn(2, "model_ended", "A has ended."), warn(3, "local_model", "The local model."), warn(4, "plan", "95 %."), warn(5, "waiting_for_allowance", "Used up."),
      warn(6, "waiting_for_internet", "No internet, once."), warn(7, "waiting_for_internet", "No internet, again."),
    ] }, live);
    render(h(Conversation, { bot, cards: [] } as never));
    await settle();
    expect(cards()).toEqual([["red", "A has ended."], ["orange", "The local model."], ["orange", "95 %."], ["orange", "Used up."], ["orange", "No internet, again."]]);
    // The person's next message; the wait is said again for it, and goes with the bot's answer.
    await act(async () => live.fn!("kite", { id: "s:8", seq: 8, at: 8, from: "user", text: "Hello?" }));
    expect(cards()).toEqual([]);
    await act(async () => live.fn!("kite", warn(9, "waiting_for_internet", "No internet.")));
    expect(cards()).toEqual([["orange", "No internet."]]);
    await act(async () => live.fn!("kite", { id: "s:10", seq: 10, at: 10, from: "bot", text: "It is." }));
    expect(cards()).toEqual([]);
  });
});

describe("behind the bell", () => {
  test("a warning is a line in its card's colours before what MOSS has to say otherwise; open, its sentence and Dismiss", async () => {
    const dismissed: string[] = [];
    window.moss = { noticesSeen: async () => true, noticesDismiss: async (id: string) => { dismissed.push(id); return true; } } as unknown as MossBridge;
    const item = (id: string, at: number, more: object = {}) => ({ id, text: id, at, count: 1, seen: false, ...more });
    render(h(Bell, { cards: [], bots: [], notices: { unseen: 3, items: [item("A version is ready", 3), item("No internet", 2, { warning: "waiting_for_internet", said: "It is sent later." }), item("A has ended", 1, { warning: "model_ended", said: "B answers." })] } } as never));
    await act(async () => { fireEvent.click(document.querySelector(".bell > button")!); });
    const lines = () => [...document.querySelectorAll<HTMLElement>(".notification")];
    expect(lines().map((l) => [l.dataset.tint, l.querySelector(".notification__title")!.textContent])).toEqual([["orange", "No internet"], ["red", "A has ended"], [undefined, "A version is ready"]]);
    await act(async () => { fireEvent.click(lines()[0]!.querySelector(".notification__line")!); });
    expect(lines()[0]!.querySelector(".notification__said")!.textContent).toBe("It is sent later.");
    await act(async () => { fireEvent.click(lines()[0]!.querySelector(".notification__dismiss")!); });
    expect(dismissed).toEqual(["No internet"]);
  });
});

const { StreamingMarkdown } = await import("../../../plugins/moss/plugins/conversation/client/Markdown");

test("the next words retry the same reply, with one diagnostic and no message or stack", () => {
  const part = "**Late train**";
  const broken = breakMarkdown(part, part + " at");
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  const error = spyOn(console, "error").mockImplementation(() => {});
  try {
    const view = (words: string) => h(StreamingMarkdown, { text: words });
    const r = render(view(part), { onCaughtError });
    expect(r.container.textContent).toBe(part);
    expect(r.container.querySelector("strong")).toBeNull();
    r.rerender(view(part));
    r.rerender(view(part + " at"));
    expect(r.container.querySelector("[data-reply-plain]")?.textContent).toBe(part + " at");
    expect(warn.mock.calls).toEqual([["reply: Markdown failed (RangeError)"]]);
    expect(error.mock.calls).toEqual([]);
    r.rerender(view(part + " at noon"));
    expect(r.container.querySelector("strong")?.textContent).toBe("Late train");
    expect(r.container.querySelector("[data-reply-plain]")).toBeNull();
  } finally { warn.mockRestore(); error.mockRestore(); broken.mockRestore(); }
});

describe("the window's delivery marks", () => {
  test("a reply arriving while a reset page is on its way stays after the replacement history", async () => {
    const live: { fn?: (b: string, m: Message) => void } = {};
    let reset!: (bot: string) => void, finish!: (page: ConversationPage) => void;
    const message = (seq: number, text: string): Message => ({ id: "s:" + seq, seq, at: seq, from: "bot", text });
    const page = (...messages: Message[]): ConversationPage => ({ bot: bot.id, hasMore: false, messages });
    window.moss = {
      ...bridgeFor(page(message(1, "Old history")), live),
      onConversationReset: (fn) => { reset = fn; return () => {}; },
    };
    const r = render(h(Conversation, { bot, cards: [], panelOpen: false, onPanel: () => {} }));
    await settle();
    window.moss.conversation = () => new Promise<ConversationPage>((resolve) => { finish = resolve; });
    await act(async () => reset(bot.id));
    const rows = () => [...r.container.querySelectorAll(".bubble--bot")].map(b => b.textContent);
    expect(rows()).toEqual(["Old history"]);
    await act(async () => live.fn!(bot.id, message(2, "Just arrived")));
    await act(async () => finish(page(message(1, "New history"))));
    expect(rows()).toEqual(["New history", "Just arrived"]);
  });

  test("a page arriving above an open thread leaves it open, but a new separate answer closes it", async () => {
    const live: { fn?: (b: string, m: Message) => void } = {};
    const first: Message = { id: "s:2", seq: 2, at: 2, from: "user", message: "m2-aaaaa", text: "When?" };
    const reply: Message = { id: "s:3", seq: 3, at: 3, from: "bot", message: "m3-aaaaa", text: "Friday", thread: first.id, replyTo: first.id };
    let finish!: (page: ConversationPage) => void;
    window.moss = {
      ...bridgeFor({ bot: bot.id, hasMore: false, messages: [] }, live),
      conversation: async (bot, before) => before === undefined ? { bot, hasMore: true, before: 2, messages: [first, reply] }
        : new Promise<ConversationPage>((resolve) => { finish = resolve; }),
      react: async () => ({ ok: true }),
    };
    const media = window.matchMedia.bind(window);
    window.matchMedia = ((q: string) => q.includes("reduced-motion") ? { ...media(q), matches: true } : media(q)) as typeof window.matchMedia;
    try {
      const r = render(h(Conversation, { bot, cards: [], panelOpen: false, onPanel: () => {} }));
      await settle();
      await act(async () => { fireEvent.scroll(r.container.querySelector(".messages")!); });
      await act(async () => { fireEvent.click(r.container.querySelector(".said-quote")!); });
      expect(r.container.querySelector(".thread")).toBeTruthy();
      await act(async () => finish({ bot: bot.id, hasMore: false, messages: [{ id: "s:1", seq: 1, at: 1, from: "bot", text: "Older" }] }));
      expect(r.container.querySelector(".thread")).toBeTruthy();
      await act(async () => live.fn!(bot.id, { id: "s:4", seq: 4, at: 4, from: "bot", text: "New topic" }));
      expect(r.container.querySelector(".thread")).toBeNull();
    } finally { window.matchMedia = media; }
  });

  for (const place of ["chat", "thread", "small window", "file chat"]) test(`one reply that throws leaves the ${place} open with its words`, async () => {
    const text = "**Late train**\n\nPlatform 3 <b>east</b>";
    const broken = breakMarkdown(text);
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const first: Message = { id: "s:1", from: "user", text: "Which platform?", at: 1, seq: 1, message: "m1-aaaaa" };
    const reply: Message = { id: "s:2", from: "bot", text, at: 2, seq: 2, message: "m2-aaaaa", replyTo: first.id, thread: first.id };
    const last: Message = { id: "s:3", from: "bot", text: "See **you** there.", at: 3, seq: 3, message: "m3-aaaaa", thread: first.id, replyTo: reply.id, replied: { from: "bot", text } };
    const messages = [first, reply, last];
    // The conversation beside a file begins with the first question after the page opened.
    if (place === "file chat") for (const m of messages) m.at += Date.now() + 1000;
    window.moss = { ...bridgeFor({ bot: "kite", hasMore: false, messages: place === "thread" ? [last] : messages }, {}),
      replyThread: async () => ({ messages, more: false }), react: async () => ({ ok: true }) } as unknown as MossBridge;
    try {
      const { container } = render(h(Conversation, { bot, away: place === "file chat", ...(place === "small window" ? { smallStop: { current: undefined } } : {}), cards: [], panelOpen: false, onPanel: () => {} }), { onCaughtError });
      await settle();
      if (place === "thread") { await act(async () => { fireEvent.click(container.querySelector(".said-quote")!); }); await settle(); }
      const log = container.querySelector(place === "thread" ? ".thread" : place === "file chat" ? ".file-talk" : ".messages");
      expect(log?.querySelector('[data-message="s:2"] .bubble--bot')?.textContent).toBe(text);
      expect(log?.querySelector("strong")?.textContent).toBe("you");
      expect(log?.textContent).toContain(first.text);
      expect(container.querySelector("textarea")).toBeTruthy();
      expect(warn.mock.calls.filter(([line]) => String(line).startsWith("reply: "))).toEqual([["reply: Markdown failed (RangeError)"]]);
    } finally { warn.mockRestore(); broken.mockRestore(); }
  });

  test("a message read only in the thread keeps its reaction and can be answered there", async () => {
    const root: Message = { id: "s:4", seq: 4, at: 4, from: "bot", message: "m4-aaaaa", text: "Which train?", ownReactions: { "0": "👍" } };
    const last: Message = { id: "s:1714", seq: 1714, at: 1714, from: "user", message: "m1714-aaaaa", text: "The early one", replyTo: root.id, thread: root.id, replied: { from: "bot", text: root.text } };
    const asked: string[] = [], sent: (string | undefined)[] = [];
    window.moss = {
      ...bridgeFor({ bot: bot.id, hasMore: true, before: last.seq, messages: [last] }, {}),
      replyThread: async (_bot, message) => { asked.push(message); return { messages: [root, last], more: false }; },
      react: async () => ({ ok: true }),
      send: async (_bot, _text, _images, _files, _about, replyTo) => { sent.push(replyTo); return { ok: true }; },
    };
    const media = window.matchMedia.bind(window);
    window.matchMedia = ((q: string) => q.includes("reduced-motion") ? { ...media(q), matches: true } : media(q)) as typeof window.matchMedia;
    try {
      const r = render(h(Conversation, { bot, cards: [], panelOpen: false, onPanel: () => {} }));
      await settle();
      await act(async () => { fireEvent.click(r.container.querySelector(".said-quote")!); });
      expect(r.container.querySelector(".thread .reaction--own")?.textContent).toBe("👍");
      await act(async () => { fireEvent.contextMenu(r.container.querySelector(".thread .bubble--bot")!); });
      await act(async () => { fireEvent.click(r.getByRole("menuitem", { name: "Reply" })); });
      expect(r.container.querySelector(".thread")).toBeTruthy();
      const field = r.container.querySelector("textarea")!;
      fireEvent.change(field, { target: { value: "Actually the last one" } });
      await act(async () => { fireEvent.keyDown(field, { key: "Enter" }); });
      expect(asked).toEqual([last.message!]);
      expect(sent).toEqual([root.message]);
      expect(r.container.querySelectorAll("[data-moss-transcript] [data-message]")).toHaveLength(1);
    } finally { window.matchMedia = media; }
  });

  test("a long thread offers the replies left out of its middle, without exposing the chat twice", async () => {
    const root: Message = { id: "s:1", seq: 1, at: 1, from: "user", message: "m1-aaaaa", text: "Which train?" };
    const reply = (n: number): Message => ({ id: "s:" + n, seq: n, at: n, from: "user", text: "Train " + n, message: "m" + n + "-aaaaa", replyTo: root.id, thread: root.id, replied: { from: "user", text: root.text } });
    const media = window.matchMedia.bind(window);
    window.matchMedia = ((q: string) => q.includes("reduced-motion") ? { ...media(q), matches: true } : media(q)) as typeof window.matchMedia;
    try {
      const read: (number | undefined)[] = [];
      window.moss = {
        ...bridgeFor({ bot: "kite", hasMore: false, messages: [] }, {}),
        conversation: async (bot, before) => {
          read.push(before);
          return { bot, hasMore: false, messages: before === undefined ? [reply(201)] : [root, reply(2), { ...root, id: "unrelated" }] };
        },
        replyThread: async () => ({ messages: [root, ...Array.from({ length: 199 }, (_, i) => reply(3 + i))], more: true }),
        react: async () => ({ ok: true }),
      };
      const r = render(h(Conversation, { bot, cards: [], panelOpen: false, onPanel: () => {} }));
      await settle();
      await act(async () => { fireEvent.click(r.container.querySelector(".said-quote")!); });
      const list = r.container.querySelector<HTMLElement>('.thread [role=log][aria-label=Replies]')!;
      expect(list.querySelectorAll("[data-message]")).toHaveLength(200);
      expect(r.container.querySelector("[data-moss-transcript]")?.hasAttribute("inert")).toBe(true);
      await act(async () => { fireEvent.click(r.getByText("Show earlier replies")); });
      expect(read).toEqual([undefined, 3]);
      expect([...list.querySelectorAll("[data-message]")].map(e => e.getAttribute("data-message"))).toEqual(Array.from({ length: 201 }, (_, i) => "s:" + (i + 1)));
      expect(list.textContent).not.toContain("Show earlier replies");
      await act(async () => { fireEvent.keyDown(window, { key: "Escape" }); });
      expect(r.container.querySelector("[data-moss-transcript]")?.hasAttribute("inert")).toBe(false);
    } finally { window.matchMedia = media; }
  });

  test("Queued sits on the person's bubble and a note; what only the bot is told isn't in its chat; a message with none shows none", async () => {
    const live: { fn?: (b: string, m: Message) => void } = {};
    (window as unknown as { moss: MossBridge }).moss = bridgeFor({ bot: "kite", hasMore: false, messages: [
      { id: "s:1", from: "user", text: "Also check the logs", at: 1_001, seq: 1, delivery: { state: "queued" } },
      { id: "s:2", from: "report", text: "Done.", at: 1_002, seq: 2, report: { title: "From Juniper", tone: "quiet", markdown: true }, delivery: { state: "queued" } },
      { id: "s:3", from: "note", text: "Servers: Two servers were added.", at: 1_003, seq: 3, delivery: { state: "queued" } },
      { id: "s:4", from: "user", text: "No mark here", at: 1_004, seq: 4 },
    ] }, live);
    const r = render(h(Conversation, { bot, cards: [], panelOpen: false, onPanel: () => {} }));
    await settle();
    const marks = [...r.container.querySelectorAll('[data-delivery="queued"]')];
    expect(marks.map((m) => m.textContent)).toEqual(["Queued", "Queued"]);
    expect(r.container.textContent).not.toContain("From Juniper");
    expect(r.container.querySelector("[data-bubble=note] [data-delivery]")).not.toBeNull();
    expect([...r.container.querySelectorAll(".bubble-row--user")].map((row) => row.querySelector("[data-delivery]") !== null)).toEqual([true, false]);
  });

  test("the same message again, taken, loses the mark in place; dropped, it says Not delivered and why", async () => {
    const live: { fn?: (b: string, m: Message) => void } = {};
    const first: Message = { id: "s:1", from: "user", text: "Also check the logs", at: 1_001, seq: 1, delivery: { state: "queued" } };
    (window as unknown as { moss: MossBridge }).moss = bridgeFor({ bot: "kite", hasMore: false, messages: [first] }, live);
    const r = render(h(Conversation, { bot, cards: [], panelOpen: false, onPanel: () => {} }));
    await settle();
    expect(r.container.querySelectorAll('[data-delivery="queued"]').length).toBe(1);
    const { delivery: _gone, ...taken } = first;
    await act(async () => { live.fn!("kite", taken); });
    expect(r.container.querySelector("[data-delivery]")).toBeNull();
    expect(r.container.querySelectorAll(".bubble--user").length).toBe(1);
    await act(async () => { live.fn!("kite", { ...first, delivery: { state: "not_delivered", why: "its turn failed" } }); });
    const mark = r.container.querySelector('[data-delivery="not_delivered"]')!;
    expect(mark.textContent).toBe("Not delivered: its turn failed");
    expect(mark.querySelector(".cl-conv-delivery__word")?.textContent).toBe("Not delivered");
    expect(r.container.querySelectorAll(".bubble--user").length).toBe(1);
  });

  test("a bot's message is corrected where it stands, and one taken back leaves with its files, while the conversation is open", async () => {
    const live: { fn?: (b: string, m: Message) => void } = {};
    const one: Message = { id: "s:1", from: "bot", text: "It leaves at 9:14.", at: 1_001, seq: 1, message: "m1-aaaaa" };
    const files: Message = { id: "s:2", from: "bot", text: "", at: 1_002, seq: 2, message: "m1-aaaaa", files: [{ name: "plan.pdf", kind: "file", n: 1, seq: 2 }] };
    (window as unknown as { moss: MossBridge }).moss = bridgeFor({ bot: "kite", hasMore: false, messages: [one, files] }, live);
    const r = render(h(Conversation, { bot, cards: [], panelOpen: false, onPanel: () => {} }));
    await settle();
    await act(async () => { live.fn!("kite", { ...one, text: "It leaves at 9:40.", edited: true }); });
    expect(r.container.textContent).toContain("9:40");
    expect(r.container.textContent).not.toContain("9:14");
    // (A card says the file's name and its type apart.)
    expect(r.container.querySelector(".attachment__name")?.textContent).toBe("plan");
    await act(async () => { live.fn!("kite", { id: "s:1", from: "bot", text: "", at: 1_001, seq: 1, message: "m1-aaaaa", takenBack: true }); live.fn!("kite", { ...files, gone: true }); });
    expect(r.container.textContent).not.toContain("9:40");
    expect(r.container.querySelector(".attachment__name")).toBeNull();
    // Where its words stood, that it was taken back.
    expect(r.container.querySelector(".bubble-gone")?.textContent).toBe("Kite took this message back");
    expect(r.container.textContent).not.toContain("Not delivered");
  });

  test("a reply names the message it answers, a press shows their whole thread, and what is written there answers its last; a bubble is reacted to by itself", async () => {
    const live: { fn?: (b: string, m: Message) => void } = {}, asked: unknown[] = [];
    const first: Message = { id: "s:1", from: "user", text: "Is one by the window?", at: 1_001, seq: 1, message: "m1-aaaaa" };
    const second: Message = { id: "s:2", from: "bot", text: "Both are now.", at: 1_002, seq: 2, message: "m2-aaaaa", replyTo: "s:1", thread: "s:1", replied: { from: "user", text: first.text } };
    const third: Message = { id: "s:9", from: "bot", text: "The way back too.\n\nShall I print them?", at: 1_009, seq: 9, message: "m9-aaaaa", replyTo: "s:2", thread: "s:1", replied: { from: "bot", text: second.text } };
    let takes = true;
    // Nothing moves: the stand-in browser ends no animation.
    const media = window.matchMedia.bind(window);
    window.matchMedia = ((q: string) => q.includes("reduced-motion") ? ({ matches: true, media: q, addEventListener: () => {}, removeEventListener: () => {} }) : media(q)) as typeof window.matchMedia;
    (window as unknown as { moss: MossBridge }).moss = { ...bridgeFor({ bot: "kite", hasMore: true, before: 9, messages: [{ ...third, reaction: undefined } as Message] }, live),
      replyThread: async (b: string, m: string) => { asked.push(["thread", b, m]); return { messages: [first, second, third], more: false }; },
      react: async (...a: unknown[]) => { asked.push(["react", ...a]); return takes ? { ok: true } : { ok: false, why: "MOSS isn't connected to its engine." }; },
      send: async (...a: unknown[]) => { asked.push(["send", ...a]); return { ok: true }; },
    } as unknown as MossBridge;
    const r = render(h(Conversation, { bot, cards: [], panelOpen: false, onPanel: () => {} }));
    await settle();
    // The message it answers isn't loaded: the environment says how it begins.
    const line = r.container.querySelector<HTMLButtonElement>(".said-quote")!;
    expect([line.textContent, line.disabled]).toEqual(["Both are now.", false]);
    await act(async () => { fireEvent.click(line); });
    await settle();
    expect([...r.container.querySelectorAll(".thread [data-message]")].map((m) => (m as HTMLElement).dataset.message)).toEqual(["s:1", "s:2", "s:9"]);
    await act(async () => { fireEvent.change(r.container.querySelector("textarea")!, { target: { value: "Yes please" } }); });
    await act(async () => { fireEvent.keyDown(r.container.querySelector("textarea")!, { key: "Enter" }); });
    await settle();
    expect(asked).toEqual([["thread", "kite", "m9-aaaaa"], ["send", "kite", "Yes please", [], [], undefined, "m9-aaaaa"]]);
    await act(async () => { fireEvent.keyDown(window, { key: "Escape" }); });
    await settle();
    expect(r.container.querySelector(".thread")).toBeNull();
    // Its second bubble by itself.
    const bubble = [...r.container.querySelectorAll(".messages:not(.thread__messages) .bubble--bot")].at(-1)!;
    const hold = async (emoji: string): Promise<void> => {
      await act(async () => { fireEvent.contextMenu(bubble); });
      await act(async () => { fireEvent.click(r.container.querySelector(`.held__bar [aria-label="React with ${emoji}"]`)!); });
    };
    const own = (): (string | null)[] => [...r.container.querySelectorAll(".reaction--own")].map((e) => e.textContent);
    await hold("👍");
    expect(asked.at(-1)).toEqual(["react", "kite", "m9-aaaaa", "👍", "1", "Shall I print them?"]);
    expect(own()).toEqual(["👍"]);
    await act(async () => { live.fn!("kite", { ...third, ownReactions: { "1": "👍" } }); });
    expect(own()).toEqual(["👍"]);
    // Taken away with a press on it; one the environment doesn't take goes again, with why.
    takes = false;
    await act(async () => { fireEvent.click(r.container.querySelector(".reaction--own")!); });
    await settle();
    expect(asked.at(-1)).toEqual(["react", "kite", "m9-aaaaa", null, "1", undefined]);
    expect(own()).toEqual(["👍"]);
    expect(r.container.textContent).toContain("MOSS isn't connected to its engine.");
    window.matchMedia = media;
  });

  test("a held bubble is the one that is answered: the line says its words, and in the thread the others of its message are paler", async () => {
    const live: { fn?: (b: string, m: Message) => void } = {}, sent: unknown[][] = [];
    const report: Message = { id: "s:2", from: "bot", text: "It runs at the new place.\n\n| Leaves | Price |\n|---|---|\n| 8:05 | 24 |\n\nCan you sign in there today?", at: 1_002, seq: 2, message: "m2-aaaaa" };
    const media = window.matchMedia.bind(window);
    window.matchMedia = ((q: string) => q.includes("reduced-motion") ? ({ matches: true, media: q, addEventListener: () => {}, removeEventListener: () => {} }) : media(q)) as typeof window.matchMedia;
    (window as unknown as { moss: MossBridge }).moss = { ...bridgeFor({ bot: "kite", hasMore: false, messages: [report] }, live),
      replyThread: async () => undefined, react: async () => ({ ok: true }), send: async (...a: unknown[]) => { sent.push(a); return { ok: true }; },
    } as unknown as MossBridge;
    const r = render(h(Conversation, { bot, cards: [], panelOpen: false, onPanel: () => {} }));
    await settle();
    const chat = (): Element[] => [...r.container.querySelectorAll(".messages:not(.thread__messages) .bubble--bot")];
    const pale = (): boolean[] => [...r.container.querySelectorAll(".thread .bubble--bot")].map((e) => e.hasAttribute("data-beside"));
    const answer = async (n: number, words: string): Promise<void> => {
      await act(async () => { fireEvent.contextMenu(chat()[n]!); });
      await act(async () => { fireEvent.click([...r.container.querySelectorAll(".held__menu button")].find((b) => b.textContent === "Reply")!); });
      await settle();
      expect(pale()).toEqual([0, 1, 2].map((i) => i !== n));
      await act(async () => { fireEvent.change(r.container.querySelector("textarea")!, { target: { value: words } }); });
      await act(async () => { fireEvent.keyDown(r.container.querySelector("textarea")!, { key: "Enter" }); });
      await settle();
    };
    await answer(2, "Yes, tonight after eight.");
    expect(sent.at(-1)).toEqual(["kite", "Yes, tonight after eight.", [], [], undefined, "m2-aaaaa", { piece: "2", words: "Can you sign in there today?" }]);
    const said = { from: "bot" as const, text: report.text };
    await act(async () => { live.fn!("kite", { id: "s:3", from: "user", text: "Yes, tonight after eight.", at: 1_003, seq: 3, message: "m3-aaaaa", replyTo: "s:2", thread: "s:2", replied: said, replyOn: { message: "m2-aaaaa", piece: "2", words: "Can you sign in there today?" } }); });
    await settle();
    expect(pale()).toEqual([true, true, false]);
    expect(r.container.querySelector(".said-quote")?.textContent).toBe("Can you sign in there today?");
    await act(async () => { fireEvent.keyDown(window, { key: "Escape" }); });
    await settle();
    // A table says what it is; both answered bubbles stand out then.
    await answer(1, "The early one.");
    expect((sent.at(-1)!.at(-1) as { words: string }).words).toStartWith("Table: Leaves, Price");
    await act(async () => { live.fn!("kite", { id: "s:4", from: "user", text: "The early one.", at: 1_004, seq: 4, message: "m4-aaaaa", replyTo: "s:2", thread: "s:2", replied: said, replyOn: { message: "m2-aaaaa", piece: "1", words: "Table: Leaves, Price\n8:05, 24" } }); });
    await settle();
    expect(pale()).toEqual([true, false, false]);
    expect([...r.container.querySelectorAll(".messages:not(.thread__messages) .said-quote")].map((e) => e.textContent)).toEqual(["Can you sign in there today?", "Table: Leaves, Price"]);
    // One from before replies said which bubble goes on with how the message begins.
    await act(async () => { live.fn!("kite", { id: "s:5", from: "user", text: "Good.", at: 1_005, seq: 5, message: "m5-aaaaa", replyTo: "s:2", thread: "s:2", replied: said }); });
    expect([...r.container.querySelectorAll(".messages:not(.thread__messages) .said-quote")].at(-1)?.textContent).toBe("It runs at the new place.");
    window.matchMedia = media;
  });

  test("messages an older environment gives no id have no reactions and no thread", async () => {
    (window as unknown as { moss: MossBridge }).moss = { ...bridgeFor({ bot: "kite", hasMore: false, messages: [{ id: "s:1", from: "bot", text: "Hello.", at: 1_001, seq: 1 }] }, {}), react: async () => ({ ok: true }) } as unknown as MossBridge;
    const r = render(h(Conversation, { bot, cards: [], panelOpen: false, onPanel: () => {} }));
    await settle();
    await act(async () => { fireEvent.contextMenu(r.container.querySelector(".bubble--bot")!); });
    expect(r.container.querySelector(".held__bar")).toBeNull();
    expect([...r.container.querySelectorAll(".held__menu button")].map((b) => b.textContent)).toEqual(["Copy"]);
  });

  test("an agent the bot started has its session's block once at its start, and again where the bot shows it later", async () => {
    const live: { fn?: (b: string, m: Message) => void } = {};
    const session = (title: string) => ["```moss-bot", JSON.stringify({ type: "session", id: "c_abc12345", title }), "```"].join("\n");
    (window as unknown as { moss: MossBridge }).moss = bridgeFor({ bot: "kite", hasMore: false, messages: [
      { id: "s:5", from: "bot", text: session("Move the settings page"), at: 1_005, opened: "c_abc12345" },
      { id: "s:6", from: "bot", text: `It is on its way.\n\n${session("The settings")}`, at: 1_006 },
      { id: "s:7", from: "user", text: "How is it going?", at: 1_007 },
      { id: "s:8", from: "bot", text: `Nearly there.\n\n${session("Asked for")}`, at: 1_008 },
      { id: "s:9", from: "bot", text: `It is done.\n\n${session("Much later")}`, at: 1_008 + 20 * 60_000 },
    ] }, live);
    const r = render(h(Conversation, { bot, cards: [], panelOpen: false, onPanel: () => {} }));
    await settle();
    expect([...r.container.querySelectorAll(".basic-session .basic-session__words > .basic-session__name")].map((n) => n.textContent)).toEqual(["Move the settings page", "Asked for", "Much later"]);
    expect(r.container.textContent).toContain("It is on its way.");
  });
});

describe("the status line and a held card", () => {
  test("the line shows while the bot works, with a card open or not", async () => {
    const live: { fn?: (b: string, m: Message) => void } = {};
    (window as unknown as { moss: MossBridge }).moss = bridgeFor({ bot: "kite", hasMore: false, messages: [
      { id: "s:6", from: "user", text: "Push it", at: 1_006 },
    ] }, live);
    const working: BotRow = { ...bot, mood: "working", tool: "Bash" };
    const r = render(h(Conversation, { bot: working, cards: [{ id: "c1", kind: "tool", place: "conversation", bot: "kite" }], panelOpen: false, onPanel: () => {} }));
    await settle();
    expect(r.container.querySelector("[data-status-line], .status-line")).not.toBeNull();
  });

  test("a message stopped before it ran says Not run, not Not delivered", async () => {
    const live: { fn?: (b: string, m: Message) => void } = {};
    (window as unknown as { moss: MossBridge }).moss = bridgeFor({ bot: "kite", hasMore: false, messages: [
      { id: "s:1", from: "user", text: "Also check the logs", at: 1_001, seq: 1, delivery: { state: "not_delivered", why: "you pressed Stop before this ran" } },
    ] }, live);
    const r = render(h(Conversation, { bot, cards: [], panelOpen: false, onPanel: () => {} }));
    await settle();
    const mark = r.container.querySelector("[data-delivery]")!;
    expect(mark.textContent).toBe("Not run: you pressed Stop before it ran");
    expect(mark.getAttribute("data-delivery")).toBe("not_run");
    expect(r.container.textContent).not.toContain("Not delivered");
  });
});

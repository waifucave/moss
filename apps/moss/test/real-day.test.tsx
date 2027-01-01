// Stops on the same day as the real window, with the order of the answers controlled here.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { MossEngine } from "../src/main/engine";
import { SealedFrames } from "../src/main/sealed";
import type { BotRow, Message, MossBridge } from "../src/shared/view";

GlobalRegistrator.register();
beforeAll(() => {
  try { GlobalRegistrator.register(); } catch { /* still the same document */ }
  (HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () => new Proxy({}, { get: () => () => {} });
});
afterAll(async () => { await GlobalRegistrator.unregister(); });
const { act, cleanup, fireEvent, render } = await import("@testing-library/react");
const { Conversation } = await import("../src/window/conversation/Conversation");
const { plainParagraph, replyPieces } = await import("../src/window/conversation/replyPieces");
const { knownSites } = await import("../src/window/conversation/knownSites");
const { MarkdownText } = await import("../../../plugins/moss/plugins/conversation/client/Markdown");
const { Finder } = await import("../src/window/list/Finder");
const { dragOf } = await import("../src/window/drags");
afterEach(cleanup);

const kite: BotRow = { id: "kite", name: "Kite", mood: "idle", unread: false };
const fern: BotRow = { ...kite, id: "fern", name: "Fern" };
const show = (bot: BotRow) => <Conversation bot={bot} cards={[]} panelOpen={false} onPanel={() => {}} />;
const sent: Message = { id: "s:4", seq: 4, from: "user", at: 4, text: "At nine" };
async function chat() {
  const drafts = new Map<string, string>();
  const listeners = new Set<(bot: string, m: Message) => void>();
  const hear = (bot: string, m: Message) => { for (const fn of listeners) fn(bot, m); };
  const api = window.moss = {
    onMessage(fn: typeof hear) { listeners.add(fn); return () => listeners.delete(fn); },
    markRead() {}, releaseAttachments() {},
    conversation: async (bot: string) => ({ bot, messages: [sent], hasMore: false }),
    menuDraft: async (bot: string) => drafts.get(bot) ?? "",
    menuAction: ({ bot, draft }: { bot: string; draft: string }) => drafts.set(bot, draft),
  } as unknown as MossBridge;
  const r = render(show(kite));
  await act(async () => {});
  const box = () => r.container.querySelector("textarea")!;
  const type = (value: string) => fireEvent.change(box(), { target: { value } });
  const enter = () => fireEvent.keyDown(box(), { key: "Enter" });
  const change = async (bot: BotRow) => { await act(async () => r.rerender(show(bot))); };
  return { api, drafts, r, hear, type, enter, box, change };
}

test("the next bot asks for its page with no previous bot's words under its name", async () => {
  const c = await chat();
  const asking: string[] = [];
  const wait = Promise.withResolvers<{ bot: string; messages: Message[]; hasMore: false }>();
  c.api.conversation = async bot => {
    asking.push(bot + "/" + c.r.container.querySelector(".messages")?.textContent);
    return wait.promise;
  };
  expect(c.r.container.querySelector(".messages")?.textContent).toContain(sent.text);
  await c.change(fern);
  expect(asking).toHaveLength(1);
  expect(asking[0]).toStartWith("fern/");
  expect(asking[0]).not.toContain(sent.text);
  await act(async () => { c.hear(fern.id, { ...sent, id: "f:6", seq: 6, text: "On the way" }); });
  await act(async () => { wait.resolve({ bot: fern.id, messages: [{ ...sent, id: "f:5", text: "Already here" }], hasMore: false }); });
  const rows = [...c.r.container.querySelectorAll(".bubble--user")].map(e => e.textContent);
  expect(rows).toEqual(["Already here", "On the way"]);
});

test("the empty step between two long pages does not take down and rebuild the soft edge", async () => {
  const c = await chat(), el = c.r.container.querySelector<HTMLElement>(".messages")!;
  const height = () => el.querySelector("[data-message]") ? 2_000 : 500;
  Object.defineProperties(el, {
    clientHeight: { value: 500 }, scrollHeight: { get: height },
    scrollTop: { get: () => height() - 500, set: () => {} },
  });
  fireEvent.scroll(el);
  expect(el.hasAttribute("data-at-start")).toBe(false);
  const next = Promise.withResolvers<{ bot: string; messages: Message[]; hasMore: false }>();
  c.api.conversation = () => next.promise;
  await c.change(fern);
  fireEvent.scroll(el);
  expect(el.querySelector("[data-message]")).toBeNull();
  expect(el.hasAttribute("data-at-start")).toBe(false);
  await act(async () => { next.resolve({ bot: fern.id, messages: [sent], hasMore: false }); });
  expect(el.hasAttribute("data-at-start")).toBe(false);
  c.api.conversation = async bot => ({ bot, messages: [], hasMore: false });
  await c.change(kite);
  expect(el.hasAttribute("data-at-start")).toBe(true);
});

test("plain replies have exactly the paragraph and bubble of the full renderer", async () => {
  const c = await chat();
  const lines = ["The entries agree. Page 42 is next.", "Café  às oito!", "来週は晴れです。", "It’s clear — shall we go?", "مرحبا"];
  c.api.conversation = async bot => ({
    bot, hasMore: false, messages: lines.map((text, i) => ({ id: "f:" + i, at: i, seq: i, from: "bot" as const, text })),
  });
  await c.change(fern);
  for (const [i, text] of lines.entries()) {
    expect(plainParagraph(text)).toBe(true);
    const ref = render(<MarkdownText text={text} rehypePlugins={[knownSites, replyPieces]} />);
    const expected = ref.container.firstElementChild!;
    const actual = c.r.container.querySelector(`[data-message="f:${i}"] .bubble--bot`)!;
    expect([actual.className, actual.getAttribute("data-bubble"), actual.innerHTML])
      .toEqual([expected.className, expected.getAttribute("data-bubble"), expected.innerHTML]);
    ref.unmount();
  }
  for (const text of ["A\nsecond line", "A **word**", "1. item", "A &amp; B", "Use `this`", "https://example.org", "Visit WWW.example.org", "mail@example.org", "A $formula$", "A space ", "A [link](https://example.org)"]) {
    expect(plainParagraph(text)).toBe(false);
  }
});

test("a second Enter while the same message is leaving sends only one copy", async () => {
  const c = await chat(), pending = Promise.withResolvers<{ ok: true }>();
  const calls: string[] = [];
  c.api.send = async (_, text) => { calls.push(text); return pending.promise; };
  c.type("Check Friday"); c.enter(); c.enter();
  await act(async () => pending.resolve({ ok: true }));
  expect(calls).toEqual(["Check Friday"]);
});

test("typing the next message before the first receipt keeps the new words in the box and its draft", async () => {
  const c = await chat(), pending = Promise.withResolvers<{ ok: true }>();
  c.api.send = () => pending.promise;
  c.type("Check Friday"); c.enter();
  c.type("Make it Saturday");
  await act(async () => pending.resolve({ ok: true }));
  expect([c.box().value, c.drafts.get("kite")]).toEqual(["Make it Saturday", "Make it Saturday"]);
});

for (const ok of [true, false]) test("switching bots while sending keeps the other bot’s words and status after " + (ok ? "success" : "refusal"), async () => {
  const c = await chat(), pending = Promise.withResolvers<Awaited<ReturnType<MossBridge["send"]>>>();
  c.api.send = () => pending.promise;
  c.type("Check Friday"); c.enter();
  await c.change(fern);
  c.type("Bring lunch");
  await act(async () => pending.resolve(ok ? { ok } : { ok, why: "Kite is offline." }));
  expect([c.box().value, c.r.container.querySelector(".composer__why")?.textContent]).toEqual(["Bring lunch", undefined]);
  await c.change(kite);
  expect(c.box().value).toBe(ok ? "" : "Check Friday");
});

test("what is attached to one bot's message is there again after a look at another bot, and why a message didn't go is said on coming back", async () => {
  const c = await chat(), pending = Promise.withResolvers<Awaited<ReturnType<MossBridge["send"]>>>();
  const sent: (readonly string[] | undefined)[] = [];
  c.api.pickAttachments = async () => [{ id: "p", name: "Plan.txt", kind: "file" }];
  c.api.send = async (_, __, ___, files) => { sent.push(files); return sent.length === 1 ? pending.promise : { ok: true }; };
  const names = () => [...c.r.container.querySelectorAll(".staged__item")].map((x) => x.getAttribute("title"));
  await act(async () => { fireEvent.click(c.r.container.querySelector('[aria-label="Attach files"]')!); });
  await c.change(fern);
  expect(names()).toEqual([]);
  await c.change(kite);
  expect(names()).toEqual(["Plan.txt"]);
  c.type("Check Friday"); c.enter();
  await c.change(fern);
  await act(async () => pending.resolve({ ok: false, why: "Kite is offline." }));
  expect(c.r.container.querySelector(".composer__why")).toBeNull();
  await c.change(kite);
  expect([c.box().value, names(), c.r.container.querySelector(".composer__why")?.textContent]).toEqual(["Check Friday", ["Plan.txt"], "Kite is offline."]);
  await act(async () => { c.enter(); });
  expect([sent, names()]).toEqual([[["p"], ["p"]], []]);
});

test("files on one bot's message and on another's are both there on going from one to the other and back", async () => {
  const c = await chat(), released: string[] = [];
  let at = "a";
  c.api.releaseAttachments = (ids) => { released.push(...ids); };
  c.api.pickAttachments = async () => Array.from({ length: 6 }, (_, i) => ({ id: at + i, name: `${at}${i}.txt`, kind: "file" as const }));
  const pick = () => act(async () => { fireEvent.click(c.r.container.querySelector('[aria-label="Attach files"]')!); });
  const names = () => [...c.r.container.querySelectorAll(".staged__item")].map((x) => x.getAttribute("title")![0]).join("");
  await pick();
  await c.change(fern);
  at = "b";
  await pick();
  await c.change(kite);
  expect([names(), released]).toEqual(["aaaaaa", []]);
  await c.change(fern);
  expect([names(), released]).toEqual(["bbbbbb", []]);
});

test("more attached to other bots' messages than MOSS holds: the longest left gives its own back and says so there", async () => {
  const c = await chat(), released: string[] = [];
  let at = "a";
  c.api.releaseAttachments = (ids) => { released.push(...ids); };
  c.api.pickAttachments = async () => Array.from({ length: 6 }, (_, i) => ({ id: at + i, name: `${at}${i}.txt`, kind: "file" as const }));
  const pick = () => act(async () => { fireEvent.click(c.r.container.querySelector('[aria-label="Attach files"]')!); });
  const held = () => c.r.container.querySelectorAll(".staged__item").length;
  await pick();
  await c.change(fern);
  at = "b";
  await pick();
  await c.change({ ...fern, id: "moth", name: "Moth" });
  expect(released).toEqual(["a0", "a1", "a2", "a3", "a4", "a5"]);
  await c.change(fern);
  expect([held(), c.r.container.querySelector(".composer__why")]).toEqual([6, null]);
  await c.change(kite);
  expect([held(), c.r.container.querySelector(".composer__why")?.textContent]).toEqual([0, "Too much was attached to other messages, so what was attached here is gone. Attach it again."]);
});

test("the first message on each same-named file carries the file in front", async () => {
  const c = await chat(), attached: (number | undefined)[] = [];
  c.api.handFile = async () => {};
  c.api.send = async (_, __, ___, ____, about) => { attached.push(about?.seq); return { ok: true }; };
  for (const seq of [8, 8, 27, 27]) {
    c.r.rerender(<Conversation bot={kite} cards={[]} panelOpen={false} onPanel={() => {}} away
      about={{ bot: kite.id, name: "Budget.xlsx", kind: "file", n: 1, seq }} />);
    c.type("Check this");
    await act(async () => { c.enter(); });
  }
  expect(attached).toEqual([8, undefined, 27, undefined]);
});

test("a file picker that returns after a switch cannot put its file on the other bot's message", async () => {
  const c = await chat(), picked = Promise.withResolvers<Awaited<ReturnType<MossBridge["pickAttachments"]>>>();
  const released: string[] = [];
  c.api.pickAttachments = () => picked.promise;
  c.api.releaseAttachments = ids => { released.push(...ids); };
  fireEvent.click(c.r.container.querySelector('[aria-label="Attach files"]')!);
  await c.change(fern);
  await act(async () => picked.resolve([{ id: "p", name: "Plan.txt", kind: "file" }]));
  expect(c.r.container.querySelectorAll(".staged__item")).toHaveLength(0);
  expect(released).toEqual(["p"]);
});

test("a preview arriving after the message replaces its placeholder in place", async () => {
  const c = await chat();
  const file = { kind: "image" as const, name: "Badge.png", sent: 1 };
  const msg: Message = { ...sent, id: "s:5", seq: 5, files: [file] };
  await act(async () => c.hear("kite", msg));
  expect(c.r.container.querySelectorAll("[data-attachment=image]")).toHaveLength(1);
  await act(async () => c.hear("kite", { ...msg, files: [{ ...file, preview: "data:image/jpeg;base64,QUJD" }] }));
  expect(c.r.container.querySelectorAll("[data-attachment=image] img")).toHaveLength(1);
  expect(c.r.container.querySelectorAll("[data-attachment=image]")).toHaveLength(1);
});

test("pictures picked, pasted, dropped and handed over share eight places, including two arrivals in one render", async () => {
  const c = await chat();
  const pic = (n: number) => ({ id: String(n), name: n + ".png", kind: "image" as const });
  const released: string[] = [], sent: string[][] = [];
  c.api.releaseAttachments = ids => { released.push(...ids); };
  c.api.pickAttachments = async () => [pic(1), pic(2)];
  c.api.dropAttachments = async files => files.map(f => pic(Number(f.name)));
  c.api.send = async (_, __, images) => { sent.push([...(images ?? [])]); return { ok: true }; };
  await act(async () => { fireEvent.click(c.r.container.querySelector('[aria-label="Attach files"]')!); });
  const files = (...ids: number[]) => ids.map(i => new File(["image"], String(i), { type: "image/png" }));
  await act(async () => {
    fireEvent.paste(c.box(), { clipboardData: { files: files(3, 4) } });
    fireEvent.drop(c.r.container.querySelector("[data-composer]")!, { dataTransfer: { files: files(5, 6), types: ["Files"] } });
  });
  await act(async () => c.r.rerender(<Conversation bot={kite} panelOpen={false} onPanel={() => {}} cards={[]} brought={{ items: [pic(7), pic(8), pic(9)] }} />));
  expect(c.r.container.querySelectorAll(".staged__item")).toHaveLength(8);
  expect(c.r.container.querySelector(".composer__why")?.textContent).toContain("8 pictures");
  expect(released).toEqual(["9"]);
  await act(async () => { c.enter(); });
  expect(sent).toEqual([["1", "2", "3", "4", "5", "6", "7", "8"]]);
});

test("a link typed only part way does not take down the search sheet or hide the valid link beside it", async () => {
  window.moss = { conversation: async () => ({ hasMore: false, messages: [{ ...sent, text: "https://: and https://example.com/train" }] }) } as unknown as MossBridge;
  const r = render(<Finder bots={[kite]} empty="" opener={() => null} onOpen={() => {}} onClose={() => {}} />);
  await act(async () => { fireEvent.click(r.getByText("Links")); });
  expect(r.container.querySelectorAll("[data-find]")).toHaveLength(1);
  expect(r.container.textContent).toContain("example.com");
});

test("a library file prepared on pointer down starts the system drag with the same file", async () => {
  const calls: unknown[] = [];
  window.moss = {
    handFile: async () => {},
    dragOut: async (file: unknown, start: boolean) => { calls.push([file, start]); return true; },
  } as unknown as MossBridge;
  const file = { bot: "kite", kind: "file" as const, name: "Travel.txt", library: "k.1" };
  const r = render(<button {...dragOf(file)}>Travel</button>);
  const button = r.getByText("Travel");
  await act(async () => { fireEvent.pointerDown(button); });
  fireEvent.dragStart(button, { dataTransfer: { setData: () => { throw new Error("only an internal drag"); } } });
  expect(calls).toEqual([[file, false], [file, true]]);
});

function source() {
  const calls: string[] = [];
  const page = (id: string) => ({ session: id, events: [{ ...sent, sessionId: id, type: "user_message", message: "m4-abcde" }], hasMore: false });
  const slow = Promise.withResolvers<ReturnType<typeof page>>();
  const client = {
    async request<T>(method: string, params?: unknown): Promise<T> {
      const id = (params as { id?: string })?.id;
      if (method === "bot.conversation" && id) return (id === "slow" ? await slow.promise : page(id)) as T;
      if (method === "session.attach" || method === "session.detach" || method === "user.send") calls.push(method + " " + id);
      return ({ bots: [], summaries: [], activity: [], cards: [], placements: [], notices: [] }) as T;
    },
  };
  return { engine: new MossEngine(new SealedFrames("moss")), client, calls, release: () => slow.resolve(page("slow")) };
}

test("closing Screen before the first frame releases that stream without closing the new one", async () => {
  const { engine, client } = source();
  const slow = Promise.withResolvers<{ stream: string }>();
  const closed: string[] = [];
  let first = true;
  await engine.attach({
    async request<T>(method: string, params?: unknown): Promise<T> {
      if (method === "picture.open") {
        if (first) { first = false; return await slow.promise as T; }
        return { stream: "new" } as T;
      }
      if (method === "picture.close") closed.push((params as { stream: string }).stream);
      return client.request<T>(method, params);
    },
  });
  const opening = engine.openPicture("desk");
  engine.closePicture("desk");
  expect(await engine.openPicture("desk")).toBe(true);
  slow.resolve({ stream: "old" });
  expect(await opening).toBe(false);
  expect(closed).toEqual(["old"]);
  engine.closePicture("desk");
  expect(closed).toEqual(["old", "new"]);
});

test("a slow opening cannot take live replies from the last bot opened, including after reconnect", async () => {
  const { engine, client, calls, release } = source();
  await engine.attach(client);
  const old = engine.conversation("slow");
  await engine.conversation("kite");
  await engine.conversation("fern", Number.MAX_SAFE_INTEGER);
  release(); await old;
  await engine.attach({ ...client });
  expect(calls).toEqual(["session.attach kite", "session.attach kite"]);
});

test("a reply whose original can no longer be resolved stays unsent instead of becoming a new topic", async () => {
  const { engine, client, calls } = source();
  await engine.attach(client);
  await engine.conversation("kite");
  expect(await engine.send("kite", "Saturday", "test-send", [], [], "kite:1")).toMatchObject({ ok: false });
  expect(calls).toEqual(["session.attach kite"]);
});

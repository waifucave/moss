// MOSS's window under happy-dom, with a stub bridge: what a bot wrote is drawn as text and never as markup (the
// reviewer's list for lane MA, item 4), every face has its mood in words beside it, a piece the engine doesn't serve
// yet shows as waiting, and the cards go where the router placed them (the conversation's own, else the strip).
import { CARD_SEEN_MS } from "@waifucave/moss-plugin-sdk/card-starter";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ConversationPage, MossBridge, MossView } from "../src/shared/view";
import { THINKING } from "../src/window/conversation/thinkingLine";
import { PACE } from "../src/window/conversation/bubblePace";
import { CHANGE } from "../src/window/conversation/writtenStep";

GlobalRegistrator.register();
// The kit draws on a canvas, which happy-dom has none of: a 2D context that draws nothing.
const noop = new Proxy({}, { get: (_, key) => (key === "createRadialGradient" || key === "createLinearGradient") ? () => ({ addColorStop() {} }) : () => undefined });
(HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () => noop;
afterAll(async () => { await GlobalRegistrator.unregister(); });

const { act, render, fireEvent } = await import("@testing-library/react");
const { App } = await import("../src/window/App");
const { createElement: h } = await import("react");

const EVIL = `<img src=x onerror="window.__pwned=1"><b>bold</b><script>window.__pwned=2</script>`;

function view(over: Partial<MossView> = {}): MossView {
  return {
    connection: { kind: "connected" }, pieces: { bots: "ready" },
    bots: [
      { id: "juniper", name: "Juniper", mood: "working", tool: "mcp__moss__Browser", last: { text: EVIL, from: "bot", at: Date.now() - 60_000 }, unread: true },
      { id: "kite", name: "Kite", mood: "asking", unread: false },
    ],
    cards: [], ...over,
  };
}

let noticeCalls: string[] = [];
let answered: { bot: string; callId: string; answers: Record<string, string>; notes?: Record<string, string>; skipped?: true }[] = [];
let answerWhy: string | undefined;
let stopped: string[] = [];
let sent: { bot: string; text: string }[] = [];
let placed: { bot: string; pinned: boolean; index?: number }[] = [];
let opened: string[] = [];
let messageTo: ((bot: string, m: import("../src/shared/view").Message) => void)[] = [];
let viewTo: ((v: MossView) => void)[] = [];
let pendingBot: { bot: string } | undefined;
let showTo: ((w: import("../src/shared/view").ShowWhat) => void)[] = [];
let handTo: ((bot: string, items: import("../src/shared/view").Attached[], why?: string) => void) | undefined;
let saidTo: ((cardId: string, words: string) => void)[] = [];
let frameOf: ((id: string) => string) | undefined;
let heightTo: ((cardId: string, height: number) => void)[] = [];
const { LIVE_AFTER_MS } = await import("../src/window/faces/live");
function stub(v: MossView, page: ConversationPage | { waiting: true }): MossBridge {
  const none = () => () => {};
  return {
    retryEngine: async () => {}, installUpdate: async () => true, view: async () => v, onHanded: (fn) => { handTo = fn; return () => {}; }, onView: (fn) => { viewTo.push(fn); return () => {}; }, showing: () => {}, pendingShow: async () => pendingBot, onShow: (fn) => { showTo.push(fn); return () => {}; }, conversation: async () => page, onMessage: (fn) => { messageTo.push(fn); return () => {}; },
    send: async (bot, text) => { sent.push({ bot, text }); return { ok: true }; }, pickAttachments: async () => [], dropAttachments: async () => [], releaseAttachments: () => {}, createBot: async () => ({ ok: false, why: "no" }), markRead: () => {}, placeBot: (bot, to) => { placed.push({ bot, ...to }); }, pinBot: (bot, pinned) => { placed.push({ bot, pinned }); },
    routines: async () => ({ rows: [], away: [] }), routineStarts: async () => undefined, connectPart: async () => ({ ok: false, why: "no" }), routineInstructions: async () => ({ ok: false, why: "no" }), runRoutine: async () => ({ ok: false, why: "no" }),
    createRoutine: async () => ({ ok: false, why: "no" }), editRoutine: async () => ({ ok: false, why: "no" }), memory: async () => ({ waiting: true }), memoryFile: async () => ({ ok: false, why: "no" }),
    pictures: async () => [], openPicture: async () => false, closePicture: () => {}, onPictureFrame: none,
    cardFrame: async (id) => frameOf?.(id), onCardHeight: (fn) => { heightTo.push(fn); return () => {}; }, onCardSaid: (fn) => { saidTo.push(fn); return () => {}; }, talk: () => {}, plugins: async () => [], setAvailability: async () => false,
    addPlugin: async () => ({ ok: false, why: "no" }), settings: async () => ({ account: "waiting", signIns: "waiting", computers: "waiting", devices: "waiting" }),
    botSettings: async () => ({ waiting: true }), setBotSetting: async () => false, setLevel: async () => ({ ok: false }), appearance: async () => ({ theme: "system" as const }), setAppearance: async () => false, appIcon: async () => "auto", setAppIcon: async () => true, notifications: async () => ({ waiting: true as const }), setNotification: async () => ({ ok: false as const, why: "no" }), relay: async () => ({ mode: "n0" as const }), setRelay: async (c) => ({ ok: true as const, relay: c }), submitSecret: async () => false, pairBegin: async () => ({ ok: true }), pairJoin: async () => ({ ok: true }), pairCancel: async () => true, removeDevice: async () => false,
    setPermission: async () => false, signIn: async () => ({ ok: false, why: "no" }), signOut: async () => false, accountSignIn: async () => ({ ok: false, why: "no" }), accountSignOut: async () => ({ ok: false, why: "no" }),
    botRecord: async () => ({ waiting: true }), botInstructions: async () => ({ waiting: true }), editBot: async () => false, models: async () => ({ waiting: true }),
    setup: async () => ({ waiting: true }), setupProviders: async () => ({ waiting: true }), openTerms: async () => false, setDefaultModel: async () => ({ ok: false, why: "no" }), skipSetup: async () => false, sandbox: async () => ({ waiting: true }), setUpSandbox: async () => ({ waiting: true }), screenGrants: async () => ({ waiting: true }), askScreenGrants: async () => ({ waiting: true }), cliPath: async () => ({ waiting: true }), setCliPath: async () => ({ waiting: true }),
    archiveBot: async () => false, deleteBot: async () => false, deleteConversation: async () => false, deleteAccount: async () => false, eraseEverything: async () => false, archivedBots: async () => [], restoreBot: async () => false, retry: async () => ({ ok: true }), pictureInput: () => {},
    skipQuestion: async (bot, callId) => { answered.push({ bot, callId, answers: {}, skipped: true }); return answerWhy === undefined ? { ok: true } : { ok: false, why: answerWhy }; },
    answer: async (bot, callId, answers, notes) => { answered.push({ bot, callId, answers, ...(notes !== undefined ? { notes } : {}) }); return answerWhy === undefined ? { ok: true } : { ok: false, why: answerWhy }; },
    stop: async (bot) => { stopped.push(bot); return { ok: true }; }, openLink: async (url) => { opened.push(url); return true; },
    noticesSeen: async (id) => { noticeCalls.push(`seen:${id ?? "*"}`); return true; }, noticesDismiss: async (id) => { noticeCalls.push(`dismiss:${id ?? "*"}`); return true; },
    reviewFolder: async (id) => { noticeCalls.push(`review:${id}`); return true; },
  };
}

async function draw(v: MossView, page: ConversationPage | { waiting: true }) {
  (window as unknown as { moss: MossBridge }).moss = stub(v, page);
  const r = render(h(App));
  await act(async () => { await new Promise((res) => setTimeout(res, 30)); });
  return r;
}

test("the whole window takes the first language and changes it with the same error still open", async () => {
  const text = "This chat is too long for the model. Shorten it to make room.";
  const r = await draw(view({ language: "ja" }), { bot: "juniper", hasMore: false, messages: [{
    id: "why", from: "note", text, failed: true, why: true, recovery: "shorten", failureCode: "context_overflow", failureDetail: "tool_result", at: 1,
  }] });
  try {
    const find = r.container.querySelector("[data-find-open]");
    const button = r.container.querySelector("[data-shorten]");
    const detail = r.container.querySelector("details")!;
    expect(document.documentElement.lang).toBe("ja");
    expect(find?.getAttribute("aria-label")).toBe("ボットを検索");
    expect(button?.textContent).toBe("チャットを要約");
    expect(r.container.querySelector(".error-card__words")?.textContent).toContain("モデル");
    detail.open = true;
    await act(async () => { viewTo.at(-1)!(view({ language: "en" })); });
    expect(document.documentElement.lang).toBe("en");
    expect(find?.getAttribute("aria-label")).toBe("Search bots");
    expect(button?.textContent).toBe("Shorten chat");
    expect(r.container.querySelector(".error-card__words")?.textContent).toBe(text);
    expect(r.container.querySelector("details")).toBe(detail);
    expect(detail.open).toBe(true);
    expect(detail.textContent).toContain("tool_result");
  } finally { r.unmount(); }
});

test("the first view arriving late cannot hide a bot just added by another window", async () => {
  const first = Promise.withResolvers<MossView>();
  const api = stub(view(), { bot: "juniper", messages: [], hasMore: false });
  api.view = () => first.promise;
  window.moss = api;
  const r = render(h(App));
  await act(async () => { viewTo.at(-1)!(view()); });
  await act(async () => first.resolve(view({ bots: view().bots.slice(0, 1) })));
  expect(r.container.querySelectorAll("[data-bot-row]")).toHaveLength(2);
  r.unmount();
});

test("removing a bot while its look is open closes the editor even after Bring back", async () => {
  const r = await draw(view(), { bot: "juniper", messages: [], hasMore: false });
  await act(async () => { fireEvent.click(r.container.querySelector("[data-bot-row=juniper]")!); });
  await act(async () => { fireEvent.click(r.container.querySelector(".conversation__capsule")!); });
  expect(r.container.querySelectorAll("[data-bot-look=juniper]")).toHaveLength(1);
  await act(async () => { viewTo.at(-1)!(view({ bots: view().bots.slice(1) })); });
  await act(async () => { viewTo.at(-1)!(view()); });
  expect(r.container.querySelectorAll("[data-bot-look]")).toHaveLength(0);
  r.unmount();
});

test("a bot with a portrait is shown by it wherever it is small, and one without keeps its face", async () => {
  const portrait = "data:image/webp;base64,UklGRg==", v = view();
  const r = await draw({ ...v, bots: [{ ...v.bots[0]!, portrait }, v.bots[1]!] }, { bot: "juniper", messages: [], hasMore: false });
  const row = (id: string) => r.container.querySelector(`[data-bot-row=${id}]`)!;
  expect([row("juniper").querySelector("img.bot-portrait")?.getAttribute("src"), row("juniper").querySelector(".face"), row("juniper").querySelector("[data-unread]") !== null]).toEqual([portrait, null, true]);
  expect([row("kite").querySelector(".bot-portrait"), row("kite").querySelector(".face") !== null]).toEqual([null, true]);
  await act(async () => { fireEvent.click(r.container.querySelector("[data-find-open]")!); });
  expect(document.querySelectorAll("[role=dialog] img.bot-portrait").length).toBe(1);
  r.unmount();
});

test("a bot whose character has no portrait yet gets one drawn out of sight, one bot at a time, and never the one whose chat makes its own", async () => {
  const { PortraitMaker } = await import("../src/window/faces/PortraitMaker");
  const { render } = await import("@testing-library/react");
  const asked: unknown[][] = [], closed: string[] = [], had = (window as unknown as { moss: unknown }).moss;
  (window as unknown as { moss: unknown }).moss = { figureOpen: async (...a: unknown[]) => { asked.push(a); return a[0] === "kite" ? undefined : { src: `about:blank#${String(a[0])}`, size: "small" }; }, figureClose: (s: string) => { closed.push(s); } };
  const bot = (id: string, portrait?: string) => ({ id, name: id, mood: "idle" as const, ...(portrait !== undefined ? { portrait } : {}) });
  const rows = [bot("juniper"), bot("kite"), bot("luna"), bot("nova")] as never[];
  const settle = () => act(async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 2)); });
  const r = render(<PortraitMaker bots={rows} open="juniper" rev={1} after={0} />);
  await settle();
  const frames = () => [...document.querySelectorAll("iframe.portrait-maker")].map((f) => f.getAttribute("src"));
  expect([asked, frames()]).toEqual([[["kite", undefined, true], ["luna", undefined, true]], ["about:blank#luna"]]);
  r.rerender(<PortraitMaker bots={[rows[0]!, rows[1]!, bot("luna", "data:image/webp;base64,UklGRg==") as never, rows[3]!]} open="juniper" rev={1} after={0} />);
  await settle();
  expect([closed, frames(), asked.length]).toEqual([["about:blank#luna"], ["about:blank#nova"], 3]);
  r.unmount();
  (window as unknown as { moss: unknown }).moss = had;
});

test("a bot's character stands in the place of its face once it can be drawn, and the face comes back when it can't; a bot without one keeps its face", async () => {
  const asked: string[] = [], closed: string[] = [];
  const src = "moss-figure://one/";
  const v = view(), api = stub(v, { bot: "juniper", messages: [], hasMore: false });
  let has = true;
  Object.assign(api, { figureOpen: async (bot: string) => { asked.push(bot); return has && bot === "juniper" ? { src, size: "medium" as const } : undefined; }, figureClose: (s: string) => { closed.push(s); } });
  window.moss = api;
  const r = render(h(App));
  await act(async () => { await new Promise((res) => setTimeout(res, 30)); });
  await act(async () => { fireEvent.click(r.container.querySelector("[data-bot-row=juniper]")!); await new Promise((res) => setTimeout(res, 10)); });
  const head = () => r.container.querySelector(".conversation__who")!;
  const frame = head().querySelector("iframe") as HTMLIFrameElement;
  expect([frame.getAttribute("src"), frame.getAttribute("aria-hidden"), head().querySelector(".face") !== null]).toEqual([src, "true", true]);
  const say = (stands: boolean, origin = "moss-figure://one") => act(async () => { window.dispatchEvent(Object.assign(new Event("message"), { data: { stands }, origin, source: frame.contentWindow })); });
  await say(true, "https://example.com");
  expect(head().querySelector(".face")).not.toBeNull();
  await say(true);
  expect([head().querySelector(".face"), head().querySelector("[data-character]")?.getAttribute("data-size")]).toEqual([null, "medium"]);
  await say(false);
  expect(head().querySelector(".face")).not.toBeNull();
  await say(true);
  // Taken away in its look page: the settings changed, and it is asked again.
  has = false;
  await act(async () => { viewTo.at(-1)!({ ...v, settingsRev: 1 }); await new Promise((res) => setTimeout(res, 10)); });
  expect([head().querySelector("iframe"), head().querySelector(".face") !== null, closed]).toEqual([null, true, [src]]);
  await act(async () => { fireEvent.click(r.container.querySelector("[data-bot-row=kite]")!); await new Promise((res) => setTimeout(res, 10)); });
  expect([asked.at(-1), head().querySelector("iframe"), head().querySelector(".face") !== null]).toEqual(["kite", null, true]);
  r.unmount();
});

test("a character in the sidebar: the open bot's is the drawing at the top of its chat, another's is drawn there small, and the still portrait stands until then", async () => {
  const g = globalThis as unknown as Record<string, unknown>, had = g.IntersectionObserver;
  g.IntersectionObserver = class { constructor(private readonly heard: (e: unknown[]) => void) {} observe(target: unknown) { this.heard([{ target, isIntersecting: true }]); } unobserve() {} disconnect() {} };
  const portrait = "data:image/webp;base64,UklGRg==", v = view(), asked: unknown[][] = [], closed: string[] = [];
  const all = { ...v, bots: v.bots.map((b) => ({ ...b, portrait })) };
  const api = stub(all, { bot: "juniper", messages: [], hasMore: false });
  Object.assign(api, { figureOpen: async (...a: unknown[]) => { asked.push(a); return { src: `moss-figure://${String(a[0])}${a[3] === true ? "-small" : ""}/`, size: "small" as const }; }, figureClose: (s: string) => { closed.push(s); } });
  window.moss = api;
  const r = render(h(App));
  const wait = (ms: number) => act(async () => { await new Promise((res) => setTimeout(res, ms)); });
  await wait(30);
  await act(async () => { fireEvent.click(r.container.querySelector("[data-bot-row=juniper]")!); });
  await wait(LIVE_AFTER_MS + 100);
  const row = (id: string) => r.container.querySelector(`[data-bot-row=${id}] .live-portrait`)!;
  const own = () => row("kite").querySelector("iframe") as HTMLIFrameElement | null;
  expect([row("juniper").querySelector("iframe"), row("juniper").querySelector("canvas") !== null, own()?.getAttribute("src")]).toEqual([null, true, "moss-figure://kite-small/"]);
  expect([row("juniper").hasAttribute("data-alive"), row("kite").hasAttribute("data-alive"), row("kite").querySelector("img")?.getAttribute("src")]).toEqual([false, false, portrait]);
  const from = own()!;
  await act(async () => { window.dispatchEvent(Object.assign(new Event("message"), { data: { stands: true }, origin: "moss-figure://kite-small", source: from.contentWindow })); });
  expect(row("kite").hasAttribute("data-alive")).toBe(true);
  // Its chat opened: it is drawn at the top of it, and no longer by itself here.
  await act(async () => { fireEvent.click(r.container.querySelector("[data-bot-row=kite]")!); });
  await wait(30);
  expect([own(), closed.includes("moss-figure://kite-small/"), r.container.querySelector(".bot-head iframe")?.getAttribute("src")]).toEqual([null, true, "moss-figure://kite/"]);
  expect(row("juniper").querySelector("iframe")?.getAttribute("src")).toBe("moss-figure://juniper-small/");
  r.unmount();
  g.IntersectionObserver = had;
}, 15_000);

test("an update they went back from stands as a line with its button: Install asks for it, Not now puts the line away; behind the engine the connection's line has the button", async () => {
  const update = { text: "MOSS 1.2.0 is ready. You went back from 1.2.0, so it isn't installed by itself.", button: "Install" };
  const r = await draw(view({ update }), { bot: "juniper", messages: [], hasMore: false });
  let installs = 0;
  window.moss!.installUpdate = async () => { installs++; return true; };
  const line = () => r.container.querySelector("[data-update]");
  const press = (words: string, at: Element | null) => act(async () => { fireEvent.click([...at!.querySelectorAll("button")].find((b) => b.textContent === words)!); });
  expect(line()?.textContent).toBe(`${update.text} Install Not now`);
  await press("Install", line());
  expect(installs).toBe(1);
  // Pressed, it says what it waits for, with nothing to press.
  await act(async () => { viewTo.at(-1)!(view({ update: { text: "Waits" } })); });
  expect(line()?.textContent).toBe("Waits");
  await act(async () => { viewTo.at(-1)!(view({ update })); });
  await press("Not now", line());
  expect(line()).toBeNull();
  await act(async () => { viewTo.at(-1)!(view({ connection: { kind: "behind", reason: "Needs 1.2.0." }, update: { button: "Install" } })); });
  const banner = r.container.querySelector(".banner");
  expect(banner?.textContent).toBe("Needs 1.2.0. Install");
  await press("Install", banner);
  expect(installs).toBe(2);
  r.unmount();
});

test("a MOSS that is behind its engine at the start says it on the start page's card, with Install where they went back; the window comes once it is served", async () => {
  const connection = { kind: "behind" as const, title: "MOSS needs an update", reason: "You went back from 1.2.0.", asks: true as const };
  const r = await draw(view({ bots: [], connection, update: { button: "Install" } }), { waiting: true });
  let installs = 0;
  window.moss!.installUpdate = async () => { installs++; return true; };
  const card = () => document.querySelector(".start-card[data-up]");
  expect([card()?.querySelector("h1")?.textContent, card()?.querySelector("p")?.textContent]).toEqual([connection.title, connection.reason]);
  expect([...card()!.querySelectorAll(".start-actions button")].map((b) => b.textContent)).toEqual(["Install", "Switch environment", "Open Settings"]);
  await act(async () => { card()!.querySelector<HTMLButtonElement>(".start-primary")!.click(); });
  expect(installs).toBe(1);
  expect(r.container.querySelector(".banner")).toBeNull();
  await act(async () => { viewTo.at(-1)!(view({ bots: [], connection: { kind: "behind", title: "Updating MOSS", reason: "Installing it." } })); });
  expect([card()?.querySelector("h1")?.textContent, card()?.querySelectorAll(".start-actions button").length]).toEqual(["Updating MOSS", 0]);
  await act(async () => { viewTo.at(-1)!(view()); });
  expect(card()).toBeNull();
  r.unmount();
});

test("a MOSS that is newer than its engine says at the start what it waits for, and what went wrong, on the same card", async () => {
  const r = await draw(view({ bots: [], connection: { kind: "connecting", title: "A newer MOSS is ready", reason: "It starts once running work is done." } }), { waiting: true });
  const said = () => { const c = document.querySelector(".start-card[data-up]"); return [c?.querySelector("h1")?.textContent, c?.querySelector("p")?.textContent, [...c?.querySelectorAll(".start-actions button") ?? []].map((b) => b.textContent)]; };
  expect(said()).toEqual(["A newer MOSS is ready", "It starts once running work is done.", []]);
  await act(async () => { viewTo.at(-1)!(view({ bots: [], connection: { kind: "connecting", title: "The switch didn't work", reason: "It tries again by itself.", asks: true } })); });
  expect(said()).toEqual(["The switch didn't work", "It tries again by itself.", ["Switch environment", "Open Settings"]]);
  expect(r.container.querySelector(".banner")).toBeNull();
  r.unmount();
});

test("an engine MOSS can't use yet: the start page says why in the person's words, not in English alone", async () => {
  const r = await draw(view({ bots: [], connection: { kind: "unavailable", reason: "エンジンを確認できないため、接続していません。" } }), { waiting: true });
  expect(document.querySelector(".start-page, #moss-start")?.parentElement?.textContent).toContain("エンジンを確認できないため、接続していません。");
  r.unmount();
});

describe("the person's order of the bots", () => {
  const four = () => view({ bots: [
    { id: "fig", name: "Fig", mood: "idle", unread: false, pinned: true },
    { id: "luna", name: "Luna", mood: "idle", unread: true }, { id: "wren", name: "Wren", mood: "working", unread: false }, { id: "ash", name: "Ash", mood: "idle", unread: false },
  ] });
  const names = (r: { container: HTMLElement }) => [...r.container.querySelectorAll("[data-bot-place]")].map((x) => x.getAttribute("data-bot-place"));
  /** Rows of 60 under each other, the line of 9 after the first. */
  const lay = (r: { container: HTMLElement }) => {
    const tops: Record<string, number> = { fig: 0, luna: 69, wren: 129, ash: 189 };
    for (const li of r.container.querySelectorAll<HTMLElement>("[data-bot-place]")) li.getBoundingClientRect = () => ({ top: tops[li.dataset.botPlace!]!, height: 60, bottom: 0, left: 0, right: 0, width: 200, x: 0, y: 0, toJSON() {} }) as DOMRect;
    const line = r.container.querySelector<HTMLElement>("[data-bot-line]")!;
    line.getBoundingClientRect = () => ({ top: 60, height: 9, bottom: 69, left: 0, right: 0, width: 200, x: 0, y: 0, toJSON() {} }) as DOMRect;
    r.container.querySelector<HTMLElement>(".rows")!.getBoundingClientRect = () => ({ top: 0, height: 600, bottom: 600, left: 0, right: 0, width: 200, x: 0, y: 0, toJSON() {} }) as DOMRect;
  };
  const drag = async (r: { container: HTMLElement }, id: string, from: number, to: number, end: "up" | "escape" = "up") => {
    const li = r.container.querySelector<HTMLElement>(`[data-bot-place="${id}"]`)!;
    fireEvent.pointerDown(li, { button: 0, clientY: from, pointerId: 1, pointerType: "mouse" });
    fireEvent.pointerMove(li, { clientY: from + (to > from ? 7 : -7), pointerId: 1 });
    fireEvent.pointerMove(li, { clientY: to, pointerId: 1 });
    const during = r.container.querySelector(".is-held") !== null;
    if (end === "escape") fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.pointerUp(li, { clientY: to, pointerId: 1 });
    fireEvent.click(li.querySelector("button")!);
    await act(async () => { await new Promise((res) => setTimeout(res, 220)); });
    return during;
  };

  test("a row dragged with the mouse goes to its place, and the bot's conversation doesn't open for it", async () => {
    placed = [];
    const r = await draw(four(), { waiting: true });
    lay(r);
    const open = r.container.querySelector("[aria-current=true]")?.getAttribute("data-bot-row");
    expect(await drag(r, "ash", 219, 100)).toBe(true);
    expect(placed).toEqual([{ bot: "ash", pinned: false, index: 1 }]);
    expect(names(r)).toEqual(["fig", "luna", "ash", "wren"]);
    expect(r.container.querySelector("[aria-current=true]")?.getAttribute("data-bot-row")).toBe(open!);
    expect(r.container.querySelector('[data-bot-row="luna"] [data-unread]')).not.toBeNull();
    r.unmount();
  });

  test("over the line it is pinned; Escape puts it back; a press that doesn't move opens the bot", async () => {
    placed = [];
    const r = await draw(four(), { waiting: true });
    lay(r);
    await drag(r, "luna", 99, 50);
    expect(placed).toEqual([{ bot: "luna", pinned: true, index: 1 }]);
    r.unmount();
    placed = [];
    const again = await draw(four(), { waiting: true });
    lay(again);
    expect(await drag(again, "ash", 219, 20, "escape")).toBe(true);
    expect(placed).toEqual([]);
    expect(names(again)).toEqual(["fig", "luna", "wren", "ash"]);
    fireEvent.click(again.container.querySelector('[data-bot-row="wren"]')!);
    await act(async () => {});
    expect(again.container.querySelector("[aria-current=true]")?.getAttribute("data-bot-row")).toBe("wren");
    again.unmount();
  });

  test("Alt and the arrows move it too, and its menu pins it", async () => {
    placed = [];
    const r = await draw(four(), { waiting: true });
    const row = (id: string) => r.container.querySelector<HTMLElement>(`[data-bot-row="${id}"]`)!;
    fireEvent.keyDown(row("luna"), { key: "ArrowDown", altKey: true });
    fireEvent.keyDown(row("luna"), { key: "ArrowUp", altKey: true });
    fireEvent.keyDown(row("fig"), { key: "ArrowDown", altKey: true });
    fireEvent.keyDown(row("ash"), { key: "ArrowDown", altKey: true });
    fireEvent.contextMenu(row("wren"));
    fireEvent.click(r.container.querySelector("[data-bot-menu-pin]")!);
    expect(placed).toEqual([{ bot: "luna", pinned: false, index: 1 }, { bot: "luna", pinned: true, index: 1 }, { bot: "fig", pinned: false, index: 0 }, { bot: "wren", pinned: true }]);
    r.unmount();
  });
});

describe("MOSS's window", () => {
  test("a private entry goes to the card alone and clears the password field", async () => {
    const prompt = { request: crypto.randomUUID(), bot: "juniper", name: "calendar", purpose: "Read upcoming events", replacing: false };
    const r = await draw(view({ secretPrompts: [prompt] }), { bot: "juniper", hasMore: false, messages: [] });
    const field = r.container.querySelector('input[type="password"]') as HTMLInputElement;
    expect(field.closest("[data-secret-card]")).toBeTruthy();
    expect(field.closest(".composer")).toBeNull();
    expect(field.form!.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true);
    const value = crypto.randomUUID();
    let received = false;
    window.moss!.submitSecret = async (id, text) => { received = id === prompt.request && text === value; return true; };
    const before = sent.length;
    fireEvent.input(field, { target: { value } });
    await act(async () => { fireEvent.submit(field.form!); });
    expect(received).toBe(true);
    expect(field.value.length).toBe(0);
    expect(sent.length).toBe(before);
    expect(r.container.innerHTML.includes(value)).toBe(false);
    r.unmount();
  });

  test("Escape declines the private request and earlier receipts stay in order", async () => {
    const prompt = { request: crypto.randomUUID(), bot: "juniper", name: "API_KEY", purpose: "Juniper needs a key to fetch the forecast.", replacing: true };
    const r = await draw(view({ secretPrompts: [prompt] }), { bot: "juniper", hasMore: false, messages: [
      { id: "s:1", at: 1, from: "note", text: "FIRST", savedSecret: "FIRST" },
      { id: "s:2", at: 2, from: "bot", text: "Between" },
      { id: "s:3", at: 3, from: "note", text: "SECOND", savedSecret: "SECOND" },
    ] });
    try {
      const stopsBefore = stopped.length;
      expect([...r.container.querySelectorAll("[data-secret-saved] bdi")].map(el => el.textContent)).toEqual(["FIRST", "SECOND"]);
      expect([...r.container.querySelectorAll("[data-secret-saved] bdi")].map(el => el.getAttribute("title"))).toEqual(["FIRST", "SECOND"]);
      let refused = false;
      window.moss!.submitSecret = async (id, value) => (refused = id === prompt.request && value === null);
      const field = r.container.querySelector('input[type="password"]') as HTMLInputElement;
      fireEvent.input(field, { target: { value: crypto.randomUUID() } });
      await act(async () => { fireEvent.keyDown(field, { key: "Escape" }); });
      expect(refused).toBe(true);
      expect(field.value.length).toBe(0);
      expect(stopped.length).toBe(stopsBefore);
    } finally { r.unmount(); }
  });

  test("\"Open in MOSS\": the bot the engine asked the window to show is the one drawn, at load and while open", async () => {
    pendingBot = { bot: "kite" };
    const r = await draw(view(), { bot: "kite", hasMore: false, messages: [] });
    expect(r.container.querySelector("[data-bot-row=kite]")?.getAttribute("aria-current")).toBe("true");
    expect(r.container.querySelector("[data-bot-row=juniper]")?.getAttribute("aria-current")).toBeNull();
    r.unmount();
    pendingBot = undefined;
    const r2 = await draw(view(), { bot: "kite", hasMore: false, messages: [] });
    await act(async () => { for (const fn of showTo) fn({ bot: "kite" }); await new Promise((res) => setTimeout(res, 30)); });
    expect(r2.container.querySelector("[data-bot-row=kite]")?.getAttribute("aria-current")).toBe("true");
    r2.unmount();
  });

  test("New bot in the menu on MOSS's icon opens the panel a bot is made in, with Settings put away; nothing is made by it", async () => {
    const r = await draw(view(), { bot: "kite", hasMore: false, messages: [] });
    await act(async () => { for (const fn of showTo) fn({ page: "settings" }); await new Promise((res) => setTimeout(res, 30)); });
    await act(async () => { for (const fn of showTo) fn({ page: "new-bot" }); await new Promise((res) => setTimeout(res, 30)); });
    expect(r.container.querySelector("[data-make-bot]")).not.toBeNull();
    expect(r.container.querySelector("[data-page=settings]")).toBeNull();
    r.unmount();
  });

  test("the app menu's Settings item: the window shows the settings page", async () => {
    const r = await draw(view(), { bot: "kite", hasMore: false, messages: [] });
    await act(async () => { for (const fn of showTo) fn({ page: "settings" }); await new Promise((res) => setTimeout(res, 30)); });
    expect(r.container.querySelector("[data-page=settings]")).not.toBeNull();
    r.unmount();
  });

  test("Settings opened while a card waits is shown; a card that comes while it is open moves it aside until answered", async () => {
    viewTo = [];
    const waiting = { id: "k0", bot: "juniper", kind: "approval", place: "conversation" } as const;
    const r = await draw(view({ cards: [waiting] }), { bot: "kite", hasMore: false, messages: [] });
    await act(async () => { for (const fn of showTo) fn({ page: "settings" }); await new Promise((res) => setTimeout(res, 30)); });
    const layer = () => r.container.querySelector("[data-settings-layer]") as HTMLElement | null;
    expect(layer()?.hidden).toBe(false);
    await act(async () => { for (const f of viewTo) f(view({ cards: [waiting, { id: "k1", bot: "juniper", kind: "approval", place: "conversation" }] })); await new Promise((res) => setTimeout(res, 10)); });
    expect(layer()?.hidden).toBe(true);
    await act(async () => { for (const f of viewTo) f(view({ cards: [waiting] })); await new Promise((res) => setTimeout(res, 10)); });
    expect(layer()?.hidden).toBe(false);
    r.unmount();
  });

  test("a bot's question while Settings or a bot's panel is open is said by one line; a press leads to the bot, and the dialog is back as it was once it is answered", async () => {
    viewTo = [];
    const moods = (kite: "idle" | "asking") => view({ bots: view().bots.map((b) => (b.id === "kite" ? { ...b, mood: kite } : b)) });
    const r = await draw(moods("idle"), { bot: "juniper", hasMore: false, messages: [] });
    const settled = async (what: () => void) => act(async () => { what(); await new Promise((res) => setTimeout(res, 30)); });
    const at = (kite: "idle" | "asking") => settled(() => { for (const f of viewTo) f(moods(kite)); });
    const line = () => r.container.querySelector<HTMLElement>("[data-over-waits]");
    // The top of a conversation is the bot's name, which leads to its look; its settings are the last of the right strip's signs.
    const shows = (bot: string) => r.container.querySelector(".conversation__capsule")?.getAttribute("aria-label")?.includes(bot);
    const over = async (which: string) => {
      const dialog = r.container.querySelector<HTMLElement>(which)!;
      expect([dialog.hidden, line() === null]).toEqual([false, true]);
      await at("asking");
      expect(line()!.textContent).toBe("Kiteneeds youShow");
      expect(line()!.querySelector('.cl-over-waits__who[dir="auto"]')?.getAttribute("title")).toBe("Kite");
      await settled(() => { fireEvent.click(line()!); });
      expect([dialog.hidden, shows("Kite")]).toEqual([true, true]);
      await at("idle");
      expect([r.container.querySelector(which) === dialog, dialog.hidden]).toEqual([true, false]);
    };
    await settled(() => { for (const fn of showTo) fn({ page: "settings" }); });
    await over("[data-settings-layer]");
    r.unmount();
    viewTo = [];
    const again = await draw(moods("idle"), { bot: "juniper", hasMore: false, messages: [] });
    await settled(() => { fireEvent.click(again.container.querySelector(".side__last")!); });
    r.container = again.container;
    await over("[data-bot-panel-layer]");
    again.unmount();
  });

  test("Escape leaves the side panel open over a half written routine, and closes it once nothing is typed", async () => {
    const r = await draw(view(), { bot: "juniper", hasMore: false, messages: [] });
    const wait = async (fn: () => void) => act(async () => { fn(); await new Promise((res) => setTimeout(res, 30)); });
    await wait(() => fireEvent.click(r.container.querySelector('.side__rail button[aria-label="Routines"]')!));
    await wait(() => fireEvent.click(r.container.querySelector(".side [data-routine-new]")!));
    const what = () => r.container.querySelector<HTMLTextAreaElement>(".side [data-routine-instructions]");
    await wait(() => fireEvent.change(what()!, { target: { value: "Tell me what came in overnight." } }));
    await wait(() => fireEvent.keyDown(what()!, { key: "Escape" }));
    expect([what()?.value, r.container.querySelector(".window")!.getAttribute("data-side")]).toEqual(["Tell me what came in overnight.", "wide"]);
    await wait(() => fireEvent.change(what()!, { target: { value: "" } }));
    await wait(() => fireEvent.keyDown(what()!, { key: "Escape" }));
    expect(r.container.querySelector(".window")!.getAttribute("data-side")).toBeNull();
    r.unmount();
  });

  test("a routine written while the bot panel is open is listed in the side panel after the panel closes", async () => {
    const r = await draw(view(), { bot: "juniper", hasMore: false, messages: [] });
    const bridgeNow = (window as unknown as { moss: MossBridge }).moss;
    const row = (id: string, name: string) => ({ id, name, schedule: "Every day at 9:00", paused: false, state: "active" }) as unknown as import("../src/shared/view").RoutineRow;
    let listed = [row("r1", "Morning notes")];
    bridgeNow.routines = async () => ({ rows: listed, away: [] });
    await act(async () => { fireEvent.click(r.container.querySelector('.side__rail button[aria-label="Routines"]')!); await new Promise((res) => setTimeout(res, 30)); });
    expect(r.container.querySelector(".side [data-routine=r1]")).not.toBeNull();
    await act(async () => { fireEvent.click(r.container.querySelector(".side__last")!); await new Promise((res) => setTimeout(res, 30)); });
    expect(r.container.querySelector("[data-bot-panel=juniper]")).not.toBeNull();
    listed = [row("r1", "Morning notes"), row("r2", "Written by hand")];
    await act(async () => { await new Promise((res) => setTimeout(res, 30)); });
    expect(r.container.querySelector(".side [data-routine=r2]")).toBeNull();
    await act(async () => { fireEvent.click(r.container.querySelector("[data-bot-panel-close]")!); await new Promise((res) => setTimeout(res, 30)); });
    expect(r.container.querySelector("[data-bot-panel]")).toBeNull();
    expect(r.container.querySelector(".side [data-routine=r2]")).not.toBeNull();
    r.unmount();
  });

  test("a bot's markup is text: no element, no script runs", async () => {
    const r = await draw(view(), { bot: "juniper", hasMore: false, messages: [{ id: "1", from: "bot", text: EVIL, at: Date.now() }, { id: "2", from: "user", text: "<i>me</i>", at: Date.now() }] });
    const bubbles = [...r.container.querySelectorAll("[data-bubble]")];
    expect(bubbles.length).toBe(2);
    // The reply is Markdown: its one paragraph holds the raw HTML as the text it is (no element came from it).
    expect(bubbles[0]?.textContent).toBe(EVIL);
    expect([...bubbles[0]!.children].map((c) => c.tagName)).toEqual(["P"]);
    expect(bubbles[0]!.querySelector("p")!.children.length).toBe(0);
    // The person's own words stay plain text.
    expect(bubbles[1]?.textContent).toBe("<i>me</i>");
    expect(bubbles[1]?.children.length).toBe(0);
    // Its last line too: in the card beside its face, and in the search.
    await act(async () => { fireEvent.pointerEnter(r.container.querySelector("[data-bot-place=juniper]")!, { pointerType: "mouse" }); await new Promise((res) => setTimeout(res, 400)); });
    const plain = (place: string) => { const line = r.container.querySelector(`${place} .row__last`); return [line?.textContent, line?.children.length]; };
    expect(plain("[data-bot-tip=juniper]")).toEqual([EVIL, 0]);
    await act(async () => { (r.container.querySelector("[data-find-open]") as HTMLElement).click(); });
    await act(async () => { fireEvent.change(r.container.querySelector("[role=combobox], .finder input")!, { target: { value: "onerror" } }); await new Promise((res) => setTimeout(res, 50)); });
    const found = r.container.querySelector(".found__said")!;
    expect(found.textContent).toContain("onerror");
    expect([...found.children].map((c) => c.tagName)).toEqual(["MARK"]);
    // The window's own are the search's bot names and empty marks; nothing came out of what was written.
    expect(r.container.querySelectorAll("img, script").length).toBe(0);
    expect([...new Set([...r.container.querySelectorAll("b, i")].map((x) => x.textContent))].sort()).toEqual(["", "Juniper", "Kite"]);
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
    r.unmount();
  });

  test("a bot's reply is drawn as Markdown: list, bold, italics, inline code, a code block and a link, never raw", async () => {
    opened = [];
    const REPLY = [
      "Here is what I can do for you:",
      "",
      "- **Start a coding agent for you.** You tell me what to build and where, and I start it.",
      "- **Look things up.** I search the web and read `notes.txt` for you.",
      "",
      "Then _you_ decide. Run it with:",
      "",
      "```sh",
      "npm test",
      "```",
      "",
      "See [the docs](https://example.com/docs), [mail me](mailto:a@example.com), [a script](javascript:alert(1)) and <b>raw</b>.",
    ].join("\n");
    const r = await draw(view(), { bot: "juniper", hasMore: false, messages: [{ id: "1", from: "bot", text: REPLY, at: Date.now() }] });
    // The list with its introduction, the words before the command, the command, and the last paragraph: four bubbles of one message.
    const bubble = r.container.querySelector(".bubble-row--bot")!;
    expect(bubble.querySelectorAll("[data-bubble=bot]")).toHaveLength(4);
    // No dash or asterisk of the Markdown is left on the screen.
    expect(bubble.textContent).not.toContain("**");
    expect(bubble.textContent).not.toMatch(/^\s*- /m);
    expect(bubble.textContent).not.toContain("```");
    const items = [...bubble.querySelectorAll("ul > li")];
    expect(items.length).toBe(2);
    expect(items[0]!.querySelector("strong")?.textContent).toBe("Start a coding agent for you.");
    expect(items[1]!.querySelector("strong")?.textContent).toBe("Look things up.");
    expect(items[1]!.querySelector("code")?.textContent).toBe("notes.txt");
    expect(bubble.querySelector("em")?.textContent).toBe("you");
    expect(bubble.querySelector("pre code")?.textContent).toBe("npm test\n");
    // Raw HTML in a reply is the text it is.
    expect(bubble.querySelector("b")).toBeNull();
    expect(bubble.textContent).toContain("<b>raw</b>");
    // Links: http(s) and mailto open in the person's browser through main, on a click; a script address is no link at all.
    const links = [...bubble.querySelectorAll("a")];
    expect(links.map((a) => a.textContent)).toEqual(["the docs", "mail me"]);
    await act(async () => { links[0]!.click(); links[1]!.click(); await new Promise((res) => setTimeout(res, 10)); });
    expect(opened).toEqual(["https://example.com/docs", "mailto:a@example.com"]);
    expect([...bubble.querySelectorAll("[data-blocked]")].map((a) => a.textContent)).toEqual(["a script"]);
    // A link shows its words alone (the owner, 2026-12-23); where it goes is its title, under the pointer.
    expect(links.map((a) => a.title)).toEqual(["https://example.com/docs", "mailto:a@example.com"]);
    expect(r.container.querySelector("script")).toBeNull();
    r.unmount();
  });

  test("every list face has its mood in words beside it", async () => {
    const r = await draw(view(), { bot: "juniper", hasMore: false, messages: [] });
    for (const row of r.container.querySelectorAll("[data-bot-row]")) {
      expect(row.querySelector("canvas[data-face]")).not.toBeNull();
      expect(row.querySelector("[data-mood-words]")?.textContent?.length).toBeGreaterThan(0);
    }
    expect(r.container.querySelector("[data-bot-row=kite] [data-mood-words]")?.textContent).toBe("Needs you");
    expect(r.container.querySelector("[data-bot-row=juniper] [data-mood-words]")?.textContent).toBe("Using the browser");
    r.unmount();
  });

  test("a running turn shows ONE status line, not a control; no tool row is drawn; an idle bot shows none", async () => {
    const page = { bot: "juniper", hasMore: false, messages: [{ id: "1", from: "user" as const, text: "go", at: Date.now() }] };
    viewTo = [];
    const r = await draw(view({ bots: [{ id: "juniper", name: "Juniper", mood: "working", tool: "Read", step: "Reading notes.txt", unread: false }] }), page);
    const lines = r.container.querySelectorAll("[data-status-line]");
    expect(lines.length).toBe(1);
    expect(lines[0]?.querySelector(".visually-hidden[data-status-text]")?.textContent).toBe("Reading notes.txt");
    expect(r.container.querySelector("[data-status-line] [data-step]")?.textContent).toBe("Reading notes.txt");
    // One line and nothing beside it: no tool's icon, no second row.
    expect([...r.container.querySelector("[data-status-line] .bubble--bot")!.children].map((el) => el.className)).toEqual(["step", "step step__gone", "step step__letters"]);
    expect(r.container.querySelector("[data-status-line] [data-moss-icon]")).toBeNull();
    expect(lines[0]?.querySelector("[data-face]")).toBeNull();
    expect(r.container.querySelector('.conversation__head canvas[data-mood="working"]')).not.toBeNull();
    expect(lines[0]?.querySelector("button, a, input, [tabindex], [role=button]")).toBeNull();
    expect(lines[0]?.querySelector("[role=status][aria-live=polite]")).not.toBeNull();
    // The words of a tool call never appear as a row of the conversation.
    expect(r.container.querySelectorAll("[data-bubble]").length).toBe(1);
    expect(r.container.textContent).not.toMatch(/Used |Bash|tool_/);
    r.unmount();
    const idle = await draw(view({ bots: [{ id: "juniper", name: "Juniper", mood: "idle", unread: false }] }), page);
    expect(idle.container.querySelector("[data-status-line]")).toBeNull();
    const header = idle.container.querySelector(".conversation__head")!;
    expect(header.querySelector(".conversation__capsule h1")?.textContent).toBe("Juniper");
    expect(header.querySelector("canvas[data-mood=idle]")?.getAttribute("style")).toContain("64px");
    expect(header.querySelector("[data-mood-words]")).toBeNull();
    idle.unmount();
  });

  const later = (ms: number) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });

  test("a step stands with a light through it; the next one takes its place with the bubble cut to its width on the way; out of sight it only stands", async () => {
    const g = globalThis as unknown as Record<string, unknown>, had = g["IntersectionObserver"], proto = HTMLElement.prototype as unknown as Record<string, unknown>;
    let see: (on: boolean) => void = () => undefined;
    g["IntersectionObserver"] = class { constructor(fn: (at: { isIntersecting: boolean }[]) => void) { see = (on) => fn([{ isIntersecting: on }]); } observe() { see(true); } disconnect() {} };
    proto["animate"] = () => ({ cancel: () => undefined });
    try {
      const at = (step: string) => view({ bots: [{ id: "juniper", name: "Juniper", mood: "thinking", step, unread: false }] });
      const first = "Comparing two recipes", second = "Checking the cooking time";
      viewTo = [];
      const r = await draw(at(first), { bot: "juniper", hasMore: false, messages: [{ id: "1", from: "user" as const, text: "go", at: Date.now() }] });
      const bubble = () => r.container.querySelector<HTMLElement>("[data-status-line] .bubble")!, words = (which: string) => bubble().querySelector(which)!.textContent;
      expect(words("[data-step]")).toBe(first);
      expect(bubble().hasAttribute("data-shines")).toBe(true);
      await later(THINKING.reads);
      await act(async () => { for (const f of viewTo) f(at(second)); });
      expect([words("[data-step]"), words(".step__gone")]).toEqual([second, first]);
      expect([bubble().hasAttribute("data-written"), bubble().hasAttribute("data-shines")]).toEqual([true, false]);
      await later(CHANGE.ms + 100);
      expect([words("[data-step]"), words(".step__gone")]).toEqual([second, ""]);
      expect([bubble().hasAttribute("data-written"), bubble().hasAttribute("data-shines")]).toEqual([false, true]);
      see(false);
      expect(bubble().hasAttribute("data-shines")).toBe(false);
      await later(THINKING.reads);
      await act(async () => { for (const f of viewTo) f(at(first)); });
      expect([words("[data-step]"), bubble().hasAttribute("data-written"), bubble().hasAttribute("data-shines")]).toEqual([first, false, false]);
      r.unmount();
    } finally { g["IntersectionObserver"] = had; delete proto["animate"]; }
  }, 20_000);

  test("the answer takes the thinking bubble at once, whatever it says; work after it has its bubble again, a moment later", async () => {
    viewTo = []; messageTo = [];
    const at = (step: string | null) => view({ bots: [{ id: "juniper", name: "Juniper", mood: "thinking", step, unread: false }] });
    const go = (step: string | null) => act(async () => { for (const f of viewTo) f(at(step)); });
    const r = await draw(at("Thinking"), { bot: "juniper", hasMore: false, messages: [{ id: "1", from: "user" as const, text: "go", at: Date.now() }] });
    const words = () => r.container.querySelector("[data-step]")?.textContent;
    await go("Starting OpenCode");
    expect(words()).toBe("Thinking"); // It stands long enough to be read.
    await later(THINKING.reads + 60);
    expect(words()).toBe("Starting OpenCode");
    await act(async () => { for (const f of messageTo) f("juniper", { id: "2", from: "bot", text: "It is running.", at: Date.now() }); });
    expect(r.container.querySelector("[data-status-line]")).toBeNull();
    expect(r.container.textContent).toContain("It is running.");
    // The engine's word that it answered keeps it away.
    await go(null);
    await later(THINKING.soon + 60);
    expect(r.container.querySelector("[data-status-line]")).toBeNull();
    await go("Checking the environments");
    expect(words()).toBe("Checking the environments");
    r.unmount();
  });

  test("an answer comes bubble by bubble: the thinking bubble is the first, none stands between messages that come soon, and what stands stays the same", async () => {
    viewTo = []; messageTo = [];
    const at = (step: string | null) => view({ bots: [{ id: "juniper", name: "Juniper", mood: "thinking", step, unread: false }] });
    const r = await draw(at("Thinking"), { bot: "juniper", hasMore: false, messages: [{ id: "0", from: "bot" as const, text: "Hello.\n\nWhat's for dinner?", at: 1 }, { id: "1", from: "user" as const, text: "an idea?", at: Date.now() }] });
    const say = (m: Record<string, unknown>) => act(async () => { for (const f of messageTo) f("juniper", { from: "bot", at: Date.now(), ...m } as never); });
    const row = () => [...r.container.querySelectorAll(".messages .bubble-row--bot")].at(-1)!;
    const bubbles = () => [...row().querySelectorAll("[data-bubble=bot]")].map((b) => b.textContent!.trim());
    const line = () => r.container.querySelector("[data-status-line]");
    // What was there when the conversation opened doesn't move in.
    expect(row().hasAttribute("data-live")).toBe(false);
    expect(line()).not.toBeNull();
    await say({ id: "c", text: "Egg fried rice.\n\n", coming: true });
    const first = row().querySelector("[data-bubble=bot]")!;
    expect(row().hasAttribute("data-live")).toBe(true);
    expect(row().querySelector(".bubble__time")).toBeNull();
    expect(line()).toBeNull();
    await act(async () => { for (const f of viewTo) f(at("Writing")); });
    expect(line()).toBeNull();
    await say({ id: "c", text: "Egg fried rice.\n\nBeat two eggs.\n\n", coming: true });
    // It came together with the first one: it follows a moment later.
    expect(bubbles()).toEqual(["Egg fried rice."]);
    await later(PACE.pause * PACE.long + 40);
    expect(bubbles()).toEqual(["Egg fried rice.", "Beat two eggs."]);
    // Nothing comes for a while: the next thinking bubble, under the last message.
    await later(THINKING.soon + 60);
    expect(line()?.textContent).toContain("Writing");
    expect(row().compareDocumentPosition(line()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await say({ id: "2", text: "Egg fried rice.\n\nBeat two eggs.\n\nWant a list?", came: true });
    expect(bubbles()).toEqual(["Egg fried rice.", "Beat two eggs.", "Want a list?"]);
    // The very same bubble on the page: nothing that stood was drawn anew.
    expect(row().querySelector("[data-bubble=bot]")).toBe(first);
    expect(r.container.querySelectorAll(".messages .bubble-row--bot")).toHaveLength(2);
    expect(line()).toBeNull();
    // Bubbles that were there before the window followed the turn stand at once.
    await say({ id: "d", text: "One more.\n\n", coming: true, stood: true });
    expect(row().hasAttribute("data-live")).toBe(false);
    r.unmount();
  });

  test("bubbles that wait for their turn are there at once when the person writes, and none is lost", async () => {
    viewTo = []; messageTo = [];
    const r = await draw(view({ bots: [{ id: "juniper", name: "Juniper", mood: "thinking", step: "Thinking", unread: false }] }), { bot: "juniper", hasMore: false, messages: [{ id: "1", from: "user" as const, text: "an idea?", at: Date.now() }] });
    const say = (m: Record<string, unknown>) => act(async () => { for (const f of messageTo) f("juniper", { from: "bot", at: Date.now(), ...m } as never); });
    const bubbles = () => [...r.container.querySelectorAll("[data-bubble=bot]")].map((b) => b.textContent!.trim());
    await say({ id: "c", text: "One.\n\n", coming: true });
    await say({ id: "c", text: "One.\n\nTwo.\n\n", coming: true });
    await say({ id: "c", text: "One.\n\nTwo.\n\nThree.\n\n", coming: true });
    await say({ id: "2", text: "One.\n\nTwo.\n\nThree.\n\nFour.", came: true });
    expect(bubbles()).toEqual(["One."]);
    await later(PACE.pause + 60);
    expect(bubbles()).toEqual(["One.", "Two."]);
    await say({ id: "3", from: "user", text: "thanks" });
    expect(bubbles()).toEqual(["One.", "Two.", "Three.", "Four."]);
    expect([...r.container.querySelectorAll("[data-bubble]")].at(-1)!.textContent).toContain("thanks");
    r.unmount();
  });

  test("while a bot uses a computer its thinking bubble closes round the screen and is the last thing in the chat, under what is said meanwhile; a press opens the bot's screen", async () => {
    viewTo = []; messageTo = [];
    const thinking = view({ bots: [{ id: "juniper", name: "Juniper", mood: "working", step: "Reading notes.txt", unread: false }] });
    const page = { bot: "juniper", hasMore: false, messages: [{ id: "1", from: "user" as const, text: "the fares?", at: Date.now() }] };
    const now = { bot: "juniper", computer: "Studio", on: "app", app: "Notes" } as const, looked = { ...now, picture: 1 } as const;
    type Use = typeof now | typeof looked | (typeof looked & { taken: { by: string } }) | null;
    const hears = new Set<(e: { bot?: string; computer: string; now: Use }) => void>(), says = (to: Use) => act(async () => { for (const f of hears) f({ bot: "juniper", computer: "Studio", now: to }); await Promise.resolve(); });
    (window as unknown as { moss: unknown }).moss = Object.assign(stub(thinking, page), {
      work: { works: async () => [now], picture: async () => ({ number: 1, width: 1440, height: 900, url: "data:image/jpeg;base64,AAA=" }), changed: (fn: never) => { hears.add(fn); return () => hears.delete(fn); }, take: async () => false, giveBack: async () => false },
    });
    const r = render(h(App));
    await later(60);
    const card = () => r.container.querySelector<HTMLElement>("[data-computer-card]");
    const after = (a: Element, b: Element): boolean => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    const bubble = () => r.container.querySelector<HTMLElement>("[data-status-line]"), line = () => bubble()?.querySelector(".bubble > .step, .status-line__held")?.textContent;
    // Before the first picture: the thinking bubble as it always is, which can be pressed. No environment is written on it, only read out.
    expect([bubble()!.contains(card()), card()!.getAttribute("aria-label"), line(), bubble()!.classList.contains("cl-use-bubble")]).toEqual([true, "Juniper is using Studio. Open its screen", "Reading notes.txt", false]);
    await act(async () => { viewTo.at(-1)!(view({ ...thinking, language: "ja" })); });
    expect(card()!.getAttribute("aria-label")).toContain("JuniperがStudioを使っています");
    await act(async () => { viewTo.at(-1)!(view({ ...thinking, language: "en" })); });
    await says(looked);
    expect([bubble()!.classList.contains("cl-use-bubble"), bubble()!.querySelectorAll(".cl-use-bubble__view img").length, line()]).toEqual([true, 1, "Reading notes.txt"]);
    await act(async () => { for (const f of messageTo) f("juniper", { id: "2", from: "bot", at: Date.now(), text: "One moment." } as never); });
    // It stays with the words before while the bot says something, and says who while somebody has control.
    expect(line()).toBe("Reading notes.txt");
    await says({ ...looked, taken: { by: "iPad" } });
    expect(line()).toBe("Your iPad has control of Studio");
    await says(looked);
    expect([...r.container.querySelectorAll("[data-bubble=bot]")].every((b) => after(b, card()!))).toBe(true);
    await act(async () => { fireEvent.click(card()!); });
    expect(r.container.querySelector(".side__page h2")?.textContent).toBe("Juniper's screen");
    await act(async () => { for (const f of hears) f({ bot: "juniper", computer: "Studio", now: null }); });
    expect(card()).toBeNull();
    r.unmount();
  });

  test("a table and a coding session's block come in like any other bubble, and the thinking bubble becomes a table that is first", async () => {
    viewTo = []; messageTo = [];
    const moved: Element[] = [];
    const animate = Object.getOwnPropertyDescriptor(Element.prototype, "animate"), high = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
    Object.defineProperty(Element.prototype, "animate", { configurable: true, value(this: Element) { moved.push(this); return { finished: new Promise(() => undefined), cancel() {}, effect: null, playState: "running" }; } });
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => 40 });
    const thinking = view({ bots: [{ id: "juniper", name: "Juniper", mood: "thinking", step: "Thinking", unread: false }] });
    const r = await draw(thinking, { bot: "juniper", hasMore: false, messages: [{ id: "1", from: "user" as const, text: "the fares?", at: Date.now() }] });
    const say = (m: Record<string, unknown>) => act(async () => { moved.length = 0; for (const f of messageTo) f("juniper", { from: "bot", at: Date.now(), ...m } as never); });
    const row = () => [...r.container.querySelectorAll(".messages .bubble-row--bot")].at(-1)!;
    // What comes moves in once the conversation is drawn.
    await later(500);
    const table = "| Train | Price |\n|---|---|\n| Early | 20 |\n\n", session = "```moss-bot\n{\"type\":\"session\",\"id\":\"s_1\",\"title\":\"Fares\"}\n```\n\n";
    try {
      await say({ id: "c", text: table, coming: true });
      const first = row().querySelector(".bubble--table")!;
      expect(moved.includes(first)).toBe(true);
      expect(first.hasAttribute("data-becomes")).toBe(true);
      await say({ id: "c", text: `${table}Take the early one.\n\n${table}`, coming: true });
      // Two bubbles that came together: a moment after the first one.
      await later(PACE.pause * PACE.long + 40);
      expect(moved.includes(row().querySelectorAll(".bubble--table")[1]!)).toBe(true);
      expect(row().querySelector(".bubble--table") === first).toBe(true);
      await say({ id: "c", text: `${table}Take the early one.\n\n${table}${session}`, coming: true });
      await later(PACE.pause * PACE.long + 40);
      expect(moved.includes(row().querySelector("[data-part=session]")!)).toBe(true);
    } finally {
      r.unmount();
      for (const [of, name, was] of [[Element.prototype, "animate", animate], [HTMLElement.prototype, "offsetHeight", high]] as const) { if (was) Object.defineProperty(of, name, was); else delete (of as unknown as Record<string, unknown>)[name]; }
    }
  });

  test("the same pinned face follows the feed in the list and header, with dots during work", async () => {
    viewTo = [];
    const moods = ["thinking", "asking", "working", "done", "asleep", "idle", "listening", "stuck"] as const;
    const current = (mood: typeof moods[number]) => view({ bots: [{ id: "juniper", name: "Juniper", mood, face: { shape: "cup", color: "violet" }, unread: false }] });
    const r = await draw(current("thinking"), { bot: "juniper", hasMore: false, messages: [] });
    for (const mood of moods) {
      await act(async () => { for (const f of viewTo) f(current(mood)); });
      const face = `canvas[data-face="Juniper"][data-pin-shape="cup"][data-pin-color="violet"][data-mood="${mood}"]`;
      for (const place of ["[data-bot-row=juniper]", ".conversation__head"]) expect(r.container.querySelector(`${place} ${face}`)).not.toBeNull();
      expect(r.container.querySelector(".conversation__who")?.textContent).toBe("Juniper");
      expect(r.container.querySelector("[data-bot-row=juniper] [data-mood-words]")?.textContent).toBeTruthy();
      if (mood === "done" || mood === "asleep" || mood === "idle" || mood === "listening" || mood === "stuck") expect(r.container.querySelector("[data-status-line]")).toBeNull();
      else if (mood === "asking") expect(r.container.querySelector(`[data-status-line] ${face}`)).not.toBeNull();
      else expect(r.container.querySelector("[data-status-line] .bubble--bot [data-step]")).not.toBeNull();
    }
    r.unmount();
  });

  test("reading history keeps the scroll position while replies arrive, with a button to the end meanwhile; the person's own message goes to the end", async () => {
    messageTo = []; viewTo = [];
    const current = (mood: "idle" | "thinking") => view({ bots: [{ id: "juniper", name: "Juniper", mood, unread: false }] });
    const r = await draw(current("idle"), { bot: "juniper", hasMore: false, messages: [] });
    const log = r.container.querySelector(".messages") as HTMLElement;
    let top = 1500;
    Object.defineProperties(log, {
      clientHeight: { value: 500 }, scrollHeight: { value: 2000 },
      scrollTop: { get: () => top, set: (y: number) => { top = Math.min(y, 1500); } },
    });
    const send = async (id: string, from: "bot" | "user") => {
      await act(async () => { for (const f of messageTo) f("juniper", { from, id, text: id, at: Date.now() }); });
    };
    fireEvent.scroll(log);
    expect(log.hasAttribute("data-at-end")).toBe(true);
    expect(log.hasAttribute("data-at-start")).toBe(false);
    top = 0;
    fireEvent.scroll(log);
    expect(log.hasAttribute("data-at-start")).toBe(true);
    expect(log.hasAttribute("data-at-end")).toBe(false);
    top = 800;
    fireEvent.scroll(log);
    expect(log.hasAttribute("data-at-start")).toBe(false);
    expect(log.hasAttribute("data-at-end")).toBe(false);
    // The button to the end is back, as on the iPad and the iPhone (the owner, 2026-12-23; it was gone since 2026-12-20).
    const jump = () => r.container.querySelector("[data-jump]");
    expect(jump()).not.toBeNull();
    await act(async () => { for (const f of viewTo) f(current("thinking")); });
    await send("a1", "bot");
    expect(top).toBe(800);
    expect(jump()).not.toBeNull();
    await send("u1", "user");
    expect(top).toBe(1500);
    expect(log.hasAttribute("data-at-end")).toBe(true);
    r.unmount();
  });

  test("a reply hides the status line for that state only; the next turn's line shows again", async () => {
    messageTo = []; viewTo = [];
    const page = { bot: "juniper", hasMore: false, messages: [] };
    const running = (mood: "thinking" | "idle") => view({ bots: [{ id: "juniper", name: "Juniper", mood, unread: false }] });
    const r = await draw(running("thinking"), page);
    const replies = () => [...r.container.querySelectorAll(".messages [data-bubble=bot]")].map(b => b.textContent);
    expect(replies()).toEqual([]);
    expect(r.container.querySelector("[data-status-text]")?.textContent).toBe("Thinking");
    await act(async () => { for (const f of messageTo) f("juniper", { id: "m1", from: "bot", text: "Here you go.", at: Date.now() }); });
    expect(r.container.querySelector("[data-status-line]")).toBeNull();
    await act(async () => { for (const f of viewTo) f(running("idle")); });
    expect(r.container.querySelector("[data-status-line]")).toBeNull();
    await act(async () => { for (const f of viewTo) f(running("thinking")); });
    await later(THINKING.soon + 60);
    expect(r.container.querySelector("[data-status-text]")?.textContent).toBe("Thinking");
    const before = replies().length;
    expect(before).toBe(1);
    expect(r.container.querySelectorAll(".messages .bubble--bot")).toHaveLength(2);
    await act(async () => { for (const f of messageTo) f("juniper", { id: "m2", from: "bot", text: "Frame published", at: Date.now() }); });
    expect(replies().slice(before)).toEqual(["Frame published"]);
    r.unmount();
  });

  const QTEXT = "Which model should the Codex agent use?";
  const question = (state: "pending" | "answered" | "skipped" | "expired" | "withdrawn" = "pending", extra: object = {}): import("../src/shared/view").Message => ({
    id: "s:qcall_1", from: "question", text: "", at: Date.now(),
    question: {
      callId: "call_1", state, ...extra,
      questions: [{
        question: QTEXT, header: "Model", multiSelect: false,
        options: [{ label: "Codex's default (Recommended)", description: "Whatever Codex picks for itself." }, { label: "Use fable" }, { label: "Use opus", description: "A Claude model." }, { label: "Hold off" }],
      }],
    },
  });
  /** The window on Kite's conversation (the one that asks). */
  const drawKite = async (v: MossView, messages: import("../src/shared/view").Message[]) => {
    pendingBot = { bot: "kite" };
    try { return await draw(v, { bot: "kite", hasMore: false, messages }); } finally { pendingBot = undefined; }
  };
  const press = async (el: Element): Promise<void> => { await act(async () => { (el as HTMLElement).click(); await new Promise((res) => setTimeout(res, 20)); }); };

  // The design of 2026-12-24: a bot's question is a bubble with a row for each option, answered by a press. It has no header, no box and no Skip of its
  // own: whoever would rather say something else writes it in the message box.
  const optionsOf = (r: { container: HTMLElement }) => [...r.container.querySelectorAll<HTMLButtonElement>(".ask__option")];
  const write = async (r: { container: HTMLElement }, words: string) => { await act(async () => { fireEvent.change(r.container.querySelector("textarea")!, { target: { value: words } }); }); };

  test("a bot's question is drawn in its conversation (its words, a row for each option) and one already waiting at load is shown", async () => {
    answered = []; answerWhy = undefined;
    const r = await drawKite(view(), [{ id: "u", from: "user", text: "start a codex agent", at: Date.now() }, question()]);
    const card = r.container.querySelector("[data-question=call_1][data-question-state=pending]")!;
    expect(card).not.toBeNull();
    expect(card.closest(".messages")).not.toBeNull();
    expect(card.querySelector(".ask__question")?.textContent).toBe(QTEXT);
    expect(optionsOf(r).map((o) => o.querySelector("bdi")?.textContent)).toEqual(["Codex's default (Recommended)", "Use fable", "Use opus", "Hold off"]);
    expect(optionsOf(r).every((o) => !o.disabled)).toBe(true);
    expect(answered).toEqual([]);
    r.unmount();
  });

  test("of two questions a press answers one alone; the answers go once each has its own", async () => {
    answered = []; answerWhy = undefined;
    const base = question(), one = base.question!.questions[0]!, second = "And where?";
    const r = await drawKite(view(), [{ ...base, question: { ...base.question!, questions: [one, { ...one, question: second }] } }]);
    const pressed = () => [...r.container.querySelectorAll(".ask")].map((f) => f.querySelectorAll('.ask__option[aria-pressed="true"]').length);
    expect(pressed()).toEqual([0, 0]);
    await press(optionsOf(r)[2]!);
    expect(pressed()).toEqual([1, 0]);
    expect(answered).toEqual([]);
    await press(optionsOf(r)[5]!);
    expect(answered).toEqual([{ bot: "kite", callId: "call_1", answers: { [QTEXT]: "Use opus", [second]: "Use fable" } }]);
    r.unmount();
  });

  test("a press on an option answers through the bridge, keyed by the question's words; it then shows what was chosen", async () => {
    answered = []; answerWhy = undefined; messageTo = [];
    const r = await drawKite(view(), [question()]);
    await press(optionsOf(r)[2]!);
    expect(answered).toEqual([{ bot: "kite", callId: "call_1", answers: { [QTEXT]: "Use opus" } }]);
    // The engine says it is answered (the same message again): it changes in place and offers nothing more to press.
    await act(async () => { for (const f of messageTo) f("kite", question("answered", { answers: { [QTEXT]: "Use opus" } })); });
    expect(r.container.querySelectorAll("[data-question]").length).toBe(1);
    expect(r.container.querySelector("[data-question]")!.getAttribute("data-question-state")).toBe("answered");
    expect(optionsOf(r).filter((o) => o.getAttribute("aria-pressed") === "true").map((o) => o.querySelector("bdi")?.textContent)).toEqual(["Use opus"]);
    expect(optionsOf(r).every((o) => o.disabled)).toBe(true);
    r.unmount();
  });

  test("one that was skipped on a phone offers nothing more", async () => {
    messageTo = [];
    const r = await drawKite(view(), [question()]);
    await act(async () => { for (const f of messageTo) f("kite", question("skipped")); });
    expect(r.container.querySelector("[data-question]")!.getAttribute("data-question-state")).toBe("skipped");
    expect(optionsOf(r).every((o) => o.disabled && o.getAttribute("aria-pressed") === "false")).toBe(true);
    r.unmount();
  });

  test("words in the message box are the answer to an open question, sent as they are; a refusal says why and keeps them, and one to a press gives the card back", async () => {
    answered = []; answerWhy = "That question isn't waiting any more.";
    const r = await drawKite(view(), [question()]);
    await write(r, "terra");
    await press(r.container.querySelector("button.send")!);
    expect(answered).toEqual([{ bot: "kite", callId: "call_1", answers: { [QTEXT]: "terra" } }]);
    expect(r.container.querySelector(".composer__why")?.textContent).toBe("That question isn't waiting any more.");
    expect(r.container.querySelector("textarea")!.value).toBe("terra");
    await press(optionsOf(r)[1]!);
    expect(r.container.querySelector("[data-question-said]")?.textContent).toBe("That question isn't waiting any more.");
    expect(optionsOf(r).every((o) => !o.disabled)).toBe(true);
    answerWhy = undefined;
    r.unmount();
  });

  test("a question run out of time or withdrawn changes in place and offers nothing to press", async () => {
    messageTo = [];
    const r = await drawKite(view(), [question()]);
    for (const state of ["expired", "withdrawn"] as const) {
      await act(async () => { for (const f of messageTo) f("kite", question(state)); });
      expect([...r.container.querySelectorAll("[data-question]")].map((q) => q.getAttribute("data-question-state"))).toEqual([state]);
      expect(optionsOf(r).every((o) => o.disabled)).toBe(true);
    }
    r.unmount();
  });

  test("while a turn runs the composer offers Stop; an idle bot has none, and an open question (it waits for no turn) is no turn to stop; Stop reaches the bridge for that bot", async () => {
    stopped = [];
    const idle = await drawKite(view({ bots: [{ id: "kite", name: "Kite", mood: "idle", unread: false }] }), []);
    expect(idle.container.querySelector("[data-stop]")).toBeNull();
    idle.unmount();
    const open = await drawKite(view({ bots: [{ id: "kite", name: "Kite", mood: "asking", unread: false }] }), [question()]);
    expect(open.container.querySelector("[data-stop]")).toBeNull();
    open.unmount();
    for (const mood of ["thinking", "working"] as const) {
      const r = await drawKite(view({ bots: [{ id: "kite", name: "Kite", mood, unread: false }] }), [question()]);
      const button = r.container.querySelector<HTMLButtonElement>("[data-composer] [data-stop]");
      expect(button?.getAttribute("aria-label")).toBe("Stop");
      await press(button!);
      r.unmount();
    }
    expect(stopped).toEqual(["kite", "kite"]);
  });

  test("a conversation the engine doesn't serve yet says so", async () => {
    const r = await draw(view(), { waiting: true });
    expect(r.container.textContent).toContain("Loading Juniper's conversation.");
    r.unmount();
  });

  test("the open conversation appears when the engine starts serving it without switching bots", async () => {
    const r = await draw(view(), { waiting: true });
    try {
      expect(r.container.textContent).toContain("Loading Juniper's conversation.");
      window.moss!.conversation = async () => ({ bot: "juniper", hasMore: false, messages: [
        { id: "first", from: "bot", text: "The first page arrived", at: Date.now() },
      ] });
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)); });
      expect(r.container.textContent).toContain("The first page arrived");
      expect(r.container.textContent).not.toContain("Loading Juniper's conversation.");
    } finally { r.unmount(); }
  });

  test("one alert in a bot chat, gone after a message, the next failure has its own words", async () => {
    const failure = (id: string, text: string) => [
      { id, from: "note" as const, text, failed: true as const, why: true as const, recovery: "shorten" as const, failureDetail: "tool_result", at: 1 },
      { id: id + ":failed", from: "note" as const, text: "Failed", failed: true as const, at: 2 },
    ];
    messageTo = [];
    const r = await draw(view(), { bot: "juniper", hasMore: false, messages: failure("f", "First") });
    const cards = () => [...r.container.querySelectorAll("[data-failed] [role=alert]")].map((e) => e.textContent);
    expect(cards()).toEqual(["First"]);
    expect(r.container.querySelector("details")?.open).toBe(false);
    const alert = r.container.querySelector("[role=alert]");
    await act(async () => { for (const f of messageTo) {
      f("juniper", { from: "note", id: "delivery", text: "Offline", at: 2 });
      f("juniper", { from: "note", id: "end:failed", text: "Failed", failed: true, at: 2 });
    } });
    expect(r.container.querySelector("[role=alert]")).toBe(alert);
    expect(cards()).toEqual(["First"]);
    for (const m of [{ id: "after", from: "user", text: "Next", at: 3 }, ...failure("n", "Second"), { id: "done", from: "bot", text: "Done", at: 5 }]) {
      await act(async () => { for (const f of messageTo) f("juniper", m as never); });
      expect(cards()).toEqual(m.from === "note" ? ["Second"] : []);
    }
    r.unmount();
  });

  test("the latest history error can shorten once, and a repeated refusal never resends", async () => {
    const why = { id: "why", from: "note" as const, text: "MOSS couldn't send this chat.", at: Date.now(), why: true as const };
    const end = { id: "end", from: "note" as const, text: "Failed", at: Date.now(), failed: true as const };
    for (const recovery of ["shorten", "none"] as const) {
      const r = await draw(view(), { bot: "juniper", hasMore: false, messages: [{ ...why, recovery }, end] });
      const actions: unknown[] = [];
      (window as unknown as { moss: MossBridge }).moss.retry = async (bot, action) => { actions.push([bot, action]); return { ok: true }; };
      const button = r.container.querySelector<HTMLButtonElement>("[data-shorten]");
      if (recovery === "shorten") {
        expect(button?.textContent).toBe("Shorten chat");
        await act(async () => { button!.click(); });
        expect(actions).toEqual([["juniper", "shorten"]]);
        expect(r.container.textContent).toContain("Chat shortened");
      } else expect(button).toBeNull();
      r.unmount();
    }
  });

  test("a failed turn says why and offers nothing to press: the person writes again", async () => {
    const failed = { id: "f1", from: "note" as const, text: "The turn ended with an error.", at: Date.now(), failed: true as const };
    const r = await draw(view(), { bot: "juniper", hasMore: false, messages: [{ id: "u1", from: "user", text: "hello", at: Date.now() }, failed] });
    expect(r.container.querySelector("[data-failed]")?.textContent).toBe(failed.text);
    expect(r.container.querySelector("[data-failed] button")).toBeNull();
    r.unmount();
  });

  test("a failed turn reads as one line: why it failed, also when the two come one after the other", async () => {
    const why = { id: "e1", from: "note" as const, text: "Anthropic is busy or not working right now. Try again in a moment.", at: Date.now(), why: true as const };
    const end = { id: "f1", from: "note" as const, text: "The turn ended with an error.", at: Date.now(), failed: true as const };
    const one = (c: Element) => [...c.querySelectorAll("[data-bubble=note]")].map((n) => n.querySelector("span")?.textContent ?? n.textContent);
    const r = await draw(view(), { bot: "juniper", hasMore: false, messages: [{ id: "u1", from: "user", text: "hello", at: Date.now() }, why, end] });
    expect(one(r.container)).toEqual([why.text]);
    r.unmount();
    messageTo = [];
    const live = await draw(view(), { bot: "juniper", hasMore: false, messages: [{ id: "u1", from: "user", text: "hello", at: Date.now() }] });
    for (const m of [why, end]) await act(async () => { for (const f of messageTo) f("juniper", m as never); });
    expect(one(live.container)).toEqual([why.text]);
    live.unmount();
  });

  test("a failed turn's note takes the thinking bubble's place at once, so it stands where it stays; the next turn has its bubble again", async () => {
    viewTo = []; messageTo = [];
    const at = (mood: "thinking" | "stuck" | "idle") => view({ bots: [{ id: "juniper", name: "Juniper", mood, unread: false }] });
    const r = await draw(at("thinking"), { bot: "juniper", hasMore: false, messages: [{ id: "u1", from: "user", text: "hello", at: Date.now() }] });
    const say = (m: Record<string, unknown>) => act(async () => { for (const f of messageTo) f("juniper", { from: "note", at: Date.now(), ...m } as never); });
    const line = () => r.container.querySelector("[data-status-line]");
    expect(line()).not.toBeNull();
    // Why it failed: the turn isn't over yet.
    await say({ id: "e1", text: "The provider refused the request." });
    expect(line()).not.toBeNull();
    // The bot's own state comes a moment after the note.
    await say({ id: "f1", text: "The turn ended with an error.", failed: true });
    expect(r.container.querySelector("[data-failed]")).not.toBeNull();
    expect(line()).toBeNull();
    await later(THINKING.soon + 60);
    expect(line()).toBeNull();
    await act(async () => { for (const f of viewTo) f(at("stuck")); });
    expect(line()).toBeNull();
    await act(async () => { for (const f of viewTo) f(at("thinking")); });
    expect(line()).not.toBeNull();
    r.unmount();
  });

  test("a refused press says why beside its card, in plain words drawn as text", async () => {
    saidTo = [];
    const r = await draw(view({ cards: [{ id: "card_a1b2c3", bot: "juniper", kind: "tool", place: "conversation" }] }), { bot: "juniper", hasMore: false, messages: [] });
    await act(async () => { for (const f of saidTo) f("card_a1b2c3", "Computer use is acting right now."); await new Promise((res) => setTimeout(res, 10)); });
    expect(r.container.querySelector("[data-card=card_a1b2c3] [data-card-said]")?.textContent).toBe("Computer use is acting right now.");
    await act(async () => { for (const f of saidTo) f("card_zzz", "<b>not this one</b>"); await new Promise((res) => setTimeout(res, 10)); });
    expect(r.container.querySelectorAll("[data-card-said]").length).toBe(1);
    const reason = "The change was refused for " + "a".repeat(300) + " <b>until tomorrow</b>.";
    await act(async () => { for (const f of saidTo) f("card_a1b2c3", reason); });
    const said = r.container.querySelector("[data-card-said]")!;
    expect(said.textContent).toBe(reason);
    expect(said.querySelector("b")).toBeNull();
    r.unmount();
  });

  test("the no-internet card starts small and takes the height its page says; any other card starts at the usual one", async () => {
    // In the menu bar's panel, where a card is a page of its own; in the message box it grows from the box's height.
    frameOf = (id) => `about:blank#${id}`;
    try {
      const { Strip } = await import("../src/window/cards/CardFrame");
      const { render } = await import("@testing-library/react");
      await (await draw(view(), { bot: "juniper", hasMore: false, messages: [] })).unmount();
      const one = (card: MossView["cards"][number]) => <Strip cards={[card]} botName={() => "Juniper"} onOpen={() => {}} />;
      let r!: ReturnType<typeof render>;
      await act(async () => { r = render(<>{one({ id: "card_net", bot: "juniper", kind: "change", short: true, place: "strip" })}{one({ id: "card_tool", bot: "juniper", kind: "tool", place: "strip" })}</>); await new Promise((res) => setTimeout(res, 20)); });
      const height = (id: string) => (r.container.querySelector(`[data-card-frame=${id}]`) as HTMLElement).style.height;
      expect([height("card_net"), height("card_tool")]).toEqual(["120px", "220px"]);
      await act(async () => { for (const f of heightTo) f("card_net", 146); });
      expect(height("card_net")).toBe("146px");
      r.unmount();
    } finally { frameOf = undefined; }
  });

  // One permission card in the message box. Other bots' cards and the rest of this bot's wait behind the bell.
  test("a card of the bot shown stands in its message box, one at a time; what else waits for it is behind the bell", async () => {
    const r = await draw(view({ cards: [{ id: "card_a1b2c3", bot: "juniper", kind: "tool", place: "conversation" }, { id: "card_b2c3d4", bot: "juniper", kind: "tool", place: "conversation" }, { id: "card_d4e5f6", bot: "kite", kind: "tool", place: "strip" }] }), { bot: "juniper", hasMore: false, messages: [] });
    expect([...r.container.querySelectorAll(".composer__box [data-card]")].map((c) => c.getAttribute("data-card"))).toEqual(["card_a1b2c3"]);
    expect(r.container.querySelector(".composer__box textarea")).toBeNull();
    expect(r.container.querySelector(".strip")).toBeNull();
    const bell = r.container.querySelector<HTMLElement>(".bell > button")!;
    expect([bell.getAttribute("aria-label"), bell.querySelector("[data-new]") !== null]).toEqual(["Notifications, 2 new", true]);
    await act(async () => { bell.click(); });
    await act(async () => { r.container.querySelector<HTMLElement>(".notification__line")!.click(); await new Promise((res) => setTimeout(res, 10)); });
    expect([...r.container.querySelectorAll(".notification [data-card]")].map((c) => c.getAttribute("data-card"))).toEqual(["card_b2c3d4"]);
    const other = r.container.querySelector<HTMLButtonElement>('.notification__line[aria-label^="Kite:"]')!;
    expect(other.querySelector(".notification__title")?.getAttribute("dir")).toBe("auto");
    await act(async () => { other.click(); other.focus(); });
    expect([...r.container.querySelectorAll(".notification [data-card]")].map((c) => c.getAttribute("data-card"))).toEqual(["card_d4e5f6"]);
    await act(async () => { fireEvent.keyDown(other, { key: "Escape" }); });
    expect(r.container.querySelector(".bell__list")).toBeNull();
    expect(document.activeElement === bell).toBe(true);
    expect(r.container.querySelector("[data-card-away]")).toBeNull();
    r.unmount();
    const away = await draw(view({ cards: [{ id: "card_a1b2c3", bot: "juniper", kind: "agent-permission", place: "conversation", away: "Laptop" }] }), { bot: "juniper", hasMore: false, messages: [] });
    expect(away.container.querySelector("[data-card-away]")?.textContent).toBe("Laptop can't be reached now. You can answer once it is back.");
    away.unmount();
  });

  test("conversation files share the bar, Ctrl cycles and closes them, and the Library still opens beside its list", async () => {
    const r = await draw(view(), { bot: "juniper", hasMore: false, messages: [{
      id: "sent", from: "bot", text: "", at: 1, seq: 4, files: ["Plan.md", "Costs.csv"].map((name, i) => ({ name, n: i + 1, kind: "file" as const, state: "ok" })),
    }] });
    const press = async (selector: string) => { await act(async () => { r.container.querySelector<HTMLButtonElement>(selector)!.click(); }); };
    const key = async (key: string, shiftKey = false) => { await act(async () => { fireEvent.keyDown(window, { key, ctrlKey: key !== "Escape", shiftKey }); }); };
    const current = () => r.container.querySelector('.top-tab [aria-selected="true"]')?.getAttribute("aria-label");
    const file = (n: number) => press(`.reply-files__chip[data-n="${n}"]`);
    await file(1);
    expect(current()).toBe("Plan.md");
    expect(r.container.querySelectorAll(".bell")).toHaveLength(1);
    expect(r.container.querySelector(".side__file")?.closest(".file-page")?.getAttribute("aria-label")).toBe("Plan.md");
    await key("Escape");
    await file(2);
    expect(current()).toBe("Costs.csv");
    await key("Tab");
    expect(current()).toBe("Plan.md");
    await key("Tab", true);
    expect(current()).toBe("Costs.csv");
    await press(".top-tab[data-front] .top-tab__show");
    await file(2);
    expect(r.container.querySelectorAll(".top-tab")).toHaveLength(2);
    await key("w");
    expect(current()).toBe("Plan.md");
    await key("w");
    expect(r.container.querySelector(".top-tabs, .file-page")).toBeNull();
    expect(r.container.querySelector("main.conversation:not([hidden])")).not.toBeNull();
    window.moss!.settingsCall = async (method) => ({ ok: true, value: method === "library.list" ? { items: [{ id: "k.library", name: "Notes.txt", kind: "document", at: 1, computer: "Studio" }], more: false, asking: false } : { text: "Notes" } });
    await press('[aria-controls="bot-sidebar"]');
    await press('.side__rail button[aria-label="Library"]');
    await press('[data-item="k.library"]');
    expect(r.container.querySelector(".cl-library__beside .cl-library__text")?.textContent).toBe("Notes");
    expect(r.container.querySelector(".top-tabs, .file-page")).toBeNull();
    r.unmount();
  });

  test("a keyboard press enters the sidebar and Escape returns to its button", async () => {
    const r = await draw(view(), { bot: "juniper", hasMore: false, messages: [] });
    const button = r.container.querySelector<HTMLButtonElement>('[aria-controls="bot-sidebar"]')!;
    button.focus();
    await act(async () => { button.click(); });
    await act(async () => { await new Promise<void>((done) => requestAnimationFrame(() => done())); });
    expect(button.getAttribute("aria-expanded")).toBe("true");
    const first = r.container.querySelector<HTMLButtonElement>("#bot-sidebar .side__rail button")!;
    expect(r.container.querySelector('#bot-sidebar [aria-label="Environment"]')).not.toBeNull();
    expect(document.activeElement === first).toBe(true);
    await act(async () => { fireEvent.keyDown(first, { key: "Escape" }); });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement === button).toBe(true);
    r.unmount();
  });

  test("the hidden dock edge contributes no negative margins to the card strip", async () => {
    const { measureRoom } = await import("../src/window/cards/CardFrame");
    const column = document.createElement("main");
    const strip = document.createElement("section");
    const edge = document.createElement("div");
    edge.style.cssText = "display:none;margin-top:-8px;margin-bottom:-72px";
    Object.defineProperty(column, "clientHeight", { value: 820 });
    column.append(strip, edge);
    document.body.append(column);
    try {
      expect(measureRoom(strip)).toBe(700);
    } finally { column.remove(); }
  });

  test("the strip folds by the frames' real heights: a card that does not fit what is left of the room folds to its line, with no frame in the page; the press gives that card its frame and folds the other", async () => {
    const realHeight = window.innerHeight;
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 820 });
    heightTo = [];
    try {
      const { Strip } = await import("../src/window/cards/CardFrame");
      (await draw(view(), { bot: "maple", hasMore: false, messages: [] })).unmount();
      const r = render(<Strip cards={[{ id: "card_s1", bot: "juniper", kind: "tool", place: "strip" }, { id: "card_s2", bot: "kite", kind: "tool", place: "strip" }]} botName={(id) => id === "kite" ? "Kite" : "Juniper"} onOpen={() => {}} />);
      const items = () => [...r.container.querySelectorAll(".strip__item")];
      // Heights not reported yet: every card is drawn (that is how a frame reports one).
      expect(items().map((e) => e.hasAttribute("data-folded"))).toEqual([false, false]);
      // Reported (no layout here, so the room is the window's less 294 = 526): 300 + 41 fits, a second 300 does not.
      await act(async () => { for (const f of heightTo) { f("card_s1", 300); f("card_s2", 300); } });
      expect(items().map((e) => e.hasAttribute("data-folded"))).toEqual([false, true]);
      expect(r.container.querySelector(".strip [data-card=card_s1]")).not.toBeNull();
      expect(r.container.querySelector("[data-card=card_s2]")).toBeNull();
      expect(items()[1]!.textContent).toContain("Kite needs you");
      expect(items()[1]!.querySelector<HTMLElement>('strong[dir="auto"]')?.title).toBe("Kite");
      expect([...items()[1]!.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Open", "Show what it asks"]);
      await act(async () => { (items()[1]!.querySelector("[data-open-card]") as HTMLButtonElement).click(); });
      expect(items().map((e) => e.hasAttribute("data-folded"))).toEqual([true, false]);
      expect(r.container.querySelector("[data-card=card_s1]")).toBeNull();
      expect(r.container.querySelector(".strip [data-card=card_s2]")).not.toBeNull();
      // Short cards both fit: nothing folds.
      await act(async () => { for (const f of heightTo) { f("card_s1", 150); f("card_s2", 150); } });
      expect(items().map((e) => e.hasAttribute("data-folded"))).toEqual([false, false]);
      r.unmount();
    } finally {
      Object.defineProperty(window, "innerHeight", { configurable: true, value: realHeight });
    }
  });

  test("over the window the newest question is the whole one; the person opens the one before it, and the next that comes is whole again", async () => {
    const realHeight = window.innerHeight;
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 820 });
    heightTo = [];
    try {
      const { Strip } = await import("../src/window/cards/CardFrame");
      (await draw(view(), { bot: "maple", hasMore: false, messages: [] })).unmount();
      const strip = (...ids: string[]) => <Strip newest cards={ids.map((id) => ({ id, kind: "plugin-ok", mine: true as const, place: "strip" as const, title: `Add ${id}?` }))} botName={() => undefined} onOpen={() => {}} />;
      const r = render(strip("card_n1", "card_n2"));
      const whole = () => [...r.container.querySelectorAll(".strip__item:not([data-folded])")].map((e) => e.querySelector("[data-card]")?.getAttribute("data-card"));
      await act(async () => { for (const f of heightTo) for (const id of ["card_n1", "card_n2", "card_n3"]) f(id, 450); });
      expect(whole()).toEqual(["card_n2"]);
      expect(r.container.querySelector(".strip__item[data-folded]")!.textContent).toBe("Add card_n1?Show what it asks");
      await act(async () => { r.container.querySelector<HTMLButtonElement>("[data-open-card]")!.click(); });
      expect(whole()).toEqual(["card_n1"]);
      await act(async () => { r.rerender(strip("card_n1", "card_n2", "card_n3")); });
      expect(whole()).toEqual(["card_n3"]);
      r.unmount();
    } finally { Object.defineProperty(window, "innerHeight", { configurable: true, value: realHeight }); }
  });

  test("a plugin added in a terminal stands alone over the dimmed window, with no band and no heading; with Settings open it is asked there, and Settings stays", async () => {
    const card = { id: "card_plug", kind: "plugin-ok", mine: true as const, place: "strip" as const, title: "Add this plugin?" };
    const r = await draw(view({ cards: [card] }), { bot: "juniper", hasMore: false, messages: [] });
    expect(r.container.querySelectorAll("[data-dialog-cards=window] [data-card=card_plug]").length).toBe(1);
    expect([r.container.querySelectorAll("[data-card=card_plug]").length, r.container.querySelector(".conversation .strip")]).toEqual([1, null]);
    // It can wait: a press beside it, or Escape, puts it behind the bell, and nothing lies over the window; its notification brings it back.
    const over = () => r.container.querySelector<HTMLElement>("[data-dialog-cards=window]");
    const waits = () => [over(), r.container.querySelector(".conversation .strip"), r.container.querySelector(".bell > button [data-new]") !== null];
    await act(async () => { over()!.querySelector("[data-card]")!.dispatchEvent(new Event("pointerdown", { bubbles: true })); });
    expect(over()).not.toBeNull();
    // (A press that was on its way as the card came was meant for what is under it: the card stays.)
    const beside = () => act(async () => { over()!.dispatchEvent(new Event("pointerdown", { bubbles: true })); });
    await beside();
    expect(over()).not.toBeNull();
    await act(async () => { await new Promise((r) => setTimeout(r, CARD_SEEN_MS)); });
    await beside();
    expect(waits()).toEqual([null, null, true]);
    await act(async () => { for (const fn of showTo) fn({ card: "card_plug" }); });
    expect(over()).not.toBeNull();
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    expect(waits()).toEqual([null, null, true]);
    // Settings and a bot's panel stay as they are and ask it themselves, once; another bot's card in the strip is not theirs.
    viewTo = [];
    r.unmount();
    const s = await draw(view(), { bot: "juniper", hasMore: false, messages: [] });
    const at = (cards: readonly object[]) => act(async () => { for (const f of viewTo) f(view({ cards: cards as never })); await new Promise((res) => setTimeout(res, 10)); });
    await act(async () => { for (const fn of showTo) fn({ page: "settings" }); await new Promise((res) => setTimeout(res, 30)); });
    await at([card]);
    const layer = s.container.querySelector<HTMLElement>("[data-settings-layer]")!;
    expect([layer.hidden, layer.querySelectorAll("[data-dialog-cards] [data-card=card_plug]").length, s.container.querySelectorAll("[data-card=card_plug]").length]).toEqual([false, 1, 1]);
    await at([]);
    expect([layer.hidden, layer.querySelector("[data-dialog-cards]")]).toEqual([false, null]);
    s.unmount();
    // One that waited already never stands in the way of Settings: it waits behind the bell, and is over the window again when they close them.
    viewTo = [];
    const w = await draw(view({ cards: [card] }), { bot: "juniper", hasMore: false, messages: [] });
    await act(async () => { for (const fn of showTo) fn({ page: "settings" }); await new Promise((res) => setTimeout(res, 30)); });
    expect([w.container.querySelector<HTMLElement>("[data-settings-layer]")!.hidden, w.container.querySelector("[data-dialog-cards]")]).toEqual([false, null]);
    expect(w.container.querySelector("[data-card=card_plug]")).toBeNull();
    const bell = w.container.querySelector<HTMLButtonElement>(".bell > button")!;
    expect(bell.querySelector("[data-new]")).not.toBeNull();
    await act(async () => { bell.click(); });
    expect(w.container.querySelector(".notification__title")!.textContent).toBe("Add this plugin?");
    // Its notification pressed: they came for it, so it stands over Settings.
    await act(async () => { for (const fn of showTo) fn({ card: "card_plug" }); await new Promise((res) => setTimeout(res, 10)); });
    expect(w.container.querySelectorAll("[data-settings-layer] [data-dialog-cards] [data-card=card_plug]").length).toBe(1);
    w.unmount();
  });

  test("a change the person made themselves (a device added) stands in the strip with no \"needs you\" over it", async () => {
    const r = await draw(view({ cards: [{ id: "card_own1", kind: "change", own: true, place: "strip" }, { id: "card_d4e5f6", bot: "kite", kind: "tool", place: "strip" }] }), { bot: "juniper", hasMore: false, messages: [] });
    const items = [...r.container.querySelectorAll(".strip__item")];
    expect(items).toHaveLength(1);
    expect(items[0]!.querySelector("[data-card=card_own1]")).not.toBeNull();
    expect(items[0]!.textContent).not.toContain("needs you");
    await act(async () => { r.container.querySelector<HTMLButtonElement>(".bell > button")!.click(); });
    expect(r.container.querySelector(".notification__line")?.getAttribute("aria-label")).toStartWith("Kite: ");
    r.unmount();
  });
});

describe("the composer and dropped things", () => {
  // 2026-11-22: was "a file dropped on it is said plainly (pictures only, with the + button), and nothing is sent": a dropped file
  // is now carried. Its path is read by the preload (webUtils), main keeps it, and the window holds only the name and an id.
  test("a file dropped on it is named in the composer and Send carries its id; the engine's refusal is shown as it is", async () => {
    const { fireEvent } = await import("@testing-library/react");
    const r = await draw(view(), { bot: "juniper", hasMore: false, messages: [] });
    const composer = r.container.querySelector("[data-composer]")!;
    const bridge = (window as unknown as { moss: MossBridge }).moss;
    const dropped: File[][] = [];
    bridge.dropAttachments = async (files) => (dropped.push([...files]), [{ id: "f1", name: "report.pdf", kind: "file" }]);
    const sent: unknown[][] = [];
    let answer: { ok: true } | { ok: false; why: string } = { ok: false, why: "“big.bin” is 51 MB: a file can be at most 50 MB." };
    bridge.send = async (...a: unknown[]) => { sent.push(a); return answer; };
    await act(async () => { fireEvent.drop(composer, { dataTransfer: { files: [new File(["x"], "report.pdf", { type: "application/pdf" })] } }); });
    expect(dropped).toHaveLength(1);
    // A square with the file's sign in the box, named to a screen reader and by the cross that takes it out.
    expect(r.container.querySelector("[data-attached-file] .staged__remove")?.getAttribute("aria-label")).toBe("Remove report.pdf");
    await act(async () => { fireEvent.click(r.container.querySelector("button.send")!); });
    expect(sent).toEqual([["juniper", "", [], ["f1"]]]);
    expect(r.container.querySelector(".composer__why")?.textContent).toBe("“big.bin” is 51 MB: a file can be at most 50 MB.");
    expect(r.container.querySelector("[data-attached-file]")).not.toBeNull(); // kept: the person can remove it and try again
    answer = { ok: true };
    await act(async () => { fireEvent.click(r.container.querySelector("button.send")!); });
    expect(r.container.querySelector("[data-attached-file]")).toBeNull();
    r.unmount();
  });

  test("while a card stands in the box, a file dropped or pasted is said over it and goes with the next message", async () => {
    const { fireEvent } = await import("@testing-library/react");
    const cards = [{ id: "card_a1", bot: "juniper", kind: "tool", place: "conversation" as const }] as MossView["cards"];
    const r = await draw(view({ cards }), { bot: "juniper", hasMore: false, messages: [] });
    const bridge = (window as unknown as { moss: MossBridge }).moss, came: string[][] = [], sent: unknown[][] = [];
    bridge.dropAttachments = async (files) => { came.push(files.map((f) => f.name)); return files.map((f) => ({ id: f.name, name: f.name, kind: f.name.endsWith(".png") ? "image" as const : "file" as const })); };
    bridge.send = async (...a: unknown[]) => { sent.push(a); return { ok: true }; };
    const card = () => r.container.querySelector(".composer__box [data-card=card_a1]"), kept = () => r.container.querySelector(".composer__kept");
    expect(card()).not.toBeNull();
    expect([r.container.querySelector(".composer textarea"), kept()]).toEqual([null, null]);
    await act(async () => { fireEvent.drop(r.container.querySelector("[data-composer]")!, { dataTransfer: { types: ["Files"], files: [new File(["x"], "report.pdf")] } }); });
    expect([...kept()!.children].map((c) => c.textContent)).toEqual(["report.pdf", "goes with your next message"]);
    expect(kept()!.getAttribute("role")).toBe("status");
    await act(async () => { fireEvent.paste(document.body, { clipboardData: { files: [new File(["x"], "tide.png")], getData: () => "" } }); });
    expect([...kept()!.children].map((c) => c.textContent)).toEqual(["2 files", "go with your next message"]);
    // The card stands as it did; once it is answered, the files lie in the box as always.
    expect(card()).not.toBeNull();
    await act(async () => { for (const fn of viewTo) fn(view()); });
    expect([card(), kept()]).toEqual([null, null]);
    expect([...r.container.querySelectorAll(".composer .staged__item")].map((s) => s.getAttribute("title"))).toEqual(["tide.png", "report.pdf"]);
    await act(async () => { fireEvent.click(r.container.querySelector("button.send")!); });
    expect([came, sent]).toEqual([[["report.pdf"], ["tide.png"]], [["juniper", "", ["tide.png"], ["report.pdf"]]]]);
    r.unmount();
  });

  test("what main brings for a bot opens that bot and lies in its message box, unsent; what couldn't be brought is said", async () => {
    const r = await draw(view({ bots: [{ id: "juniper", name: "Juniper", mood: "idle", unread: false }, { id: "kite", name: "Kite", mood: "idle", unread: false }] }), { bot: "juniper", hasMore: false, messages: [] });
    sent = [];
    const open = () => r.container.querySelector("[aria-current=true]")?.getAttribute("data-bot-row");
    expect(open()).toBe("juniper");
    await act(async () => { handTo!("kite", [{ id: "f1", name: "report.pdf", kind: "file" }]); });
    await act(async () => { await new Promise((ok) => setTimeout(ok, 20)); });
    expect(open()).toBe("kite");
    expect(r.container.querySelector("[data-attached-file] .staged__remove")?.getAttribute("aria-label")).toBe("Remove report.pdf");
    expect(sent).toEqual([]);
    await act(async () => { handTo!("kite", [], "“plan.md” can’t be attached now."); });
    expect(r.container.querySelector(".composer__why")?.textContent).toBe("“plan.md” can’t be attached now.");
    r.unmount();
  });

  test("a send the press check refused (a busy machine) says why, keeps the words, and pressing Send again goes; a call that fails outright says so the same way", async () => {
    const { fireEvent } = await import("@testing-library/react");
    const r = await draw(view(), { bot: "juniper", hasMore: false, messages: [] });
    const bridge = (window as unknown as { moss: MossBridge }).moss;
    const sent: unknown[][] = [];
    const busy = "Your environment was too busy to confirm that press in time. Nothing was lost: press again.";
    const answers: (() => Promise<{ ok: true } | { ok: false; why: string }>)[] = [
      async () => ({ ok: false, why: busy }),
      async () => { throw new Error("Error invoking remote method 'moss:send': Error: not MOSS's window"); },
      async () => ({ ok: true }),
    ];
    bridge.send = (...a: unknown[]) => { sent.push(a); return answers.shift()!(); };
    const box = r.container.querySelector("textarea")!;
    await act(async () => { fireEvent.change(box, { target: { value: "hello juniper" } }); });
    await act(async () => { fireEvent.click(r.container.querySelector("button.send")!); });
    expect(r.container.querySelector(".composer__why")?.textContent).toBe(busy);
    expect((r.container.querySelector("textarea") as HTMLTextAreaElement).value).toBe("hello juniper");
    await act(async () => { fireEvent.click(r.container.querySelector("button.send")!); });
    expect(r.container.querySelector(".composer__why")?.textContent).toBe("MOSS couldn't send just now. Your message is still here: press Send again.");
    expect((r.container.querySelector("textarea") as HTMLTextAreaElement).value).toBe("hello juniper");
    await act(async () => { fireEvent.click(r.container.querySelector("button.send")!); });
    expect(sent).toHaveLength(3);
    expect((r.container.querySelector("textarea") as HTMLTextAreaElement).value).toBe("");
    expect(r.container.querySelector(".composer__why")).toBeNull();
    r.unmount();
  });

  test("an eleventh file in one message is said, a chip's x and the composer going away both tell main to let go of the ids", async () => {
    const { fireEvent } = await import("@testing-library/react");
    const r = await draw(view(), { bot: "juniper", hasMore: false, messages: [] });
    const composer = r.container.querySelector("[data-composer]")!;
    const bridge = (window as unknown as { moss: MossBridge }).moss;
    const released: string[][] = [];
    bridge.releaseAttachments = (ids) => { released.push([...ids]); };
    const twelve = Array.from({ length: 12 }, (_, i) => ({ id: `f${i}`, name: `n${i}.txt`, kind: "file" as const }));
    bridge.dropAttachments = async () => twelve;
    await act(async () => { fireEvent.drop(composer, { dataTransfer: { files: [new File(["x"], "n.txt")] } }); });
    expect(r.container.querySelectorAll("[data-attached-file]")).toHaveLength(10);
    expect(r.container.querySelector(".composer__why")?.textContent).toBe("A message can carry at most 10 files: 2 not attached.");
    expect(released).toEqual([["f10", "f11"]]); // the two that didn't fit are given back at once
    await act(async () => { fireEvent.click(r.container.querySelector("[data-attached-file] .staged__remove")!); });
    expect(released[1]).toEqual(["f0"]);
    expect(r.container.querySelectorAll("[data-attached-file]")).toHaveLength(9);
    r.unmount(); // the composer goes away: what it still held is given back
    expect(released[2]!.sort()).toEqual(["f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8", "f9"]);
  });

  test("a picture too large to go as one that went as a file is said in one plain line", async () => {
    const { fireEvent } = await import("@testing-library/react");
    const r = await draw(view(), { bot: "juniper", hasMore: false, messages: [] });
    const composer = r.container.querySelector("[data-composer]")!;
    (window as unknown as { moss: MossBridge }).moss.dropAttachments = async () => [{ id: "b1", name: "big.png", kind: "file", note: "“big.png” is too large to go as a picture, so it goes as a file." }];
    await act(async () => { fireEvent.drop(composer, { dataTransfer: { files: [new File(["x"], "big.png", { type: "image/png" })] } }); });
    expect(r.container.querySelector(".composer__why")?.textContent).toBe("“big.png” is too large to go as a picture, so it goes as a file.");
    r.unmount();
  });
});

describe("the setup guide (2026-11-20)", () => {
  const NOT_SET = { ready: false, missing: ["provider", "model"] as ("provider" | "model")[], providers: [], dismissed: false };
  async function withGuide(v: MossView, over: Partial<MossBridge>) {
    const b = { ...stub(v, { bot: "juniper", hasMore: false, messages: [] }), ...over };
    (window as unknown as { moss: MossBridge }).moss = b;
    const r = render(h(App));
    await act(async () => { await new Promise((res) => setTimeout(res, 30)); });
    return r;
  }

  test("a card waiting in this window comes first: the guide steps aside, kept at its step, and is back after", async () => {
    viewTo = [];
    const r = await withGuide(view({ setup: NOT_SET }), {
      setupProviders: async () => [{ pluginId: "moss/model-anthropic", name: "Anthropic", auth: [{ index: 0, method: "api-key", state: "signed-out" }] }],
    });
    const holder = () => r.container.querySelector(".setup-holder") as HTMLDivElement | null;
    expect(holder()?.hidden).toBe(false);
    await act(async () => { for (const f of viewTo) f(view({ setup: NOT_SET, cards: [{ id: "k1", bot: "juniper", kind: "approval", place: "conversation" }] })); await new Promise((res) => setTimeout(res, 10)); });
    expect(holder()?.hidden).toBe(true);
    expect(holder()?.dataset.setupAside).toBe("yes");
    expect(r.container.querySelector("[data-setup-step=providers]")).not.toBeNull();
    await act(async () => { for (const f of viewTo) f(view({ setup: NOT_SET, cards: [] })); await new Promise((res) => setTimeout(res, 10)); });
    expect(holder()?.hidden).toBe(false);
    // The old home's copy, pending though drawn elsewhere, holds it aside too.
    await act(async () => { for (const f of viewTo) f(view({ setupWaits: true })); await new Promise((res) => setTimeout(res, 10)); });
    expect(holder()?.hidden).toBe(true);
    r.unmount();
  });

  test("a provider row says how it is added: Sign in, API key, both, No key needed; one with no way in that isn't a local server isn't listed", async () => {
    const row = (pluginId: string, auth: { index: number; method: "api-key" | "oauth-pkce" | "custom" | "core"; state: string }[], local?: { running: boolean; models: number }) => ({ pluginId, name: pluginId, auth, ...(local !== undefined ? { local } : {}) });
    const r = await withGuide(view({ setup: NOT_SET }), {
      setupProviders: async () => [
        row("p/oauth", [{ index: 0, method: "oauth-pkce", state: "signed-out" }]),
        row("p/custom", [{ index: 0, method: "custom", state: "signed-out" }]),
        row("p/key", [{ index: 0, method: "api-key", state: "signed-out" }]),
        row("p/both", [{ index: 0, method: "oauth-pkce", state: "signed-out" }, { index: 1, method: "api-key", state: "signed-out" }]),
        row("p/local", [], { running: true, models: 1 }),
        row("p/none", []),
      ],
    });
    expect(r.container.querySelectorAll("[data-setup-provider]")).toHaveLength(3);
    expect(r.container.querySelector('.day-providers input[type="search"]')).toBeNull();
    fireEvent.click(r.container.querySelector("[data-more-providers]")!);
    expect(r.container.querySelector('.day-providers input[type="search"]')).not.toBeNull();
    const ways = (id: string) => r.container.querySelector(`[data-setup-ways='${id}']`)?.textContent ?? null;
    expect(ways("p/oauth")).toBe("Sign in");
    expect(ways("p/custom")).toBe("Sign in");
    expect(ways("p/key")).toBe("API key");
    expect(ways("p/both")).toBe("Sign in or API key");
    expect(ways("p/local")).toBe("No key needed");
    expect(r.container.querySelector("[data-setup-provider='p/none']")).toBeNull();
    r.unmount();
  });

  test("where a provider reached with the MOSS account sends the messages is said while choosing, and no more once it is on", async () => {
    for (const state of ["signed-out", "signed-in"]) {
      const r = await withGuide(view({ setup: NOT_SET }), { setupProviders: async () => [{ pluginId: "moss/model-moss-cloud", name: "MOSS Cloud", auth: [{ index: 0, method: "core", state, account: "Sam", help: "Where they go." }] }] });
      expect(r.container.querySelector("[data-setup-help]")?.textContent).toBe(state === "signed-in" ? undefined : "Where they go.");
      expect(r.container.querySelector("[data-account-use]")?.textContent).toBe(state === "signed-in" ? "Turn off" : "Use MOSS Cloud");
      r.unmount();
    }
  });

  test("a home that isn't set up opens it by itself; a skip goes to the engine and closes it", async () => {
    let skipped = 0;
    const r = await withGuide(view({ setup: NOT_SET }), {
      setupProviders: async () => [{ pluginId: "moss/model-anthropic", name: "Anthropic", terms: { text: "Be kind." }, auth: [{ index: 0, method: "api-key", state: "signed-out" }] }],
      skipSetup: async () => { skipped++; return true; },
    });
    expect(r.container.querySelector("[data-setup-step=providers]")).not.toBeNull();
    expect(r.container.querySelector("[data-setup-provider='moss/model-anthropic']")).not.toBeNull();
    expect(r.container.querySelector("[data-setup-ways='moss/model-anthropic']")?.textContent).toBe("API key");
    // Next waits for a provider.
    expect((r.container.querySelector("[data-setup=next]") as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { (r.container.querySelector("[data-setup=skip]") as HTMLButtonElement).click(); await new Promise((res) => setTimeout(res, 10)); });
    expect(skipped).toBe(1);
    expect(r.container.querySelector("[data-setup-step]")).toBeNull();
    r.unmount();
  });

  test("the default model's provider signed out: one plain line in the guide's provider step, and where the guide was skipped, a banner with a way in; general for any provider", async () => {
    const OUT = { ready: false, missing: ["default-provider"] as ("default-provider")[], providers: [], signedOut: "dark/x", dismissed: false };
    const models = async () => [{ id: "dark/x", title: "Moon X", provider: "Dark Labs", ready: false }];
    const r = await withGuide(view({ setup: OUT }), { models, setupProviders: async () => [{ pluginId: "moss/model-dark", name: "Dark Labs", auth: [{ index: 0, method: "api-key", state: "signed-out" }] }] });
    expect(r.container.querySelector("[data-setup-signed-out]")?.textContent).toBe("Your default model, Moon X, needs you signed in to Dark Labs.");
    expect(r.container.querySelector("[data-signed-out-banner]")).toBeNull();
    r.unmount();
    // The guide skipped before: no guide, the line is a banner whose Sign in opens the guide at its provider step.
    const skipped = await withGuide(view({ setup: { ...OUT, dismissed: true } }), { models, setupProviders: async () => [{ pluginId: "moss/model-dark", name: "Dark Labs", auth: [{ index: 0, method: "api-key", state: "signed-out" }] }] });
    expect(skipped.container.querySelector("[data-setup-step]")).toBeNull();
    expect(skipped.container.querySelector("[data-signed-out-banner]")?.textContent).toContain("Your default model, Moon X, needs you signed in to Dark Labs.");
    await act(async () => { (skipped.container.querySelector("[data-setup=sign-in]") as HTMLButtonElement).click(); await new Promise((res) => setTimeout(res, 10)); });
    expect(skipped.container.querySelector("[data-setup-step=providers]")).not.toBeNull();
    expect(skipped.container.querySelector("[data-signed-out-banner]")).toBeNull();
    skipped.unmount();
  });

  test("a local server the engine counts (it answers) is added, with no key: Next on; one that doesn't answer is not; one with no model says so (2026-11-24)", async () => {
    const OLLAMA = { pluginId: "moss/model-ollama-local", name: "Ollama (local)", providers: ["ollama-local"], auth: [], local: { running: true, models: 2 } };
    // Only Ollama answers: the engine counts it, so the guide does.
    const has = { ...NOT_SET, missing: [] as ("provider" | "model")[], ready: true, providers: ["ollama-local"], local: { "ollama-local": 2 }, default: { model: "ollama-local/qwen3:8b", source: "chosen" as const } };
    const r = await withGuide(view({ setup: NOT_SET }), { setupProviders: async () => [OLLAMA], setup: async () => has });
    expect((r.container.querySelector("[data-setup=next]") as HTMLButtonElement).disabled).toBe(false);
    expect(r.container.querySelector("[data-setup-ready]")?.getAttribute("data-setup-ready")).toBe("1");
    expect(r.container.querySelector("[data-setup-provider='moss/model-ollama-local'] .chip--on")).not.toBeNull();
    expect(r.container.querySelector("[data-setup-local-empty]")).toBeNull();
    r.unmount();
    // A fresh install: nothing answers, nothing is counted, Next stays off.
    const fresh = await withGuide(view({ setup: NOT_SET }), { setupProviders: async () => [OLLAMA], setup: async () => NOT_SET });
    expect((fresh.container.querySelector("[data-setup=next]") as HTMLButtonElement).disabled).toBe(true);
    expect(fresh.container.querySelector("[data-setup-ready]")?.getAttribute("data-setup-ready")).toBe("0");
    fresh.unmount();
    // Running with no model pulled: counted, and the guide says to pull one.
    const empty = { ...NOT_SET, missing: ["model"] as ("provider" | "model")[], providers: ["ollama-local"], local: { "ollama-local": 0 } };
    const e = await withGuide(view({ setup: NOT_SET }), { setupProviders: async () => [OLLAMA], setup: async () => empty });
    expect(e.container.querySelector("[data-setup-local-empty]")?.textContent).toBe("Ollama (local) is running but has no model yet: pull one, then come back.");
    e.unmount();
  });

  test("a local server that isn't running: the row says so with Check again, which asks again; a default on it reads isn't running, not signed out (2026-11-24)", async () => {
    let asked = 0;
    const OLLAMA = { pluginId: "moss/model-ollama-local", name: "Ollama (local)", providers: ["ollama-local"], local: { running: false, models: 0 }, auth: [] };
    const OUT = { ...NOT_SET, missing: ["default-provider"] as ("default-provider")[], signedOut: "ollama-local/qwen3:8b", signedOutWhy: "not-running" as const };
    const r = await withGuide(view({ setup: OUT }), { setupProviders: async () => { asked++; return [OLLAMA]; }, setup: async () => OUT, models: async () => [] });
    expect(r.container.querySelector("[data-setup-local-stopped]")?.textContent).toContain("Ollama (local) isn't running: start it, then check again.");
    const before = asked;
    await act(async () => { (r.container.querySelector("[data-setup=check-again]") as HTMLButtonElement).click(); await new Promise((res) => setTimeout(res, 10)); });
    expect(asked).toBe(before + 1);
    expect(r.container.querySelector("[data-setup-signed-out]")?.textContent).toBe("Your default model, ollama-local/qwen3:8b, is on ollama-local, which isn't running: start it.");
    expect(r.container.querySelector("[data-setup=sign-in]")).toBeNull();
    r.unmount();
  });


  test("a home that works, or a guide skipped before, doesn't show it", async () => {
    for (const setup of [{ ...NOT_SET, ready: true, missing: [] }, { ...NOT_SET, dismissed: true }]) {
      const r = await withGuide(view({ setup }), {});
      expect(r.container.querySelector("[data-setup-step]")).toBeNull();
      r.unmount();
    }
  });

  test("a ready home ignores every saved guide position on launch", async () => {
    for (const checkpoint of ["level", "done", "face", "finished"]) {
      const r = await withGuide(view({ firstRun: true, checkpoint, setup: { ...NOT_SET, ready: true, missing: [] } }), {});
      expect(r.container.querySelector("[data-setup-step]")).toBeNull();
      r.unmount();
    }
  });

  test("step three changes MOSS in place and lands in the same conversation", async () => {
    const { SetupGuide } = await import("../src/window/setup/SetupGuide");
    const writes: unknown[] = [];
    const b = stub(view(), { waiting: true });
    b.editBot = async (id, patch) => { writes.push([id, patch]); return true; };
    b.createBot = async () => { throw new Error("No duplicate bot"); };
    window.moss = b;
    const r = render(h(SetupGuide, { setup: undefined, botId: "alpha", botName: "MOSS", initialStep: "face", onClose() {}, onDone(id) { writes.push(id); } }));
    const click = async (selector: string) => act(async () => { fireEvent.click(r.container.querySelector(selector)!); });
    expect(r.container.textContent).toContain("Step 3 of 3");
    expect(r.container.querySelector("[data-setup=pair]")).not.toBeNull();
    fireEvent.change(r.container.querySelector('[aria-label="Bot name"]')!, { target: { value: "Pip" } });
    await click("[data-shape=drop]");
    await click("[data-color=gold]");
    await click("[data-eyes=calm]");
    await click("[data-material=glow]");
    expect(r.container.querySelector(".day-hero")?.getAttribute("data-material")).toBe("glow");
    expect(writes).toEqual([]);
    await click("[data-setup=start]");
    expect(writes).toEqual([["alpha", { name: "Pip", face: { shape: "drop", color: "gold", eyes: "calm", material: "glow" } }], "alpha"]);
    r.unmount();
  });

  test("pairing from every step waits for the host, then lands in chat without a provider, model or bot write", async () => {
    const { SetupGuide } = await import("../src/window/setup/SetupGuide");
    const b = stub(view(), { waiting: true });
    const calls: string[] = [];
    b.pairJoin = async () => { calls.push("join"); return { ok: true }; };
    b.editBot = async () => { calls.push("edit"); return false; };
    window.moss = b;
    for (const initialStep of ["welcome", "providers", "model", "face"] as const) {
      calls.length = 0;
      const props = { initialStep, setup: undefined, botId: "alpha", botName: "MOSS", onClose() {}, onDone() { calls.push("chat"); } };
      const r = render(h(SetupGuide, props));
      fireEvent.click(r.container.querySelector("[data-setup=pair]")!);
      const input = r.container.querySelector<HTMLInputElement>("input[type=password]")!;
      input.value = "fixture";
      await act(async () => { fireEvent.click(r.container.querySelector("[data-setup=join]")!); });
      expect(input.value).toBe("");
      expect(calls).toEqual(["join"]);
      r.rerender(h(SetupGuide, { ...props, pairing: { joining: true } }));
      expect(calls).toEqual(["join"]);
      r.rerender(h(SetupGuide, { ...props, pairing: { joined: true } }));
      expect(calls).toEqual(["join","chat"]);
      r.unmount();
    }
  });

  test("skipping without a provider offers setup inside the conversation", async () => {
    const r = await withGuide(view({ setup: { ...NOT_SET, dismissed: true } }), {});
    const prompt = r.container.querySelector(".messages [data-setup-recovery]")!;
    expect(prompt.textContent).toContain("I need a model to reply");
    fireEvent.click(prompt.querySelector("button")!);
    expect(r.container.querySelector("[data-setup-step=providers]")).not.toBeNull();
    r.unmount();
  });

  test("with the local model here the guide says one can start without a provider, and the conversation says what answers until then", async () => {
    const local = { ...NOT_SET, localModel: { model: "local/small", name: "Small" } };
    const guide = await withGuide(view({ setup: local }), { setupProviders: async () => [{ pluginId: "moss/model-anthropic", name: "Anthropic", auth: [{ index: 0, method: "api-key", state: "signed-out" }] }] });
    expect(guide.container.querySelector("[data-setup-ready]")!.textContent).toContain("Small on this environment answers");
    expect(guide.container.ownerDocument.querySelector("[data-setup=skip]")!.textContent).toBe("Start without one");
    guide.unmount();
    const r = await withGuide(view({ setup: { ...local, dismissed: true } }), {});
    expect(r.container.querySelector("[data-setup-recovery]")).toBeNull();
    const note = r.container.querySelector(".messages [data-setup-local]")!;
    expect(note.textContent).toContain("Small on this environment answers until you choose a provider");
    fireEvent.click(note.querySelector("button")!);
    expect(r.container.querySelector("[data-setup-step=providers]")).not.toBeNull();
    r.unmount();
  });

  test("while the local model's files are still to come the guide promises nothing, and the conversation says where they stand and offers a provider", async () => {
    const where = "The local model isn't on this environment yet: MOSS is downloading it.";
    const coming = { ...NOT_SET, localNotHere: where };
    const guide = await withGuide(view({ setup: coming }), { setupProviders: async () => [{ pluginId: "moss/model-anthropic", name: "Anthropic", auth: [{ index: 0, method: "api-key", state: "signed-out" }] }] });
    expect(guide.container.querySelector("[data-setup-ready]")!.textContent).toBe("Add one provider to go on.");
    expect(guide.container.ownerDocument.querySelector("[data-setup=skip]")!.textContent).toBe("Skip for now");
    guide.unmount();
    const r = await withGuide(view({ setup: { ...coming, dismissed: true } }), {});
    const note = r.container.querySelector(".messages [data-setup-recovery]")!;
    expect(note.textContent!.replace(/\s+/g, " ").trim()).toBe(`I need a model to reply. Choose a provider ${where}`);
    r.unmount();
    // Picked on purpose, and its files gone since: said as that, never as signed out.
    const picked = await withGuide(view({ setup: { ...coming, missing: ["default-provider"], signedOut: "local/small", signedOutWhy: "not-running", dismissed: true } }), {});
    expect(picked.container.querySelector("[data-signed-out-banner]")!.textContent).toBe(where);
    picked.unmount();
  });

  test("the terms come before a provider's way in", async () => {
    const r = await withGuide(view({ setup: NOT_SET }), {
      setupProviders: async () => [{ pluginId: "moss/model-anthropic", name: "Anthropic", terms: { text: "Be kind." }, auth: [{ index: 0, method: "api-key", state: "signed-out" }] }],
    });
    // One provider listed: it is open, its way in disabled until the terms are accepted.
    expect((r.container.querySelector(".setup__ways") as HTMLFieldSetElement).disabled).toBe(true);
    await act(async () => { (r.container.querySelector("[data-setup-terms]") as HTMLInputElement).click(); });
    expect((r.container.querySelector(".setup__ways") as HTMLFieldSetElement).disabled).toBe(false);
    r.unmount();
  });

  test("the model and bot effort are on the page and the effort applies only when starting the bot", async () => {
    const model = "studio/text";
    const setup = { ...NOT_SET, providers: ["studio"], default: { model, source: "chosen" as const, effort: "medium" } };
    const edits: unknown[] = [];
    const r = await withGuide(view({ setup }), {
      setup: async () => setup,
      setupProviders: async () => [{ pluginId: "studio", name: "Studio", providers: ["studio"], auth: [] }],
      models: async () => [{ id: model, title: "Text", provider: "Studio", ready: true, efforts: ["medium", "high"] }],
      editBot: async (id, patch) => { edits.push([id, patch]); return true; },
    });
    const click = async (id: string) => act(async () => { r.container.querySelector<HTMLButtonElement>(`[data-setup=${id}]`)!.click(); await new Promise(res => setTimeout(res, 25)); });
    await click("next");
    expect(r.container.querySelector("[data-setup-model-picker]")?.getAttribute("data-setup-default")).toBe(model);
    expect(r.container.querySelector("select")).toBeNull();
    expect(r.container.querySelector("[data-setup=change]")).toBeNull();
    expect(r.container.querySelector("[data-guide-effort]")).toBeNull();
    fireEvent.click(r.container.querySelector("[data-advanced]")!);
    fireEvent.click(r.container.querySelector("[data-guide-effort=high]")!);
    await click("next");
    expect(edits).toEqual([]);
    await click("start");
    expect(edits).toEqual([["juniper", { effort: "high" }]]);
    r.unmount();
  });

  test("two providers: the chosen model and effort are preserved through the look step", async () => {
    const set = { ready: true, missing: [] as ("provider" | "model")[], providers: ["anthropic", "deepseek-anthropic"], default: { model: "anthropic/claude-opus-5-5", source: "chosen" as const, effort: "medium" }, dismissed: false };
    const stored: string[] = [];
    const r = await withGuide(view({ setup: { ...set, ready: false } }), {
      setupProviders: async () => [{ pluginId: "moss/model-anthropic", name: "Anthropic", auth: [{ index: 0, method: "api-key", state: "signed-in" }] }],
      setup: async () => set,
      models: async () => [{ id: "anthropic/claude-opus-5-5", title: "Claude Opus 5.5", provider: "Anthropic", ready: true }, { id: "deepseek-anthropic/deepseek-v4-pro", title: "DeepSeek V4 Pro", provider: "DeepSeek (Anthropic dialect)", ready: true }],
      setDefaultModel: async (m) => { stored.push(m); return { ok: true, setup: set }; },
    });
    await act(async () => { (r.container.querySelector("[data-setup=next]") as HTMLButtonElement).click(); await new Promise((res) => setTimeout(res, 20)); });
    const chosen = r.container.querySelector("[data-setup-step=model] .setup__chosen")!;
    const muted = chosen.querySelectorAll("span.muted");
    const step2 = `${chosen.querySelector("strong")!.textContent}${muted[muted.length - 1]!.textContent}`;
    expect(step2).toBe("Claude Opus 5.5 · medium · Anthropic");
    await act(async () => { (r.container.querySelector("[data-setup=next]") as HTMLButtonElement).click(); await new Promise((res) => setTimeout(res, 20)); });
    expect(r.container.querySelector("[data-setup-step=face]")).not.toBeNull();
    fireEvent.click(r.container.querySelector("[data-setup=back]")!);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
    expect(r.container.querySelector(".setup__chosen")?.textContent).toBe(step2);
    expect(stored).toEqual([]);
    r.unmount();
  });

  test("with several providers the person can change the suggestion before continuing; the pick goes to the engine and done lands in the default bot's conversation", async () => {
    const two = { ready: false, missing: ["model"] as ("provider" | "model")[], providers: ["anthropic", "openai"], recommended: { anthropic: { model: "anthropic/b", effort: "medium" }, openai: { model: "openai/a" } }, dismissed: false };
    const picked: string[] = [];
    const r = await withGuide(view({ setup: two }), {
      setupProviders: async () => [{ pluginId: "moss/model-anthropic", name: "Anthropic", auth: [{ index: 0, method: "api-key", state: "signed-in" }] }],
      setup: async () => two,
      models: async () => [{ id: "anthropic/b", title: "B", provider: "Anthropic", ready: true }, { id: "openai/a", title: "A", provider: "OpenAI", ready: true }, { id: "x/off", title: "Off", provider: "X", ready: false }],
      setDefaultModel: async (m) => { picked.push(m); return { ok: true, setup: { ...two, ready: true, missing: [], default: { model: m, source: "chosen" } } }; },
    });
    await act(async () => { (r.container.querySelector("[data-setup=next]") as HTMLButtonElement).click(); await new Promise((res) => setTimeout(res, 20)); });
    expect(r.container.querySelector("[data-setup-step=model]")).not.toBeNull();
    const summary = r.container.querySelector("[data-setup-model-picker]")!;
    expect(summary.getAttribute("data-setup-default")).toBe("anthropic/b");
    expect(r.container.querySelector("select")).toBeNull();
    expect(r.container.querySelector<HTMLButtonElement>("[data-setup=next]")?.disabled).toBe(false);
    fireEvent.click(summary);
    expect([...r.container.querySelectorAll("[data-guide-model]")].map(o => o.getAttribute("data-guide-model"))).toEqual(["anthropic/b", "openai/a"]);
    expect(r.container.querySelector("[data-guide-model][aria-pressed=true]")?.getAttribute("data-guide-model")).toBe("anthropic/b");
    expect(picked).toEqual([]);
    fireEvent.click(r.container.querySelector('[data-guide-model="openai/a"]')!);
    expect(r.container.querySelector("[data-guide-model]")).toBeNull();
    await act(async () => { (r.container.querySelector("[data-setup=next]") as HTMLButtonElement).click(); await new Promise((res) => setTimeout(res, 20)); });
    expect(picked).toEqual(["openai/a"]);
    expect(r.container.querySelector("[data-setup-step=face]")).not.toBeNull();
    await act(async () => { (r.container.querySelector("[data-setup=start]") as HTMLButtonElement).click(); await new Promise((res) => setTimeout(res, 80)); });
    expect(r.container.querySelector("[data-setup-step]")).toBeNull();
    r.unmount();
  });
});

describe("the engine's notices in the window", () => {
  const now = Date.now();
  const notices = (over: Partial<NonNullable<MossView["notices"]>> = {}): MossView["notices"] => ({
    unseen: 2,
    items: [
      { id: "n-2", text: `A command from Studio made more in /work/app than MOSS could check. ${EVIL}`, reviewFolder: true, where: "Studio · /work/app", at: now - 120_000, count: 3, seen: false },
      { id: "n-1", text: "Two relays are on, so MOSS keeps no mail for your environments that are off. Turn one off.", at: now - 3_600_000, count: 1, seen: false },
    ],
    ...over,
  });

  const openPerson = async (r: { container: HTMLElement }) => { await act(async () => { (r.container.querySelector("[data-person]") as HTMLElement).click(); }); };

  test("none: no row at all", async () => {
    const r = await draw(view(), { waiting: true });
    expect(r.container.querySelector("[data-notices-badge]")).toBeNull();
    await openPerson(r);
    expect(r.container.querySelector("[data-notices]")).toBeNull();
    r.unmount();
  });

  test("unseen ones show a dot on the bell of a quiet row, how many in its words; the list is closed until it is pressed", async () => {
    noticeCalls = [];
    const r = await draw(view({ notices: notices() }), { waiting: true });
    // How many is in the words of the person's button (what shows it is the dot on the page's bell); the row itself is in the menu it opens.
    expect(r.container.querySelector("[data-notices-badge]")).toBeNull();
    expect(r.container.querySelector("[data-person]")?.getAttribute("aria-label")).toContain("2");
    expect(r.container.querySelector("[data-notices]")).toBeNull();
    await openPerson(r);
    const row = r.container.querySelector<HTMLElement>("[data-notices-row]")!;
    expect([row.textContent, row.getAttribute("aria-label"), row.querySelector("[data-new]") !== null]).toEqual(["Notices", "Notices, 2 unseen", true]);
    expect(r.container.querySelector("[data-notices-list]")).toBeNull();
    expect(noticeCalls).toEqual([]);
    r.unmount();
  });

  test("pressing the row opens the short list (sentence, where, repeats and time as text) and counts what is there as seen", async () => {
    noticeCalls = [];
    const r = await draw(view({ notices: notices() }), { waiting: true });
    await openPerson(r);
    await act(async () => { (r.container.querySelector("[data-notices-row]") as HTMLElement).click(); await new Promise((res) => setTimeout(res, 10)); });
    const items = [...r.container.querySelectorAll("[data-notice-id]")];
    expect(items.map((i) => i.getAttribute("data-notice-id"))).toEqual(["n-2", "n-1"]);
    expect(items[0]!.querySelector(".notices__text")!.textContent).toContain("A command from Studio");
    expect(items[0]!.querySelector(".notices__meta")!.textContent).toContain("Studio · /work/app · said 3 times");
    // Whatever a sentence holds is text: no element, no script.
    expect(r.container.querySelectorAll("[data-notices-list] img, [data-notices-list] b, [data-notices-list] script").length).toBe(0);
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
    expect(noticeCalls).toEqual(["seen:*"]);
    expect(items[1]!.querySelector("[data-review-folder]")).toBeNull();
    await act(async () => items[0]!.querySelector<HTMLButtonElement>("[data-review-folder]")!.click());
    expect(noticeCalls).toEqual(["seen:*", "review:n-2"]);
    expect(items[0]!.isConnected).toBe(true);
    r.unmount();
  });

  test("a dismiss button removes one, Dismiss all removes every one, Escape closes the list", async () => {
    noticeCalls = [];
    const r = await draw(view({ notices: notices({ unseen: 0 }) }), { waiting: true });
    await openPerson(r);
    await act(async () => { (r.container.querySelector("[data-notices-row]") as HTMLElement).click(); await new Promise((res) => setTimeout(res, 10)); });
    expect(noticeCalls).toEqual([]); // nothing unseen: opening asks for nothing
    await act(async () => { (r.container.querySelector("[data-notice-id=n-1] [data-notice-dismiss]") as HTMLElement).click(); await new Promise((res) => setTimeout(res, 10)); });
    await act(async () => { (r.container.querySelector("[data-notices-dismiss-all]") as HTMLElement).click(); await new Promise((res) => setTimeout(res, 10)); });
    expect(noticeCalls).toEqual(["dismiss:n-1", "dismiss:*"]);
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); await new Promise((res) => setTimeout(res, 10)); });
    expect(r.container.querySelector("[data-notices-list]")).toBeNull();
    r.unmount();
  });
});

describe("the Windows sandbox's button (the guide's Windows step and the Settings row)", () => {
  const MISSING = { supported: true, kind: "missing" as const, say: "Bots can't run commands on this environment yet.", button: "Set up", working: false };
  async function panel(first: unknown, press: unknown[]) {
    let asked = 0;
    const calls: string[] = [];
    (window as unknown as { moss: Partial<MossBridge> }).moss = {
      sandbox: async () => { calls.push("state"); return first as never; },
      setUpSandbox: async () => { asked++; return press.shift() as never; },
    };
    const { SandboxPanel } = await import("../src/window/setup/SandboxPanel");
    const r = render(h(SandboxPanel));
    await act(async () => { await new Promise((res) => setTimeout(res, 20)); });
    return { r, asked: () => asked, calls };
  }

  test("an environment where it isn't set up shows the sentence and the button; pressing asks the engine once and shows it working", async () => {
    const p = await panel(MISSING, [{ ...MISSING, working: true, say: "Setting up.", button: undefined }]);
    expect(p.r.container.querySelector("[data-sandbox=missing]")?.textContent).toContain("Bots can't run commands");
    await act(async () => { (p.r.container.querySelector("[data-sandbox-button]") as HTMLButtonElement).click(); await new Promise((res) => setTimeout(res, 10)); });
    expect(p.asked()).toBe(1);
    expect(p.r.container.querySelector("[data-sandbox=working]")?.textContent).toContain("Setting up.");
    expect(p.r.container.querySelector("[data-sandbox-button]")).toBeNull();
    p.r.unmount();
  });

  test("a No at Windows' prompt leaves the sentence and the button", async () => {
    const p = await panel(MISSING, [{ ...MISSING, last: { result: "declined", say: "You said no, so bots can't run commands on this environment." } }]);
    await act(async () => { (p.r.container.querySelector("[data-sandbox-button]") as HTMLButtonElement).click(); await new Promise((res) => setTimeout(res, 10)); });
    expect(p.r.container.querySelector("[data-sandbox-last=declined]")?.textContent).toContain("You said no");
    expect((p.r.container.querySelector("[data-sandbox-button]") as HTMLButtonElement).textContent).toBe("Set up");
    p.r.unmount();
  });

  test("Windows protection remains opt-in outside the three-step guide", async () => {
    let calls = 0;
    window.moss = { ...stub(view(), { waiting: true }), sandbox: async () => { calls++; return MISSING; }, setUpSandbox: async () => { calls++; return MISSING; } };
    const { SetupGuide } = await import("../src/window/setup/SetupGuide");
    const r = render(h(SetupGuide, { setup: undefined, botName: "MOSS", initialStep: "face", onClose() {}, onDone() {} }));
    expect(r.container.textContent).toContain("Step 3 of 3");
    expect(r.container.querySelector("[data-sandbox]")).toBeNull();
    expect(calls).toBe(0);
    r.unmount();
  });

  test("another system, or an engine that doesn't answer: nothing is drawn", async () => {
    const off = await panel({ supported: false, kind: "unsupported", say: "", working: false }, []);
    expect(off.r.container.querySelector("[data-sandbox]")).toBeNull();
    off.r.unmount();
    const waiting = await panel({ waiting: true }, []);
    expect(waiting.r.container.querySelector("[data-sandbox]")).toBeNull();
    waiting.r.unmount();
  });
});

describe("an answered or skipped question is told once (2026-12-10)", () => {
  const Q1 = "Which model should the Codex agent use?";
  const Q2 = "Which folder?";
  const card = (state: "pending" | "answered" | "skipped" | "expired" | "withdrawn", questions: string[] = [Q1], id = "s:qcall_1"): import("../src/shared/view").Message => ({
    id, from: "question", text: "", at: Date.now(),
    question: { callId: id.split(":q")[1]!, state, questions: questions.map((question) => ({ question, header: "Pick", multiSelect: false, options: [{ label: "Use opus" }, { label: "Use fable" }] })) },
  });
  const bubble = (text: string, quoted: string | undefined, id = "u1", answers?: string, answered?: { question: string; answer: string }[]): import("../src/shared/view").Message => ({ id, from: "user", text, at: Date.now(), ...(answered !== undefined ? { answered } : {}), ...(quoted !== undefined ? { quoted } : {}), ...(answers !== undefined ? { answers } : {}) });
  const kite = async (messages: import("../src/shared/view").Message[]) => {
    pendingBot = { bot: "kite" };
    try { return await draw(view(), { bot: "kite", hasMore: false, messages }); } finally { pendingBot = undefined; }
  };

  // The design of 2026-12-24: the question's card stays and shows what was picked; that needs no bubble of the person's, and the bot's next message
  // names the question it goes on from. Words of the person's own are a bubble like any other.
  const cardsOf = (r: { container: HTMLElement }) => [...r.container.querySelectorAll("[data-question]")].map((q) => [q.getAttribute("data-question"), q.getAttribute("data-question-state")]);
  const said = (...all: [string, string][]) => all.map(([question, answer]) => ({ question, answer }));

  test("a question answered by a press keeps its card with what was picked, and no bubble of the person's; the bot's next message names it", async () => {
    const asked = card("answered");
    const r = await kite([{ ...asked, question: { ...asked.question!, answers: { [Q1]: "Use opus" } } }, bubble("Use opus", Q1, "u1", "call_1", said([Q1, "Use opus"])), { id: "b1", from: "bot", text: "Then I start.", at: Date.now() }]);
    expect(cardsOf(r)).toEqual([["call_1", "answered"]]);
    expect(r.container.querySelector('.ask__option[aria-pressed="true"]')?.textContent).toBe("Use opus");
    expect(r.container.querySelectorAll(".bubble--user").length).toBe(0);
    // It names the question; no thread is offered while the environment keeps none.
    const line = r.container.querySelector<HTMLButtonElement>(".said-quote")!;
    expect([line.textContent, line.disabled]).toEqual([Q1, true]);
    r.unmount();
  });

  test("words of the person's own are their bubble, once, and the card stays", async () => {
    const r = await kite([card("answered"), bubble("terra", Q1, "u1", "call_1", said([Q1, "terra"]))]);
    expect(cardsOf(r)).toEqual([["call_1", "answered"]]);
    expect([...r.container.querySelectorAll(".bubble--user")].map((b) => b.textContent)).toEqual(["terra"]);
    r.unmount();
  });

  test("a skipped question keeps its card, which offers nothing, and no bubble says so", async () => {
    const r = await kite([card("skipped"), bubble("Skipped", Q1, "u1", "call_1", said([Q1, "Skipped"]))]);
    expect(cardsOf(r)).toEqual([["call_1", "skipped"]]);
    expect(r.container.querySelectorAll(".bubble--user").length).toBe(0);
    r.unmount();
  });

  test("an answer whose question is further up than what is read keeps the question over it, several one after the other", async () => {
    const one = await kite([bubble("Use opus", Q1, "u1", "call_1", said([Q1, "Use opus"]))]);
    const b = one.container.querySelectorAll(".bubble--user");
    expect([b.length, b[0]!.textContent, b[0]!.previousElementSibling?.textContent]).toEqual([1, "Use opus", Q1]);
    one.unmount();
    const r = await kite([bubble(`${Q1}\nUse opus\n\n${Q2}\n~/notes`, Q1, "u1", "call_1", said([Q1, "Use opus"], [Q2, "~/notes"]))]);
    expect([...r.container.querySelectorAll(".bubble--user .bubble__pair")].map((p) => [p.querySelector("[data-quoted]")!.textContent, p.lastChild!.textContent])).toEqual([[Q1, "Use opus"], [Q2, "~/notes"]]);
    r.unmount();
  });

  test("every question keeps its own card, even when the same one was asked again", async () => {
    const r = await kite([card("pending", [Q2], "s:qcall_2"), card("expired", [Q1], "s:qcall_3"), card("answered", [Q1], "s:qcall_4"), card("answered", [Q1], "s:qcall_5")]);
    expect(cardsOf(r)).toEqual([["call_2", "pending"], ["call_3", "expired"], ["call_4", "answered"], ["call_5", "answered"]]);
    r.unmount();
  });

  test("a person's own typed words that start with Q: are plain text, not an answer bubble", async () => {
    const r = await kite([bubble("Q: is this on?", undefined)]);
    expect(r.container.querySelector(".bubble--user [data-quoted]")).toBeNull();
    expect(r.container.querySelector(".bubble--user")?.textContent).toBe("Q: is this on?");
    r.unmount();
  });
});

describe("OpenUI Lang in MOSS's conversation (2026-12-10)", () => {
  const PICK = "Pick one:\n\n```openui-lang\nroot = Card([Buttons([Button(\"Monday\"), Button(\"Tuesday\")])])\n```";
  const IDLE = () => view({ bots: [{ id: "juniper", name: "Juniper", mood: "idle", unread: false }] });
  const reply = (text = PICK): ConversationPage => ({ bot: "juniper", hasMore: false, messages: [{ id: "r1", from: "bot", text, at: Date.now() }] });
  const realPress = (el: Element): Promise<void> => act(async () => {
    const e = new MouseEvent("click", { bubbles: true, cancelable: true });
    Object.defineProperty(e, "isTrusted", { value: true });
    el.dispatchEvent(e);
    await new Promise((res) => setTimeout(res, 20));
  });
  const button = (r: { container: HTMLElement }, name: string) => [...r.container.querySelectorAll<HTMLButtonElement>(".cl-conv-ui__button")].find((b) => b.textContent === name)!;

  const basic = (part: unknown) => reply(["```moss-bot", JSON.stringify(part), "```"].join("\n"));

  /** The pieces of a reply as they stand: a bubble's words, or a component's kind. */
  const pieces = async (text: string): Promise<string[]> => {
    const r = await draw(IDLE(), reply(text));
    const row = [...r.container.querySelectorAll(".bubble-row--bot")].at(-1)!;
    row.querySelectorAll(".cl-conv-code__bar, .code-block__bar").forEach((bar) => bar.replaceChildren());
    const got = [...row.children].map((n) => n.matches("[data-part]") ? `[${n.getAttribute("data-part")}]` : n.matches("[data-bubble=bot]") ? n.textContent!.trim().replace(/\s+/g, " ") : n.className);
    expect(row.querySelector(".bubble .basic-reply")).toBeNull();
    r.unmount();
    return got.filter((x) => x !== "bubble__time");
  };
  const fence = (part: unknown) => ["```moss-bot", JSON.stringify(part), "```"].join("\n");
  const PICKS = fence({ type: "choices", items: ["Dinner idea", "Meal plan"] });
  const LINKS = fence({ type: "links", items: [{ title: "Recipes", url: "https://example.org/" }] });
  const MAP = fence({ type: "map", items: [{ title: "Market", lat: 38.7, lon: -9.1 }] });

  test("a bot's words stand in bubbles and its components between them, the paragraph that leads to one in a bubble of its own", async () => {
    expect(await pieces(`I can help with recipes.\n\nWhat are you in the mood for?\n\n${PICKS}`))
      .toEqual(["I can help with recipes.", "What are you in the mood for?", "[choices]"]);
    expect(await pieces(`Here are the forms.\n\n**1. Choices.** Tap one.\n\n${PICKS}\n\n**2. Links.** Tap to open.\n\n${LINKS}\n\n**3. Map.** Pins.\n\n${MAP}\n\nThat's all.\n\nAsk for more.`))
      .toEqual(["Here are the forms.", "1. Choices. Tap one.", "[choices]", "2. Links. Tap to open.", "[links]", "3. Map. Pins.", "[map]", "That's all.", "Ask for more."]);
  });

  test("a list before a component stays whole with its text; components side by side and words around nothing make no empty bubble", async () => {
    expect(await pieces(`Two ideas:\n\n- Soup\n- Rice\n\n${PICKS}`)).toEqual(["Two ideas: Soup Rice", "[choices]"]);
    expect(await pieces(`${PICKS}\n\n${LINKS}`)).toEqual(["[choices]", "[links]"]);
  });

  test("a blank line begins a bubble; a single line break stays one inside it, one Markdown makes itself isn't doubled, and code keeps its own", async () => {
    const lines = async (text: string): Promise<string[]> => {
      const r = await draw(IDLE(), reply(text));
      const got = [...[...r.container.querySelectorAll(".bubble-row--bot")].at(-1)!.querySelectorAll<HTMLElement>("[data-bubble=bot]")].map((b) => {
        b.querySelectorAll("br").forEach((br) => br.replaceWith("|"));
        return b.textContent!.trim();
      });
      r.unmount();
      return got;
    };
    expect(await lines("Name: **Luna**\nPlace: Porto  \nDay: Friday\n\nShall I book it?")).toEqual(["Name: Luna|Place: Porto|Day: Friday", "Shall I book it?"]);
    expect((await lines("- Soup\n  with **bread**\n  and salt\n- Rice"))[0]!.replace(/\n/g, " ")).toMatch(/^Soup\|with bread\|and salt\s+Rice$/);
    expect((await lines("```\none\ntwo\n```"))[0]).toContain("one\ntwo");
    expect(await lines("One line.")).toEqual(["One line."]);
  });

  // The table every surface keeps (the engine lets the same bubbles go one by one).
  for (const c of JSON.parse(readFileSync(join(import.meta.dir, "../../../plugins/moss/plugins/conversation/bubble-cases.json"), "utf8")).cases as { name: string; parts: string[]; bubbles: string[] }[]) {
    const letters = (all: string[]) => all.map((b) => b.replace(/[^\p{L}\p{N}]/gu, ""));
    test(`an answer's bubbles: ${c.name}`, async () => expect(letters(await pieces(c.parts.join("\n\n")))).toEqual(letters(c.bubbles)));
  }

  test("a malformed block is readable text in the bubble of the paragraph before it", async () => {
    const got = await pieces('Pick one.\n\n```moss-bot\n{"type":"choices","items":[]}\n```');
    expect(got).toHaveLength(1);
    expect(got[0]).toContain('"items":[]');
  });

  // The design of 2026-12-24: what the person can pick is a question's card. Choices written into an older reply are its words, a list.
  test("choices are read as a list and offer nothing to press; a link opens its destination without sending", async () => {
    sent = []; opened = [];
    const choices = await draw(IDLE(), basic({ type: "choices", items: ["Tomorrow", "Not now"] }));
    expect([...choices.container.querySelectorAll('[data-part="choices"] li')].map((li) => li.textContent)).toEqual(["Tomorrow", "Not now"]);
    expect(choices.container.querySelector('[data-part="choices"] button')).toBeNull();
    choices.unmount();
    const links = await draw(IDLE(), basic({ type: "links", items: [{ title: "Timetables", url: "https://example.org/train" }] }));
    const row = links.container.querySelector(".basic-session")!;
    expect(row.textContent).toContain("example.org");
    await realPress(row);
    expect(opened).toEqual(["https://example.org/train"]);
    expect(sent).toEqual([]);
    links.unmount();
  });

  test("a session opens through the other app without sending a message", async () => {
    sent = [];
    const r = await draw(IDLE(), basic({ type: "session", title: "Review", id: "c2" }));
    const ids: string[] = [];
    window.moss!.openCodingSession = async id => { ids.push(id); return true; };
    await realPress(r.container.querySelector(".basic-session")!);
    expect(ids).toEqual(["c2"]);
    expect(sent).toEqual([]);
    r.unmount();
  });

  test("a coding agent's card opens its session in the other app, and stays; a bot's own card has no such line", async () => {
    const r = await draw(view({ cards: [{ id: "card_s1", bot: "juniper", session: "c2", kind: "agent-permission", place: "strip" }] }), { bot: "maple", hasMore: false, messages: [] });
    const ids: string[] = [];
    let opens = false;
    window.moss!.openCodingSession = async id => { ids.push(id); return opens; };
    await act(async () => { r.container.querySelector<HTMLButtonElement>(".bell > button")!.click(); });
    await act(async () => { r.container.querySelector<HTMLButtonElement>(".notification__line")!.click(); });
    const line = () => r.container.querySelector<HTMLButtonElement>(".card__session")!;
    expect(line().textContent).toBe("Open its session");
    await realPress(line());
    expect(line().textContent).toBe("Couldn’t open MOSS Code.");
    opens = true;
    await realPress(line());
    expect(ids).toEqual(["c2", "c2"]);
    expect(r.container.querySelector("[data-card=card_s1]")).not.toBeNull();
    r.unmount();
    const own = await draw(view({ cards: [{ id: "card_s2", bot: "juniper", kind: "tool", place: "strip" }] }), { bot: "maple", hasMore: false, messages: [] });
    await act(async () => { own.container.querySelector<HTMLButtonElement>(".bell > button")!.click(); });
    await act(async () => { own.container.querySelector<HTMLButtonElement>(".notification__line")!.click(); });
    expect(own.container.querySelector("[data-card=card_s2]")).not.toBeNull();
    expect(own.container.querySelector(".card__session")).toBeNull();
    own.unmount();
  });

  test("a place has a matching text row, and selecting it does not fetch streets or send words", async () => {
    sent = [];
    const r = await draw(IDLE(), basic({ type: "map", items: [{ title: "Hill", lat: 38, lon: -9 }, { title: "Beach", lat: 38.01, lon: -9 }] }));
    expect(r.container.querySelectorAll(".basic-map__pin")).toHaveLength(2);
    await realPress(r.container.querySelectorAll(".basic-place__go")[1]!);
    expect(r.container.querySelector(".basic-place__go[aria-pressed=true]")?.textContent).toContain("Beach");
    expect(r.container.querySelector(".basic-map img")).toBeNull();
    expect(sent).toEqual([]);
    r.unmount();
  });

  test("the photos stand in one row, each with its own title and caption", async () => {
    const page = basic({ type: "photos", items: [{ file: 1, title: "Hill" }, { file: 2, title: "Beach", caption: "At dusk" }] });
    const r = await draw(IDLE(), page);
    expect(r.container.querySelectorAll(".basic-photos__track > button").length).toBe(2);
    expect([...r.container.querySelectorAll(".basic-photos__words")].map((w) => w.textContent)).toEqual(["Hill", "BeachAt dusk"]);
    expect(r.container.querySelector(".basic-photos img")).toBeNull();
    r.unmount();
  });

  test("pictures sent with a message are one row under its words, with a block's titles where an older message has one", async () => {
    const file = (n: number) => ({ name: `Frame ${n}.jpg`, kind: "image" as const, n, seq: 5, state: "ok", preview: `data:image/jpeg;base64,${n}` });
    for (const [text, words] of [["Five moments from it.", []], [`Five moments from it.\n\n${["```moss-bot", JSON.stringify({ type: "photos", items: [{ file: 2, title: "The turn" }] }), "```"].join("\n")}`, ["The turn"]]] as const) {
      const r = await draw(IDLE(), { bot: "juniper", hasMore: false, messages: [
        { id: "a", from: "bot", text, at: 1, seq: 4, message: "m4-aaaaa" }, { id: "b", from: "bot", text: "", at: 1, seq: 5, message: "m4-aaaaa", files: [1, 2, 3, 4, 5].map(file) }] });
      expect(r.container.querySelectorAll(".basic-photos").length).toBe(1);
      expect([...r.container.querySelectorAll(".basic-photos__open")].map((b) => b.getAttribute("aria-label")!.slice(-6))).toEqual(["1 of 5", "2 of 5", "3 of 5", "4 of 5", "5 of 5"]);
      expect([...r.container.querySelectorAll(".basic-photos__words")].map((w) => w.textContent)).toEqual([...words]);
      expect(r.container.textContent).not.toContain("Photo unavailable");
      r.unmount();
    }
  });

  test("a reply's block is drawn as an interface, the rest of the reply as it was", async () => {
    sent = [];
    const r = await draw(IDLE(), reply());
    expect(r.container.querySelector(".cl-conv-ui")).not.toBeNull();
    expect([...r.container.querySelectorAll(".cl-conv-ui__button")].map((b) => b.textContent)).toEqual(["Monday", "Tuesday"]);
    expect(r.container.textContent).toContain("Pick one:");
    r.unmount();
  });

  test("a card wears the bot's face colour: a named colour, a custom pin with readable ink, or its generated colour", async () => {
    const withFace = (color: string) => view({ bots: [{ id: "juniper", name: "Juniper", mood: "idle", unread: false, face: { color } }] });
    const named = await draw(withFace("coral"), reply());
    expect(named.container.querySelector(".cl-conv-ui")?.getAttribute("data-accent")).toBe("coral");
    named.unmount();
    const custom = await draw(withFace("#336699"), reply());
    expect(custom.container.querySelector(".cl-conv-ui")?.getAttribute("data-accent")).toBe("#336699");
    expect(custom.container.querySelector(".cl-conv-ui")?.getAttribute("data-ink")).toBe("#FFFFFF");
    custom.unmount();
    const own = await draw(IDLE(), reply());
    expect(own.container.querySelector(".cl-conv-ui")?.getAttribute("data-accent")).toMatch(/^(gold|coral|sky|mint|violet|lagoon|lime|orchid|ember|iris)$/);
    own.unmount();
  });

  test("a real press sends the person's next message through the send path, once; a click the person didn't make does nothing", async () => {
    sent = [];
    const r = await draw(IDLE(), reply());
    await act(async () => { button(r, "Tuesday").click(); button(r, "Monday").dispatchEvent(new MouseEvent("click", { bubbles: true })); await new Promise((res) => setTimeout(res, 20)); });
    expect(sent).toEqual([]);
    await realPress(button(r, "Tuesday"));
    expect(sent).toEqual([{ bot: "juniper", text: "Tuesday" }]);
    r.unmount();
  });

  test("while the bot's turn runs the controls are disabled, and a press sends nothing; they work again once it is over", async () => {
    sent = []; viewTo = [];
    const r = await draw(view({ bots: [{ id: "juniper", name: "Juniper", mood: "thinking", unread: false }] }), reply());
    expect(button(r, "Monday").disabled).toBe(true);
    await realPress(button(r, "Monday"));
    expect(sent).toEqual([]);
    await act(async () => { for (const f of viewTo) f(IDLE()); });
    expect(button(r, "Monday").disabled).toBe(false);
    await realPress(button(r, "Monday"));
    expect(sent).toEqual([{ bot: "juniper", text: "Monday" }]);
    r.unmount();
  });

  test("two quick presses are one press: the message is sent once", async () => {
    sent = [];
    const r = await draw(IDLE(), reply());
    await act(async () => {
      for (const name of ["Monday", "Monday", "Tuesday"]) {
        const e = new MouseEvent("click", { bubbles: true, cancelable: true });
        Object.defineProperty(e, "isTrusted", { value: true });
        button(r, name).dispatchEvent(e);
      }
      await new Promise((res) => setTimeout(res, 20));
    });
    expect(sent).toEqual([{ bot: "juniper", text: "Monday" }]);
    r.unmount();
  });

  test("a refused send is told under the messages; a block that can't be drawn stays code; the person's own words never draw a block", async () => {
    sent = [];
    const b = { ...stub(IDLE(), reply()), send: async () => ({ ok: false as const, why: "Press again." }) };
    (window as unknown as { moss: MossBridge }).moss = b;
    const r = render(h(App));
    await act(async () => { await new Promise((res) => setTimeout(res, 30)); });
    await realPress(button(r, "Monday"));
    expect(r.container.querySelector("[data-press-said]")?.textContent).toBe("Press again.");
    r.unmount();
    const bad = await draw(IDLE(), reply("```openui-lang\nroot = Card([Nope(1)])\n```"));
    expect(bad.container.querySelector(".cl-conv-ui")).toBeNull();
    expect(bad.container.textContent).toContain("Nope");
    bad.unmount();
    const mine = await draw(IDLE(), { bot: "juniper", hasMore: false, messages: [{ id: "u", from: "user", text: PICK, at: Date.now() }] });
    expect(mine.container.querySelector(".cl-conv-ui")).toBeNull();
    mine.unmount();
  });

  test("typing to an idle bot sets its face mood to listening, asleep stays asleep, and the new-bot form starts idle", async () => {
    const r = await draw(IDLE(), { bot: "juniper", hasMore: false, messages: [] });
    const field = r.container.querySelector<HTMLTextAreaElement>("[data-composer] textarea")!;
    expect(r.container.querySelector('.conversation__head canvas.face[data-mood="idle"]')).not.toBeNull();
    await act(async () => { fireEvent.change(field, { target: { value: "Hello" } }); });
    expect(r.container.querySelector('.conversation__head canvas.face[data-mood="listening"]')).not.toBeNull();
    expect(r.container.querySelector('[data-bot-row="juniper"] canvas.face[data-mood="listening"]')).not.toBeNull();
    await act(async () => { fireEvent.change(field, { target: { value: "" } }); });
    expect(r.container.querySelector('.conversation__head canvas.face[data-mood="idle"]')).not.toBeNull();
    const addBtn = r.container.querySelector<HTMLButtonElement>('button[aria-label="New bot"]')!;
    await act(async () => { fireEvent.click(addBtn); });
    expect(r.container.querySelector('.new-bot canvas.face[data-mood="idle"]')).not.toBeNull();
    r.unmount();

    const asleep = await draw(view({ bots: [{ id: "juniper", name: "Juniper", mood: "asleep", unread: false }] }), { bot: "juniper", hasMore: false, messages: [] });
    const asleepField = asleep.container.querySelector<HTMLTextAreaElement>("[data-composer] textarea")!;
    await act(async () => { fireEvent.change(asleepField, { target: { value: "Wake up?" } }); });
    expect(asleep.container.querySelector('.conversation__head canvas.face[data-mood="asleep"]')).not.toBeNull();
    asleep.unmount();
  });
});

test("the menu composer sends to the selected bot through the conversation bridge", async () => {
  const { MenuPanel } = await import("../src/window/MenuPanel");
  const api = stub(view(), { bot: "kite", hasMore: false, messages: [{ id: "1", from: "bot", text: "An earlier answer", at: Date.now() }] });
  const calls: string[] = [];
  api.menuPreferences = async () => ({ enabled: true, shortcut: "Command+Option+Shift+M", tip: true, selected: "juniper" });
  api.send = async (id, text) => { calls.push(id, text); return { ok: true }; };
  window.moss = api;
  const r = render(h(MenuPanel, {}));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
  const find = (selector: string) => r.container.querySelector<HTMLElement>(selector)!;
  try {
    expect(find(".menu-name").textContent).toBe("Juniper");
    // The panel is for sending: no messages are drawn in it, only the composer.
    expect(r.container.querySelector(".bubble")).toBeNull();
    expect(r.container.textContent).not.toContain("An earlier answer");
    expect(find("textarea")).not.toBeNull();
    expect(find(".messages").style.display).toBe("none");
    await act(async () => { fireEvent.click(find(".menu-name")); });
    await act(async () => { fireEvent.click(find(".menu-bots button:last-child")); });
    expect(find(".menu-name").textContent).toBe("Kite");
    await act(async () => { fireEvent.change(find("textarea"), { target: { value: "Hello" } }); });
    await act(async () => { fireEvent.click(find("button.send")); });
    expect(calls).toEqual(["kite", "Hello"]);
  } finally { r.unmount(); }
});

test("small in a corner, the window's top has Stop and the way back to its size in place of the bell and the side's button", async () => {
  const page = { bot: "juniper", hasMore: false, messages: [] };
  const api = stub({ ...view(), small: true }, page);
  const calls: string[] = [];
  api.stopScreenWork = async (bot) => { calls.push(`stop ${bot}`); return { ok: true }; };
  api.enlarge = () => { calls.push("enlarge"); };
  window.moss = api;
  const r = render(h(App, {}));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
  try {
    const top = r.container.querySelector(".conversation__actions")!;
    expect(r.container.querySelector(".window")?.hasAttribute("data-small")).toBe(true);
    expect([...top.querySelectorAll("button")].map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual(["Stop", "Make the window large again"]);
    for (const b of top.querySelectorAll("button")) await act(async () => { fireEvent.click(b); });
    expect(calls.map((c) => c.split(" ")[0])).toEqual(["stop", "enlarge"]);
    // A Stop that wasn't taken is said at once, over the message box.
    api.stopScreenWork = async () => ({ ok: false, why: "The turn could not be stopped." });
    await act(async () => { fireEvent.click(top.querySelector("button")!); });
    expect(r.container.querySelector(".composer__why")?.textContent).toContain("The turn could not be stopped.");
  } finally { r.unmount(); }
});

test("the menu panel says who uses the computer, with a Stop for each, and has no such line while nobody does", async () => {
  const { MenuPanel } = await import("../src/window/MenuPanel");
  const page = { bot: "juniper", hasMore: false, messages: [] };
  const api = stub({ ...view(), atWork: [
    { session: "s_a", kind: "bots", name: "Juniper", app: "Notes", looks: false, since: 1 },
    { session: "s_b", kind: "sessions", name: "Fix the list", on: "Studio", app: "Mail", looks: true, unreached: true, since: 2 },
  ] }, page);
  const actions: unknown[] = [];
  api.menuPreferences = async () => ({ enabled: true, shortcut: "Command+Option+Shift+M", tip: true, selected: "juniper" });
  let refuseStop = true;
  api.menuAction = (a) => { actions.push(a); if ("stopWork" in a) return Promise.resolve(refuseStop ? "Studio is away." : undefined); };
  window.moss = api;
  const r = render(h(MenuPanel, {}));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
  try {
    expect([...r.container.querySelectorAll(".menu-work > div")].map(d => d.getAttribute("aria-label"))).toEqual(["Juniper is using Notes", "Studio can’t be reached. Fix the list can’t go on here."]);
    expect(r.container.querySelectorAll(".menu-work button")).toHaveLength(1);
    await act(async () => { fireEvent.click(r.container.querySelector(".menu-work button")!); });
    expect(actions).toContainEqual({ stopWork: "s_a" });
    expect(r.container.textContent).toContain("Studio is away.");
    refuseStop = false;
    await act(async () => { fireEvent.click(r.container.querySelector(".menu-work button")!); });
    expect(r.container.textContent).not.toContain("Studio is away.");
  } finally { r.unmount(); }
  window.moss = Object.assign(stub(view(), page), { menuPreferences: api.menuPreferences });
  const quiet = render(h(MenuPanel, {}));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
  expect(quiet.container.querySelector(".menu-name")).not.toBeNull();
  expect(quiet.container.querySelector(".menu-work")).toBeNull();
  quiet.unmount();
});

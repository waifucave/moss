// What stands beside a coding session, in the window: its side chats as tabs of the panel, and a new session that goes on from an answer
// (client/beside.ts, SideChat.tsx, BranchDialog.tsx). The other parts stand in as stubs that press what the shell hands them.
import { type TestEntry as UiEntry, catalogSpot, fakeApi, fakeApprovals, fakeCore, runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { Spot } from "@waifucave/moss-plugin-sdk/ui";
import type { SessionView } from "@waifucave/moss-plugin-sdk";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { asQuestion } from "../client/beside";
import type { EntryComponent } from "../client/local";
import { onMac } from "../client/panel-keys";
import * as T from "../client/panel-tabs";
import { newestCoding, Shell } from "../client/Shell";
import { AgentTab } from "../client/Tabs";

// End each window's batch while its own test bridge is still installed.
afterEach(() => { globalThis.dispatchEvent(new Event("blur")); cleanup(); });
afterEach(() => sessionStorage.clear());

const s = (id: string, extra: Partial<SessionView> = {}): SessionView => ({ id, kind: "coding", computer: "Studio", status: "idle", startedAt: 1, updatedAt: 1, root: "home/Studio/moss", backend: "moss-code", ...extra });
const MAIN = s("main", { title: "The table", branch: "main", startedAt: 2 });
const WOOD = s("wood", { title: "Which wood", sideOf: "main", startedAt: 9, updatedAt: 9 });

/** A part that shows its session and has a button for each thing the shell lets it do. */
const press = (what: string, on: (() => unknown) | undefined) => on === undefined ? null : <button type="button" onClick={() => void on()}>{what}</button>;
const Conversation: EntryComponent = ({ props }) => (
  <div data-conversation={props.session} data-send-on-to={props.sendOnTo}>
    {press(`ask about ${props.session}`, props.onSideChat && (() => props.onSideChat("Oak,\nbecause it lasts.")))}
    {press(`branch ${props.session}`, props.onBranch && (() => props.onBranch(7)))}
    {press("edit second", props.onEditMessage && (() => props.onEditMessage({ text: "And per day?", seq: 9 }).catch((e: Error) => { document.title = e.message; })))}
    {props.versions?.map((v: { at: number; ids: string[]; now: number }) => <span key={v.at} data-version={`${v.now + 1}/${v.ids.length} at ${v.at}`}>{v.ids.map((id) => <span key={id}>{press(`version ${id}`, () => props.onVersion(id, v.at))}</span>)}</span>)}
    {props.at !== undefined && <span data-at={JSON.stringify([props.at.seq, props.at.later])} />}
  </div>
);
const Composer: EntryComponent = ({ props }) => (
  <div data-composer={props.session} data-fill={props.fill?.text} data-open-level={props.openLevel} data-off={JSON.stringify([props.sideChatOff, props.forkOff])}>
    {press("btw", props.onSideChat && (() => props.onSideChat("Why oak?")))}
    {press("btw alone", props.onSideChat && (() => props.onSideChat("")))}
    {press("fork", props.onFork)}
  </div>
);
const Sidebar: EntryComponent = ({ props }) => (
  <>
    {["main", "other"].map((id) => <span key={id}>{press(`visit ${id}`, () => props.navigate({ route: "agent", params: { session: id } }))}</span>)}
    {press("go wood", () => props.navigate({ route: "agent", params: { session: "wood" } }))}
    {["branch", "level"].map((wish) => <span key={wish}>{press(`wish ${wish}`, () => props.navigate({ route: "agent", params: { session: "main", wish } }))}</span>)}
  </>
);
const COMPONENTS: Record<string, EntryComponent> = { Shell: Shell as EntryComponent, AgentTab: AgentTab as EntryComponent, Conversation, Composer, Sidebar };
const entry = (spot: string, component: string, extra: Partial<UiEntry> = {}): UiEntry => ({ pluginId: "moss/shell", id: `${spot}:${component}`, spot, component, source: "bundled", enabledAt: 0, ...extra }) as unknown as UiEntry;
const ENTRIES = [entry("app.root", "Shell"), entry("main", "AgentTab", { key: "agent" }), entry("sidebar", "Sidebar"), entry("conversation", "Conversation"), entry("composer", "Composer")];

type Call = [string, any];
async function mount(o: { sessions?: SessionView[]; agent?: object; answers?: Record<string, (p: any) => unknown>; picks?: string; kept?: Parameters<typeof runtimeWith>[0]["kept"] } = {}) {
  const calls: Call[] = [];
  const note = (name: string, answer: (p: any) => unknown = () => ({ ok: true })) => ({ [name]: (p: unknown) => { calls.push([name, p]); return (o.answers?.[name] ?? answer)(p); } });
  const core = fakeCore({
    "agent.backends": () => ({ backends: [{ id: "moss-code", name: "MOSS", computers: [], ...(o.agent ?? { branches: "answer", sideChats: true }) }] }),
    ...note("session.sideChat", () => ({ id: "fresh" })), ...note("session.branch", () => ({ id: "grown" })), ...note("session.organize"), ...note("session.delete"),
  });
  const sessions = o.sessions ?? [MAIN, WOOD];
  const gone = new Set<string>();
  let tell: ((v: SessionView) => void) | undefined;
  const api = fakeApi({ sessions: { list: async () => sessions.filter((x) => !gone.has(x.id)), get: async (id: string) => { const v = gone.has(id) ? undefined : sessions.find((x) => x.id === id) ?? (["fresh", "grown"].includes(id) ? s(id, id === "fresh" ? { sideOf: "main" } : {}) : undefined); if (v === undefined) throw new Error(`no session ${id}`); return v; }, watch: (l: (v: SessionView) => void) => { tell = l; return () => undefined; } } } as never);
  const runtime = runtimeWith({ spot: catalogSpot, entries: ENTRIES, component: (_p: string, name: string) => COMPONENTS[name], api: () => api, core: () => core, approvals: fakeApprovals(), sessionKind: () => "coding", kept: o.kept, ...(o.picks !== undefined ? { menu: async () => o.picks! } : {}) } as never);
  render(<TestLayer runtime={runtime}><Spot name="app.root" props={{ start: { route: { route: "agent", params: { session: "main" } } } }} /></TestLayer>);
  await act(() => settle(30));
  return { calls, core, gone, tell: async (v: SessionView) => { await act(async () => { tell?.(v); await settle(20); }); } };
}
const click = async (name: string | RegExp) => { await act(async () => { fireEvent.click(screen.getByRole("button", { name })); await settle(20); }); };
const keys = async (init: object) => { await act(async () => { fireEvent.keyDown(document.body, init); await settle(20); }); };
const field = () => screen.queryByRole("textbox", { name: "Ask beside this session" }) as HTMLTextAreaElement | null;
const ask = async (words: string) => { await act(async () => { fireEvent.change(field()!, { target: { value: words } }); }); await act(async () => { fireEvent.keyDown(field()!, { key: "Enter" }); await settle(20); }); };
const panelTabs = () => [...document.querySelectorAll("[data-panel-tab] .cl-tab__title")].map((t) => t.textContent);
const stripTabs = () => [...document.querySelectorAll("[data-tab] .cl-tab__title")].map((t) => t.textContent);

describe("a message of a chat, written anew", () => {
  const CHAT = s("main", { title: "Costs of the trip", chat: {}, startedAt: 2 });
  const composer = (what: string) => document.querySelector("[data-composer]")?.getAttribute(what);
  test("its words go to a new version, which stands in this one's tab; words that didn't go stand in its box", async () => {
    const w = await mount({ sessions: [CHAT] });
    await click("edit second");
    expect(w.calls).toEqual([["session.branch", { id: "main", place: "folder", instead: 9, text: "And per day?" }]]);
    expect([composer("data-composer"), composer("data-fill"), stripTabs().length]).toEqual(["grown", null, 1]);
    cleanup();
    sessionStorage.clear();
    await mount({ sessions: [CHAT], answers: { "session.branch": () => ({ id: "grown", unsent: "It didn't go." }) } });
    await click("edit second");
    expect([composer("data-composer"), composer("data-fill")]).toEqual(["grown", "And per day?"]);
  });

  test("what the engine refuses is said at the message, and the chat stays", async () => {
    await mount({ sessions: [CHAT], answers: { "session.branch": () => { throw new Error("Write the first message after an answer anew."); } } });
    await click("edit second");
    expect([document.title, composer("data-composer")]).toEqual(["Write the first message after an answer anew.", "main"]);
  });

  test("a message's versions: the way to another one keeps the tab and opens at the message", async () => {
    await mount({ sessions: [CHAT, s("grown", { title: "Costs of the trip", chat: { version: { root: "main", from: "main", at: 8 } }, startedAt: 5 })] });
    expect(document.querySelector("[data-version]")?.getAttribute("data-version")).toBe("1/2 at 8");
    await click("version grown");
    expect([composer("data-composer"), stripTabs(), document.querySelector("[data-version]")?.getAttribute("data-version"), document.querySelector("[data-at]")?.getAttribute("data-at")]).toEqual(["grown", ["Costs of the trip"], "2/2 at 8", "[8,true]"]);
  });

  test("a coding session and a bot's have no such sign", async () => {
    await mount();
    expect(screen.queryByRole("button", { name: "edit second" })).toBeNull();
  });
});

describe("a side chat in the panel", () => {
  test("unfinished questions and removed quotes stay with the right session, including after a visit to an earlier chat", async () => {
    const w = await mount({ sessions: [MAIN, WOOD, s("other")] });
    await click("ask about main");
    fireEvent.change(field()!, { target: { value: "my question" } });
    await click("Don't quote this");
    await click("visit other");
    await click("btw alone");
    expect(field()?.value).toBe("");
    fireEvent.change(field()!, { target: { value: "a different question" } });
    await click("visit main");
    expect(field()?.value).toBe("my question");
    expect(document.querySelector(".cl-side__about")?.textContent).toBeUndefined();
    await click("Which wood");
    fireEvent.click(document.querySelector(".cl-tasks-one__back")!);
    await act(() => settle(20));
    expect(field()?.value).toBe("my question");
    await ask(field()!.value);
    expect(w.calls.at(-1)).toEqual(["session.sideChat", { id: "main", question: "my question" }]);
    await click("visit other");
    expect(field()?.value).toBe("a different question");
  });

  test("the first question and quote come back after the window closes, and go when sent", async () => {
    const boxes: Record<string, { words: string; files: number }> = {};
    const kept: NonNullable<Parameters<typeof runtimeWith>[0]["kept"]> = {
      here: () => ({ boxes }),
      keep: (v) => { if ("box" in v) { if (v.words) boxes[v.box] = { words: v.words, files: 0 }; else delete boxes[v.box]; } },
    };
    const flush = () => globalThis.dispatchEvent(new Event("blur"));
    await mount({ kept });
    await click("ask about main");
    fireEvent.change(field()!, { target: { value: "also in July?" } });
    flush(); cleanup(); sessionStorage.clear();
    const w = await mount({ kept });
    await click("btw alone");
    expect(field()?.value).toBe("also in July?");
    expect(document.querySelector(".cl-side__about")?.textContent).toBe("Oak, because it lasts.");
    await ask(field()!.value);
    flush();
    expect(w.calls.at(-1)?.[1].question).toBe("“Oak, because it lasts.”\n\nalso in July?");
    expect(boxes).toEqual({});
  });

  test("its key opens an empty one, which makes nothing; the first question begins it, and it is the main one's from then on", async () => {
    const w = await mount();
    await keys({ key: ";", code: "Semicolon", ...(onMac() ? { metaKey: true } : { ctrlKey: true }) });
    expect([panelTabs(), w.calls]).toEqual([["Side chat"], []]);
    expect(document.querySelector("[data-side-row]")?.textContent).toBe("Which wood");
    await ask("Why oak?");
    expect(w.calls).toEqual([["session.sideChat", { id: "main", question: "Why oak?" }]]);
    const chat = document.querySelector('[data-side-chat="fresh"]')!;
    expect(chat.querySelector("[data-conversation]")?.getAttribute("data-send-on-to")).toBe("main");
    // A side chat has no side chat and no branch of its own.
    expect([screen.queryByRole("button", { name: "ask about fresh" }), screen.queryByRole("button", { name: "branch fresh" })]).toEqual([null, null]);
  });

  test("/btw with its question begins one at once; alone it opens an empty one", async () => {
    const w = await mount();
    await click("btw");
    expect(w.calls).toEqual([["session.sideChat", { id: "main", question: "Why oak?" }]]);
    expect(document.querySelector('[data-side-chat="fresh"]')).not.toBeNull();
    await click("btw alone");
    expect([field() !== null, w.calls.length, panelTabs().length]).toEqual([true, 1, 2]);
  });

  test("asked about an answer, the question quotes it; without the quote it goes alone", async () => {
    const w = await mount();
    await click("ask about main");
    expect(document.querySelector(".cl-side__about")?.textContent).toBe("Oak, because it lasts.");
    await ask("Sure?");
    expect(w.calls.at(-1)).toEqual(["session.sideChat", { id: "main", question: "\u201cOak, because it lasts.\u201d\n\nSure?" }]);
    expect(asQuestion("Sure?", undefined)).toBe("Sure?");
    expect(asQuestion("Sure?", "**Oak** lasts:\n\n- see `wood.md`")).toBe("\u201cOak lasts: see wood.md\u201d\n\nSure?");
    expect(asQuestion("Sure?", "Oak lasts. ".repeat(500))).toMatch(/^\u201c(Oak lasts\. )+Oak( lasts\.)?\u201d\n\nSure\?$|^\u201c(Oak lasts\. ?)+\u201d\n\nSure\?$/);
    expect(asQuestion("Sure?", "Oak lasts. ".repeat(500)).length).toBeLessThan(300);
  });

  test("one that couldn't begin keeps the question and says why", async () => {
    const w = await mount({ answers: { "session.sideChat": () => { throw new Error("This environment isn't ready yet."); } } });
    await click("btw");
    expect([field()?.value, document.querySelector(".cl-side__note")?.textContent, w.calls.length]).toEqual(["Why oak?", "This environment isn't ready yet.", 1]);
  });

  test("a closed tab leaves it in the list; renamed and deleted by the person; a deleted one is gone from both", async () => {
    const w = await mount({ picks: "delete", answers: { "session.delete": () => ({ applied: false, card: "card-1" }) } });
    await click("btw alone");
    await click("Which wood");
    expect(panelTabs()).toEqual(["Which wood"]);
    await click("Close Which wood");
    await click("btw alone");
    await click("Which wood");
    await click("Side chat: options");
    expect(w.calls).toEqual([["session.delete", { id: "wood" }]]);
    // The person said yes on the engine's card: the tab goes back to the list, which has it no more.
    w.gone.add("wood");
    await act(async () => { await settle(600); });
    expect([field() !== null, document.querySelector("[data-side-row]")]).toEqual([true, null]);
  });

  test("one begun before its session moved says where it stayed, in the list and in its tab; one beside its session says nothing", async () => {
    await mount({ sessions: [{ ...MAIN, computer: "Laptop" }, WOOD, s("oil", { title: "Which oil", sideOf: "main", computer: "Laptop" })] });
    await click("btw alone");
    expect([...document.querySelectorAll("[data-side-row]")].map((r) => r.textContent)).toEqual(["Which woodon Studio", "Which oil"]);
    await click(/^Which wood/);
    expect(document.querySelector("[data-side-stayed]")?.textContent).toBe("This side chat stayed on Studio when the session moved.");
    await click("All side chats of this session");
    await click("Which oil");
    expect(document.querySelector("[data-side-stayed]")).toBeNull();
  });

  test("it is renamed in its head", async () => {
    const w = await mount({ picks: "rename" });
    await click("btw alone");
    await click("Which wood");
    await click("Side chat: options");
    const name = screen.getByRole("textbox", { name: "The side chat's name" });
    // Escape that only cancels a word's conversion leaves the naming as it is.
    fireEvent.keyDown(name, { key: "Escape", isComposing: true });
    expect(screen.queryByRole("textbox", { name: "The side chat's name" })).toBe(name);
    await act(async () => { fireEvent.change(name, { target: { value: "The wood" } }); fireEvent.keyDown(name, { key: "Enter" }); await settle(20); });
    expect(w.calls[0]).toEqual(["session.organize", { id: "wood", edit: { title: "The wood" } }]);
  });

  test("it has no tab of its own: going to it goes to its session with the chat in the panel, and it is never the newest session", async () => {
    await mount();
    await click("go wood");
    expect([stripTabs(), panelTabs()]).toEqual([["The table"], ["Which wood"]]);
    expect(newestCoding([MAIN, WOOD])?.id).toBe("main");
  });

  test("an agent that can't hold one has no button and no tab for it; its reason goes to the composer", async () => {
    await mount({ sessions: [MAIN], agent: { branches: "end" } });
    expect(screen.queryByRole("button", { name: "ask about main" })).toBeNull();
    expect(document.querySelector("[data-composer]")?.getAttribute("data-off")).toBe(JSON.stringify(["MOSS can't hold a side chat yet.", null]));
    await keys({ key: ";", code: "Semicolon", ...(onMac() ? { metaKey: true } : { ctrlKey: true }) });
    expect(field()).toBeNull();
  });
});

describe("going on from an answer in a new session", () => {
  test("the person chooses the folder, and the window goes to the new session", async () => {
    const w = await mount();
    await click("branch main");
    expect(w.calls).toEqual([]);
    await click(/^In a worktree of its own/);
    expect(w.calls).toEqual([["session.branch", { id: "main", place: "worktree", seq: 7 }]]);
    expect([document.querySelector("[data-branch-dialog]"), document.querySelector(".cl-agent-tab[data-place=main] [data-conversation]")?.getAttribute("data-conversation")]).toEqual([null, "grown"]);
  });

  test("/fork goes on from the last answer; Escape gives it up; a no says why and can be tried again", async () => {
    const w = await mount({ answers: { "session.branch": () => { throw new Error("There is no answer to go on from yet."); } } });
    await click("fork");
    await act(async () => { fireEvent.keyDown(document.activeElement!, { key: "Escape" }); });
    expect([document.querySelector("[data-branch-dialog]"), w.calls]).toEqual([null, []]);
    await click("fork");
    await click(/^In the same folder/);
    expect(w.calls).toEqual([["session.branch", { id: "main", place: "folder" }]]);
    expect(document.querySelector("[data-branch-dialog]")?.textContent).toContain("There is no answer to go on from yet.");
  });

  test("Branch off in the session's menu asks the same, from the last answer; Permission mode opens the level's menu under the box, each press anew", async () => {
    const w = await mount();
    await click("wish branch");
    await click(/^In the same folder/);
    expect(w.calls).toEqual([["session.branch", { id: "main", place: "folder" }]]);
    const asked = () => document.querySelector('[data-composer="main"]')?.getAttribute("data-open-level");
    expect(asked()).toBeUndefined();
    await click("wish level");
    const first = asked();
    await click("wish level");
    expect([typeof first, asked() === first]).toEqual(["string", false]);
  });

  test("with no choice of a folder it goes at once: no repository, or an agent that goes on in the same one only", async () => {
    const w = await mount({ sessions: [s("main", { title: "The table" })] });
    await click("fork");
    expect(w.calls).toEqual([["session.branch", { id: "main", place: "folder" }]]);
    cleanup();
    sessionStorage.clear();
    const v = await mount({ agent: { branches: "end" } });
    await click("fork");
    expect(v.calls).toEqual([["session.branch", { id: "main", place: "folder" }]]);
  });
});

describe("the tabs' own rules for side chats", () => {
  test("a chat has one tab; an empty one in front is used, else a new one opens; what is kept is read back", () => {
    const one = T.openChat(T.EMPTY_TABS, "a");
    expect(T.frontTab(one)).toMatchObject({ kind: "side-chat", chat: "a" });
    const two = T.openChat(T.openChat(one), "b");
    expect(two.tabs.map((t) => t.chat)).toEqual(["a", "b"]);
    expect(T.frontTab(T.openChat(two, "a"))?.chat).toBe("a");
    expect(T.openChat(two, "a").tabs.length).toBe(2);
    expect(T.sanitize(JSON.parse(JSON.stringify(two))).tabs).toEqual(two.tabs);
    expect(T.sanitize({ ...two, tabs: [{ ...two.tabs[0], chat: "../x" }] }).tabs[0]!.chat).toBeUndefined();
    expect(T.setChat(two, two.tabs[0]!.id, undefined).tabs[0]!.chat).toBeUndefined();
  });
});

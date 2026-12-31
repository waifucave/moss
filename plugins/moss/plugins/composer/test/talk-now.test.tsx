// The box and a talk (client/talk-now.ts): what the engine says of it and what the voice plugin's button adds become the line; End goes to the engine.
import { computerView, fakeApi, fakeApprovals, fakeCore, runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import type { OpenTalk, SessionView } from "@waifucave/moss-plugin-sdk";
import { afterEach, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ComposerEntry } from "../client/entry";
import type { TalkHere, TalkTold } from "../client/talk-now";

afterEach(cleanup);
const session = (id: string, more: Partial<SessionView> = {}): SessionView => ({ id, kind: "coding", computer: "Studio", root: "home/Studio/moss", title: id === "s_1" ? "The panels" : "Relay retries", status: "idle", startedAt: 0, updatedAt: 0, ...more }) as SessionView;
const TALK = (session: string, id = "talk_1"): OpenTalk => ({ id, session, environment: "Studio", plugin: "moss/voice", since: Date.now(), until: Date.now() + 1 });

async function mount(o: { on?: boolean; talks?: OpenTalk[]; session?: Partial<SessionView>; button?: false } = {}) {
  const went: string[] = [];
  /** What the voice plugin's button was given last. */
  const button: { now?: TalkHere["wave"] } = {};
  const core = fakeCore({ "talk.list": () => ({ talks: o.talks ?? [], on: o.on ?? true }), "talk.end": () => ({ ok: true }) });
  const api = fakeApi({ sessions: { list: async () => [], get: async (id: string) => session(id, id === "s_1" ? o.session : {}), watch: () => () => undefined } as never, computers: { list: async () => [computerView("Studio", { device: "d1", level: "ask", link: "self", isMain: true })] } });
  const Wave = ({ props }: { props: { talk?: TalkHere["wave"] } }) => { button.now = props.talk; return <button type="button">Wave</button>; };
  const runtime = runtimeWith({
    api: () => api, core: () => core, composerHost: () => ({ models: async () => ({ models: [] }), setModel: async () => undefined, setOption: async () => undefined, setLevel: async () => undefined, interrupt: async () => undefined, stop: async () => undefined }) as never,
    approvals: fakeApprovals(), spot: (name) => (name === "composer.action" ? { shape: "keyed" } : undefined),
    entries: o.button === false ? [] : [{ pluginId: "moss/voice", id: "wave", spot: "composer.action", key: "conversation", component: "WaveButton", source: "bundled" } as never], component: () => Wave as never,
  });
  render(<TestLayer runtime={runtime} spot="composer"><ComposerEntry props={{ bot: { id: "codex", name: "Codex" }, session: "s_1", sessionKind: "coding", onOpenSession: (id) => went.push(id) }} /></TestLayer>);
  await act(() => settle());
  const changed = (talks: OpenTalk[], on = true) => act(async () => { core.emit("talks_changed", { talks, on }); await settle(); });
  const tell = (t: TalkTold | undefined) => act(async () => { button.now!.tell(t); await settle(2); });
  return { core, went, button, changed, tell };
}
const ends = (core: { calls: { method: string; params?: unknown }[] }) => core.calls.filter((c) => c.method === "talk.end").map((c) => c.params);

test("the wave is there where talks are switched on, in a coding session's own box; nothing shows before one is open", async () => {
  const w = await mount();
  expect(screen.getByText("Wave")).toBeDefined();
  expect([w.button.now?.environment, w.button.now?.open, document.querySelector(".cl-talk")]).toEqual(["Studio", undefined, null]);
  await w.changed([], false);
  expect(screen.queryByText("Wave")).toBeNull();
  for (const o of [{ on: false }, { session: { sideOf: "s_0" } }, { button: false as const }]) {
    cleanup();
    await mount(o);
    expect(screen.queryByText("Wave")).toBeNull();
  }
});

test("one that is open here shows from the engine's word alone, and End ends it there; what the button tells is added", async () => {
  const w = await mount({ talks: [TALK("s_1")] });
  expect(screen.getByText("Talking")).toBeDefined();
  await w.tell({ talk: "talk_old", session: "s_1", phase: "speaking" });
  expect(screen.getByText("Talking")).toBeDefined();
  await w.tell({ talk: "talk_1", session: "s_1", phase: "listening", words: { who: "person", text: "Run the tests" } });
  expect([screen.getByText("Listening"), screen.getByText("Run the tests")]).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "End" }));
  await act(() => settle());
  expect(ends(w.core)).toEqual([{ id: "talk_1" }]);
  await w.changed([]);
  expect(document.querySelector(".cl-talk")).toBeNull();
});

test("without the voice plugin's button the line still stands and ends it", async () => {
  const w = await mount({ talks: [TALK("s_1")], button: false });
  fireEvent.click(screen.getByRole("button", { name: "End" }));
  await act(() => settle());
  expect(ends(w.core)).toEqual([{ id: "talk_1" }]);
});

test("one with another session is named and leads there; moved here it says from where, and there is one line all the while", async () => {
  const w = await mount({ talks: [TALK("s_2")] });
  expect(screen.getByText("Talking with")).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Relay retries" }));
  expect(w.went).toEqual(["s_2"]);
  await w.tell({ refused: "You can't talk with this one." });
  expect([screen.getByText("Relay retries"), screen.getByText("You can't talk with this one.")]).toHaveLength(2);
  await w.tell(undefined);
  await w.changed([TALK("s_1", "talk_2")]);
  expect(screen.getByText("Moved here from \u201cRelay retries\u201d")).toBeDefined();
  expect(document.querySelectorAll(".cl-talk")).toHaveLength(1);
});

test("over: a reason stays until it is closed, a cost shows, and one with neither leaves nothing; another session's isn't shown", async () => {
  const w = await mount();
  let away = 0;
  await w.tell({ talk: "talk_1", session: "s_1", phase: "over", why: "The talk broke off. Try again.", onAway: () => { away++; } });
  expect(screen.getByText("The talk broke off. Try again.")).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  expect(away).toBe(1);
  await w.tell({ talk: "talk_1", session: "s_1", phase: "over", costUsd: 0.12 });
  expect(screen.getByText("Estimated cost: $0.12")).toBeDefined();
  await w.tell({ talk: "talk_1", session: "s_1", phase: "over", unpriced: true });
  expect(screen.getByText("No price is known for it")).toBeDefined();
  expect(screen.queryByText(/\$/)).toBeNull();
  await w.tell({ talk: "talk_1", session: "s_1", phase: "over" });
  expect(document.querySelector(".cl-talk")).toBeNull();
  await w.tell({ talk: "talk_1", session: "s_2", phase: "over", why: "Not here." });
  expect(document.querySelector(".cl-talk")).toBeNull();
});

test("one that ended by itself says why, in the engine's words, until it is closed or the next one begins", async () => {
  const w = await mount({ talks: [TALK("s_1")] });
  const over = (id: string, why: string) => act(async () => { w.core.emit("talks_changed", { talks: [], on: true, ended: { id, session: "s_1", why } }); await settle(); });
  await over("talk_1", "Laptop can't be reached any more, so the talk ended.");
  await w.tell({ talk: "talk_1", session: "s_1", phase: "over", costUsd: 0.12 });
  expect([screen.getByText("Laptop can't be reached any more, so the talk ended."), document.querySelectorAll(".cl-talk").length]).toEqual([expect.anything(), 1]);
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  await act(() => settle());
  expect(screen.queryByText(/can't be reached/)).toBeNull();
  await w.tell(undefined);
  await over("talk_2", "The session moved to Laptop, so the talk ended.");
  await w.changed([TALK("s_1", "talk_3")]);
  await w.changed([]);
  expect(document.querySelector(".cl-talk")).toBeNull();
});

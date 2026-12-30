// The wave in the box (client/wave.tsx): a press opens a talk with the session, another ends it, in another session it moves it there; what the host half says of
// the talk goes to the box.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import type { OpenTalk, PluginApi } from "@waifucave/moss-plugin-sdk";
import { bridgeCalls, fakeApi, runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { WaveButton, type TalkTold } from "../client/wave";

afterEach(cleanup);
const TALK: OpenTalk = { id: "talk_1", session: "s_1", environment: "Studio", plugin: "moss/voice", since: 0, until: 1 };

function world(o: { open?: OpenTalk; now?: unknown; refuse?: string; none?: true; unset?: true; /** The host half is away. */ away?: true } = {}) {
  const w = { calls: [] as unknown[], ended: 0, told: [] as (TalkTold | undefined)[], opened: [] as unknown[], say: (_: unknown): void => {} };
  const api = Object.assign(fakeApi({ pluginId: "moss/voice", settings: {} }), {
    host: {
      call: async (name: string, args: unknown) => { if (name === "talkNow") return o.now ?? null; if (name === "talkReady") return { ready: o.unset !== true }; w.calls.push([name, args]); if (o.away === true) throw new Error("the plugin crashed"); return { ok: true }; },
      on: (_: string, fn: (d: unknown) => void) => { w.say = fn; return () => undefined; },
    },
  }) as unknown as PluginApi;
  const talk = { ...(o.open !== undefined ? { open: o.open } : {}), environment: "Studio", end: () => { w.ended++; }, tell: (t: TalkTold | undefined) => { w.told.push(t); } };
  render(
    <TestLayer runtime={runtimeWith({ api: () => api, talk: () => (session, environment) => { w.opened.push([session, environment]); if (o.refuse !== undefined) throw new Error(o.refuse); return { ...TALK, session }; } })}>
      <WaveButton {...({ props: { session: "s_1", ...(o.none === true ? {} : { talk }) } } as unknown as Parameters<typeof WaveButton>[0])} />
    </TestLayer>,
  );
  return w;
}
const press = async (name: string) => act(async () => { fireEvent.click(screen.getByRole("button", { name })); await settle(4); });

test("a press opens one with this session; where one is open here it ends it; one with another session it moves here, in one step", async () => {
  const none = world();
  await press("Talk with the agent");
  expect([none.opened, none.ended]).toEqual([[["s_1", "Studio"]], 0]);
  cleanup();
  const here = world({ open: TALK });
  expect(screen.getByRole("button", { name: "End the talk" }).getAttribute("aria-pressed")).toBe("true");
  await press("End the talk");
  expect([here.opened, here.ended]).toEqual([[], 1]);
  cleanup();
  const elsewhere = world({ open: { ...TALK, session: "s_2" } });
  await press("Move the talk here");
  expect([elsewhere.opened, elsewhere.ended]).toEqual([[["s_1", "Studio"]], 0]);
});

test("while nobody is set up to talk through, a press leads to where one is, and no talk opens; once somebody is, it opens one", async () => {
  const o: Parameters<typeof world>[0] = { unset: true }, w = world(o);
  await act(() => settle(4));
  await press("Talk with the agent");
  expect(bridgeCalls("open").map((c) => c.args[0])).toEqual([{ kind: "settings", section: "moss/voice#settings", item: "talk" }]);
  expect([w.opened, w.told.filter((t) => t !== undefined)]).toEqual([[], []]);
  delete o.unset;
  // Back over the button with the pointer it is asked again.
  await act(async () => { fireEvent.pointerEnter(screen.getByRole("button", { name: "Talk with the agent" })); await settle(4); });
  await press("Talk with the agent");
  expect(w.opened).toEqual([["s_1", "Studio"]]);
});

test("a refusal is a sentence in the box, until it is put away or the next press", async () => {
  const sentence = "This session runs on Laptop. For now you can talk with it there only.";
  const w = world({ refuse: `Error invoking remote method 'moss:talk': LayerError: the engine said: ${sentence}` });
  await press("Talk with the agent");
  expect(w.told.at(-1)).toMatchObject({ refused: sentence });
  await act(async () => { w.told.at(-1)!.onAway!(); await settle(2); });
  expect(w.told.at(-1)).toBeUndefined();
  cleanup();
  const other = world({ refuse: "something of the app's own" });
  await press("Talk with the agent");
  expect(other.told.at(-1)).toMatchObject({ refused: "The talk couldn't be opened. Try again." });
});

test("what its host half says goes to the box as it changes, with the presses; one that is gone is gone", async () => {
  const w = world({ open: TALK, now: { talk: "talk_1", session: "s_1", phase: "starting" } });
  await act(() => settle(4));
  expect(w.told.at(-1)).toMatchObject({ talk: "talk_1", phase: "starting" });
  await act(async () => { w.say({ talk: "talk_1", session: "s_1", phase: "speaking", words: { who: "voice", text: "Done." } }); await settle(2); });
  const told = w.told.at(-1)!;
  expect(told).toMatchObject({ phase: "speaking", words: { who: "voice", text: "Done." } });
  told.onMicrophone!(false);
  told.onHush!();
  expect(w.calls).toEqual([["talkMicrophone", { talk: "talk_1", on: false }], ["talkHush", { talk: "talk_1" }]]);
  expect(told.onSettings).toBeUndefined();
  await act(async () => { w.say({ talk: "talk_1", session: "s_1", phase: "over", why: "Add a key.", setUp: true }); await settle(2); });
  w.told.at(-1)!.onSettings!();
  w.told.at(-1)!.onAway!();
  await act(() => settle(2));
  expect(bridgeCalls("open").map((c) => c.args[0])).toEqual([{ kind: "settings", section: "moss/voice#settings", item: "talk" }]);
  expect(w.calls.at(-1)).toEqual(["talkAway", { talk: "talk_1" }]);
  await act(async () => { w.say({ talk: "talk_1", session: "s_1", phase: "over", gone: true }); await settle(2); });
  expect(w.told.at(-1)).toBeUndefined();
});

test("no button where the box gives it no talk", () => {
  world({ none: true });
  expect(screen.queryByRole("button")).toBeNull();
});

test("a press that switches the microphone off while the host half is away is done once it is back; a later press, or another talk, takes its place", async () => {
  const ON = { talk: "talk_1", session: "s_1", phase: "listening" }, off = ["talkMicrophone", { talk: "talk_1", on: false }];
  for (const then of ["back", "pressed again", "another"]) {
    const o: Parameters<typeof world>[0] = { open: TALK, now: ON, away: true }, w = world(o);
    await act(() => settle(4));
    await act(async () => { w.told.at(-1)!.onMicrophone!(false); await settle(2); });
    expect(w.calls).toEqual([off]);
    delete o.away;
    if (then === "pressed again") await act(async () => { w.told.at(-1)!.onMicrophone!(true); await settle(2); });
    await act(async () => { w.say(then === "another" ? { ...ON, talk: "talk_2" } : ON); await settle(2); });
    await act(async () => { w.say(then === "another" ? { ...ON, talk: "talk_2" } : { ...ON, muted: then === "back" }); await settle(2); });
    expect([then, w.calls.length, w.calls.at(-1)]).toEqual([then, then === "another" ? 1 : 2, then === "pressed again" ? ["talkMicrophone", { talk: "talk_1", on: true }] : off]);
    cleanup();
  }
});

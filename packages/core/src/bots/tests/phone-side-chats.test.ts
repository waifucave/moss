// A side chat (`SessionView.sideOf`) on a paired phone: an app that says it shows them is told of them, reads one and writes in it with
// the calls it has for any session; an app that doesn't say so is told of none. Throwaway homes only.
import { afterEach, expect, test } from "bun:test";
import { MOSS_EVENTS, SESSIONS_METHODS as M, SIDE_CHATS_FEATURE, type Caller, type MethodSpec } from "@waifucave/moss-protocol";
import type { z } from "zod";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import { sendCoreEvent } from "../../ipc/core-events";
import type { MossConn } from "../../ipc/moss";
import { composerOffersMethods } from "../../sessions/composer-offers";
import { sessionsMethods, type MethodContext } from "../rpc";
import { boot, removeTemps, tempDir } from "./fixtures";

afterEach(removeTemps);

const PHONE = "phone00000000000000";
const thePhone: Caller = { kind: "user", client: "ios", device: PHONE };
const shows = { features: [SIDE_CHATS_FEATURE] };

async function setup() {
  const home = tempDir();
  const clock = new FakeClock();
  const b = await boot({ home, clock, plugins: [] });
  b.host.open({ id: "c_one", kind: "coding", computer: "Studio", title: "The table", root: "home/Studio/table" }, new FakeSessionDriver());
  const driver = new FakeSessionDriver();
  b.host.duplicate("c_one", "c_side", "Which wood", { side: true });
  b.host.reopenStopped("c_side", driver);
  const methods = sessionsMethods({ home, computer: "Studio", bots: b.bots, host: b.host, clock, localDevice: "studio0000000000000", phoneMay: (d) => d === PHONE });
  const call = async <S extends MethodSpec>(spec: S, params: unknown, ctx: Partial<MethodContext> = {}): Promise<z.output<S["result"]>> =>
    spec.result.parse(await methods[spec.name]!(params, { caller: thePhone, ...ctx })) as z.output<S["result"]>;
  return { b, call, driver };
}

test("a phone app that shows side chats lists one with the session it belongs to, one that doesn't lists none", async () => {
  const { b, call } = await setup();
  const listed = async (ctx: Partial<MethodContext>) => (await call(M.sessionList, {}, ctx)).sessions.map((s) => [s.id, s.sideOf]);
  expect((await listed(shows)).filter(([, of]) => of !== undefined)).toEqual([["c_side", "c_one"]]);
  expect((await listed({})).map(([id]) => id)).toEqual((await listed(shows)).map(([id]) => id).filter((id) => id !== "c_side"));
  await b.shutdown();
});

test("a phone app that shows side chats hears of one's changes, one that doesn't hears none", () => {
  const got: number[] = [];
  const conn = (id: number, features: string[]) => ({ connId: id, role: "remote", caller: thePhone, features, areas: new Set(["sessions"]), follows: new Map(), notify: () => void got.push(id) }) as unknown as MossConn;
  const base = (MOSS_EVENTS.get("session_changed")!.fixture as { session: Record<string, unknown> }).session;
  sendCoreEvent({ connections: () => [conn(1, [SIDE_CHATS_FEATURE]), conn(2, [])] }, { type: "session_changed", ts: 5, session: { ...base, id: "c_side", kind: "coding", sideOf: "c_one" } });
  expect(got).toEqual([1]);
});

test("a phone reads a side chat, follows it and writes in it as in any session", async () => {
  const { b, call } = await setup();
  const heard: string[] = [];
  await call(M.sessionAttach, { id: "c_side" }, { stream: { send: (e) => void heard.push((e as { type: string }).type), follows: new Map() } });
  await call(M.sessionSend, { id: "c_side", message: { text: "Why oak?", clientMessageId: crypto.randomUUID() } });
  await flush();
  const said = (await call(M.sessionHistory, { id: "c_side", limit: 20 })).events;
  expect(JSON.stringify(said)).toContain("Why oak?");
  expect(heard).toContain("user_message");
  // Nothing of it is in the session it stands beside.
  expect(JSON.stringify((await call(M.sessionHistory, { id: "c_one", limit: 20 })).events)).not.toContain("Why oak?");
  await b.shutdown();
});

test("a side chat's composer offers no mode: it only reads", async () => {
  const { b } = await setup();
  const offers = composerOffersMethods({
    view: (id: string) => b.host.get(id), heldHere: () => true, filesOpen: false, phoneMay: () => true, commands: () => [], botModel: () => undefined,
    models: async () => ({ models: [], options: [{ id: "mode", name: "Mode", current: "plan", values: [{ value: "plan" }, { value: "agent" }] }] }),
  } as unknown as Parameters<typeof composerOffersMethods>[0]);
  const modes = async (id: string) => ((await offers[M.sessionComposerOffers.name]!({ id }, { caller: thePhone })) as { modes?: unknown[] }).modes?.length ?? 0;
  expect([await modes("c_one"), await modes("c_side")]).toEqual([2, 0]);
  await b.shutdown();
});

// `session.setIcon`: the person picks a session's icon (a short name), the same on every device. The icon sits in a store beside
// the settings (sessions/session-icons.ts), and every SessionView the engine gives a client carries it: session.list, session.get
// and each `session_changed`. Rows are ordinary: "X is refused", "Y works". Throwaway homes only.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { ERR, MOSS_ERR, MOSS_EVENTS, SESSIONS_METHODS as M, allowedMethods, type Caller, type MethodSpec } from "@waifucave/moss-protocol";
import type { z } from "zod";
import type { Unsubscribe } from "../../contracts/common";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import { deleteSession } from "../../deletion/session-rpc";
import { sendCoreEvent } from "../../ipc/core-events";
import type { MossConn } from "../../ipc/moss";
import { SessionIcons, sessionIconsPath } from "../../sessions/session-icons";
import type { WireEvent } from "../../sessions/wire";
import { DurableSessionHost } from "../../sessions/durable-host";
import { MethodError, sessionsMethods, type MethodContext } from "../rpc";
import type { BotServiceEvent as BotEvent } from "../service";
import { ALPHA_FOLDER, boot, pluginFromFolder, removeTemps, tempDir } from "./fixtures";

afterEach(removeTemps);

const thePhone: Caller = { kind: "user", client: "ios", device: "phone00000000000000" };
const theApp: Caller = { kind: "user", client: "app" };
const aBot: Caller = { kind: "session", sessionId: "b_alpha", sessionKind: "bot", bot: "alpha" };
const aPlugin: Caller = { kind: "plugin", pluginId: "weather" };

async function setup() {
  const home = tempDir();
  const clock = new FakeClock();
  const b = await boot({ home, clock, plugins: (await pluginFromFolder(ALPHA_FOLDER, { bundled: true })).inputs });
  b.host.open({ id: "c_one", kind: "coding", computer: "Studio", title: "One" }, new FakeSessionDriver());
  await flush();
  const methods = sessionsMethods({ home, computer: "Studio", bots: b.bots, host: b.host, clock, localDevice: "studio0000000000000" });
  const call = async <S extends MethodSpec>(spec: S, params: unknown, caller: Caller = theApp, ctx: Partial<MethodContext> = {}): Promise<z.output<S["result"]>> =>
    spec.result.parse(await methods[spec.name]!(params, { caller, ...ctx })) as z.output<S["result"]>;
  const fails = async (spec: MethodSpec, params: unknown, caller: Caller = theApp): Promise<MethodError> => {
    const err = await methods[spec.name]!(params, { caller }).then(() => undefined, (e: unknown) => e);
    expect(err).toBeInstanceOf(MethodError);
    return err as MethodError;
  };
  const events: BotEvent[] = [];
  const off = b.bots.onEvent((e) => void events.push(e));
  const iconOf = async (id: string, caller: Caller = thePhone) => (await call(M.sessionGet, { id }, caller)).session.icon;
  return { home, clock, b, call, fails, events, off, iconOf };
}

test("a phone organizes code sessions, the app sees the changes and can restore them", async () => {
  const s = await setup();
  const id = "c_one";
  for (const edit of [{ title: "  Plans  " }, { pinned: true }, { archived: true }]) {
    await s.call(M.sessionOrganize, { id, edit }, thePhone);
  }
  const expected = { id, title: "Plans", pinned: true, archived: true };
  expect(s.events.at(-1)).toMatchObject({ type: "session_changed", session: expected });
  expect((await s.call(M.sessionGet, { id })).session).toMatchObject(expected);
  for (const edit of [{ archived: false }, { pinned: false }]) await s.call(M.sessionOrganize, { id, edit });
  expect((await s.call(M.sessionGet, { id }, thePhone)).session).toMatchObject({ pinned: false, archived: false });
  for (const caller of [aBot, aPlugin]) await s.fails(M.sessionOrganize, { id, edit: { pinned: true } }, caller);
  await s.fails(M.sessionOrganize, { id: "b_alpha", edit: { archived: true } }, thePhone);
  await s.fails(M.sessionOrganize, { id, edit: { title: "   " } }, thePhone);
  s.off();
});

test("the app and a phone put a code session under another one, and at the top level again; both see it", async () => {
  const s = await setup();
  s.b.host.open({ id: "c_two", kind: "coding", computer: "Studio", title: "Two" }, new FakeSessionDriver());
  await flush();
  for (const caller of [theApp, thePhone]) for (const under of ["c_two", null]) {
    await s.call(M.sessionOrganize, { id: "c_one", edit: { under } }, caller);
    for (const reader of [theApp, thePhone]) expect((await s.call(M.sessionList, {}, reader)).sessions.find((v) => v.id === "c_one")).toMatchObject({ under });
    expect(s.events.at(-1)).toMatchObject({ type: "session_changed", session: { id: "c_one", under } });
  }
  s.off();
});

describe("session.setIcon", () => {
  test("a phone sets an icon: session.list and session.get show it, and session_changed carries it; null clears it", async () => {
    const s = await setup();
    expect(await s.iconOf("c_one")).toBeUndefined();
    expect(await s.call(M.sessionSetIcon, { id: "c_one", icon: "rocket" }, thePhone)).toEqual({ ok: true });
    expect(await s.iconOf("c_one")).toBe("rocket");
    const listed = (await s.call(M.sessionList, {}, thePhone)).sessions;
    expect(listed.find((v) => v.id === "c_one")?.icon).toBe("rocket");
    expect(listed.find((v) => v.id === "b_alpha")?.icon).toBeUndefined();
    const changed = s.events.filter((e) => e.type === "session_changed" && e.session.id === "c_one");
    expect(changed.at(-1)).toMatchObject({ type: "session_changed", session: { id: "c_one", icon: "rocket" } });
    // A bot's own conversation takes one too.
    await s.call(M.sessionSetIcon, { id: "b_alpha", icon: "star-2" }, thePhone);
    expect(await s.iconOf("b_alpha")).toBe("star-2");
    // Null clears it, and the change is heard.
    s.events.length = 0;
    await s.call(M.sessionSetIcon, { id: "c_one", icon: null }, thePhone);
    expect(await s.iconOf("c_one")).toBeUndefined();
    expect((s.events.filter((e) => e.type === "session_changed" && e.session.id === "c_one").at(-1) as { session: { icon?: string } }).session.icon).toBeUndefined();
    // The same value again is no change and no event.
    s.events.length = 0;
    await s.call(M.sessionSetIcon, { id: "c_one", icon: null }, thePhone);
    expect(s.events).toEqual([]);
    s.off();
    await s.b.shutdown();
  });

  test("an icon that doesn't match the pattern is refused; so is an unknown session", async () => {
    const s = await setup();
    for (const bad of ["", "Rocket", "1rocket", "-x", "has space", "a".repeat(33), "ro_cket", "🚀"]) {
      expect([bad, (await s.fails(M.sessionSetIcon, { id: "c_one", icon: bad }, thePhone)).code]).toEqual([bad, ERR.INVALID_PARAMS]);
    }
    expect((await s.fails(M.sessionSetIcon, { id: "c_one", icon: 5 }, thePhone)).code).toBe(ERR.INVALID_PARAMS);
    expect((await s.fails(M.sessionSetIcon, { id: "c_one" }, thePhone)).code).toBe(ERR.INVALID_PARAMS);
    expect(await s.call(M.sessionSetIcon, { id: "c_one", icon: "a".repeat(32) }, thePhone)).toEqual({ ok: true });
    expect((await s.fails(M.sessionSetIcon, { id: "c_nobody", icon: "rocket" }, thePhone)).code).toBe(ERR.NOT_FOUND);
    s.off();
    await s.b.shutdown();
  });

  test("a bot or a plugin is refused; the person's phone, app and terminal are the ones with the call", async () => {
    const s = await setup();
    expect((await s.fails(M.sessionSetIcon, { id: "c_one", icon: "rocket" }, aBot)).code).toBe(MOSS_ERR.NOT_THE_USER);
    expect((await s.fails(M.sessionSetIcon, { id: "c_one", icon: "rocket" }, aPlugin)).code).toBe(MOSS_ERR.NOT_THE_USER);
    expect(await s.iconOf("c_one")).toBeUndefined();
    expect(M.sessionSetIcon.userOnly).toBe(true);
    expect([...M.sessionSetIcon.roles]).toEqual(["app", "cli", "remote"]);
    expect(allowedMethods("remote").has("session.setIcon")).toBe(true);
    for (const role of ["layer", "plugin-host", "bridge", "web", "peer"] as const) expect([role, allowedMethods(role).has("session.setIcon")]).toEqual([role, false]);
    s.off();
    await s.b.shutdown();
  });

  test("the icon is kept in the settings folder and is there after a restart", async () => {
    const s = await setup();
    await s.call(M.sessionSetIcon, { id: "c_one", icon: "rocket" }, thePhone);
    expect(new SessionIcons(sessionIconsPath(s.home)).get("c_one")).toBe("rocket");
    s.off();
    await s.b.shutdown();
    const again = new DurableSessionHost({ home: s.home, clock: s.clock });
    expect(again.icons.get("c_one")).toBe("rocket");
  });

  test("a session_changed with an icon reaches an app connection and a remote connection, whole", () => {
    const got = { app: [] as unknown[], remote: [] as unknown[] };
    const conn = (role: "app" | "remote", id: number): MossConn => ({
      connId: id, role, caller: role === "app" ? theApp : thePhone, features: [], clientName: role, areas: new Set(["sessions"]), follows: new Map(),
      send: () => "x", notify: (_m: string, params: unknown) => void got[role].push(params),
    }) as unknown as MossConn;
    const base = (MOSS_EVENTS.get("session_changed")!.fixture as { session: Record<string, unknown> }).session;
    const sent = sendCoreEvent({ connections: () => [conn("app", 1), conn("remote", 2)] }, { type: "session_changed", ts: 5, session: { ...base, id: "c_one", kind: "coding", icon: "rocket" } });
    expect(sent).toBe(2);
    for (const role of ["app", "remote"] as const) expect([role, (got[role][0] as { session: { icon?: string } }).session.icon]).toEqual([role, "rocket"]);
    // A side chat's reaches the app alone.
    expect(sendCoreEvent({ connections: () => [conn("app", 1), conn("remote", 2)] }, { type: "session_changed", ts: 6, session: { ...base, id: "agent_side", kind: "coding", sideOf: "c_one" } })).toBe(1);
    expect([got.app.length, got.remote.length]).toEqual([2, 1]);
  });

  test("deleting a session clears its icon, so the other environments drop it too", async () => {
    const s = await setup();
    await s.call(M.sessionSetIcon, { id: "c_one", icon: "rocket" }, thePhone);
    const cleared: string[] = [];
    s.b.host.icons.watch((id) => void cleared.push(id));
    // The card is for the person's own `session.delete` door; `deleteSession` is what runs once they said yes.
    await deleteSession({ home: s.home, host: s.b.host, openCard: (async () => { throw new Error("no card is asked here"); }) as never }, "c_one");
    expect(s.b.host.get("c_one")).toBeUndefined();
    expect(s.b.host.icons.get("c_one")).toBeUndefined();
    expect(cleared).toEqual(["c_one"]);
    s.off();
    await s.b.shutdown();
  });

  test("a session the other environment runs, copied here, takes an icon here and keeps showing its own environment's", async () => {
    const s = await setup();
    const desk = await boot({ home: tempDir(), clock: s.clock, computer: "Desk", plugins: [] });
    desk.host.open({ id: "c_desk1", kind: "coding", computer: "Desk", title: "Desk project" }, new FakeSessionDriver());
    s.b.host.ingest(desk.host.get("c_desk1")!, desk.host.history("c_desk1"), { from: "devdesk0000000000000", late: false });
    // An icon in the copied view itself is never believed: the store is the one place an icon comes from.
    s.b.host.ingest({ ...desk.host.get("c_desk1")!, icon: "skull" }, [], { from: "devdesk0000000000000", late: false });
    expect(await s.iconOf("c_desk1")).toBeUndefined();
    await s.call(M.sessionSetIcon, { id: "c_desk1", icon: "rocket" }, thePhone);
    expect(await s.iconOf("c_desk1")).toBe("rocket");
    expect((await s.call(M.sessionGet, { id: "c_desk1" })).session.computer).toBe("Desk");
    await desk.shutdown();
    s.off();
    await s.b.shutdown();
  });

  test("a session another environment runs: an attach here receives that environment's next record live (the copy takes it as the sync brings it)", async () => {
    const s = await setup();
    const desk = await boot({ home: tempDir(), clock: s.clock, computer: "Desk", plugins: [] });
    const driver = new FakeSessionDriver();
    desk.host.open({ id: "c_desk2", kind: "coding", computer: "Desk", title: "Desk two" }, driver);
    await flush();
    s.b.host.ingest(desk.host.get("c_desk2")!, desk.host.history("c_desk2"), { from: "devdesk0000000000000", late: false });
    await flush();
    const got: WireEvent[] = [];
    const stream = { send: (e: WireEvent) => got.push(e), follows: new Map<string, Unsubscribe>() };
    await s.call(M.sessionAttach, { id: "c_desk2" }, thePhone, { stream });
    const seen = s.b.host.length("c_desk2");
    desk.host.recordCore("c_desk2", { type: "assistant_message", text: "from the desk" });
    s.b.host.ingest(desk.host.get("c_desk2")!, desk.host.history("c_desk2").filter((r) => r.seq >= seen), { from: "devdesk0000000000000", late: false });
    await flush();
    expect(got.some((e) => e.type === "assistant_message" && (e as unknown as { text?: string }).text === "from the desk")).toBe(true);
    await desk.shutdown();
    s.off();
    await s.b.shutdown();
  });
});

describe("the icon store", () => {
  test("a file that can't be read is never taken for 'no icons': it can't be listed or written over, and a view just has none", () => {
    const dir = tempDir();
    const path = sessionIconsPath(dir);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "{ torn");
    const store = new SessionIcons(path);
    expect(store.get("c_one")).toBeUndefined();
    expect(() => store.list()).toThrow();
    expect(() => store.read("c_one")).toThrow();
    expect(() => store.set("c_one", "rocket")).toThrow();
  });

  test("a missing file holds none; names and ids that don't fit are left out of what is read", () => {
    const dir = tempDir();
    const path = sessionIconsPath(dir);
    const store = new SessionIcons(path);
    expect(store.list()).toEqual([]);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ c_ok: "rocket", c_bad: "No Good", "bad id": "rocket" }));
    const again = new SessionIcons(path);
    expect(again.list()).toEqual(["c_ok"]);
  });
});

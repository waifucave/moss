// `session.setLevel`: the person picks a coding session's own approval level (its view's `level`). A bot and its side
// threads keep their computer's level; `automatic` asks for a confirmation; a non-user caller is refused. The manager's side (when a
// level applies) is in agents/tests/session-level.test.ts. Rows are ordinary: "X is refused", "Y works". Throwaway homes only.
import { afterEach, describe, expect, test } from "bun:test";
import { ERR, MOSS_ERR, SESSIONS_METHODS as M, SessionView, allowedMethods, type Caller, type Level, type MethodSpec } from "@waifucave/moss-protocol";
import type { z } from "zod";
import { FakeClock } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import { DurableSessionHost } from "../../sessions/durable-host";
import { MethodError, sessionsMethods, type MethodContext } from "../rpc";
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
  b.host.open({ id: "c_one", kind: "coding", computer: "Studio", title: "One", level: "ask" }, new FakeSessionDriver());
  b.host.open({ id: "a_bots", kind: "agent", bot: "alpha", computer: "Studio", title: "A bot's agent" }, new FakeSessionDriver());
  b.host.open({ id: "c_old", kind: "coding", computer: "Studio", title: "Saved before the field" }, new FakeSessionDriver());
  // The manager's door, as a scripted fake: it records the level in the session's record, as `AgentManager.setLevel` does, and says when.
  const told: [string, Level | null][] = [];
  let environment: Level | undefined = "ask-risky";
  let applies: "now" | "at-turn-end" = "now";
  const methods = sessionsMethods({
    home, computer: "Studio", bots: b.bots, host: b.host, clock, localDevice: "studio0000000000000",
    setAgentLevel: async (id, level) => {
      told.push([id, level]);
      b.host.update(id, { level });
      return applies;
    },
    followedLevel: () => environment,
  });
  const call = async <S extends MethodSpec>(spec: S, params: unknown, caller: Caller = theApp, ctx: Partial<MethodContext> = {}): Promise<z.output<S["result"]>> =>
    spec.result.parse(await methods[spec.name]!(params, { caller, ...ctx })) as z.output<S["result"]>;
  const fails = async (spec: MethodSpec, params: unknown, caller: Caller = theApp): Promise<MethodError> => {
    const err = await methods[spec.name]!(params, { caller }).then(() => undefined, (e: unknown) => e);
    expect(err).toBeInstanceOf(MethodError);
    return err as MethodError;
  };
  const levelOf = async (id: string) => (await call(M.sessionGet, { id }, thePhone)).session.level;
  return { home, clock, b, call, fails, told, levelOf, environmentIs: (l: Level | undefined) => void (environment = l), says: (a: "now" | "at-turn-end") => void (applies = a) };
}

describe("session.setLevel", () => {
  test("from the app: ask to accept-edits is written, session.get and session.list show it, and the manager is told", async () => {
    const s = await setup();
    expect(await s.levelOf("c_one")).toBe("ask");
    expect(await s.call(M.sessionSetLevel, { id: "c_one", level: "accept-edits" })).toEqual({ ok: true, applies: "now" });
    expect(s.told).toEqual([["c_one", "accept-edits"]]);
    expect(await s.levelOf("c_one")).toBe("accept-edits");
    const listed = (await s.call(M.sessionList, {}, thePhone)).sessions.find((v) => v.id === "c_one");
    expect(listed?.level).toBe("accept-edits");
    await s.b.shutdown();
  });

  test("a side chat keeps its own: choosing another is refused, and a phone's list has no side chat", async () => {
    const s = await setup();
    s.b.host.duplicate("c_one", "agent_side", undefined, { side: true });
    expect((await s.fails(M.sessionSetLevel, { id: "agent_side", level: "ask" })).message).toContain("A side chat only reads");
    expect(s.told).toEqual([]);
    const ids = async (who: Caller) => (await s.call(M.sessionList, { kinds: ["coding"] }, who)).sessions.map((v) => v.id).sort();
    expect([await ids(theApp), await ids(thePhone)]).toEqual([["agent_side", "c_old", "c_one"], ["c_old", "c_one"]]);
    await s.b.shutdown();
  });

  test("it says when the level applies, as the manager gave it", async () => {
    const s = await setup();
    s.says("at-turn-end");
    expect(await s.call(M.sessionSetLevel, { id: "c_one", level: "automatic", confirmed: true }, thePhone)).toEqual({ ok: true, applies: "at-turn-end" });
    await s.b.shutdown();
  });

  test("from a phone: automatic without confirmed is refused and nothing is written; with confirmed: true it goes through", async () => {
    const s = await setup();
    const refused = await s.fails(M.sessionSetLevel, { id: "c_one", level: "automatic" }, thePhone);
    expect(refused.message).toContain("confirmation");
    expect(s.told).toEqual([]);
    expect(await s.levelOf("c_one")).toBe("ask");
    expect(await s.call(M.sessionSetLevel, { id: "c_one", level: "automatic", confirmed: true }, thePhone)).toEqual({ ok: true, applies: "now" });
    expect(await s.levelOf("c_one")).toBe("automatic");
    await s.b.shutdown();
  });

  test("from a phone: every other level needs no confirmation", async () => {
    const s = await setup();
    for (const level of ["read-only", "ask", "ask-risky", "accept-edits"] as const) {
      expect(await s.call(M.sessionSetLevel, { id: "c_one", level }, thePhone)).toEqual({ ok: true, applies: "now" });
      expect(await s.levelOf("c_one")).toBe(level);
    }
    await s.b.shutdown();
  });

  test("null takes the session's own level away, from the app and the phone: its view has none, and it follows its environment", async () => {
    const s = await setup();
    for (const caller of [theApp, thePhone]) {
      await s.call(M.sessionSetLevel, { id: "c_one", level: "read-only" }, caller);
      expect(await s.call(M.sessionSetLevel, { id: "c_one", level: null }, caller)).toEqual({ ok: true, applies: "now" });
      expect(await s.levelOf("c_one")).toBeUndefined();
    }
    await s.b.shutdown();
  });

  test("following an environment at fully automatic, or one whose level isn't known here, needs the confirmation as fully automatic does", async () => {
    const s = await setup();
    for (const level of ["automatic", undefined] as const) {
      s.environmentIs(level);
      expect((await s.fails(M.sessionSetLevel, { id: "c_one", level: null }, thePhone)).message).toContain("confirmation");
      expect(await s.levelOf("c_one")).toBe("ask");
    }
    expect(await s.call(M.sessionSetLevel, { id: "c_one", level: null, confirmed: true }, thePhone)).toEqual({ ok: true, applies: "now" });
    expect(await s.levelOf("c_one")).toBeUndefined();
    await s.b.shutdown();
  });

  test("a bot's conversation is refused with a plain line and nothing is written", async () => {
    const s = await setup();
    const err = await s.fails(M.sessionSetLevel, { id: s.b.bots.mainSession("alpha"), level: "ask" }, thePhone);
    expect(err.message).toContain("environment's level");
    expect(s.told).toEqual([]);
    await s.b.shutdown();
  });

  test("a bot's background agent is refused as a bot is, and has no level in its view", async () => {
    const s = await setup();
    const err = await s.fails(M.sessionSetLevel, { id: "a_bots", level: "ask" }, thePhone);
    expect(err.message).toContain("environment's level");
    expect(s.told).toEqual([]);
    expect(await s.levelOf("a_bots")).toBeUndefined();
    await s.b.shutdown();
  });

  test("an unknown id is not found; a level that is not one of the five is refused at the door", async () => {
    const s = await setup();
    expect((await s.fails(M.sessionSetLevel, { id: "c_nobody", level: "ask" })).code).toBe(ERR.NOT_FOUND);
    expect((await s.fails(M.sessionSetLevel, { id: "c_one", level: "bypass" })).code).toBe(ERR.INVALID_PARAMS);
    expect(s.told).toEqual([]);
    await s.b.shutdown();
  });

  test("a bot, a plugin or another session is refused (userOnly); the app, terminal and phone have the call", async () => {
    const s = await setup();
    expect((await s.fails(M.sessionSetLevel, { id: "c_one", level: "ask" }, aBot)).code).toBe(MOSS_ERR.NOT_THE_USER);
    expect((await s.fails(M.sessionSetLevel, { id: "c_one", level: "ask" }, aPlugin)).code).toBe(MOSS_ERR.NOT_THE_USER);
    expect(s.told).toEqual([]);
    expect(M.sessionSetLevel.userOnly).toBe(true);
    expect([...M.sessionSetLevel.roles]).toEqual(["app", "cli", "remote"]);
    expect(allowedMethods("remote").has("session.setLevel")).toBe(true);
    for (const role of ["layer", "plugin-host", "bridge", "web", "peer"] as const) expect([role, allowedMethods(role).has("session.setLevel")]).toEqual([role, false]);
    await s.b.shutdown();
  });

  test("a saved session with no level has none in its view; an older client's parse ignores the field, and a value this release doesn't know still parses", async () => {
    const s = await setup();
    expect(await s.levelOf("c_old")).toBeUndefined();
    const { session } = await s.call(M.sessionGet, { id: "c_one" }, thePhone);
    const { level: _level, ...older } = session;
    expect(SessionView.safeParse(older).success).toBe(true);
    expect(SessionView.safeParse({ ...session, level: "a-later-level" }).success).toBe(true);
    await s.b.shutdown();
  });

  test("the level is kept with the session's record and is there after a restart", async () => {
    const s = await setup();
    await s.call(M.sessionSetLevel, { id: "c_one", level: "read-only" }, thePhone);
    await s.b.shutdown();
    const again = new DurableSessionHost({ home: s.home, clock: s.clock });
    expect(again.get("c_one")?.level).toBe("read-only");
    expect(again.get("c_old")?.level).toBeUndefined();
  });
});

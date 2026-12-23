// What the person set of one coding session on this environment: read later, keep awake, plugins turned off (`setOwn`).
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionView } from "@waifucave/moss-protocol";
import { FakeClock } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import type { SessionDriver, TurnControl } from "../../contracts/session-host";
import { DurableSessionHost } from "../durable-host";
import { markUnread } from "../unread";

let home: string | undefined;
afterEach(() => { if (home !== undefined) rmSync(home, { recursive: true, force: true }); home = undefined; });

test("the marks of a session show in its view, last a restart, and go again; a bot's conversation takes none", () => {
  home = mkdtempSync(join(tmpdir(), "moss-marks-"));
  const open = () => new DurableSessionHost({ home: home!, clock: new FakeClock(), computer: "Studio" } as never);
  let host = open();
  host.open({ id: "s_code", kind: "coding", computer: "Studio" }, new FakeSessionDriver());
  host.open({ id: "s_bot", kind: "bot", bot: "pip", computer: "Studio" }, new FakeSessionDriver());
  const seen: SessionView[] = [];
  host.watch((v) => { seen.push(v); });
  host.organize("s_code", { unread: true });
  host.setOwn("s_code", { awake: true });
  host.setOwn("s_code", { plugin: { id: "weather", on: false } });
  host.setOwn("s_code", { awake: true }); // as it is: nothing is told
  expect(seen).toHaveLength(3);
  host = open();
  expect([host.get("s_code"), host.pluginsOff("s_code")]).toEqual([expect.objectContaining({ unread: true, awake: true }), ["weather"]]);
  host.setOwn("s_code", { unread: false });
  host.setOwn("s_code", { awake: false, plugin: { id: "weather", on: true } });
  const v = host.get("s_code")!;
  expect([v.unread, v.awake, host.pluginsOff("s_code")]).toEqual([undefined, undefined, []]);
  expect(() => host.setOwn("s_bot", { awake: true })).toThrow("Choose a coding session");
});

test("a session is unread once its turn ended, and read again when the person writes in it; a member another session started never is", async () => {
  home = mkdtempSync(join(tmpdir(), "moss-marks-"));
  const host = new DurableSessionHost({ home, clock: new FakeClock(), computer: "Studio" } as never);
  const stop = markUnread(host);
  const seen: boolean[] = [];
  host.watch((v) => { if (v.id === "s_code" && (v.unread === true) !== (seen.at(-1) ?? false)) seen.push(v.unread === true); });
  const driver = () => ({ canFold: false, turn: async () => ({ reason: "end_turn", text: "done" }), interrupt: async () => undefined, release: async () => undefined }) as never;
  host.open({ id: "s_code", kind: "coding", computer: "Studio" }, driver());
  host.open({ id: "s_member", kind: "coding", computer: "Studio", startedBy: { kind: "session", session: "s_code" } } as never, driver());
  const say = async (id: string, m: string) => { await host.sendUser(id, { text: "go", device: "d", clientMessageId: m, sentAt: 1 }); for (let i = 0; i < 50 && host.get(id)?.status !== "idle"; i++) await Bun.sleep(5); };
  await say("s_code", "m1"); await say("s_code", "m2");
  expect([seen, host.get("s_code")?.unread]).toEqual([[true, false, true], true]);
  await say("s_member", "m3");
  expect(host.get("s_member")?.unread).toBeUndefined();
  stop();
});

test("a running turn's view says how many tokens its model has written, and a finished one nothing", async () => {
  home = mkdtempSync(join(tmpdir(), "moss-marks-"));
  const host = new DurableSessionHost({ home, clock: new FakeClock(), computer: "Studio" } as never);
  const seen: (number | undefined)[] = [];
  host.watch((v) => { if (v.turnTokens !== seen.at(-1)) seen.push(v.turnTokens); });
  const driver: SessionDriver = {
    canFold: false,
    turn: async (_input: unknown, ctl: TurnControl) => { for (const n of [0, 40, 40, 75]) ctl.written?.(n); return { reason: "end_turn", text: "done" }; },
    interrupt: async () => undefined, release: async () => undefined,
  } as never;
  host.open({ id: "s_code", kind: "coding", computer: "Studio" }, driver);
  await host.sendUser("s_code", { text: "go", device: "d", clientMessageId: "m1", sentAt: 1 });
  for (let i = 0; i < 50 && host.get("s_code")?.status !== "idle"; i++) await Bun.sleep(5);
  expect([seen, host.get("s_code")?.turnTokens]).toEqual([[40, 75, undefined], undefined]);
  expect(JSON.stringify(host.history("s_code"))).not.toContain("75");
});

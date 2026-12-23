// What the person set of one coding session on this environment: read later, keep awake, plugins turned off (`setOwn`).
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionView } from "@waifucave/moss-protocol";
import { FakeClock } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import { DurableSessionHost } from "../durable-host";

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
  host.organize("s_code", { unread: false });
  host.setOwn("s_code", { awake: false, plugin: { id: "weather", on: true } });
  const v = host.get("s_code")!;
  expect([v.unread, v.awake, host.pluginsOff("s_code")]).toEqual([undefined, undefined, []]);
  expect(() => host.setOwn("s_bot", { awake: true })).toThrow("Choose a coding session");
});

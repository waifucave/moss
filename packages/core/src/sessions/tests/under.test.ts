// Where the person puts a session in their list: under another one, or at the top level (`organize`, `SessionView.under`).
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { standsUnder } from "@waifucave/moss-protocol";
import { FakeClock } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import { DurableSessionHost } from "../durable-host";

let home: string | undefined;
afterEach(() => { if (home !== undefined) rmSync(home, { recursive: true, force: true }); home = undefined; });

const open = () => new DurableSessionHost({ home: home!, clock: new FakeClock(), computer: "Studio" } as never);
const code = (host: DurableSessionHost, id: string, more: object = {}) => host.open({ id, kind: "coding", computer: "Studio", ...more }, new FakeSessionDriver());

test("a session stands where the person put it, over a restart, and one an agent started comes to the top level and stays its agent's", () => {
  home = mkdtempSync(join(tmpdir(), "moss-under-"));
  let host = open();
  code(host, "s_lead"); code(host, "s_own");
  code(host, "s_begun", { startedBy: { kind: "session", session: "s_lead" }, reports: true });
  const places = () => ["s_own", "s_begun"].map((id) => standsUnder(host.get(id)));
  expect(places()).toEqual([undefined, "s_lead"]);
  host.organize("s_own", { pinned: true });
  host.organize("s_own", { under: "s_lead" });
  host.organize("s_begun", { under: null });
  host = open();
  expect([places(), host.get("s_own")!.pinned, host.get("s_begun")!.startedBy]).toEqual([["s_lead", undefined], false, { kind: "session", session: "s_lead" }]);
  host.organize("s_begun", { under: "s_own" });
  expect(places()).toEqual(["s_lead", "s_own"]);
  // A branch of it begins where it came from.
  host.duplicate("s_own", "s_branch", "Branch", { upTo: 0 });
  expect(host.get("s_branch")!.under).toBeUndefined();
});

test("none stands under itself, under one below it, or under what isn't a session of the same list", () => {
  home = mkdtempSync(join(tmpdir(), "moss-under-"));
  const host = open();
  code(host, "s_a"); code(host, "s_b"); code(host, "s_c", { startedBy: { kind: "session", session: "s_b" } });
  host.duplicate("s_a", "s_side", undefined, { upTo: 0, side: true }); code(host, "s_team", { project: { id: "s_team", name: "Shop" } }); code(host, "s_chat", { chat: {} });
  host.open({ id: "s_bot", kind: "bot", bot: "pip", computer: "Studio" }, new FakeSessionDriver());
  host.organize("s_b", { under: "s_a" });
  const said = (id: string, under: string) => { try { host.organize(id, { under }); return "put there"; } catch (e) { return (e as Error).message; } };
  expect(["s_a", "s_b", "s_c", "s_gone", "s_side", "s_team", "s_chat", "s_bot"].map((under) => said("s_a", under))).toEqual([
    "It can't stand under itself", "That one stands under it", "That one stands under it", "No such session",
    ...Array.from({ length: 4 }, () => "It can't stand under that one"),
  ]);
  expect(host.get("s_a")!.under).toBeUndefined();
  // Out of the way first, then the other way round.
  host.organize("s_b", { under: null });
  expect(said("s_a", "s_c")).toBe("put there");
});

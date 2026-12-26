// What MOSS Code's window is told of a downloaded update (src/main/update-row.ts).
import { expect, test } from "bun:test";
import type { UpdateStand } from "@waifucave/moss-app-release/updater";
import { UpdateRow, updateView } from "../src/main/update-row";

const waits = (...busy: string[]) => updateView({ kind: "waiting", busy });

test("what it waits for is told as counts of agents and bots, else as whose turn it is; never a name", () => {
  expect(updateView({ kind: "ready" })).toEqual({ state: "ready" });
  expect(waits("agent-turns:1", "agents:2", "bot-turns:1", "approvals:1")).toEqual({ state: "waiting", agents: 3, bots: 1 });
  expect(waits("approvals:2")).toEqual({ state: "waiting", agents: 0, bots: 0, for: "answer" });
  expect(waits("bot-questions:1", "unsaved:1")).toEqual({ state: "waiting", agents: 0, bots: 0, for: "answer" });
  expect(waits("unsaved:1")).toEqual({ state: "waiting", agents: 0, bots: 0, for: "unsaved" });
  expect(waits()).toEqual({ state: "waiting", agents: 0, bots: 0, for: "engine" });
  // Work a newer engine names in a way this app doesn't know is work.
  expect(waits("renders:?")).toEqual({ state: "waiting", agents: 1, bots: 0 });
});

test("only a plugin that read it is told of a change", () => {
  let stand: UpdateStand = { kind: "none" };
  const told: string[] = [];
  const row = new UpdateRow({ stand: () => stand, press: async () => { stand = { kind: "installing" }; }, tell: (id) => told.push(id) });
  row.changed();
  expect([told, row.read("moss/sidebar")]).toEqual([[], { state: "none" }]);
  stand = { kind: "ready" };
  row.changed();
  row.read("moss/sidebar");
  expect(row.press()).toEqual({ state: "installing" });
  expect(told).toEqual(["moss/sidebar"]);
});

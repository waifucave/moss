// What the windows hear of the environments: each one that comes, goes or changes, as `computer.list` shows it, and one that leaves the tree.
import { expect, test } from "bun:test";
import { MOSS_EVENTS } from "@waifucave/moss-protocol";
import { CoreComputerRegistry } from "../registry";
import { computersEvents } from "../rpc";

test("an environment that goes off, comes back or leaves is told, each time as the list has it then", () => {
  const registry = new CoreComputerRegistry({ clock: { now: () => 1 }, self: { name: "Studio", device: "d1sk7t0p3a5b7c9d1e3f5a7b9c1d3e5f" } });
  registry.add({ name: "Laptop", device: "d2sk7t0p3a5b7c9d1e3f5a7b9c1d3e5f" });
  const told: { type: string; computer?: { name: string; state: string }; name?: string }[] = [];
  const stop = computersEvents(registry, (e) => { expect(() => MOSS_EVENTS.get(e.type)!.schema.parse(e)).not.toThrow(); told.push(e as never); }, () => 1);
  registry.setOnline("Laptop", false);
  registry.setOnline("Laptop", true);
  registry.remove("Laptop");
  expect(told.map((e) => [e.type, e.computer?.name ?? e.name, e.computer?.state])).toEqual([
    ["computer_changed", "Laptop", "offline"], ["computer_changed", "Laptop", "online"], ["computer_removed", "Laptop", undefined],
  ]);
  stop();
  registry.updateSelf({ hasDisplay: false });
  expect(told).toHaveLength(3);
});

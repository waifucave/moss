import { describe, expect, test } from "bun:test";
import { keptOf, landing, moved, orderOf, room, SECTIONS, settled } from "../client/order";

describe("the order of the overview's sections", () => {
  test("nothing kept, or something that isn't an order, is the order they stand in by themselves", () => {
    for (const kept of [undefined, null, "", 7, {}, " , ,,"]) expect(orderOf(kept)).toEqual([...SECTIONS]);
    expect(keptOf(SECTIONS)).toBeUndefined();
  });

  test("what is kept reads back as it was; a name twice counts once, and what is no name is left out", () => {
    const order = ["tasks", "changes", "environment", "agents", "connectors", "outputs", "pins"];
    expect(orderOf(keptOf(order))).toEqual(order);
    expect(orderOf("tasks,changes, tasks,<b>,environment,agents,connectors,outputs,pins")).toEqual(order);
  });

  test("a section it doesn't name stands after its own neighbour, and one of a newer MOSS keeps its place", () => {
    expect(orderOf("tasks,environment,connectors,outputs,changes")).toEqual(["tasks", "environment", "agents", "connectors", "outputs", "changes", "pins"]);
    const newer = "notes,tasks,environment,agents,connectors,outputs,changes,pins";
    expect(keptOf(orderOf(newer))).toBe(newer);
  });

  test("a section goes to a place among those in sight; the others keep their neighbours", () => {
    const shown = ["environment", "outputs", "changes", "tasks"];
    expect(moved(SECTIONS, shown, "tasks", 0)).toEqual(["tasks", "environment", "agents", "connectors", "outputs", "changes", "pins"]);
    expect(moved(SECTIONS, shown, "environment", 1)).toEqual(["agents", "connectors", "outputs", "environment", "changes", "pins", "tasks"]);
    expect(moved(SECTIONS, shown, "environment", 9)).toEqual(["agents", "connectors", "outputs", "changes", "pins", "tasks", "environment"]);
    expect(moved(SECTIONS, shown, "changes", 2)).toEqual([...SECTIONS]);
    expect(moved(SECTIONS, shown, "pins", 0)).toEqual([...SECTIONS]);
  });

  test("a dragged one passes a neighbour at its middle, whatever their heights, and the others make room", () => {
    const slots = [{ top: 0, height: 300 }, { top: 300, height: 60 }, { top: 360, height: 200 }];
    expect([20, 31, 159, 161].map((dy) => landing(slots, 0, dy))).toEqual([0, 1, 1, 2]);
    expect([-20, -31, -209, -211].map((dy) => landing(slots, 2, dy))).toEqual([2, 1, 1, 0]);
    expect([0, 1, 2].map((i) => room(i, 0, 1, 300))).toEqual([0, -300, 0]);
    expect([settled(slots, 0, 2), settled(slots, 2, 0), settled(slots, 1, 1)]).toEqual([260, -360, 0]);
  });
});

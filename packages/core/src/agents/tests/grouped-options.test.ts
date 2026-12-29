// An agent that puts its models or its modes in groups, as ACP lets it: every one is offered, and the level's mode is set.
import { afterEach, expect, test } from "bun:test";
import { oddWorld, type OddWorld } from "./odd-agent";

let odd: OddWorld | undefined;
afterEach(async () => { await odd?.close(); odd = undefined; });

test("models and modes in groups are offered as those in one list, with their names, and the level puts it into its mode", async () => {
  const o = (odd = await oddWorld(`
const now = { model: "a/one", mode: "default" };
const one = (value, name) => ({ value, name });
const cfg = () => [
  { id: "model", name: "Model", category: "model", type: "select", currentValue: now.model, options: [{ group: "a", name: "Maker A", options: [one("a/one", "One"), one("a/two", "Two")] }, { group: "b", name: "Maker B", options: [one("b/three", "Three")] }] },
  { id: "mode", name: "Mode", category: "mode", type: "select", currentValue: now.mode, options: [{ group: "all", name: "All", options: [one("default", "Default"), one("yolo", "Yolo")] }] },
];
on["session/new"] = () => ({ sessionId: "s1", configOptions: cfg() });
on["session/set_config_option"] = (p) => { now[p.configId] = p.value; return { configOptions: cfg() }; };`,
    { level: "automatic", model: "b/three", backend: { levelModes: { modes: { ask: ["default"], automatic: ["yolo"] } } } }));
  await o.send("one");
  await o.ended(1);
  const s = o.world.manager.sessionOptions(o.id)!;
  expect(s.options!.map((x) => [x.id, x.currentValue, x.values])).toEqual([["model", "b/three", ["a/one", "a/two", "b/three"]], ["mode", "yolo", ["default", "yolo"]]]);
  expect([...s.session!.optionLabels!().get("model")!.values]).toEqual([["a/one", "One"], ["a/two", "Two"], ["b/three", "Three"]]);
});

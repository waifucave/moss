// A model or an effort another maker's agent doesn't take (its maker took it away, an older version is installed): the person is told what helps,
// their next choice works, and MOSS and the agent never say two different models.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { WELL_BEHAVED_QUIRKS } from "../../contracts/fakes/agent-backend";
import { CHOOSE_ANOTHER } from "../../projector/failure-words";
import { oddWorld, type OddWorld } from "./odd-agent";

setDefaultTimeout(60_000);
let odd: OddWorld | undefined;
afterEach(async () => { await odd?.close(); odd = undefined; });

const LISTS = `
const now = { model: "one", effort: "low" }, has = { model: ["one", "two"], effort: ["low"] };
const cfg = () => ["model", "effort"].map((id) => ({ id, name: id, category: id === "model" ? "model" : "thought_level", type: "select", currentValue: now[id], options: has[id].map((value) => ({ value, name: value })) }));
on["session/new"] = () => ({ sessionId: "s1", configOptions: cfg() });
on["session/set_config_option"] = (p) => {
  if (!has[p.configId].includes(p.value)) throw Object.assign(new Error("Invalid params"), { code: -32602 });
  now[p.configId] = p.value;
  return { configOptions: cfg() };
};
on["session/prompt"] = () => { say("on " + now.model); return { stopReason: "end_turn" }; };`;
const QUIRKS = { config: { ...WELL_BEHAVED_QUIRKS.config, modelOption: "model", effortOption: "effort" } };

test("a model that is gone: the turn says to choose another, and one that is there is answered", async () => {
  const o = (odd = await oddWorld(LISTS, { model: "gone", odd: QUIRKS }));
  await o.send("hello");
  await o.ended(1);
  expect(o.events().filter((e) => e.type === "agent_error")).toEqual([{ type: "agent_error", code: "bad_request", message: CHOOSE_ANOTHER, detail: expect.stringContaining("Invalid params") }]);
  await o.world.manager.setModel(o.id, "two");
  await o.send("and now?");
  await o.ended(2);
  expect(o.ends()[1]).toMatchObject({ reason: "end_turn", text: "on two" });
});

test("an effort the agent reports is set at the start and later, where its plugin names no option for it (Claude Code, DeepSeek)", async () => {
  const o = (odd = await oddWorld(LISTS.replace('["low"]', '["low", "high"]'), { model: "two", effort: "high", odd: { config: { ...QUIRKS.config, effortOption: null } } }));
  await o.send("hello");
  await o.ended(1);
  expect(o.ends()[0]).toMatchObject({ reason: "end_turn", text: "on two" });
  await o.world.manager.setModel(o.id, "one", "low");
  expect(o.asked("session/set_config_option").map((p) => [p["configId"], p["value"]])).toEqual([["model", "two"], ["effort", "high"], ["model", "one"], ["effort", "low"]]);
});

test("a model with an effort it doesn't have is refused whole: the agent stays on the model it had", async () => {
  const o = (odd = await oddWorld(LISTS, { odd: QUIRKS }));
  await o.send("hello");
  await o.ended(1);
  expect(await o.world.manager.setModel(o.id, "two", "high").then(() => "set", () => "refused")).toBe("refused");
  await o.send("and now?");
  await o.ended(2);
  expect(o.said()).toEqual(["on one", "on one"]);
  await o.world.manager.setModel(o.id, "two", "low");
  await o.send("and then?");
  await o.ended(3);
  expect(o.said().at(-1)).toBe("on two");
});

test("an agent that lists its models apart from its options (Gemini CLI): they are offered, and one is set at the start, later and after a restart", async () => {
  const o = (odd = await oddWorld(`
const models = () => ({ models: { currentModelId: "auto", availableModels: [{ modelId: "auto", name: "Auto" }, { modelId: "pro", name: "Pro" }] } });
on["session/new"] = () => ({ sessionId: "s1", ...models() });
on["session/load"] = models;
on["session/set_model"] = () => ({});`, { model: "pro" }));
  await o.send("hello");
  await o.ended(1);
  expect(o.ends()[0]).toMatchObject({ reason: "end_turn" });
  const s = o.world.manager.sessionOptions(o.id)!;
  expect(s.options).toEqual([{ id: "model", category: "model", currentValue: "pro", values: ["auto", "pro"] }]);
  expect([...s.session!.optionLabels!().get("model")!.values]).toEqual([["auto", "Auto"], ["pro", "Pro"]]);
  await o.world.manager.setModel(o.id, "auto");
  expect(await o.world.manager.setModel(o.id, "gone").then(() => "set", () => "refused")).toBe("refused");
  process.kill(o.pids()[0]!, "SIGKILL");
  await Bun.sleep(100);
  await o.send("and now?");
  await o.ended(2);
  expect(o.asked("session/set_model").map((p) => p["modelId"])).toEqual(["pro", "auto", "auto"]);
  expect(o.asked("session/set_config_option")).toEqual([]);
});

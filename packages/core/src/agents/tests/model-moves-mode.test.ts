// A model that lacks the permission mode the agent is in: the agent goes into another by itself (Claude Code's adapter leaves `auto` for
// `acceptEdits`), and MOSS puts it back into one of the session's level at once, in a running turn too.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { WELL_BEHAVED_QUIRKS } from "../../contracts/fakes/agent-backend";
import { waitFor } from "./world";
import { oddWorld, type OddWorld } from "./odd-agent";

setDefaultTimeout(60_000);
let odd: OddWorld | undefined;
afterEach(async () => { await odd?.close(); odd = undefined; });

const AGENT = `
const now = { model: "big", mode: "default" }, has = { model: ["big", "small"], mode: ["default", "auto", "acceptEdits"] };
const cfg = () => ["model", "mode"].map((id) => ({ id, name: id, category: id, type: "select", currentValue: now[id], options: has[id].map((value) => ({ value, name: value })) }));
on["session/new"] = () => ({ sessionId: "s1", configOptions: cfg() });
on["session/set_config_option"] = (p) => {
  now[p.configId] = p.value;
  if (now.model === "small" && now.mode === "auto") now.mode = "acceptEdits";
  note({ mode: now.mode });
  return { configOptions: cfg() };
};
let end;
on["session/cancel"] = () => end?.({ stopReason: "cancelled" });
on["session/prompt"] = () => { say("working"); if (!first("long")) return { stopReason: "end_turn" }; return new Promise((r) => { end = r; setTimeout(() => r({ stopReason: "end_turn" }), 1500); }); };`;
const WORLD = {
  odd: { config: { ...WELL_BEHAVED_QUIRKS.config, modelOption: "model" } },
  backend: { levelModes: { modes: { ask: ["default"], "ask-risky": ["auto", "default"], "accept-edits": ["acceptEdits", "default"] } } },
};

for (const when of ["while it works", "between two turns"]) {
  test(`another model, chosen ${when}, leaves the agent in a mode of the session's level`, async () => {
    const o = (odd = await oddWorld(AGENT, { level: "ask-risky", ...WORLD }));
    await o.send("one");
    await waitFor(() => o.said()[0], "its first words");
    if (when === "between two turns") await o.ended(1);
    expect(o.noted("mode")).toEqual(["auto"]);
    await o.world.manager.setModel(o.id, "small");
    expect(o.noted("mode").at(-1)).toBe("default");
    await o.ended(1);
    expect(o.ends()[0]).toMatchObject({ reason: "end_turn" });
  });
}

test("at a level that allows it, the mode the agent went into stays", async () => {
  const o = (odd = await oddWorld(AGENT, { level: "accept-edits", ...WORLD }));
  await o.send("one");
  await o.ended(1);
  await o.world.manager.setModel(o.id, "small");
  expect(o.noted("mode")).toEqual(["acceptEdits", "acceptEdits"]);
});

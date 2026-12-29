import { expect, test } from "bun:test";
import { phoneSpeakers, simulatorOffer, planSender } from "../src/plugin-host/offers";
import type { PluginRecord, RegisteredPoint } from "../src/contracts/plugin-registry";

function plugin(id: string, ui: object[], granted: string[] = []): PluginRecord {
  return { id, enabled: true, state: "running", manifest: { contributes: { ui } }, granted } as unknown as PluginRecord;
}

test("the active declarer of usage sources sends the plan alarm", () => {
  const point = (name: string, active = true) => ({ name, active, declaredBy: { pluginId: "meter" } }) as RegisteredPoint;
  expect(planSender([point("usage.sources")])).toBe("meter");
  expect(planSender([point("other"), point("usage.sources", false)])).toBeUndefined();
});

test("a voice conversation action with the phone's grants can take a call", () => {
  const grants = ["user.send", "microphone", "audio"];
  const ui = [{ spot: "composer.action", key: "conversation" }];
  expect(phoneSpeakers([plugin("speaker", ui, grants), plugin("other", [], grants), plugin("quiet", ui, ["user.send"])]))
    .toEqual(["speaker"]);
});

test("the simulator panel supplies its own handler names and an ordinary preview supplies none", () => {
  const simulator = { status: "devices", open: "show", input: "tap", close: "end" };
  const viewer = plugin("viewer", [{ spot: "panel", key: "devices", simulator }]);
  const other = plugin("other", [{ spot: "panel", key: "preview" }]);
  expect(simulatorOffer([other])).toBeUndefined();
  expect(simulatorOffer([viewer, other])).toEqual({ pluginId: "viewer", handlers: simulator });
  expect(simulatorOffer([viewer, { ...viewer, id: "another" }])).toBeUndefined();
  expect(simulatorOffer([{ ...viewer, enabled: false }])).toBeUndefined();
});

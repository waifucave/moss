import { NotifyService } from "../src/notify/service";
import { commandListMethods, oneAtATimeViews } from "../src/commands/views";
import { expect, test } from "bun:test";
import { phoneSpeakers, simulatorOffer, planSender } from "../src/plugin-host/offers";
import type { PluginRecord, RegisteredPoint, PluginRegistry } from "../src/contracts/plugin-registry";

function plugin(id: string, ui: object[], granted: string[] = []): PluginRecord {
  return { id, enabled: true, state: "running", manifest: { contributes: { ui } }, granted } as unknown as PluginRecord;
}

function registryOf(records: PluginRecord[]) {
  return {
    get: (id: string) => records.find(r => r.id === id),
    entries: (point: string) => point !== "ui" ? [] : records.flatMap(r =>
      (r.manifest?.contributes?.ui ?? []).map((value, i) => ({ point, value, entryId: value.id, ref: "ui/" + i, pluginId: r.id, state: "active" }))),
  } as unknown as PluginRegistry;
}

test("the active declarer of usage sources sends the plan alarm", () => {
  const point = (name: string, active = true) => ({ name, active, declaredBy: { pluginId: "meter" } }) as RegisteredPoint;
  expect(planSender([point("usage.sources")])).toBe("meter");
  expect(planSender([point("other"), point("usage.sources", false)])).toBeUndefined();
});

test("a voice conversation action with the phone's grants can take a call", () => {
  const grants = ["user.send", "microphone", "audio"];
  const ui = [{ spot: "composer.action", key: "conversation" }];
  expect(phoneSpeakers(registryOf([plugin("speaker", ui, grants), plugin("other", [], grants), plugin("quiet", ui, ["user.send"])])))
    .toEqual(["speaker"]);
});

test("the simulator panel supplies its own handler names and an ordinary preview supplies none", () => {
  const simulator = { status: "devices", open: "show", input: "tap", close: "end" };
  const viewer = plugin("viewer", [{ spot: "panel", key: "devices", simulator }]);
  const other = plugin("other", [{ spot: "panel", key: "preview" }]);
  expect(simulatorOffer(registryOf([other]))).toBeUndefined();
  expect(simulatorOffer(registryOf([viewer, other]))).toEqual({ pluginId: "viewer", handlers: simulator });
  const bundled = { ...viewer, id: "shipped", source: "bundled" as const };
  expect(simulatorOffer(registryOf([viewer, bundled]))?.pluginId).toBe("shipped");
  expect(simulatorOffer(registryOf([{ ...viewer, enabled: false }]))).toBeUndefined();
});

test("Settings chooses each competing provider and restores the bundled default when the choice is off", async () => {
  const simulator = { status: "list", open: "show", input: "tap", close: "end" };
  const ui = [{ spot: "panel", id: "view", simulator }, { spot: "composer.action", key: "conversation", id: "speak" }];
  const records = ["other", "shipped"].map(id => ({
    ...plugin(id, ui, ["audio", "microphone", "user.send"]), source: id === "shipped" ? "bundled" as const : "local" as const,
    name: id,
  }));
  const choices = new Map<string, { pluginId: string; entryId: string }>();
  const registry = {
    points: () => [], get: (id: string) => records.find(r => r.id === id),
    entries: (point: string) => records.flatMap(r => (point === "ui" ? ui : point === "notifiers" ? [{ id: "desktop", handler: "send" }] : [])
      .map(value => ({ point, value, entryId: value.id, pluginId: r.id, state: "active" as const, ref: point + "/" + value.id }))),
    chosen: (name: string) => choices.get(name),
    choose: (name: string, ref?: { pluginId: string; entryId: string }) => { if (ref) choices.set(name, ref); },
  };
  const api = registry as unknown as PluginRegistry;
  const pick = commandListMethods(api)["point.active.set"]!;
  for (const point of ["desktop.notifier", "phone.simulator", "phone.voice"]) {
    const current = () => oneAtATimeViews(api).find(p => p.point === point);
    expect(current()?.active?.pluginId).toBe("shipped");
    const { pluginId, entryId } = current()!.fillers.find(f => f.pluginId === "other")!;
    await pick({ point, entry: { pluginId, entryId } }, { caller: { kind: "user", client: "app" } });
    expect(current()?.active?.pluginId).toBe("other");
    if (point === "phone.voice") expect(phoneSpeakers(api)[0]).toBe("other");
    if (point === "phone.simulator") expect(simulatorOffer(api)?.pluginId).toBe("other");
    if (point === "desktop.notifier") {
      const sent: string[] = [];
      const service = new NotifyService({
        home: import.meta.dir, computer: "Studio", clock: { now: () => 1 }, registry: api,
        host: () => ({ invoke: async <R,>(req: { pluginId: string }) => { sent.push(req.pluginId); return undefined as R; } }),
      });
      service.core({ kind: "message", bot: "alpha" });
      expect(sent).toEqual(["other"]);
      service.close();
    }
    records[0]!.enabled = false;
    expect(current()?.active?.pluginId).toBe("shipped");
    records[0]!.enabled = true;
  }
});

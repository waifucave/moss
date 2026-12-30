import { expect, test } from "bun:test";
import { moveNotificationSettings, notifierOf } from "../src/main/notification-settings";
import { desktopNotifier } from "@waifucave/moss-plugin-sdk";

test("the desktop notifier owns the switches, never an unrelated or disabled plugin", async () => {
  const rows = [{ id: "mail", enabled: true, labels: ["Notifier"] }, { id: "banner", enabled: true, labels: ["Notifier"] }];
  const read = async (id: string) => ({ contributes: { notifiers: [{ id: id === "banner" ? "desktop" : "mail" }] } });
  expect(await desktopNotifier(rows, read)).toBe("banner");
  const pair = [rows[1]!, { id: "shipped", enabled: true, source: "bundled", labels: ["Notifier"] }];
  expect(await desktopNotifier(pair, () => read("banner"))).toBe("shipped");
  expect(await desktopNotifier(pair, () => read("banner"), "banner")).toBe("banner");
  expect(await desktopNotifier([{ ...rows[1]!, enabled: false }, rows[0]!], read)).toBeUndefined();
});

test("saved notification choices move once, defaults stay unset and a failed transfer can resume", async () => {
  const old = new Map<string, unknown>([["notifications.needsYou", false], ["notifications.agentDone", false], ["notifications.sounds", true], ["appearance.textSize", "large"]]);
  const current = new Map<string, unknown>([["sounds", false]]);
  let refuse = true;
  const client = {
    async request<T>(method: string, { id, key, value }: Record<string, unknown>): Promise<T> {
      const legacy = id === "moss/settings";
      if (method === "point.active.list") return { points: [] } as T;
      if (method === "plugin.list") return { plugins: [{ id: "banner", enabled: true, labels: ["Notifier"] }] } as T;
      if (method === "plugin.get") return { plugin: { manifest: { contributes: { notifiers: [{ id: "desktop" }] } } } } as T;
      if (!legacy) expect(id).toBe("banner");
      const store = legacy ? old : current;
      if (method === "plugin.settings.get") {
        const keys = ["needsYou", "agentDone", "sounds"].map((k) => legacy ? "notifications." + k : k);
        return { settings: keys.map((k) => ({ key: k, set: store.has(k), value: store.get(k) ?? true })) } as T;
      }
      if (refuse && key === "agentDone") throw new Error("disconnected");
      if (value === null) store.delete(String(key));
      else store.set(String(key), value);
      return { applied: true } as T;
    },
  };
  await expect(moveNotificationSettings(client)).rejects.toThrow("disconnected");
  expect(current.get("needsYou")).toBe(false);
  expect(old.get("notifications.agentDone")).toBe(false);
  refuse = false;
  current.set("needsYou", true);
  await moveNotificationSettings(client);
  expect(Object.fromEntries(current)).toEqual({ needsYou: true, agentDone: false, sounds: false });
  expect(Object.fromEntries(old)).toEqual({ "appearance.textSize": "large" });
});

test("a delayed active notifier is resolved before any legacy lookup", async () => {
  const calls: string[] = [];
  const answer = Promise.withResolvers<unknown>();
  const pending = notifierOf({ async request<T>(method: string) {
    calls.push(method);
    return await answer.promise as T;
  } });
  expect(calls).toEqual(["point.active.list"]);
  answer.resolve({ points: [{ point: "desktop.notifier", active: { pluginId: "banner" } }] });
  expect(await pending).toBe("banner");
  expect(calls).toEqual(["point.active.list"]);
});

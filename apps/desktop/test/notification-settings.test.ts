import { expect, test } from "bun:test";
import { moveNotificationSettings } from "../src/main/notification-settings";

test("saved notification choices move once, defaults stay unset and a failed transfer can resume", async () => {
  const old = new Map<string, unknown>([["notifications.needsYou", false], ["notifications.agentDone", false], ["notifications.sounds", true], ["appearance.textSize", "large"]]);
  const current = new Map<string, unknown>([["sounds", false]]);
  let refuse = true;
  const client = {
    async request<T>(method: string, { id, key, value }: Record<string, unknown>): Promise<T> {
      const legacy = id === "moss/settings";
      const store = legacy ? old : current;
      if (method === "plugin.settings.get") {
        const keys = ["needsYou", "agentDone", "routineFailed", "sounds"].map((k) => legacy ? "notifications." + k : k);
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

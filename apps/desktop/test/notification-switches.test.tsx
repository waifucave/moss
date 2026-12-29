// Exercise the two bundled plugins together, with the settings service and OS replaced.
import { afterAll, afterEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { fakeApi, fakeCore, pluginSummary, runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { SettingsEntry } from "../../../plugins/moss/plugins/settings/client/entry";
import { S } from "../../../plugins/moss/plugins/settings/client/strings";
import * as host from "../../../plugins/moss/plugins/notifications/host";
import { DEFAULT_PREFS } from "../../../plugins/moss/plugins/notifications/src/notifier";

GlobalRegistrator.register();
const { act, cleanup, fireEvent, render } = await import("@testing-library/react/pure");
afterEach(cleanup);
afterAll(async () => { await GlobalRegistrator.unregister(); });

async function mount() {
  const notices = fakeApi({ settings: { ...DEFAULT_PREFS } });
  const watchers = new Set<(key: string) => void>();
  notices.settings.watch = (key, listener) => {
    const changed = (field: string) => { if (key === null || key === field) listener(field); };
    watchers.add(changed);
    return () => { watchers.delete(changed); };
  };
  const core = fakeCore({
    "plugin.list": async () => ({ plugins: [pluginSummary("banner", "Banner", { labels: ["Notifier"], source: "local" })] }),
    "plugin.get": async () => ({ plugin: { manifest: { contributes: { notifiers: [{ id: "desktop" }] } } } }),
    "plugin.settings.get": async ({ id }) => {
      if (id !== "banner") throw new Error("unknown plugin");
      const settings = Array.from(notices.stored, ([key, value]) => ({ key, value }));
      return { settings };
    },
    "plugin.settings.set": async ({ id, key, value }) => {
      if (id !== "banner") throw new Error("unknown plugin");
      await notices.settings.set(key, value);
      for (const changed of watchers) changed(key);
      return { applied: true };
    },
  });
  const api = fakeApi();
  const runtime = runtimeWith({ api: () => api, core: () => core, spot: (name) => name === "settings.section" ? { shape: "list" } : undefined });
  const view = render(<TestLayer runtime={runtime}><SettingsEntry props={{ params: { section: "notifications" } }} /></TestLayer>);
  await act(() => settle());
  return { notices, api, view };
}

for (const [key, label, kind] of [
  ["needsYou", S.notifyNeedsYou, "question"],
  ["agentDone", S.notifyAgentDone, "agent-finished"],
  ["sounds", S.notifySounds, "message"],
] as const) {
  test(`Notifications: ${key} controls the notifier at startup and on each press`, async () => {
    const { notices, api, view } = await mount();
    const click = async () => {
      fireEvent.click(view.getByRole("switch", { name: label }));
      await act(() => settle());
    };
    await click();
    expect(notices.stored.get(key)).toBe(false);
    expect(api.stored.has(`notifications.${key}`)).toBe(false);
    const shown: boolean[] = [];
    const check = async (seq: number, on: boolean) => {
      shown.length = 0;
      await host.notifier.notify({ kind, seq, unseen: 1, at: seq, failed: true, sender: { pluginId: "moss", name: "MOSS", bundled: true } });
      expect(shown).toEqual(on ? [false] : key === "sounds" ? [true] : []);
    };
    try {
      await host.start({ settings: notices.settings, desktop: {
        show: async (notice) => { shown.push(notice.silent === true); return { shown: true }; },
        close: async () => {},
      } });
      await check(1, false);
      await click();
      await check(2, true);
      await click();
      await check(3, false);
    } finally {
      await host.stop();
    }
  });
}

import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, expect, test } from "bun:test";
import { MossEngine } from "../src/main/engine";
import { SealedFrames } from "../src/main/sealed";

GlobalRegistrator.register();
const { act, render, fireEvent } = await import("@testing-library/react");
const { SettingsPage } = await import("../src/window/settings/SettingsPage");
const { showLanguage, windowText } = await import("../src/window/window-text");
const { S } = await import("../../../plugins/moss/plugins/settings/client/strings");
afterAll(async () => { showLanguage("en-US"); await GlobalRegistrator.unregister(); });

test("MOSS chooses a language through the environment's settings and redraws its open page", async () => {
  const engine = new MossEngine(new SealedFrames("moss"));
  const writes: unknown[] = [];
  let language = "en-US";
  const api = {
    settings: async () => ({ account: { signedIn: false }, signIns: [], computers: [], devices: [] }),
    settingsCall: async (method: string, params: { value?: string }) => {
      if (method === "settings.list") return { ok: true, value: { computers: [{ computer: "Desk", self: true, entries: [{
        id: "ui.language", section: "appearance", title: "Language", kind: "choice", change: "yes", value: language,
        choices: ["en-US", "ja"].map(value => ({ value, title: value })),
      }] }] } };
      if (method === "settings.set") {
        writes.push(params);
        language = params.value!;
        engine.notification("core.event", { type: "ui_settings_changed", settings: { language } });
        return { ok: true, value: { applied: true } };
      }
      return { ok: true, value: { plugins: [], points: [] } };
    },
  };
  (window as unknown as { moss: unknown }).moss = new Proxy(api, { get: (t, key) => Reflect.get(t, key) ?? (() => Promise.resolve({ waiting: true })) });
  const page = () => <SettingsPage bots={[]} section="appearance" settingsRev={engine.view().settingsRev ?? 0} />;
  showLanguage(language);
  // Resolve the settings read inside act, in this test's own document.
  const container = document.body.appendChild(document.createElement("div"));
  const view = render(page(), { container });
  await act(async () => { await Promise.resolve(); });
  try {
    const change = view.getByRole("button", { name: "Change" });
    await act(async () => { fireEvent.click(change); });
    const pick = view.getByRole("radio", { name: /日本語/ });
    await act(async () => { fireEvent.click(pick); });
    expect(writes).toEqual([{ computer: "Desk", id: "ui.language", value: "ja" }]);
    showLanguage(engine.view().language);
    await act(async () => { view.rerender(page()); });
    expect(view.getByRole("button", { name: "変更" })).toBeDefined();
    expect(windowText("moss.bots.newBot")).toBe("新しいボット");
    expect(S.title).toBe("設定");
    showLanguage("ja-JP");
    expect(S.title).toBe("設定");
    showLanguage("en-US");
    expect(S.title).toBe("Settings");
  } finally { await act(async () => { view.unmount(); }); container.remove(); }
});

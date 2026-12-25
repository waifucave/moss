// Settings, Data & privacy, Library: what the kept files take and what is still being copied, in the phones' words.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, expect, test } from "bun:test";
import type { SettingsView } from "../src/shared/view";

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });
const { act, render } = await import("@testing-library/react");
const { createElement: h } = await import("react");
const { SettingsPage } = await import("../src/window/settings/SettingsPage");

test("the space on the environment that keeps them, and the files on their way there", async () => {
  const stub: Record<string, unknown> = {
    settings: async (): Promise<SettingsView> => ({ account: { signedIn: false }, signIns: [], computers: [], devices: [] }) as unknown as SettingsView,
    settingsCall: async (method: string) => (method === "library.space" ? { ok: true, value: { on: "Studio", bytes: 1_240_000_000, files: 12, waiting: [{ computer: "Laptop", files: 2, bytes: 5 }] } } : { ok: false }),
  };
  (window as unknown as { moss: unknown }).moss = new Proxy(stub, { get: (t, k: string) => (...a: unknown[]) => (typeof t[k] === "function" ? (t[k] as (...x: unknown[]) => unknown)(...a) : Promise.resolve({ waiting: true })) });
  const r = render(h(SettingsPage, { bots: [], section: "library" } as never));
  await act(async () => { await new Promise((ok) => setTimeout(ok, 30)); });
  expect(r.container.textContent).toContain("1.2 GB kept on Studio");
  expect(r.container.textContent).toContain("2 files are still being copied there.");
  r.unmount();
});

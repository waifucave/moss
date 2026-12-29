// MOSS's setup guide, under happy-dom: a sign-in in the browser that is only started, or ended without one, and the words of a provider's ways in.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, expect, test } from "bun:test";
import type { MossBridge, PairingRow, ProviderRow, SetupRow } from "../src/shared/view";

GlobalRegistrator.register();
const noop = new Proxy({}, { get: () => () => undefined });
(HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () => noop;
afterAll(async () => { await GlobalRegistrator.unregister(); });

const { act, cleanup, fireEvent, render } = await import("@testing-library/react");
const { createElement: h } = await import("react");
const { SetupGuide } = await import("../src/window/setup/SetupGuide");
const { showLanguage } = await import("../src/window/window-text");
afterEach(() => { cleanup(); showLanguage(undefined); });

const flush = async (): Promise<void> => { await act(async () => { await new Promise((r) => setTimeout(r, 20)); }); };

async function guide(first: string) {
  const at = { state: first, asked: 0 };
  const setup = (): SetupRow => ({ ready: false, missing: ["provider", "model"], providers: at.state === "signed-in" ? ["chat"] : [], dismissed: false }) as unknown as SetupRow;
  (window as unknown as { moss: Partial<MossBridge> }).moss = {
    setupProviders: async (): Promise<ProviderRow[]> => [
      { pluginId: "moss/model-chat", name: "Chat", providers: ["chat"], auth: [{ index: 0, method: "oauth-pkce", state: at.state }, { index: 1, method: "api-key", state: "signed-out" }] },
      { pluginId: "moss/model-keyed", name: "Keyed", providers: ["keyed"], auth: [{ index: 0, method: "api-key", state: "signed-out" }] },
    ],
    setup: async () => setup(),
    signIn: async () => { at.asked++; at.state = "refreshing"; return { state: "refreshing" }; },
  };
  const props = (rev: number) => ({ setup: setup(), rev, botName: "Juniper", onClose: () => {}, onDone: () => {} });
  const r = render(h(SetupGuide, props(0)));
  await flush();
  fireEvent.click(r.container.querySelector("[data-setup-provider='moss/model-chat'] .setup__provider-head")!);
  const row = () => r.container.querySelector("[data-setup-provider='moss/model-chat']")!;
  return {
    at, row, next: () => r.container.querySelector<HTMLButtonElement>("[data-setup=next]")!,
    says: () => row().querySelector("[data-method='oauth-pkce'] [role='status']")?.textContent,
    press: async () => { fireEvent.click(row().querySelector("[data-method='oauth-pkce'] .text-button--solid")!); await flush(); },
    /** The engine tells of a sign-in that changed. */
    told: async (state: string, rev: number) => { at.state = state; r.rerender(h(SetupGuide, props(rev))); await flush(); },
  };
}

test("a sign-in only started adds no provider: Next stays shut and the row says where it goes on; one that ended without a sign-in says so, and can be tried again", async () => {
  const g = await guide("signed-out");
  await g.press();
  expect(g.says()).toBe("Finish signing in in your browser.");
  expect(g.row().querySelector(".setup__provider-head .chip")).toBeNull();
  expect(g.next().disabled).toBe(true);
  // Closed in the browser, and its time ran out.
  await g.told("failed", 1);
  expect(g.says()).toBe("The sign-in wasn't finished. Try again.");
  await g.press();
  expect(g.at.asked).toBe(2);
  expect(g.says()).toBe("Finish signing in in your browser.");
  await g.told("signed-in", 2);
  expect(g.says()).toBeUndefined();
  expect(g.row().querySelector(".setup__provider-head .chip")?.textContent).toBe("Added");
  expect(g.next().disabled).toBe(false);
});

test("a sign-in tried again that ended before the row was read says that it wasn't finished, not that it goes on", async () => {
  const g = await guide("failed");
  (window as unknown as { moss: Partial<MossBridge> }).moss.signIn = async () => ({ state: "refreshing" });
  await g.press();
  expect(g.says()).toBe("Finish signing in in your browser.");
  await act(async () => { await new Promise((r) => setTimeout(r, 3_100)); });
  expect(g.says()).toBe("The sign-in wasn't finished. Try again.");
}, 10_000);

test("a pairing that stopped leaves the field for the next code, and Join joins again; one that ended elsewhere before says nothing here", async () => {
  let joins = 0;
  (window as unknown as { moss: Partial<MossBridge> }).moss = { pairJoin: async () => { joins++; return { ok: true }; }, pairCancel: async () => true };
  const props = (pairing?: PairingRow) => ({ setup: undefined, botName: "Juniper", initialStep: "join" as const, pairing, onClose: () => {}, onDone: () => {} });
  const r = render(h(SetupGuide, props({ ended: "The code expired." })));
  const field = () => r.container.querySelector<HTMLInputElement>("input[type=password]");
  const join = async () => { field()!.value = "fixture"; await act(async () => { fireEvent.click(r.container.querySelector("[data-setup=join]")!); }); };
  expect(r.container.textContent).not.toContain("Pairing stopped");
  await join();
  r.rerender(h(SetupGuide, props({ joining: true, checking: true })));
  expect(field()).toBeNull();
  r.rerender(h(SetupGuide, props({ ended: "The pairing didn't finish." })));
  expect(r.container.textContent).toContain("Pairing stopped. Try a new code.");
  await join();
  expect(joins).toBe(2);
});

test("in a Japanese window a provider's ways in and its Added are Japanese", async () => {
  showLanguage("ja");
  const g = await guide("signed-out");
  expect(g.row().querySelector("[data-setup-ways]")?.textContent).toBe("ログインまたはAPIキー");
  await g.told("signed-in", 1);
  expect(g.row().querySelector(".setup__provider-head .chip")?.textContent).toBe("追加済み");
});

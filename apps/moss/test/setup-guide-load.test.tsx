// The setup guide's own reads: the guide reads the providers and the setup together, and more than one such read can be in
// flight (a sign-in finishing elsewhere asks again). The newest read's answers are the ones drawn; an older read's late
// answer never writes over them, and a guide that is gone writes nothing.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, describe, expect, test } from "bun:test";
import type { MossBridge, ProviderRow, SetupRow } from "../src/shared/view";

GlobalRegistrator.register();
const noop = new Proxy({}, { get: () => () => undefined });
(HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () => noop;
afterAll(async () => { await GlobalRegistrator.unregister(); });

const { act, render } = await import("@testing-library/react");
const { createElement: h } = await import("react");
const { SetupGuide, reaskDelayMs } = await import("../src/window/setup/SetupGuide");

const provider = (id: string, signedIn: boolean): ProviderRow => ({ pluginId: id, name: id, providers: [id], auth: [{ index: 0, method: "api-key", state: signedIn ? "signed-in" : "signed-out" }] });
const setupOf = (providers: string[]): SetupRow => ({ ready: true, missing: [], providers, dismissed: false });
const flush = async (): Promise<void> => { await act(async () => { await new Promise((r) => setTimeout(r, 20)); }); };

/** A bridge whose reads wait to be answered: each call to `setupProviders` and `setup` is one slot, answered by hand. */
function held(): { calls: { rows: ((r: ProviderRow[]) => void)[]; setup: ((s: SetupRow) => void)[] } } {
  const calls = { rows: [] as ((r: ProviderRow[]) => void)[], setup: [] as ((s: SetupRow) => void)[] };
  (window as unknown as { moss: Partial<MossBridge> }).moss = {
    setupProviders: () => new Promise((res) => { calls.rows.push(res); }),
    setup: () => new Promise((res) => { calls.setup.push(res); }),
    sandbox: async () => ({ supported: false, kind: "unsupported" as const, say: "", working: false }),
    models: async () => ({ waiting: true }),
  };
  return { calls };
}
const counted = (r: { container: HTMLElement }): string | null => r.container.querySelector("[data-setup-ready]")?.getAttribute("data-setup-ready") ?? null;

describe("the guide's own reads: the newest request wins", () => {
  test("an older read's late answer does not write over the newer read's rows and setup", async () => {
    const { calls } = held();
    const r = render(h(SetupGuide, { setup: undefined, botName: "Juniper", onClose: () => {}, onDone: () => {} }));
    await flush();
    // Two reads started (the two effects at mount): the second is the newest.
    expect(calls.rows.length).toBe(2);
    expect(calls.setup.length).toBe(2);
    await act(async () => { calls.rows[1]!([provider("a", true), provider("b", true)]); calls.setup[1]!(setupOf(["a", "b"])); });
    await flush();
    expect(counted(r)).toBe("2");
    // The older read answers late, from before the second sign-in.
    await act(async () => { calls.rows[0]!([provider("a", true), provider("b", false)]); calls.setup[0]!(setupOf(["a"])); });
    await flush();
    expect(counted(r)).toBe("2");
    r.unmount();
  });

  test("a guide that is gone writes nothing when its reads answer", async () => {
    const { calls } = held();
    const errors: unknown[] = [];
    const keep = console.error;
    console.error = (...a: unknown[]) => { errors.push(a); };
    try {
      const r = render(h(SetupGuide, { setup: undefined, botName: "Juniper", onClose: () => {}, onDone: () => {} }));
      await flush();
      r.unmount();
      await act(async () => { for (const f of calls.rows) f([provider("a", true)]); for (const f of calls.setup) f(setupOf(["a"])); });
      await flush();
    } finally { console.error = keep; }
    expect(errors).toEqual([]);
  });
});

describe("the model step when the engine gives no answer now", () => {
  const model = { id: "a/one", title: "One", provider: "a", ready: true };
  const set = { ...setupOf(["a", "b"]), default: { model: model.id, source: "chosen" as const } };
  /** The guide at its model step, its models read as `answers` say, one after the other (the last one from then on). */
  const atModels = async (answers: (() => Promise<Awaited<ReturnType<MossBridge["models"]>>>)[]) => {
    let asked = 0;
    (window as unknown as { moss: Partial<MossBridge> }).moss = {
      setupProviders: async () => [provider("a", true), provider("b", true)],
      setup: async () => set,
      models: () => answers[Math.min(asked++, answers.length - 1)]!(),
    };
    const r = render(h(SetupGuide, { setup: set, botName: "Juniper", initialStep: "model", onClose: () => {}, onDone: () => {}, reaskMs: () => 60 }));
    await flush();
    return { r, asked: () => asked, chosen: () => r.container.querySelector("[data-setup-default]")?.getAttribute("data-setup-default") ?? null };
  };

  for (const [name, first] of [
    ["waiting", async () => ({ waiting: true as const })],
    ["failed", async () => { throw new Error("no answer"); }],
    ["empty", async () => []],
  ] as const) {
    test(`an answer that is ${name} is asked again, and the default model is then shown chosen`, async () => {
      const at = await atModels([first, async () => [model]]);
      expect(at.chosen()).toBeNull();
      if (name !== "empty") expect(at.r.container.textContent).not.toContain("None of your providers has a model");
      for (let i = 0; i < 40 && at.chosen() === null; i++) await flush();
      expect(at.chosen()).toBe(model.id);
      expect((at.r.container.querySelector("[data-setup=next]") as HTMLButtonElement).disabled).toBe(false);
      // Once they are there it asks no more.
      const settled = at.asked();
      await act(async () => { await new Promise((res) => setTimeout(res, 150)); });
      expect(at.asked()).toBe(settled);
      at.r.unmount();
    });
  }

  test("a recommendation is preselected in the guide and Skip never saves it", async () => {
    const setup = { ...setupOf(["a", "b"]), ready: false, recommended: { a: { model: "a/missing" }, b: { model: "b/two" } } };
    const writes: string[] = [];
    let skipped = false;
    (window as unknown as { moss: Partial<MossBridge> }).moss = {
      setup: async () => setup, models: async () => [model, { ...model, id: "b/two", title: "Two", provider: "b" }],
      setDefaultModel: async tag => { writes.push(tag); return { ok: true as const, setup }; },
      skipSetup: async () => { skipped = true; return true; },
    };
    const r = render(h(SetupGuide, { setup, botName: "Juniper", initialStep: "model", onClose: () => {}, onDone: () => {} }));
    await flush();
    expect(r.container.querySelector("[data-setup-default]")?.getAttribute("data-setup-default")).toBe("b/two");
    expect((r.container.querySelector("[data-setup=next]") as HTMLButtonElement).disabled).toBe(false);
    await act(async () => { (r.container.querySelector("[data-setup=skip]") as HTMLButtonElement).click(); });
    expect(skipped).toBe(true);
    expect(writes).toEqual([]);
    r.unmount();
  });

  test("a step that is left asks no more", async () => {
    const at = await atModels([async () => ({ waiting: true })]);
    at.r.unmount();
    const left = at.asked();
    await act(async () => { await new Promise((res) => setTimeout(res, 150)); });
    expect(at.asked()).toBe(left);
  });
});

describe("a guide opened while the engine's plugins are not served yet", () => {
  test("on a fresh home the guide's provider list arrives after the plugins open: the read that came back waiting is asked again", async () => {
    let asked = 0;
    (window as unknown as { moss: Partial<MossBridge> }).moss = {
      // The first read: the engine's start is still going. The next ones: the plugins are open.
      setupProviders: async () => (++asked === 1 || asked === 2 ? { waiting: true as const } : [provider("a", false)]),
      setup: async () => ({ ready: false, missing: ["provider", "model"], providers: [], dismissed: false }) as unknown as SetupRow,
      sandbox: async () => ({ supported: false, kind: "unsupported" as const, say: "", working: false }),
      models: async () => ({ waiting: true }),
    };
    const r = render(h(SetupGuide, { setup: undefined, botName: "Juniper", onClose: () => {}, onDone: () => {} }));
    await flush();
    // Both mount reads came back waiting: the guide says it is looking, not that none is installed.
    expect(counted(r)).toBeNull();
    expect(r.container.textContent).toContain("Looking for model providers");
    expect(r.container.textContent).not.toContain("No model provider is installed");
    await act(async () => { await new Promise((res) => setTimeout(res, 1200)); });
    await flush();
    expect(counted(r)).toBe("0");
    expect(r.container.textContent).toContain("a");
    r.unmount();
  });

  test("a provider list that stays waiting for 40 s still arrives in the guide: it is asked again every few seconds for as long as the guide is open", async () => {
    // The schedule: 1, 2, 4 s, then every 5 s: the 40th second is passed after 10 asks, and it never stops.
    const waits = Array.from({ length: 60 }, (_, i) => reaskDelayMs(i));
    expect(waits.slice(0, 5)).toEqual([1000, 2000, 4000, 5000, 5000]);
    expect(waits.every((w) => w <= 5000)).toBe(true);
    let total = 0;
    let asks = 0;
    while (total < 40_000) total += waits[asks++]!;
    expect(asks).toBeLessThanOrEqual(12);
    // The guide with that schedule's shape (1 ms steps): the engine answers waiting `asks + 3` times, then the rows.
    let asked = 0;
    (window as unknown as { moss: Partial<MossBridge> }).moss = {
      setupProviders: async () => (++asked <= asks + 3 ? { waiting: true as const } : [provider("a", false)]),
      setup: async () => ({ ready: false, missing: ["provider", "model"], providers: [], dismissed: false }) as unknown as SetupRow,
      sandbox: async () => ({ supported: false, kind: "unsupported" as const, say: "", working: false }),
      models: async () => ({ waiting: true }),
    };
    const r = render(h(SetupGuide, { setup: undefined, botName: "Juniper", onClose: () => {}, onDone: () => {}, reaskMs: () => 5 }));
    await flush();
    expect(counted(r)).toBeNull();
    // Each ask is one render of the guide: the waits are many short `act`s (one long one holds the renders back until it ends).
    for (let i = 0; i < 40 && counted(r) === null; i++) await flush();
    expect(asked).toBeGreaterThan(asks + 3);
    expect(counted(r)).toBe("0");
    // Once the rows are there it asks no more.
    const settled = asked;
    await act(async () => { await new Promise((res) => setTimeout(res, 100)); });
    expect(asked).toBe(settled);
    r.unmount();
  });
});

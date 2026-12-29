// What a person does by accident: a second press while the first is still on its way, and a read that fails under something
// they are in the middle of.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, expect, test } from "bun:test";
import type { MossBridge } from "../src/shared/view";

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });

const { act, cleanup, fireEvent, render } = await import("@testing-library/react");
const { createElement: h } = await import("react");
const { PluginsPage } = await import("../src/window/plugins/PluginsPage");
afterEach(cleanup);

const settle = async (ms = 30): Promise<void> => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };
const press = async (el: Element | null): Promise<void> => { await act(async () => { fireEvent.click(el!); }); };
/** A bridge of just these calls; every other one says the engine has nothing to say yet. */
function bridge(stub: Partial<MossBridge>): void {
  (window as unknown as { moss: unknown }).moss = new Proxy(stub, {
    get: (t, k: string) => (t as Record<string, unknown>)[k] ?? (k.startsWith("on") ? () => () => {} : () => Promise.resolve({ waiting: true })),
  });
}
/** A call that answers when the test says so. */
function held<T>(answer: T) {
  const calls: unknown[][] = [], go: (() => void)[] = [];
  const call = (...args: unknown[]): Promise<T> => { calls.push(args); return new Promise((res) => go.push(() => res(answer))); };
  return { call, calls, answer: async () => { await act(async () => { for (const f of go.splice(0)) f(); }); } };
}

test("a plugin's address added twice while it is read installs it once", async () => {
  const add = held({ ok: true as const });
  bridge({ plugins: async () => [], addPlugin: add.call as never });
  const r = render(h(PluginsPage, {}));
  await settle();
  const field = r.container.querySelector<HTMLInputElement>(".add__row input")!;
  await act(async () => { fireEvent.change(field, { target: { value: "npm:moss-tides" } }); });
  const button = () => [...r.container.querySelectorAll<HTMLButtonElement>(".add__row button")];
  await press(button()[0]!);
  await press(button()[0]!);
  await act(async () => { fireEvent.keyDown(field, { key: "Enter" }); });
  expect(add.calls).toEqual([[{ link: "npm:moss-tides" }]]);
  expect(button().map((b) => b.disabled)).toEqual([true, true, true]);
  await add.answer();
  expect(button().map((b) => b.disabled)).toEqual([true, false, false]);
});

test("the plugins are read again when something of them changed, such as the OK on their card", async () => {
  let on = false;
  bridge({ plugins: async () => [{ id: "tides", name: "Tides", enabled: on, tools: [] }] });
  const r = render(h(PluginsPage, { rev: 0 }));
  await settle();
  expect(r.container.querySelector("[data-plugin=tides] .chip--paused")).not.toBeNull();
  on = true;
  r.rerender(h(PluginsPage, { rev: 1 }));
  await settle();
  expect(r.container.querySelector("[data-plugin=tides] .chip--paused")).toBeNull();
});

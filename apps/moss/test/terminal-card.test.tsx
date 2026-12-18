// MOSS's Settings card "Use moss in the terminal": the engine's state and line, a press sends the other state once, a state it can't set has no
// switch, and nothing is drawn where the engine has no answer. Opening the card only reads.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, describe, expect, test } from "bun:test";
import type { CliPathRow, MossBridge } from "../src/shared/view";

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });

const { act, render } = await import("@testing-library/react");
const { createElement: h } = await import("react");
const { TerminalCard } = await import("../src/window/settings/TerminalCard");

const settle = async (ms = 20): Promise<void> => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };
const OFF: CliPathRow = { available: true, on: false, say: "New terminal windows see the change; windows already open don't." };

async function card(first: CliPathRow | { waiting: true }, afterSet?: CliPathRow | { waiting: true }) {
  const calls: (string | boolean)[] = [];
  (window as unknown as { moss: Partial<MossBridge> }).moss = {
    cliPath: async () => { calls.push("read"); return first; },
    setCliPath: async (on) => { calls.push(on); return afterSet ?? first; },
  };
  const r = render(h(TerminalCard));
  await settle();
  return { r, calls };
}

describe("MOSS's terminal card", () => {
  test("opening it only reads; a press sends the other state once and shows what the engine answered", async () => {
    const c = await card(OFF, { available: true, on: true, say: "On. New terminal windows find moss; windows already open don't." });
    expect(c.calls).toEqual(["read"]);
    expect(c.r.container.querySelector("h2")?.textContent).toBe("Use moss in the terminal");
    expect(c.r.container.querySelector("[data-terminal-say]")?.textContent).toBe(OFF.say);
    const sw = c.r.container.querySelector("[data-terminal-switch]") as HTMLInputElement;
    expect(sw.checked).toBe(false);
    await act(async () => { sw.click(); await new Promise((res) => setTimeout(res, 10)); });
    expect(c.calls).toEqual(["read", true]);
    expect((c.r.container.querySelector("[data-terminal-switch]") as HTMLInputElement).checked).toBe(true);
    expect(c.r.container.querySelector("[data-terminal]")?.getAttribute("data-terminal")).toBe("on");
    c.r.unmount();
  });

  test("a press the engine didn't take says so and keeps the state", async () => {
    const c = await card(OFF, { waiting: true });
    await act(async () => { (c.r.container.querySelector("[data-terminal-switch]") as HTMLInputElement).click(); await new Promise((res) => setTimeout(res, 10)); });
    expect(c.r.container.querySelector("[role=status]")?.textContent).toContain("didn't make the change");
    expect((c.r.container.querySelector("[data-terminal-switch]") as HTMLInputElement).checked).toBe(false);
    c.r.unmount();
  });

  test("a state it can't set shows the engine's line and no switch; an engine without the call draws nothing", async () => {
    const c = await card({ available: false, on: false, say: "Your shell (tcsh) isn't one MOSS adds a line for. Add /home/p/.moss/bin to its PATH yourself." });
    expect(c.r.container.querySelector("[data-terminal-say]")?.textContent).toContain("tcsh");
    expect(c.r.container.querySelector("[data-terminal-switch]")).toBeNull();
    c.r.unmount();
    const none = await card({ waiting: true });
    expect(none.r.container.querySelector("[data-terminal]")).toBeNull();
    none.r.unmount();
  });
});

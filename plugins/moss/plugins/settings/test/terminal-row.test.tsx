// The shared "Use moss in the terminal" row, through the host's own call (MOSS's window bridge or MOSS Code's plugin API): the engine's state
// and line, a press sends the other state once, a press the engine didn't take says so and keeps the state, a state it can't set has no
// switch, and nothing is drawn with no call or no answer. Opening it only reads. (These were MOSS's own card's rows before the row was shared.)
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { TerminalRow } from "../client/TerminalRow";

afterEach(cleanup);

type Row = { available: boolean; on: boolean; say: string };
const OFF: Row = { available: true, on: false, say: "New terminal windows see the change; windows already open don't." };
const ON: Row = { available: true, on: true, say: "On. New terminal windows find moss; windows already open don't." };
const settle = async (ms = 20): Promise<void> => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };

async function row(first: Row | "refused", afterSet?: Row | "refused") {
  const calls: unknown[] = [];
  const call = async (m: string, p: unknown): Promise<unknown> => {
    calls.push(m === "cli.path.set" ? (p as { on: boolean }).on : "read");
    const answer = m === "cli.path.set" ? (afterSet ?? first) : first;
    if (answer === "refused") throw new Error("not served");
    return answer;
  };
  const r = render(<TerminalRow call={call} />);
  await settle();
  return { r, calls };
}

describe("the terminal row", () => {
  test("opening it only reads; a press sends the other state once and shows what the engine answered", async () => {
    const c = await row(OFF, ON);
    expect(c.calls).toEqual(["read"]);
    expect(c.r.container.querySelector(".cl-settings__label")?.textContent).toBe("Use moss in the terminal");
    // The engine's line is behind the question mark beside the title, not under it.
    expect(c.r.container.querySelector("[data-terminal-say]")).toBeNull();
    expect(c.r.container.querySelector(".cl-settings__detail")).toBeNull();
    fireEvent.mouseEnter(c.r.container.querySelector(".cl-settings__label [data-help-mark]")!);
    expect(c.r.container.querySelector("[data-help-text]")?.textContent).toBe(OFF.say);
    fireEvent.mouseLeave(c.r.container.querySelector(".cl-settings__label [data-help-mark]")!);
    const sw = c.r.container.querySelector("[data-terminal-switch]") as HTMLElement;
    expect(sw.getAttribute("aria-checked")).toBe("false");
    await act(async () => { sw.click(); await new Promise((res) => setTimeout(res, 10)); });
    expect(c.calls).toEqual(["read", true]);
    expect(c.r.container.querySelector("[data-terminal-switch]")?.getAttribute("aria-checked")).toBe("true");
    expect(c.r.container.querySelector("[data-terminal]")?.getAttribute("data-terminal")).toBe("on");
  });

  test("turned on from elsewhere while the page is open (MOSS asked in a chat): the switch is read again and shows it", async () => {
    let now = OFF;
    const call = async (): Promise<unknown> => now;
    const r = render(<TerminalRow call={call} changes={1} />);
    await settle();
    now = ON;
    r.rerender(<TerminalRow call={call} changes={2} />);
    await settle();
    expect(r.container.querySelector("[data-terminal-switch]")?.getAttribute("aria-checked")).toBe("true");
  });

  test("a press the engine answered without making the change shows the engine's line under the title", async () => {
    const stuck: Row = { available: true, on: false, say: "Your Path couldn't be changed. Try again in a moment." };
    const c = await row(OFF, stuck);
    await act(async () => { (c.r.container.querySelector("[data-terminal-switch]") as HTMLElement).click(); await new Promise((res) => setTimeout(res, 10)); });
    expect(c.r.container.querySelector("[role=status]")?.textContent).toBe(stuck.say);
    expect(c.r.container.querySelector("[data-terminal-switch]")?.getAttribute("aria-checked")).toBe("false");
  });

  test("a press the engine didn't take says so and keeps the state", async () => {
    const c = await row(OFF, "refused");
    await act(async () => { (c.r.container.querySelector("[data-terminal-switch]") as HTMLElement).click(); await new Promise((res) => setTimeout(res, 10)); });
    expect(c.r.container.querySelector("[role=status]")?.textContent).toContain("didn't make the change");
    expect(c.r.container.querySelector("[data-terminal-switch]")?.getAttribute("aria-checked")).toBe("false");
  });

  test("a state it can't set shows the engine's line under the title and no switch; no answer, or no call, draws nothing", async () => {
    const c = await row({ available: false, on: false, say: "Your shell (tcsh) isn't one MOSS adds a line for. Add /home/p/.moss/bin to its PATH yourself." });
    expect(c.r.container.querySelector("[data-terminal-say]")?.textContent).toContain("tcsh");
    expect(c.r.container.querySelector("[data-help-mark]")).toBeNull();
    expect(c.r.container.querySelector("[data-terminal-switch]")).toBeNull();
    cleanup();
    const none = await row("refused");
    expect(none.r.container.querySelector("[data-terminal]")).toBeNull();
    cleanup();
    const r = render(<TerminalRow call={undefined} />);
    await settle();
    expect(r.container.querySelector("[data-terminal]")).toBeNull();
  });
});

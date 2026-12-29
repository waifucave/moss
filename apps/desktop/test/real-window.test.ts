import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { placeWindow, type Ran } from "../scripts/real-window";

const scripts = dirname(Bun.resolveSync("../scripts/real-window", import.meta.dir));
/** A Mac that lists the window after `after` asks. */
function mac(after: number, placed: Ran = { status: 0, out: "MOSS Code, 0, 33, 1512, 949" }) {
  let asks = 0, at = 0;
  const ran: string[] = [];
  return {
    ran, asks: () => asks,
    o: {
      run: (s: string): Ran => { if (s.includes("count windows")) { asks++; return { status: 0, out: asks > after ? "1" : "0" }; } ran.push(s); return placed; },
      wait: async (ms: number) => { at += ms; }, now: () => at,
    },
  };
}
const TO = { x: 0, y: 33, w: 1512, h: 949 };

describe("a probe's window is placed by the system", () => {
  test("a window macOS lists late is waited for, then placed once", async () => {
    const m = mac(5);
    expect(await placeWindow(TO, m.o)).toBe("MOSS Code, 0, 33, 1512, 949");
    expect(m.asks()).toBe(6);
    expect(m.ran).toHaveLength(1);
    expect(m.ran[0]).toContain("set position of window 1 to {0, 33}");
    expect(m.ran[0]).toContain("set size of window 1 to {1512, 949}");
  });
  test("the largest of the app's windows is placed where its small ones may be listed first", async () => {
    const m = mac(0);
    await placeWindow(TO, { ...m.o, largest: true });
    expect(m.ran[0]).toContain("then set best to i");
    expect(m.ran[0]).toContain("set size of window best to {1512, 949}");
  });
  test("one that is never listed is an error that says so, and nothing is placed", async () => {
    const m = mac(Infinity);
    await expect(placeWindow(TO, { ...m.o, ms: 3_000 })).rejects.toThrow("macOS lists no window of MOSS Code after 3 s");
    expect(m.ran).toEqual([]);
  });
  test("a window that can't be placed is an error with the system's own words", async () => {
    await expect(placeWindow(TO, mac(0, { status: 1, out: "execution error: not allowed assistive access" }).o)).rejects.toThrow("not allowed assistive access");
  });
  test("no other probe sizes a window by itself", () => {
    const own = readdirSync(scripts).filter((f) => f.endsWith(".ts") && f !== "real-window.ts" && readFileSync(join(scripts, f), "utf8").includes("of window 1"));
    expect(own).toEqual([]);
  });
});

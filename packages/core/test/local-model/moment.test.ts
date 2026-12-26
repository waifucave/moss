// When a gigabyte isn't fetched by itself (`src/local-model/moment.ts`), from what each system's own tool prints.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BATTERY_TEXT, METERED_TEXT, onBattery, whyNotNow } from "../../src/local-model/moment";
import { cleanUp, temp } from "./helpers";

afterEach(cleanUp);
const tools = (says: Record<string, string>) => async (argv: string[]) => { const key = Object.keys(says).find((k) => argv.join(" ").includes(k)); return { code: key === undefined ? 1 : 0, text: key === undefined ? "" : says[key]! }; };

describe("a good moment", () => {
  const mac = (flags: string, power: string) => whyNotNow("darwin", tools({ "get default": "   route to: default\n  interface: en0\n", "-v en0": `en0: flags=8863<UP,BROADCAST>\n\teflags=${flags}\n`, batt: power }));
  const AC = "Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t12%; charging; present: true", LOW = AC.replace("AC Power", "Battery Power");

  test("running on a full battery still counts, charging and a mouse's battery don't", async () => {
    expect(await onBattery("darwin", tools({ batt: LOW.replace("12%", "99%") }))).toBe(true);
    expect(await onBattery("darwin", tools({ batt: AC }))).toBe(false);
    expect(await onBattery("win32", tools({ Win32_Battery: "battery=1,99\r\n" }))).toBe(true);
    expect(await onBattery("win32", tools({ Win32_Battery: "battery=2,12\r\n" }))).toBe(false);
    const supplies = temp(), dir = join(supplies, "BAT0");
    mkdirSync(dir);
    for (const [k, v] of Object.entries({ type: "Battery", scope: "Device", status: "Discharging", capacity: "99" })) writeFileSync(join(dir, k), v);
    expect(await onBattery("linux", tools({}), supplies)).toBe(false);
    writeFileSync(join(dir, "scope"), "System");
    expect(await onBattery("linux", tools({}), supplies)).toBe(true);
    writeFileSync(join(dir, "status"), "Charging");
    expect(await onBattery("linux", tools({}), supplies)).toBe(false);
  });

  test("a Mac: a hotspot, Low Data Mode, a low battery that isn't charging", async () => {
    expect(await mac("442008d0<ADV_REPORT,ACCEPT_RTADV,TXSTART>", AC)).toBeUndefined();
    expect(await mac("4420088c0<ACCEPT_RTADV,EXPENSIVE,TXSTART>", AC)).toBe(METERED_TEXT);
    expect(await mac("442008d0<TXSTART>\n\txflags=4<CONSTRAINED>", AC)).toBe(METERED_TEXT);
    expect(await mac("442008d0<TXSTART>", LOW)).toBe(BATTERY_TEXT);
    expect(await mac("442008d0<TXSTART>", LOW.replace("12%", "80%"))).toBeUndefined();
  });

  test("Windows: a connection with a data limit, a low battery", async () => {
    const windows = (text: string) => whyNotNow("win32", tools({ "GetInternetConnectionProfile": text }));
    expect(await windows("cost=Unrestricted\r\nbattery=2,12\r\n")).toBeUndefined();
    expect(await windows("cost=Fixed\r\n")).toBe(METERED_TEXT);
    expect(await windows("cost=Variable\r\nbattery=2,90\r\n")).toBe(METERED_TEXT);
    expect(await windows("cost=Unrestricted\r\nbattery=1,12\r\n")).toBe(BATTERY_TEXT);
    expect(await windows("cost=Unrestricted\r\nbattery=1,80\r\n")).toBeUndefined();
  });

  test("Linux: what NetworkManager says, and the computer's own battery, never a mouse's", async () => {
    const supplies = temp();
    const supply = (name: string, of: Record<string, string>) => { mkdirSync(join(supplies, name)); for (const [k, v] of Object.entries(of)) writeFileSync(join(supplies, name, k), `${v}\n`); };
    const linux = (metered: string) => whyNotNow("linux", tools({ Metered: metered }), supplies);
    supply("mouse", { type: "Battery", scope: "Device", status: "Discharging", capacity: "3" });
    supply("AC", { type: "Mains", online: "0" });
    expect(await linux("u 4\n")).toBeUndefined();
    expect(await linux("u 1\n")).toBe(METERED_TEXT);
    supply("BAT0", { type: "Battery", status: "Discharging", capacity: "12" });
    expect(await linux("u 2\n")).toBe(BATTERY_TEXT);
  });

  test("a system that gives no answer holds nothing up", async () => {
    for (const os of ["darwin", "win32", "linux"] as const) expect(await whyNotNow(os, tools({}), join(temp(), "none"))).toBeUndefined();
  });
});

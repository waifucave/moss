import { expect, test } from "bun:test";
import { deviceZoneReporter } from "@waifucave/moss-protocol";
import { Settings, SYNCED_SETTINGS_KEYS } from "../../settings";
import { personZone, pinZone, reportZone } from "../person-zone";
import { nextRunInZone } from "../zone";
import { parseSpec } from "../spec";

test("the newest foreground device moves an existing eight o’clock schedule, a pin holds it", () => {
  const before = Settings.parse({ schemaVersion: 3 });
  const london = reportZone(before, "Europe/London");
  const tokyo = reportZone(london, "Asia/Tokyo");
  const pinned = pinZone(tokyo, "America/New_York");
  const latest = Settings.parse(reportZone(pinned, "Europe/Paris"));
  expect(personZone(latest)).toBe("America/New_York");
  expect(personZone(pinZone(latest, "auto"))).toBe("Europe/Paris");
  expect(SYNCED_SETTINGS_KEYS).toContain("timeZone");
  expect(SYNCED_SETTINGS_KEYS).toContain("deviceTimeZone");
  const schedule = parseSpec("0 8 * * *")!;
  const from = Date.UTC(2026, 11, 28);
  expect(nextRunInZone(schedule, from, personZone(london))).toBe(from + 8 * 3600000);
  expect(nextRunInZone(schedule, from, personZone(tokyo))).toBe(from + 23 * 3600000);
  expect(nextRunInZone(schedule, from, personZone(latest))).toBe(from + 13 * 3600000);
  expect(() => pinZone(latest, "Nowhere/Town")).toThrow();
  expect(() => reportZone(latest, "auto")).toThrow();
});

test("a foreground report wins once, until focus or the clock changes", async () => {
  let here = "Europe/London";
  const report = deviceZoneReporter(() => here);
  const sent: unknown[] = [];
  const client = {
    request: async <T>(method: string, params: unknown): Promise<T> => {
      if (method === "settings.set") sent.push(params);
      return { computers: [{ self: true, computer: "Studio", entries: [{ id: "ui.deviceTimeZone" }] }] } as T;
    },
  };
  await report(client, false);
  await report(client, true);
  await report(client, true);
  here = "Europe/Paris";
  await report(client, true);
  await report(client, false);
  await report(client, true);
  expect(sent).toEqual(["Europe/London", "Europe/Paris", "Europe/Paris"].map(value => ({ computer: "Studio", id: "ui.deviceTimeZone", value })));
});

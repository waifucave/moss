// The reply of `codex app-server` to `account/rateLimits/read`, as Codex 0.171.0 prints it (the shape, with made-up
// values): the plugin's parser takes it as a reading from the app-server rung with one window.
import { expect, test } from "bun:test";
import { planFromAppServer } from "../src/codex";

const limits = {
  limitId: "codex", limitName: null, normalModelSlug: null,
  primary: { usedPercent: 37, windowDurationMins: 300, resetsAt: 1_900_000_000 },
  secondary: null,
  credits: { hasCredits: true, unlimited: false, balance: "5" },
  individualLimit: null, spendControlReached: false, planType: "plus", rateLimitReachedType: null,
};
const reply171 = {
  id: 2,
  result: {
    accountId: "acct-made-up", ordinaryUsageAllowed: true, rateLimits: limits, rateLimitsByLimitId: { "codex-made-up": limits },
    rateLimitResetCredits: { availableCount: 0, credits: null }, rateLimitUpsell: null,
  },
};

test("Codex 0.171.0's reply is a reading from the app-server, with its one window", () => {
  const line = JSON.stringify(reply171);
  expect(line.startsWith('{"id":2,')).toBe(true);
  const r = planFromAppServer((JSON.parse(line) as typeof reply171).result, 1_000, 2_000);
  expect(r?.source).toBe("codex-app-server");
  expect(r?.windows.map((w) => [w.id, w.usedPercent, w.windowMinutes])).toEqual([["primary", 37, 300]]);
  expect(r?.planType).toBe("plus");
});

import { expect, test } from "bun:test";
import { planSender } from "../src/plugin-host/offers";
import type { RegisteredPoint } from "../src/contracts/plugin-registry";

test("the active declarer of usage sources sends the plan alarm", () => {
  const point = (name: string, active = true) => ({ name, active, declaredBy: { pluginId: "meter" } }) as RegisteredPoint;
  expect(planSender([point("usage.sources")])).toBe("meter");
  expect(planSender([point("other"), point("usage.sources", false)])).toBeUndefined();
});
